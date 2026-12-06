import type { EventBus } from "../events/event-bus.js";
import type { ChunkedPropertyStore } from "../storage/chunked-property-store.js";

export interface TeamLookup {
  getPlayerTeam(playerId: string): { id: string } | undefined;
}

export interface ConversionRecipe {
  inputBlockId: string;
  targetBlockId: string;
  themeId: string;
  ratio: number;
}

interface UnlockedThemesRecord {
  themes: string[];
}

const DEFAULT_THEME_RECIPES: Array<{
  themeId: string;
  inputs: readonly string[];
  targets: readonly string[];
}> = [
  {
    themeId: "tudor",
    inputs: ["minecraft:oak_planks", "minecraft:cobblestone", "livingrealms:maple_planks"],
    targets: [
      "livingrealms:tudor_plaster",
      "livingrealms:tudor_beam",
      "livingrealms:tudor_slate_roof",
      "livingrealms:tudor_lantern"
    ]
  },
  {
    themeId: "sakura_zen",
    inputs: [
      "minecraft:oak_planks",
      "minecraft:cobblestone",
      "minecraft:stone",
      "livingrealms:maple_planks",
      "livingrealms:sakura_planks"
    ],
    targets: [
      "livingrealms:zen_shoji_screen",
      "livingrealms:zen_dark_timber",
      "livingrealms:zen_kawara_tile",
      "livingrealms:zen_paper_lantern"
    ]
  },
  {
    themeId: "lavender_cottage",
    inputs: [
      "minecraft:oak_planks",
      "minecraft:cobblestone",
      "minecraft:stone",
      "livingrealms:maple_planks",
      "livingrealms:cypress_planks"
    ],
    targets: [
      "livingrealms:cottage_limestone",
      "livingrealms:cottage_slate_shingle",
      "livingrealms:cottage_lavender_brick",
      "livingrealms:cottage_wrought_lantern"
    ]
  },
  {
    themeId: "frost_nordic",
    inputs: [
      "minecraft:oak_planks",
      "minecraft:cobblestone",
      "minecraft:stone",
      "livingrealms:maple_planks",
      "livingrealms:frostpine_planks"
    ],
    targets: [
      "livingrealms:nordic_hearth_stone",
      "livingrealms:nordic_carved_timber",
      "livingrealms:nordic_ice_glass",
      "livingrealms:nordic_brazier"
    ]
  },
  {
    themeId: "canyon_adobe",
    inputs: [
      "minecraft:oak_planks",
      "minecraft:cobblestone",
      "minecraft:stone",
      "livingrealms:maple_planks",
      "livingrealms:cypress_planks"
    ],
    targets: [
      "livingrealms:adobe_stucco",
      "livingrealms:adobe_terracotta_trim",
      "livingrealms:adobe_sun_brick",
      "livingrealms:adobe_clay_lantern"
    ]
  },
  {
    themeId: "furniture",
    inputs: [
      "minecraft:oak_planks",
      "minecraft:cobblestone",
      "minecraft:stone",
      "livingrealms:maple_planks",
      "livingrealms:sakura_planks"
    ],
    targets: [
      "livingrealms:pokeball_display_case",
      "livingrealms:trainer_plush_shelf",
      "livingrealms:cozy_lantern_table",
      "livingrealms:camp_hearth",
      "livingrealms:trophy_pedestal"
    ]
  }
];

export const BIOME_THEME_UNLOCKS: Record<string, string> = {
  "livingrealms:autumn_maple_grove": "tudor",
  "livingrealms:sakura_blossom_meadow": "sakura_zen",
  "livingrealms:lavender_highlands": "lavender_cottage",
  "livingrealms:frostpine_taiga": "frost_nordic",
  "livingrealms:sunstone_canyon": "canyon_adobe",
  "livingrealms:cypress_bayou": "canyon_adobe"
};

function buildDefaultRecipes(): ConversionRecipe[] {
  const recipes: ConversionRecipe[] = [];
  for (const group of DEFAULT_THEME_RECIPES) {
    for (const inputBlockId of group.inputs) {
      for (const targetBlockId of group.targets) {
        recipes.push({
          inputBlockId,
          targetBlockId,
          themeId: group.themeId,
          ratio: 1
        });
      }
    }
  }
  return recipes;
}

export class ArchitectWorkbenchService {
  private readonly store: ChunkedPropertyStore;
  private readonly bus: EventBus;
  private readonly teams: TeamLookup;
  private readonly recipes: ConversionRecipe[];

  constructor(
    store: ChunkedPropertyStore,
    bus: EventBus,
    teams: TeamLookup,
    recipes?: ConversionRecipe[]
  ) {
    this.store = store;
    this.bus = bus;
    this.teams = teams;
    this.recipes = recipes ? recipes.map((r) => ({ ...r })) : buildDefaultRecipes();

    this.bus.on("BIOME_DISCOVERED", (payload) => {
      const unlockedTheme = BIOME_THEME_UNLOCKS[payload.biomeId];
      if (
        unlockedTheme &&
        typeof payload.playerId === "string" &&
        payload.playerId.trim().length > 0
      ) {
        this.unlockTheme(payload.playerId, unlockedTheme);
      }
    });
  }

  getUnlockedThemes(playerId: string): string[] {
    const team = this.teams.getPlayerTeam(playerId);
    if (team && team.id) {
      const teamThemes = this.readThemeList(`lr:arch:themes:team:${team.id}`);
      const soloThemes = this.readThemeList(`lr:arch:themes:player:${playerId}`);
      if (soloThemes.length === 0) {
        return teamThemes;
      }
      const merged = new Set([...teamThemes, ...soloThemes]);
      return [...merged];
    }
    return this.readThemeList(`lr:arch:themes:player:${playerId}`);
  }

  unlockTheme(playerId: string, themeId: string): void {
    const cleanTheme = themeId.trim();
    if (!cleanTheme) {
      throw new Error("themeId must be a non-empty string.");
    }
    const key = this.resolveScopeKey(playerId);
    const existing = this.store.readJson<UnlockedThemesRecord>(key)?.themes ?? [];
    if (existing.includes(cleanTheme)) {
      return;
    }
    this.store.writeJson<UnlockedThemesRecord>(key, {
      themes: [...existing, cleanTheme]
    });
  }

  isThemeUnlocked(playerId: string, themeId: string): boolean {
    return this.getUnlockedThemes(playerId).includes(themeId);
  }

  getAvailableConversions(playerId: string): ConversionRecipe[] {
    const unlocked = new Set(this.getUnlockedThemes(playerId));
    unlocked.add("furniture");
    return this.recipes
      .filter((recipe) => unlocked.has(recipe.themeId))
      .map((recipe) => ({ ...recipe }));
  }

  convertMaterial(
    playerId: string,
    inputBlockId: string,
    targetBlockId: string,
    count: number
  ): { ok: boolean; outputCount?: number; error?: string } {
    if (!playerId || !playerId.trim()) {
      return {
        ok: false,
        error: "playerId must be a non-empty string."
      };
    }

    if (!Number.isInteger(count) || count <= 0) {
      return {
        ok: false,
        error: "Conversion count must be a positive integer."
      };
    }

    const matching = this.recipes.filter(
      (r) => r.inputBlockId === inputBlockId && r.targetBlockId === targetBlockId
    );
    if (matching.length === 0) {
      return {
        ok: false,
        error: `No conversion recipe from "${inputBlockId}" to "${targetBlockId}".`
      };
    }

    const unlockedSet = new Set(this.getUnlockedThemes(playerId));
    unlockedSet.add("furniture");
    const recipe = matching.find((r) => unlockedSet.has(r.themeId)) ?? matching[0]!;

    if (!unlockedSet.has(recipe.themeId)) {
      return {
        ok: false,
        error: `Architectural theme "${recipe.themeId}" is locked for player "${playerId}".`
      };
    }

    if (!Number.isFinite(recipe.ratio) || recipe.ratio <= 0) {
      return {
        ok: false,
        error: "Conversion recipe has an invalid ratio."
      };
    }

    const outputCount = Math.floor(count * recipe.ratio);
    if (!Number.isFinite(outputCount) || outputCount <= 0) {
      return {
        ok: false,
        error: "Input count is too small to produce at least one output block."
      };
    }

    this.bus.emit("BLOCK_ARCHITECTED", {
      playerId,
      themeId: recipe.themeId,
      blockId: recipe.targetBlockId
    });

    return {
      ok: true,
      outputCount
    };
  }

  cycleChiselVariant(
    playerId: string,
    currentBlockId: string
  ): { ok: boolean; nextBlockId?: string; themeId?: string; error?: string } {
    if (!playerId || !playerId.trim()) {
      return { ok: false, error: "playerId must be a non-empty string." };
    }
    const group = DEFAULT_THEME_RECIPES.find((g) => g.targets.includes(currentBlockId));
    if (!group) {
      return {
        ok: false,
        error: `Block "${currentBlockId}" has no chiseled theme variants.`
      };
    }
    if (group.themeId !== "furniture" && !this.isThemeUnlocked(playerId, group.themeId)) {
      return {
        ok: false,
        error: `Theme "${group.themeId}" is not unlocked yet.`
      };
    }
    const idx = group.targets.indexOf(currentBlockId);
    const nextBlockId = group.targets[(idx + 1) % group.targets.length]!;
    this.bus.emit("BLOCK_ARCHITECTED", {
      playerId,
      themeId: group.themeId,
      blockId: nextBlockId
    });
    return {
      ok: true,
      nextBlockId,
      themeId: group.themeId
    };
  }

  private readThemeList(key: string): string[] {
    const record = this.store.readJson<UnlockedThemesRecord>(key);
    if (!record || !Array.isArray(record.themes)) {
      return [];
    }
    return [...record.themes];
  }

  private resolveScopeKey(playerId: string): string {
    const team = this.teams.getPlayerTeam(playerId);
    if (team && team.id) {
      return `lr:arch:themes:team:${team.id}`;
    }
    return `lr:arch:themes:player:${playerId}`;
  }
}

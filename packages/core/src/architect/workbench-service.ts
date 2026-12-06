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

const DEFAULT_TUDOR_INPUTS = [
  "minecraft:oak_planks",
  "minecraft:cobblestone",
  "livingrealms:maple_planks"
] as const;

const DEFAULT_TUDOR_TARGETS = [
  "livingrealms:tudor_plaster",
  "livingrealms:tudor_beam",
  "livingrealms:tudor_slate_roof",
  "livingrealms:tudor_lantern"
] as const;

function buildDefaultRecipes(): ConversionRecipe[] {
  const recipes: ConversionRecipe[] = [];
  for (const inputBlockId of DEFAULT_TUDOR_INPUTS) {
    for (const targetBlockId of DEFAULT_TUDOR_TARGETS) {
      recipes.push({
        inputBlockId,
        targetBlockId,
        themeId: "tudor",
        ratio: 1
      });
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
      if (
        payload.biomeId === "livingrealms:autumn_maple_grove" &&
        typeof payload.playerId === "string" &&
        payload.playerId.trim().length > 0
      ) {
        this.unlockTheme(payload.playerId, "tudor");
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

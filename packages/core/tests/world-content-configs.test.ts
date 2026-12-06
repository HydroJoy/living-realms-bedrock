import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArchitectWorkbenchService } from "../src/architect/workbench-service.js";
import { EventBus } from "../src/events/event-bus.js";
import { QuestEngine, type QuestDef } from "../src/ftb/quest-engine.js";
import { TeamStore } from "../src/ftb/team-store.js";
import { SPECIES_BY_ID } from "../src/pokemon/species.generated.js";
import type { GymLeaderDef, TrainerDef } from "../src/pokemon/trainer-battle-engine.js";
import {
  ChunkedPropertyStore,
  type KeyValueBackend
} from "../src/storage/chunked-property-store.js";

const EMOJI_PATTERN = /[\p{Extended_Pictographic}\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

const PINNED_TEXTURE_STYLES = new Set([
  "bark",
  "foliage",
  "planks",
  "plaster",
  "beam",
  "shingles",
  "lantern",
  "workbench",
  "pc_terminal",
  "healing_machine",
  "gravestone",
  "waystone",
  "shoji",
  "stone_brick",
  "glass",
  "furniture"
]);

function readJson<T>(relPath: string): { raw: string; data: T } {
  const fullPath = path.resolve(process.cwd(), relPath);
  const raw = fs.readFileSync(fullPath, "utf8");
  expect(EMOJI_PATTERN.test(raw)).toBe(false);
  return { raw, data: JSON.parse(raw) as T };
}

function createMemoryStore(): ChunkedPropertyStore {
  const raw = new Map<string, string>();
  const backend: KeyValueBackend = {
    get: (key) => raw.get(key),
    set: (key, val) => {
      if (val === undefined) {
        raw.delete(key);
      } else {
        raw.set(key, val);
      }
    }
  };
  return new ChunkedPropertyStore(backend);
}

describe("R4 world-content configs & service integrations", () => {
  it("validates config/trainers.json with 8 trainers, 8 gym leaders, valid species, and zero emojis", () => {
    const { data } = readJson<{
      trainers: TrainerDef[];
      gymLeaders: GymLeaderDef[];
    }>("config/trainers.json");

    expect(data.trainers).toHaveLength(8);
    expect(data.gymLeaders).toHaveLength(8);

    const expectedTrainerSlim = [false, true, false, false, true, false, true, false];
    const expectedLeaderSlim = [false, true, false, true, false, true, false, false];

    const trainerVariants = new Set<number>();
    for (const trainer of data.trainers) {
      expect(trainer.variant).toBeGreaterThanOrEqual(0);
      expect(trainer.variant).toBeLessThanOrEqual(7);
      trainerVariants.add(trainer.variant);
      expect(trainer.slimArms).toBe(expectedTrainerSlim[trainer.variant]);
      expect(trainer.party.length).toBeGreaterThanOrEqual(2);
      expect(trainer.party.length).toBeLessThanOrEqual(4);
      expect(trainer.cooldownMinutes).toBe(10);
      expect(trainer.emeraldReward.min).toBeGreaterThan(0);
      expect(trainer.emeraldReward.max).toBeGreaterThanOrEqual(trainer.emeraldReward.min);
      expect(trainer.biomes.length).toBeGreaterThan(0);
      for (const mon of trainer.party) {
        expect(SPECIES_BY_ID[mon.speciesId]).toBeDefined();
        expect(mon.level).toBeGreaterThanOrEqual(1);
      }
    }
    expect(trainerVariants.size).toBe(8);

    const leaderVariants = new Set<number>();
    const badgeIds = new Set<string>();
    for (const leader of data.gymLeaders) {
      expect(leader.variant).toBeGreaterThanOrEqual(0);
      expect(leader.variant).toBeLessThanOrEqual(7);
      leaderVariants.add(leader.variant);
      expect(leader.slimArms).toBe(expectedLeaderSlim[leader.variant]);
      expect(leader.party.length).toBeGreaterThanOrEqual(4);
      expect(leader.party.length).toBeLessThanOrEqual(6);
      expect(leader.badgeId.trim().length).toBeGreaterThan(0);
      expect(leader.badgeName.trim().length).toBeGreaterThan(0);
      badgeIds.add(leader.badgeId);
      expect(leader.emeraldReward.min).toBeGreaterThan(0);
      expect(leader.emeraldReward.max).toBeGreaterThanOrEqual(leader.emeraldReward.min);
      for (const mon of leader.party) {
        expect(SPECIES_BY_ID[mon.speciesId]).toBeDefined();
        expect(mon.level).toBeGreaterThanOrEqual(1);
      }
    }
    expect(leaderVariants.size).toBe(8);
    expect(badgeIds.size).toBe(8);
  });

  it("validates config/themes.json preserves indices 0..9 and uses only pinned textureStyle values", () => {
    const { data } = readJson<{
      namespace: string;
      themes: Record<string, { displayName: string; description: string }>;
      blocks: Array<{
        id: string;
        slug: string;
        theme: string;
        rotatable: boolean;
        textureStyle: string;
        renderMethod: string;
        lightEmission: number;
      }>;
    }>("config/themes.json");

    expect(data.blocks.slice(0, 10).map((b) => b.id)).toEqual([
      "livingrealms:maple_log",
      "livingrealms:maple_leaves",
      "livingrealms:maple_planks",
      "livingrealms:tudor_plaster",
      "livingrealms:tudor_beam",
      "livingrealms:tudor_slate_roof",
      "livingrealms:tudor_lantern",
      "livingrealms:architect_workbench",
      "livingrealms:pc_terminal",
      "livingrealms:healing_machine"
    ]);

    const blockById = new Map(data.blocks.map((b) => [b.id, b]));
    for (const block of data.blocks) {
      expect(PINNED_TEXTURE_STYLES.has(block.textureStyle)).toBe(true);
    }

    // Utility QoL blocks
    expect(blockById.get("livingrealms:gravestone")).toMatchObject({
      theme: "utility",
      rotatable: true,
      textureStyle: "gravestone"
    });
    expect(blockById.get("livingrealms:waystone")).toMatchObject({
      theme: "utility",
      rotatable: false,
      textureStyle: "waystone",
      lightEmission: 7
    });

    // All 5 building themes + biome nature blocks
    for (const themeId of [
      "tudor",
      "sakura_zen",
      "lavender_cottage",
      "frost_nordic",
      "canyon_adobe"
    ]) {
      expect(data.themes[themeId]).toBeDefined();
      const themeBlocks = data.blocks.filter((b) => b.theme === themeId);
      expect(themeBlocks).toHaveLength(4);
    }

    expect(data.themes["furniture"]).toBeDefined();
    expect(data.blocks.filter((b) => b.theme === "furniture")).toHaveLength(5);

    expect(blockById.has("livingrealms:sakura_log")).toBe(true);
    expect(blockById.has("livingrealms:sakura_leaves")).toBe(true);
    expect(blockById.has("livingrealms:cypress_log")).toBe(true);
    expect(blockById.has("livingrealms:cypress_leaves")).toBe(true);
    expect(blockById.has("livingrealms:frostpine_log")).toBe(true);
    expect(blockById.has("livingrealms:frostpine_leaves")).toBe(true);
  });

  it("validates config/biomes.json defines 6 surface biomes with valid tree blocks and minecraft: replaces", () => {
    const { data: themesData } = readJson<{
      blocks: Array<{ id: string }>;
    }>("config/themes.json");
    const themeBlockIds = new Set(themesData.blocks.map((b) => b.id));

    const { data: biomesData } = readJson<{
      biomes: Array<{
        id: string;
        slug: string;
        replaces: string[];
        surface: { topMaterial: string; midMaterial: string };
        mapleTreeFeature?: { trunkBlock: string; canopyBlock: string };
      }>;
    }>("config/biomes.json");

    expect(biomesData.biomes).toHaveLength(6);
    expect(biomesData.biomes.map((b) => b.id)).toEqual([
      "livingrealms:autumn_maple_grove",
      "livingrealms:sakura_blossom_meadow",
      "livingrealms:lavender_highlands",
      "livingrealms:cypress_bayou",
      "livingrealms:frostpine_taiga",
      "livingrealms:sunstone_canyon"
    ]);

    for (const biome of biomesData.biomes) {
      expect(biome.replaces.length).toBeGreaterThan(0);
      for (const target of biome.replaces) {
        expect(target.startsWith("minecraft:")).toBe(true);
      }
      if (biome.mapleTreeFeature) {
        const { trunkBlock, canopyBlock } = biome.mapleTreeFeature;
        expect(
          trunkBlock.startsWith("minecraft:") || themeBlockIds.has(trunkBlock)
        ).toBe(true);
        expect(
          canopyBlock.startsWith("minecraft:") || themeBlockIds.has(canopyBlock)
        ).toBe(true);
      }
    }

    const canyon = biomesData.biomes.find((b) => b.slug === "sunstone_canyon")!;
    expect(canyon.mapleTreeFeature).toBeUndefined();
    expect(canyon.surface.topMaterial).toBe("minecraft:red_sand");
    expect(canyon.surface.midMaterial).toBe("minecraft:hardened_clay");
  });

  it("validates config/travelers.json, config/quests.json, QuestEngine, and ArchitectWorkbenchService R4 integrations", () => {
    const { data: travelers } = readJson<{
      travelers: {
        safari_scout: {
          trades: Array<{ id: string; itemId: string; unlockTheme?: string }>;
        };
      };
    }>("config/travelers.json");

    const unlockedThemes = travelers.travelers.safari_scout.trades
      .map((t) => t.unlockTheme)
      .filter((t): t is string => typeof t === "string");
    expect(unlockedThemes).toEqual(
      expect.arrayContaining([
        "tudor",
        "sakura_zen",
        "lavender_cottage",
        "frost_nordic",
        "canyon_adobe"
      ])
    );

    const { data: questsCfg } = readJson<{
      chapters: Array<{ id: string }>;
      quests: QuestDef[];
    }>("config/quests.json");

    expect(questsCfg.chapters.map((c) => c.id)).toEqual([
      "first_steps",
      "trainers_journey",
      "pack_and_provisions",
      "frontier_biomes",
      "architect_and_towns"
    ]);
    const questIds = new Set(questsCfg.quests.map((q) => q.id));
    expect(questIds.has("defeat_first_trainer")).toBe(true);
    expect(questIds.has("earn_first_badge")).toBe(true);
    expect(questIds.has("discover_sakura_meadow")).toBe(true);
    expect(questIds.has("unlock_waystone")).toBe(true);

    const store = createMemoryStore();
    const bus = new EventBus();
    const teams = new TeamStore(store);
    const workbench = new ArchitectWorkbenchService(store, bus, teams);
    const quests = new QuestEngine(store, bus, teams, questsCfg.quests);

    // Discovering all 6 biomes unlocks all 5 architectural themes
    for (const biomeId of [
      "livingrealms:autumn_maple_grove",
      "livingrealms:sakura_blossom_meadow",
      "livingrealms:lavender_highlands",
      "livingrealms:frostpine_taiga",
      "livingrealms:sunstone_canyon"
    ]) {
      bus.emit("BIOME_DISCOVERED", { playerId: "builder", biomeId });
    }
    expect(workbench.getUnlockedThemes("builder")).toEqual(
      expect.arrayContaining([
        "tudor",
        "sakura_zen",
        "lavender_cottage",
        "frost_nordic",
        "canyon_adobe"
      ])
    );

    expect(
      workbench.convertMaterial("builder", "minecraft:oak_planks", "livingrealms:zen_shoji_screen", 4)
    ).toEqual({ ok: true, outputCount: 4 });
    expect(
      workbench.convertMaterial("builder", "minecraft:stone", "livingrealms:nordic_hearth_stone", 4)
    ).toEqual({ ok: true, outputCount: 4 });
    expect(
      workbench.convertMaterial("builder", "minecraft:cobblestone", "livingrealms:adobe_stucco", 4)
    ).toEqual({ ok: true, outputCount: 4 });

    // New quests fire cleanly on EventBus
    bus.emit("TRAINER_DEFEATED", {
      playerId: "builder",
      trainerId: "youngster",
      role: "trainer"
    });
    expect(quests.claimReward("builder", "defeat_first_trainer").ok).toBe(true);
    expect(quests.claimReward("builder", "earn_first_badge").ok).toBe(false);

    bus.emit("TRAINER_DEFEATED", {
      playerId: "builder",
      trainerId: "brock_boulder",
      role: "gym_leader",
      badgeId: "boulder_badge"
    });
    expect(quests.claimReward("builder", "earn_first_badge").ok).toBe(true);
    expect(quests.claimReward("builder", "discover_sakura_meadow").ok).toBe(true);

    bus.emit("WAYSTONE_UNLOCKED", {
      playerId: "builder",
      waystoneId: "ws_1",
      dimensionId: "minecraft:overworld"
    });
    expect(quests.claimReward("builder", "unlock_waystone").ok).toBe(true);
  });
});

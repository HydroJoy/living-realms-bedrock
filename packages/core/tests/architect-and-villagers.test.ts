import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EventBus, type LivingRealmsEventMap } from "../src/events/event-bus.js";
import { TeamStore } from "../src/ftb/team-store.js";
import {
  ChunkedPropertyStore,
  type KeyValueBackend
} from "../src/storage/chunked-property-store.js";
import {
  ArchitectWorkbenchService,
  type TeamLookup
} from "../src/architect/workbench-service.js";
import {
  VillagerService,
  type FriendshipTier
} from "../src/villagers/villager-service.js";

const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

function createMemoryStore(): ChunkedPropertyStore {
  const raw = new Map<string, string>();
  const backend: KeyValueBackend = {
    get(key: string): string | undefined {
      return raw.get(key);
    },
    set(key: string, value: string | undefined): void {
      if (value === undefined) {
        raw.delete(key);
      } else {
        raw.set(key, value);
      }
    }
  };
  return new ChunkedPropertyStore(backend);
}

function createTeamLookup(membership: Record<string, string>): TeamLookup {
  return {
    getPlayerTeam(playerId: string): { id: string } | undefined {
      const id = membership[playerId];
      return id ? { id } : undefined;
    }
  };
}

describe("constraints and config/travelers.json", () => {
  it("defines safari_scout trade catalog and autumn_maple_grove mystery egg pool with zero emojis", () => {
    const configPath = path.resolve(process.cwd(), "config/travelers.json");
    const raw = fs.readFileSync(configPath, "utf8");
    expect(EMOJI_PATTERN.test(raw)).toBe(false);

    const parsed = JSON.parse(raw) as {
      travelers: Record<
        string,
        {
          id: string;
          variantIndex: number;
          displayName: string;
          specialty: string;
          trades: Array<{ id: string; itemId: string }>;
        }
      >;
      mysteryEggPools: Record<string, string[]>;
    };

    expect(Object.keys(parsed.travelers)).toEqual([
      "safari_scout",
      "arcane_cartographer",
      "master_tinkerer",
      "botanist_herbalist",
      "battle_veteran"
    ]);
    expect(Object.values(parsed.travelers).map((t) => t.variantIndex)).toEqual([
      0, 1, 2, 3, 4
    ]);

    const scoutTrades = parsed.travelers.safari_scout!.trades;
    const tradeItemIds = scoutTrades.map((t) => t.itemId);
    expect(tradeItemIds).toContain("livingrealms:poke_ball");
    expect(tradeItemIds).toContain("livingrealms:magnet_chip");
    expect(tradeItemIds).toContain("livingrealms:mystery_egg");
    expect(
      scoutTrades.some(
        (t) =>
          t.id === "tudor_blueprint_scroll" ||
          t.itemId === "livingrealms:tudor_blueprint_scroll"
      )
    ).toBe(true);

    const maplePool = parsed.mysteryEggPools["livingrealms:autumn_maple_grove"];
    expect(maplePool).toEqual(
      expect.arrayContaining([
        "pikachu",
        "eevee",
        "bulbasaur",
        "charmander",
        "wooloo",
        "squirtle"
      ])
    );
  });

  it("keeps core source files free of @minecraft/server, fs, Buffer, and Unicode emojis", () => {
    const files = [
      "packages/core/src/architect/workbench-service.ts",
      "packages/core/src/villagers/villager-service.ts"
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(EMOJI_PATTERN.test(content)).toBe(false);
      expect(content).not.toMatch(/@minecraft\/server/);
      expect(content).not.toMatch(/node:fs|from\s+["']fs["']/);
      expect(content).not.toMatch(/\bBuffer\b/);
    }
  });
});

describe("ArchitectWorkbenchService", () => {
  it("unlocks tudor theme for all team members when BIOME_DISCOVERED fires for autumn_maple_grove", () => {
    const store = createMemoryStore();
    const bus = new EventBus();
    const teams = createTeamLookup({
      alice: "team-maple",
      bob: "team-maple",
      charlie: "team-other"
    });
    const workbench = new ArchitectWorkbenchService(store, bus, teams);

    expect(workbench.isThemeUnlocked("alice", "tudor")).toBe(false);
    expect(workbench.isThemeUnlocked("bob", "tudor")).toBe(false);
    expect(
      workbench.getAvailableConversions("alice").filter((r) => r.themeId !== "furniture")
    ).toEqual([]);

    bus.emit("BIOME_DISCOVERED", {
      playerId: "alice",
      biomeId: "minecraft:plains"
    });
    expect(workbench.isThemeUnlocked("alice", "tudor")).toBe(false);

    bus.emit("BIOME_DISCOVERED", {
      playerId: "alice",
      biomeId: "livingrealms:autumn_maple_grove"
    });

    expect(workbench.isThemeUnlocked("alice", "tudor")).toBe(true);
    expect(workbench.isThemeUnlocked("bob", "tudor")).toBe(true);
    expect(workbench.getUnlockedThemes("bob")).toEqual(["tudor"]);
    expect(workbench.isThemeUnlocked("charlie", "tudor")).toBe(false);
    expect(workbench.isThemeUnlocked("solo-player", "tudor")).toBe(false);

    // Duplicate discovery does not duplicate unlocked theme entry
    bus.emit("BIOME_DISCOVERED", {
      playerId: "bob",
      biomeId: "livingrealms:autumn_maple_grove"
    });
    expect(workbench.getUnlockedThemes("alice")).toEqual(["tudor"]);
  });

  it("supports solo player unlock and persists across service restarts", () => {
    const store = createMemoryStore();
    const bus1 = new EventBus();
    const teams = createTeamLookup({});
    const workbench1 = new ArchitectWorkbenchService(store, bus1, teams);

    bus1.emit("BIOME_DISCOVERED", {
      playerId: "solo1",
      biomeId: "livingrealms:autumn_maple_grove"
    });

    expect(workbench1.isThemeUnlocked("solo1", "tudor")).toBe(true);
    expect(workbench1.isThemeUnlocked("solo2", "tudor")).toBe(false);

    const bus2 = new EventBus();
    const workbench2 = new ArchitectWorkbenchService(store, bus2, teams);
    expect(workbench2.isThemeUnlocked("solo1", "tudor")).toBe(true);

    // Defensive copy check
    const themes = workbench2.getUnlockedThemes("solo1");
    themes.push("tampered");
    expect(workbench2.getUnlockedThemes("solo1")).toEqual(["tudor"]);
  });

  it("rejects locked conversions, empty themeIds, and invalid counts, and emits BLOCK_ARCHITECTED on valid conversion", () => {
    const store = createMemoryStore();
    const bus = new EventBus();
    const teams = createTeamLookup({});
    const workbench = new ArchitectWorkbenchService(store, bus, teams);
    const architected: Array<LivingRealmsEventMap["BLOCK_ARCHITECTED"]> = [];
    bus.on("BLOCK_ARCHITECTED", (payload) => architected.push(payload));

    expect(() => workbench.unlockTheme("p1", "   ")).toThrow();

    // Locked before discovery
    const lockedRes = workbench.convertMaterial(
      "p1",
      "minecraft:oak_planks",
      "livingrealms:tudor_beam",
      4
    );
    expect(lockedRes.ok).toBe(false);
    expect(lockedRes.error).toBeTruthy();
    expect(architected).toHaveLength(0);

    // Unlock tudor
    workbench.unlockTheme("p1", "tudor");
    expect(workbench.getAvailableConversions("p1").length).toBeGreaterThanOrEqual(4);

    // Invalid counts
    expect(
      workbench.convertMaterial("p1", "minecraft:oak_planks", "livingrealms:tudor_beam", 0).ok
    ).toBe(false);
    expect(
      workbench.convertMaterial("p1", "minecraft:oak_planks", "livingrealms:tudor_beam", -3).ok
    ).toBe(false);
    expect(
      workbench.convertMaterial("p1", "minecraft:oak_planks", "livingrealms:tudor_beam", 1.5).ok
    ).toBe(false);
    expect(
      workbench.convertMaterial("p1", "minecraft:oak_planks", "livingrealms:tudor_beam", Number.NaN)
        .ok
    ).toBe(false);

    // Unknown recipe
    expect(
      workbench.convertMaterial("p1", "minecraft:dirt", "livingrealms:tudor_plaster", 2).ok
    ).toBe(false);

    // Valid M1 Tudor conversions across all starter materials and target blocks
    const r1 = workbench.convertMaterial(
      "p1",
      "minecraft:oak_planks",
      "livingrealms:tudor_beam",
      4
    );
    expect(r1).toEqual({ ok: true, outputCount: 4 });

    const r2 = workbench.convertMaterial(
      "p1",
      "minecraft:cobblestone",
      "livingrealms:tudor_plaster",
      8
    );
    expect(r2).toEqual({ ok: true, outputCount: 8 });

    const r3 = workbench.convertMaterial(
      "p1",
      "livingrealms:maple_planks",
      "livingrealms:tudor_slate_roof",
      6
    );
    expect(r3).toEqual({ ok: true, outputCount: 6 });

    const r4 = workbench.convertMaterial(
      "p1",
      "minecraft:cobblestone",
      "livingrealms:tudor_lantern",
      2
    );
    expect(r4).toEqual({ ok: true, outputCount: 2 });

    expect(architected).toEqual([
      { playerId: "p1", themeId: "tudor", blockId: "livingrealms:tudor_beam" },
      { playerId: "p1", themeId: "tudor", blockId: "livingrealms:tudor_plaster" },
      { playerId: "p1", themeId: "tudor", blockId: "livingrealms:tudor_slate_roof" },
      { playerId: "p1", themeId: "tudor", blockId: "livingrealms:tudor_lantern" }
    ]);
  });

  it("supports custom conversion recipes with non-1 ratios", () => {
    const store = createMemoryStore();
    const bus = new EventBus();
    const teams = createTeamLookup({});
    const workbench = new ArchitectWorkbenchService(store, bus, teams, [
      {
        inputBlockId: "minecraft:stone",
        targetBlockId: "livingrealms:custom_tile",
        themeId: "custom",
        ratio: 2
      },
      {
        inputBlockId: "minecraft:obsidian",
        targetBlockId: "livingrealms:tiny_shard",
        themeId: "custom",
        ratio: 0.5
      }
    ]);
    workbench.unlockTheme("p1", "custom");

    expect(workbench.convertMaterial("p1", "minecraft:stone", "livingrealms:custom_tile", 3)).toEqual(
      { ok: true, outputCount: 6 }
    );
    expect(
      workbench.convertMaterial("p1", "minecraft:obsidian", "livingrealms:tiny_shard", 1).ok
    ).toBe(false);
    expect(
      workbench.convertMaterial("p1", "minecraft:obsidian", "livingrealms:tiny_shard", 2)
    ).toEqual({ ok: true, outputCount: 1 });
  });

  it("rejects NaN, Infinity, or negative recipe ratios and preserves solo unlocks when joining a TeamStore team", () => {
    const store = createMemoryStore();
    const bus = new EventBus();
    const teamStore = new TeamStore(store);
    const workbench = new ArchitectWorkbenchService(store, bus, teamStore, [
      {
        inputBlockId: "minecraft:stone",
        targetBlockId: "livingrealms:nan_block",
        themeId: "custom",
        ratio: Number.NaN
      },
      {
        inputBlockId: "minecraft:stone",
        targetBlockId: "livingrealms:inf_block",
        themeId: "custom",
        ratio: Number.POSITIVE_INFINITY
      },
      {
        inputBlockId: "minecraft:stone",
        targetBlockId: "livingrealms:neg_block",
        themeId: "custom",
        ratio: -2
      },
      {
        inputBlockId: "minecraft:oak_planks",
        targetBlockId: "livingrealms:tudor_beam",
        themeId: "tudor",
        ratio: 1
      }
    ]);
    const architected: Array<LivingRealmsEventMap["BLOCK_ARCHITECTED"]> = [];
    bus.on("BLOCK_ARCHITECTED", (payload) => architected.push(payload));

    workbench.unlockTheme("p1", "custom");
    expect(workbench.convertMaterial("p1", "minecraft:stone", "livingrealms:nan_block", 4).ok).toBe(
      false
    );
    expect(workbench.convertMaterial("p1", "minecraft:stone", "livingrealms:inf_block", 4).ok).toBe(
      false
    );
    expect(workbench.convertMaterial("p1", "minecraft:stone", "livingrealms:neg_block", 4).ok).toBe(
      false
    );
    expect(workbench.convertMaterial("   ", "minecraft:oak_planks", "livingrealms:tudor_beam", 4).ok).toBe(
      false
    );
    expect(architected).toHaveLength(0);

    // Solo player unlocks tudor, then creates a team with TeamStore: unlock must persist
    bus.emit("BIOME_DISCOVERED", {
      playerId: "solo-joiner",
      biomeId: "livingrealms:autumn_maple_grove"
    });
    expect(workbench.isThemeUnlocked("solo-joiner", "tudor")).toBe(true);

    const team = teamStore.createTeam("solo-joiner", "Maple Builders");
    teamStore.addMemberDirect(team.id, "teammate");
    expect(workbench.isThemeUnlocked("solo-joiner", "tudor")).toBe(true);
    expect(
      workbench.convertMaterial("solo-joiner", "minecraft:oak_planks", "livingrealms:tudor_beam", 2)
    ).toEqual({ ok: true, outputCount: 2 });
  });
});

describe("VillagerService", () => {
  it("advances friendship through exact tier boundaries and emits VILLAGER_INTERACTED", () => {
    const store = createMemoryStore();
    const bus = new EventBus();
    const service = new VillagerService(store, bus);
    const interactions: Array<LivingRealmsEventMap["VILLAGER_INTERACTED"]> = [];
    bus.on("VILLAGER_INTERACTED", (p) => interactions.push(p));

    expect(service.getFriendship("p1", "villager_01")).toEqual({
      points: 0,
      tier: "Stranger"
    });

    // Empty gift itemId is rejected
    expect(() => service.giveGift("p1", "villager_01", "   ")).toThrow();

    // Verify boundary values via exact point accumulation:
    // 0 -> Stranger, +10 = 10 -> Stranger, +2+2+2+2+1 (not possible, use 10 + 2*4 = 18 -> Stranger, +2 = 20 -> Acquaintance)
    service.giveGift("p1", "villager_01", "minecraft:apple"); // 10
    for (let i = 0; i < 4; i++) {
      service.giveGift("p1", "villager_01", "minecraft:rotten_flesh"); // +2 each -> 18
    }
    expect(service.getFriendship("p1", "villager_01")).toEqual({
      points: 18,
      tier: "Stranger"
    });

    const at20 = service.giveGift("p1", "villager_01", "minecraft:rotten_flesh"); // 20
    expect(at20.points).toBe(20);
    expect(at20.tier).toBe("Acquaintance");

    // Advance to 48 -> Acquaintance, then 50 -> Friend
    service.giveGift("p1", "villager_01", "minecraft:emerald"); // 40
    for (let i = 0; i < 4; i++) {
      service.giveGift("p1", "villager_01", "minecraft:rotten_flesh"); // 48
    }
    expect(service.getFriendship("p1", "villager_01")).toEqual({
      points: 48,
      tier: "Acquaintance"
    });

    const at50 = service.giveGift("p1", "villager_01", "minecraft:rotten_flesh"); // 50
    expect(at50.points).toBe(50);
    expect(at50.tier).toBe("Friend");

    // Advance to 98 -> Friend, then 100 -> Trusted
    service.giveGift("p1", "villager_01", "minecraft:emerald"); // 70
    service.giveGift("p1", "villager_01", "minecraft:emerald"); // 90
    for (let i = 0; i < 4; i++) {
      service.giveGift("p1", "villager_01", "minecraft:rotten_flesh"); // 98
    }
    expect(service.getFriendship("p1", "villager_01")).toEqual({
      points: 98,
      tier: "Friend"
    });

    const at100 = service.giveGift("p1", "villager_01", "minecraft:rotten_flesh"); // 100
    expect(at100.points).toBe(100);
    expect(at100.tier).toBe("Trusted");

    // Advance to 178 -> Trusted, then 180 -> Confidant
    for (let i = 0; i < 3; i++) {
      service.giveGift("p1", "villager_01", "minecraft:emerald"); // 160
    }
    service.giveGift("p1", "villager_01", "minecraft:apple"); // 170
    for (let i = 0; i < 4; i++) {
      service.giveGift("p1", "villager_01", "minecraft:rotten_flesh"); // 178
    }
    expect(service.getFriendship("p1", "villager_01")).toEqual({
      points: 178,
      tier: "Trusted"
    });

    const at180 = service.giveGift("p1", "villager_01", "minecraft:rotten_flesh"); // 180
    expect(at180.points).toBe(180);
    expect(at180.tier).toBe("Confidant");
    expect(EMOJI_PATTERN.test(at180.reply)).toBe(false);

    // Persistence check across new service instance
    const reloaded = new VillagerService(store, new EventBus());
    expect(reloaded.getFriendship("p1", "villager_01")).toEqual({
      points: 180,
      tier: "Confidant"
    });

    // Role inference for traveler gift
    service.giveGift("p1", "traveler_safari_scout", "livingrealms:poke_ball");
    expect(interactions[0]).toEqual({
      playerId: "p1",
      npcId: "villager_01",
      role: "villager"
    });
    expect(interactions[interactions.length - 1]).toEqual({
      playerId: "p1",
      npcId: "traveler_safari_scout",
      role: "traveler"
    });
  });

  it("emits VILLAGER_INTERACTED and returns emoji-free dialogue on recordNurseJoyHeal", () => {
    const store = createMemoryStore();
    const bus = new EventBus();
    const service = new VillagerService(store, bus);
    const interactions: Array<LivingRealmsEventMap["VILLAGER_INTERACTED"]> = [];
    bus.on("VILLAGER_INTERACTED", (p) => interactions.push(p));

    const reply = service.recordNurseJoyHeal("p1", "livingrealms:npc_nurse_joy");
    expect(reply.length).toBeGreaterThan(0);
    expect(EMOJI_PATTERN.test(reply)).toBe(false);
    expect(interactions).toEqual([
      {
        playerId: "p1",
        npcId: "livingrealms:npc_nurse_joy",
        role: "nurse_joy"
      }
    ]);
  });

  it("returns deterministic emoji-free rumors without emitting VILLAGER_INTERACTED", () => {
    const store = createMemoryStore();
    const bus = new EventBus();
    const service = new VillagerService(store, bus);
    const interactions: Array<LivingRealmsEventMap["VILLAGER_INTERACTED"]> = [];
    bus.on("VILLAGER_INTERACTED", (p) => interactions.push(p));

    const r1 = service.getRumor("villager_03", 42);
    const r2 = service.getRumor("villager_03", 42);
    const rNeg = service.getRumor("villager_03", -7);
    const rNan = service.getRumor("villager_03", Number.NaN);

    expect(r1).toBe(r2);
    expect(r1.length).toBeGreaterThan(0);
    expect(rNeg.length).toBeGreaterThan(0);
    expect(rNan.length).toBeGreaterThan(0);
    expect(EMOJI_PATTERN.test(r1)).toBe(false);
    expect(EMOJI_PATTERN.test(rNeg)).toBe(false);
    expect(interactions).toHaveLength(0);
  });

  it("rolls Mystery Eggs with unique UIDs, handles edge rng/steps, and conceals species until requiredSteps is reached", () => {
    const store = createMemoryStore();
    const bus = new EventBus();
    const service = new VillagerService(store, bus);

    // Even with a constant deterministic rng, generated eggUids must be unique
    const eggA = service.rollMysteryEgg("livingrealms:autumn_maple_grove", () => 0.2);
    const eggB = service.rollMysteryEgg("livingrealms:autumn_maple_grove", () => 0.2);
    expect(eggA.eggUid).not.toBe(eggB.eggUid);
    expect(eggA.stepsWalked).toBe(0);
    expect(eggA.requiredSteps).toBeGreaterThan(0);
    expect(["pikachu", "eevee", "bulbasaur", "charmander", "wooloo", "squirtle"]).toContain(
      eggA.hiddenSpeciesId
    );

    // Explicit uid and unknown biome fallback + out-of-range rng clamping
    const eggCustom = service.rollMysteryEgg("unknown:biome", () => 1.5, "custom-uid-1");
    expect(eggCustom.eggUid).toBe("custom-uid-1");
    expect(["pikachu", "eevee", "bulbasaur", "charmander", "wooloo", "squirtle"]).toContain(
      eggCustom.hiddenSpeciesId
    );

    // Negative / NaN steps do not regress or corrupt stepsWalked
    const noRegress = service.advanceEggSteps(eggA, -50);
    expect(noRegress.hatched).toBe(false);
    expect(noRegress.speciesId).toBeUndefined();
    expect(noRegress.egg.stepsWalked).toBe(0);

    const nanStep = service.advanceEggSteps(noRegress.egg, Number.NaN);
    expect(nanStep.hatched).toBe(false);
    expect(nanStep.egg.stepsWalked).toBe(0);

    // Pre-hatch: speciesId must remain undefined
    const step1 = service.advanceEggSteps(eggA, eggA.requiredSteps - 1);
    expect(step1.hatched).toBe(false);
    expect(step1.speciesId).toBeUndefined();
    expect(step1.egg.stepsWalked).toBe(eggA.requiredSteps - 1);
    // Original egg object was not mutated
    expect(eggA.stepsWalked).toBe(0);

    // Exact threshold reached -> hatches and reveals speciesId
    const step2 = service.advanceEggSteps(step1.egg, 1);
    expect(step2.hatched).toBe(true);
    expect(step2.speciesId).toBe(eggA.hiddenSpeciesId);
    expect(step2.egg.stepsWalked).toBe(eggA.requiredSteps);
  });

  it("serves at least 18 distinct rumors and tracks deterministic one-per-day villager Daily Favors", () => {
    const store = createMemoryStore();
    const bus = new EventBus();
    const service = new VillagerService(store, bus);
    const interactions: Array<LivingRealmsEventMap["VILLAGER_INTERACTED"]> = [];
    bus.on("VILLAGER_INTERACTED", (p) => interactions.push(p));

    const seenRumors = new Set<string>();
    for (let s = 0; s < 120; s++) {
      seenRumors.add(service.getRumor(`villager_${s % 16}`, s));
    }
    expect(seenRumors.size).toBeGreaterThanOrEqual(18);

    const favorDay1 = service.getDailyFavor("villager_02", 1);
    expect(favorDay1).toEqual(service.getDailyFavor("villager_02", 1));
    expect(service.hasCompletedDailyFavor("p1", "villager_02", 1)).toBe(false);

    const done1 = service.completeFavor("p1", "villager_02", 1);
    expect(done1.ok).toBe(true);
    expect(done1.emeraldReward).toBe(favorDay1.emeraldReward);
    expect(done1.points).toBe(favorDay1.friendshipPoints);
    expect(EMOJI_PATTERN.test(done1.message)).toBe(false);
    expect(service.hasCompletedDailyFavor("p1", "villager_02", 1)).toBe(true);
    expect(interactions).toHaveLength(1);

    const duplicate = service.completeFavor("p1", "villager_02", 1);
    expect(duplicate.ok).toBe(false);
    expect(duplicate.alreadyCompleted).toBe(true);
    expect(duplicate.emeraldReward).toBe(0);
    expect(interactions).toHaveLength(1);

    expect(service.hasCompletedDailyFavor("p1", "villager_02", 2)).toBe(false);
    const doneDay2 = service.completeFavor("p1", "villager_02", 2);
    expect(doneDay2.ok).toBe(true);
    expect(doneDay2.points).toBe(done1.points + doneDay2.favor.friendshipPoints);
  });

  it("generates unique eggUids across service restarts and isolates caller eggPools", () => {
    const store = createMemoryStore();
    const customPool = ["eevee", "pikachu"];
    const poolInput = { "livingrealms:autumn_maple_grove": customPool };

    const service1 = new VillagerService(store, new EventBus(), poolInput);
    customPool.splice(0, customPool.length, "magikarp");

    const egg1 = service1.rollMysteryEgg("livingrealms:autumn_maple_grove", () => 0.1);
    expect(["eevee", "pikachu"]).toContain(egg1.hiddenSpeciesId);

    const service2 = new VillagerService(store, new EventBus(), poolInput);
    const egg2 = service2.rollMysteryEgg("livingrealms:autumn_maple_grove", () => 0.1);

    expect(egg1.eggUid).not.toBe(egg2.eggUid);
  });
});

import { describe, expect, it } from "vitest";
import {
  ChunkedPropertyStore,
  type KeyValueBackend
} from "../src/storage/chunked-property-store.js";
import { TeamStore } from "../src/ftb/team-store.js";
import {
  GravestoneService,
  type GraveEventEmitter
} from "../src/qol/gravestone-service.js";
import {
  WaystoneService,
  type WaystoneEventEmitter
} from "../src/qol/waystone-service.js";
import type { SerializedItem } from "../src/backpack/backpack-store.js";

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

describe("GravestoneService", () => {
  it("excludes party_roster and coop_guidebook while preserving item dynamicProperties and XP", () => {
    const store = createMemoryStore();
    const service = new GravestoneService(store);

    expect(service.isExcludedItem("livingrealms:party_roster")).toBe(true);
    expect(service.isExcludedItem("LIVINGREALMS:COOP_GUIDEBOOK")).toBe(true);
    expect(service.isExcludedItem("livingrealms:leather_backpack")).toBe(false);

    const backpack: SerializedItem = {
      typeId: "livingrealms:leather_backpack",
      amount: 1,
      lore: ["Tier: Leather (4/18)"],
      dynamicProperties: {
        lr_backpack_uuid: "bp-1234-uuid",
        lr_custom_flag: true,
        lr_slot_count: 4
      }
    };
    const egg: SerializedItem = {
      typeId: "livingrealms:mystery_egg",
      amount: 1,
      dynamicProperties: {
        lr_mystery_egg_uid: "egg-999"
      }
    };

    const created = service.createGrave({
      ownerId: "p1",
      ownerName: "Alex",
      dimensionId: "minecraft:overworld",
      x: 12.7,
      y: 64.2,
      z: -8.1,
      xpPoints: 275,
      items: [
        { typeId: "livingrealms:party_roster", amount: 1 },
        { typeId: "livingrealms:coop_guidebook", amount: 1 },
        backpack,
        egg,
        null,
        { typeId: "minecraft:diamond", amount: 0 }
      ]
    });

    expect(created.dimensionId).toBe("overworld");
    expect(created.x).toBe(12);
    expect(created.y).toBe(64);
    expect(created.z).toBe(-9);
    expect(created.xpPoints).toBe(275);
    expect(created.items).toHaveLength(2);

    const reloaded = service.getGraveAt("overworld", 12, 64, -9);
    expect(reloaded).toBeDefined();
    expect(reloaded?.items[0]?.dynamicProperties).toEqual({
      lr_backpack_uuid: "bp-1234-uuid",
      lr_custom_flag: true,
      lr_slot_count: 4
    });
    expect(reloaded?.items[1]?.dynamicProperties).toEqual({
      lr_mystery_egg_uid: "egg-999"
    });
    expect(service.getGravesForOwner("p1")).toHaveLength(1);
  });

  it("allows owner or teammate to claim grave, rejects strangers, removes record, and emits GRAVE_CLAIMED", () => {
    const store = createMemoryStore();
    const teams = new TeamStore(store);
    const team = teams.createTeam("p1", "Alpha");
    teams.inviteMember(team.id, "p2");
    teams.acceptInvite(team.id, "p2");

    const claimedEvents: Array<{ playerId: string; graveId: string }> = [];
    const emitter: GraveEventEmitter = {
      emit(event, payload) {
        if (event === "GRAVE_CLAIMED") {
          claimedEvents.push(payload);
        }
      }
    };

    const service = new GravestoneService(store, { bus: emitter });
    const grave = service.createGrave({
      ownerId: "p1",
      ownerName: "Alex",
      dimensionId: "nether",
      x: 5,
      y: 40,
      z: 5,
      xpPoints: 100,
      items: [{ typeId: "minecraft:netherite_ingot", amount: 2 }]
    });

    const strangerAttempt = service.claimGrave("nether", 5, 40, 5, "stranger", teams);
    expect(strangerAttempt.ok).toBe(false);
    expect(service.getGraveAt("nether", 5, 40, 5)).toBeDefined();

    const teammateAttempt = service.claimGrave("nether", 5, 40, 5, "p2", teams);
    expect(teammateAttempt.ok).toBe(true);
    expect(teammateAttempt.grave?.id).toBe(grave.id);
    expect(teammateAttempt.grave?.xpPoints).toBe(100);
    expect(service.getGraveAt("nether", 5, 40, 5)).toBeUndefined();
    expect(service.getGravesForOwner("p1")).toEqual([]);
    expect(claimedEvents).toEqual([{ playerId: "p2", graveId: grave.id }]);
  });

  it("clamps void deaths and spirals up to radius 3 to avoid non-replaceable blocks", () => {
    const store = createMemoryStore();
    const service = new GravestoneService(store);

    const voidPos = service.findSafeGravePos(
      { x: 10, y: -90, z: 20 },
      -64,
      320,
      (pos) => pos.y >= -63
    );
    expect(voidPos).toEqual({ x: 10, y: -63, z: 20 });

    const endVoidPos = service.findSafeGravePos(
      { x: 0, y: -12, z: 0 },
      0,
      256,
      (pos) => pos.y >= 1
    );
    expect(endVoidPos).toEqual({ x: 0, y: 1, z: 0 });

    const spiralPos = service.findSafeGravePos(
      { x: 0, y: 64, z: 0 },
      -64,
      320,
      (pos) => pos.x === 2 && pos.y === 64 && pos.z === 0
    );
    expect(spiralPos).toEqual({ x: 2, y: 64, z: 0 });
  });
});

describe("WaystoneService", () => {
  it("registers waystones, shares unlocks across team members, and emits WAYSTONE_UNLOCKED", () => {
    const store = createMemoryStore();
    const teams = new TeamStore(store);
    const team = teams.createTeam("p1", "Explorers");
    teams.inviteMember(team.id, "p2");
    teams.acceptInvite(team.id, "p2");

    const unlockedEvents: Array<{ playerId: string; waystoneId: string; dimensionId: string }> = [];
    const emitter: WaystoneEventEmitter = {
      emit(event, payload) {
        if (event === "WAYSTONE_UNLOCKED") {
          unlockedEvents.push(payload);
        }
      }
    };

    const waystones = new WaystoneService(store, teams, emitter);
    const reg = waystones.registerWaystone({
      dimensionId: "minecraft:overworld",
      x: 100,
      y: 70,
      z: -40,
      ownerId: "p1",
      isGlobal: false
    });
    expect(reg.ok).toBe(true);
    expect(reg.waystone?.name).toBe("Waystone #1");
    expect(unlockedEvents).toHaveLength(1);

    // Teammate p2 automatically sees the team-unlocked waystone
    expect(waystones.listAccessibleWaystones("p2").map((w) => w.id)).toEqual([reg.waystone!.id]);
    // Outsider p3 does not see private non-global waystone yet
    expect(waystones.listAccessibleWaystones("p3")).toEqual([]);

    // Global world-gen waystone in The End
    const endGlobal = waystones.registerWaystone({
      name: "End Citadel",
      dimensionId: "the_end",
      x: 0,
      y: 65,
      z: 0,
      ownerId: "world",
      isGlobal: true
    });
    expect(endGlobal.ok).toBe(true);
    expect(waystones.listAccessibleWaystones("p3").map((w) => w.name)).toEqual(["End Citadel"]);

    // Solo player p3 unlocks private waystone for their own new team
    const t2 = teams.createTeam("p3", "Nomads");
    teams.inviteMember(t2.id, "p4");
    teams.acceptInvite(t2.id, "p4");

    const unlockRes = waystones.unlockWaystone(reg.waystone!.id, "p3");
    expect(unlockRes.ok).toBe(true);
    expect(unlockRes.newlyUnlocked).toBe(true);
    expect(waystones.listAccessibleWaystones("p4").map((w) => w.id)).toContain(reg.waystone!.id);

    // Duplicate unlock is idempotent and does not re-emit
    const beforeCount = unlockedEvents.length;
    const secondUnlock = waystones.unlockWaystone(reg.waystone!.id, "p3");
    expect(secondUnlock.newlyUnlocked).toBe(false);
    expect(unlockedEvents).toHaveLength(beforeCount);
  });

  it("validates waystone names (non-empty, <= 40 chars, zero emojis), removes, and computes safe teleport destinations", () => {
    const store = createMemoryStore();
    const teams = new TeamStore(store);
    const waystones = new WaystoneService(store, teams);

    const emojiReg = waystones.registerWaystone({
      name: "Home \u{1F680}",
      dimensionId: "overworld",
      x: 0,
      y: 64,
      z: 0,
      ownerId: "p1"
    });
    expect(emojiReg.ok).toBe(false);

    const reg = waystones.registerWaystone({
      name: "Spawn Hub",
      dimensionId: "nether",
      x: 10,
      y: 80,
      z: 20,
      ownerId: "p1"
    });
    expect(reg.ok).toBe(true);
    const ws = reg.waystone!;

    expect(waystones.renameWaystone(ws.id, "p1", "   ").ok).toBe(false);
    expect(waystones.renameWaystone(ws.id, "p1", "x".repeat(41)).ok).toBe(false);
    expect(waystones.renameWaystone(ws.id, "p1", "Blaze \u{1F525}").ok).toBe(false);
    expect(waystones.renameWaystone(ws.id, "stranger", "Hijacked").ok).toBe(false);

    const renamed = waystones.renameWaystone(ws.id, "p1", "Nether Fortress Hub");
    expect(renamed.ok).toBe(true);
    expect(waystones.getWaystoneAt("nether", 10, 80, 20)?.name).toBe("Nether Fortress Hub");

    // Primary standable teleport lands at (x+0.5, y+1, z+0.5)
    expect(waystones.computeTeleportDestination(ws)).toEqual({
      dimensionId: "nether",
      x: 10.5,
      y: 81,
      z: 20.5
    });

    // When y+1 is blocked, picks adjacent standable block
    const obstructedDest = waystones.computeTeleportDestination(
      ws,
      (pos) => pos.x === 11 && pos.y === 80 && pos.z === 20
    );
    expect(obstructedDest).toEqual({
      dimensionId: "nether",
      x: 11.5,
      y: 80,
      z: 20.5
    });

    expect(waystones.removeWaystoneAt("nether", 10, 80, 20)).toBe(true);
    expect(waystones.getWaystoneAt("nether", 10, 80, 20)).toBeUndefined();
  });
});

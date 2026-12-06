import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EventBus } from "../src/events/event-bus.js";
import { ChunkClaimService, toChunkCoords } from "../src/ftb/chunk-claims.js";
import { QuestEngine, type QuestDef } from "../src/ftb/quest-engine.js";
import { TeamStore } from "../src/ftb/team-store.js";
import { TeleportService } from "../src/ftb/teleport-service.js";
import { planUltimineBlocks, type Vec3 } from "../src/ftb/ultimine.js";
import { ChunkedPropertyStore, type KeyValueBackend } from "../src/storage/chunked-property-store.js";

const questsConfig = JSON.parse(
  readFileSync(new URL("../../../config/quests.json", import.meta.url), "utf8")
) as {
  chapters: Array<{ id: string; title: string; description: string }>;
  quests: QuestDef[];
};

function createMemoryStore(): ChunkedPropertyStore {
  const map = new Map<string, string>();
  const backend: KeyValueBackend = {
    get: (key) => map.get(key),
    set: (key, value) => {
      if (value === undefined) {
        map.delete(key);
      } else {
        map.set(key, value);
      }
    }
  };
  return new ChunkedPropertyStore(backend);
}

function hasUnicodeEmoji(text: string): boolean {
  return /[\p{Extended_Pictographic}\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(text);
}

describe("FTB Co-op Engine", () => {
  describe("TeamStore", () => {
    it("creates teams, supports invites and direct adds, and persists via ChunkedPropertyStore", () => {
      const store = createMemoryStore();
      const teams = new TeamStore(store);

      const alpha = teams.createTeam("p1", "Alpha");
      expect(alpha.leaderId).toBe("p1");
      expect(alpha.memberIds).toEqual(["p1"]);
      expect(alpha.invitedIds).toEqual([]);

      teams.inviteMember(alpha.id, "p2");
      expect(teams.getTeam(alpha.id)?.invitedIds).toEqual(["p2"]);

      teams.acceptInvite(alpha.id, "p2");
      expect(teams.getTeam(alpha.id)?.memberIds).toEqual(["p1", "p2"]);
      expect(teams.getTeam(alpha.id)?.invitedIds).toEqual([]);
      expect(teams.getPlayerTeam("p2")?.id).toBe(alpha.id);

      teams.addMemberDirect(alpha.id, "p3");
      expect(teams.getPlayerTeam("p3")?.memberIds).toEqual(["p1", "p2", "p3"]);

      // Rehydrates cleanly from ChunkedPropertyStore
      const reloaded = new TeamStore(store);
      expect(reloaded.getPlayerTeam("p2")?.id).toBe(alpha.id);
      expect(reloaded.getPlayerTeam(" p2 ")?.id).toBe(alpha.id);
      expect(reloaded.getTeam(alpha.id)?.memberIds).toEqual(["p1", "p2", "p3"]);

      expect(() => reloaded.acceptInvite(alpha.id, "stranger")).toThrow();
    });
  });

  describe("ChunkClaimService", () => {
    it("converts negative and positive coordinates to chunk coordinates accurately", () => {
      expect(toChunkCoords(0, 0)).toEqual({ cx: 0, cz: 0 });
      expect(toChunkCoords(15, 16)).toEqual({ cx: 0, cz: 1 });
      expect(toChunkCoords(-1, -16)).toEqual({ cx: -1, cz: -1 });
      expect(toChunkCoords(-17, 31)).toEqual({ cx: -2, cz: 1 });
    });

    it("enforces claim ownership, emits CHUNK_CLAIMED, and renders 7x7 ASCII/zero-emoji map", () => {
      const store = createMemoryStore();
      const bus = new EventBus();
      const teams = new TeamStore(store);
      const claims = new ChunkClaimService(store, bus, teams);

      const claimedEvents: Array<{ playerId: string; teamId: string; chunkKey: string }> = [];
      bus.on("CHUNK_CLAIMED", (payload) => claimedEvents.push(payload));

      const t1 = teams.createTeam("p1", "TeamOne");
      teams.addMemberDirect(t1.id, "p2");
      const t2 = teams.createTeam("p3", "RivalTeam");

      expect(claims.claimChunk(t1.id, "overworld", 0, 0, "p1")).toEqual({ ok: true });
      expect(claims.claimChunk(t1.id, "overworld", 1, 0, "p2")).toEqual({ ok: true });
      expect(claims.claimChunk(t1.id, "overworld", 2, 0, "p1")).toEqual({ ok: true });
      expect(claims.claimChunk(t2.id, "overworld", -1, 0, "p3")).toEqual({ ok: true });
      expect(claims.claimChunk(t2.id, "overworld", 0, 0, "p3").ok).toBe(false);

      expect(claimedEvents).toHaveLength(4);
      expect(claimedEvents[0]).toEqual({
        playerId: "p1",
        teamId: t1.id,
        chunkKey: "overworld:0:0"
      });

      // Force-load (2,0) for own team
      const fl = claims.toggleForceLoad(t1.id, "overworld", 2, 0);
      expect(fl.ok).toBe(true);
      expect(fl.forceLoaded).toBe(true);
      expect(fl.tickingAreaName).toBeTruthy();

      // Permissions
      expect(claims.canPlayerModify("p2", "overworld", 8, 8)).toBe(true);
      expect(claims.canPlayerModify("p3", "overworld", 8, 8)).toBe(false);
      expect(claims.canPlayerModify("p1", "overworld", -8, 8)).toBe(false);
      expect(claims.canPlayerModify("p1", "overworld", 0, 32)).toBe(true); // wild

      // Cross-dimension support
      expect(claims.claimChunk(t1.id, "nether", 0, 0, "p1")).toEqual({ ok: true });
      expect(claims.claimChunk(t2.id, "the_end", 0, 0, "p3")).toEqual({ ok: true });
      expect(claims.getOwnerTeamId("nether", 0, 0)).toBe(t1.id);
      expect(claims.getOwnerTeamId("the_end", 0, 0)).toBe(t2.id);

      // 7x7 Glyph Map
      const glyphMap = claims.renderGlyphMap7x7("p1", "overworld", 0, 0);
      expect(hasUnicodeEmoji(glyphMap)).toBe(false);

      const lines = glyphMap.split("\n");
      expect(lines).toHaveLength(7);
      expect(glyphMap).toContain("§e[@]");
      expect(glyphMap).toContain("§a[T]");
      expect(glyphMap).toContain("§c[R]");
      expect(glyphMap).toContain("§b[L]");
      expect(glyphMap).toContain("§7[.]");
    });

    it("enforces 1-per-team and 8-worldwide force-load caps", () => {
      const store = createMemoryStore();
      const bus = new EventBus();
      const teams = new TeamStore(store);
      const claims = new ChunkClaimService(store, bus, teams);

      const teamList = Array.from({ length: 9 }, (_, i) =>
        teams.createTeam(`leader-${i}`, `Team-${i}`)
      );

      // 1-per-team cap
      expect(claims.claimChunk(teamList[0].id, "overworld", 0, 0)).toEqual({ ok: true });
      expect(claims.claimChunk(teamList[0].id, "overworld", 0, 1)).toEqual({ ok: true });

      const firstLoad = claims.toggleForceLoad(teamList[0].id, "overworld", 0, 0);
      expect(firstLoad.ok).toBe(true);
      expect(firstLoad.forceLoaded).toBe(true);

      const secondLoadSameTeam = claims.toggleForceLoad(teamList[0].id, "overworld", 0, 1);
      expect(secondLoadSameTeam.ok).toBe(false);

      // Rival cannot force-load someone else's chunk
      expect(claims.toggleForceLoad(teamList[1].id, "overworld", 0, 0).ok).toBe(false);

      // 8-worldwide cap (teams 1..7 fill slots 2..8; team 8 is blocked)
      for (let i = 1; i < 8; i++) {
        expect(claims.claimChunk(teamList[i].id, "overworld", i * 2, 0)).toEqual({ ok: true });
        const res = claims.toggleForceLoad(teamList[i].id, "overworld", i * 2, 0);
        expect(res.ok).toBe(true);
        expect(res.forceLoaded).toBe(true);
      }

      expect(claims.claimChunk(teamList[8].id, "overworld", 20, 0)).toEqual({ ok: true });
      const ninthWorld = claims.toggleForceLoad(teamList[8].id, "overworld", 20, 0);
      expect(ninthWorld.ok).toBe(false);

      // Unloading or unclaiming frees a global slot
      const unloadTeam0 = claims.toggleForceLoad(teamList[0].id, "overworld", 0, 0);
      expect(unloadTeam0.ok).toBe(true);
      expect(unloadTeam0.forceLoaded).toBe(false);

      const ninthAfterFree = claims.toggleForceLoad(teamList[8].id, "overworld", 20, 0);
      expect(ninthAfterFree.ok).toBe(true);
      expect(ninthAfterFree.forceLoaded).toBe(true);

      // Unclaiming frees the slot too
      expect(claims.unclaimChunk(teamList[8].id, "overworld", 20, 0)).toEqual({ ok: true });
      expect(claims.toggleForceLoad(teamList[0].id, "overworld", 0, 1).ok).toBe(true);
    });
  });

  describe("Ultimine planner", () => {
    it("prunes rival-claimed blocks during shapeless BFS", () => {
      const store = createMemoryStore();
      const bus = new EventBus();
      const teams = new TeamStore(store);
      const claims = new ChunkClaimService(store, bus, teams);

      const t1 = teams.createTeam("miner", "Miners");
      const rival = teams.createTeam("rival", "Rivals");
      // Chunk (0,0) = x:[0..15], Chunk (1,0) = x:[16..31]
      claims.claimChunk(t1.id, "overworld", 0, 0, "miner");
      claims.claimChunk(rival.id, "overworld", 1, 0, "rival");

      // Vein spans x = 14, 15 (own) and x = 16, 17 (rival)
      const vein = new Set(["14,64,5", "15,64,5", "16,64,5", "17,64,5", "15,65,5"]);
      const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;

      const planned = planUltimineBlocks({
        origin: { x: 15, y: 64, z: 5 },
        shape: "shapeless",
        maxBlocks: 64,
        toolDurabilityRemaining: 100,
        isMatch: (pos) => vein.has(key(pos)),
        canModify: (pos) => claims.canPlayerModify("miner", "overworld", pos.x, pos.z)
      });

      const keys = planned.map(key);
      expect(keys).toContain("15,64,5");
      expect(keys).toContain("14,64,5");
      expect(keys).toContain("15,65,5");
      expect(keys).not.toContain("16,64,5");
      expect(keys).not.toContain("17,64,5");
      expect(planned).toHaveLength(3);
    });

    it("stops strictly at durability 1 and returns empty when durability <= 1", () => {
      const alwaysTrue = () => true;

      const atFour = planUltimineBlocks({
        origin: { x: 0, y: 64, z: 0 },
        shape: "shapeless",
        maxBlocks: 64,
        toolDurabilityRemaining: 4,
        isMatch: alwaysTrue,
        canModify: alwaysTrue
      });
      expect(atFour.length).toBeLessThanOrEqual(3);
      expect(atFour).toHaveLength(3);

      const atOne = planUltimineBlocks({
        origin: { x: 0, y: 64, z: 0 },
        shape: "shapeless",
        maxBlocks: 64,
        toolDurabilityRemaining: 1,
        isMatch: alwaysTrue,
        canModify: alwaysTrue
      });
      expect(atOne).toEqual([]);

      const atZero = planUltimineBlocks({
        origin: { x: 0, y: 64, z: 0 },
        shape: "tunnel_3x3",
        maxBlocks: 9,
        toolDurabilityRemaining: 0,
        facing: "north",
        isMatch: alwaysTrue,
        canModify: alwaysTrue
      });
      expect(atZero).toEqual([]);

      const atNaN = planUltimineBlocks({
        origin: { x: -0, y: 64, z: 0 },
        shape: "shapeless",
        maxBlocks: 64,
        toolDurabilityRemaining: Number.NaN,
        isMatch: alwaysTrue,
        canModify: alwaysTrue
      });
      expect(atNaN).toEqual([]);

      const negZeroOrigin = planUltimineBlocks({
        origin: { x: -0, y: 64, z: -0 },
        shape: "shapeless",
        maxBlocks: 1,
        toolDurabilityRemaining: 10,
        isMatch: alwaysTrue,
        canModify: alwaysTrue
      });
      expect(negZeroOrigin).toEqual([{ x: 0, y: 64, z: 0 }]);
    });

    it("supports directional shapes (tunnel_3x3, corridor_1x2, stairs_up, stairs_down) with claim pruning", () => {
      const tunnel = planUltimineBlocks({
        origin: { x: 10, y: 64, z: 10 },
        shape: "tunnel_3x3",
        maxBlocks: 9,
        toolDurabilityRemaining: 20,
        facing: "north",
        isMatch: () => true,
        canModify: (p) => p.x <= 10 // prune x=11 column
      });
      expect(tunnel).toHaveLength(6);
      expect(tunnel.every((p) => p.z === 10 && p.x <= 10)).toBe(true);

      const corridor = planUltimineBlocks({
        origin: { x: 0, y: 64, z: 0 },
        shape: "corridor_1x2",
        maxBlocks: 4,
        toolDurabilityRemaining: 20,
        facing: "east",
        isMatch: () => true,
        canModify: () => true
      });
      expect(corridor).toEqual([
        { x: 0, y: 64, z: 0 },
        { x: 0, y: 65, z: 0 },
        { x: 1, y: 64, z: 0 },
        { x: 1, y: 65, z: 0 }
      ]);

      const stairsUp = planUltimineBlocks({
        origin: { x: 0, y: 64, z: 0 },
        shape: "stairs_up",
        maxBlocks: 4,
        toolDurabilityRemaining: 20,
        facing: "south",
        isMatch: () => true,
        canModify: () => true
      });
      expect(stairsUp).toEqual([
        { x: 0, y: 64, z: 0 },
        { x: 0, y: 65, z: 0 },
        { x: 0, y: 65, z: 1 },
        { x: 0, y: 66, z: 1 }
      ]);

      const stairsDown = planUltimineBlocks({
        origin: { x: 0, y: 64, z: 0 },
        shape: "stairs_down",
        maxBlocks: 4,
        toolDurabilityRemaining: 20,
        facing: "west",
        isMatch: () => true,
        canModify: () => true
      });
      expect(stairsDown).toEqual([
        { x: 0, y: 64, z: 0 },
        { x: 0, y: 65, z: 0 },
        { x: -1, y: 63, z: 0 },
        { x: -1, y: 64, z: 0 }
      ]);
    });
  });

  describe("QuestEngine & config/quests.json", () => {
    it("loads 5 chapters with all M1 vertical-slice triggers and zero emojis", () => {
      const rawJson = JSON.stringify(questsConfig);
      expect(hasUnicodeEmoji(rawJson)).toBe(false);

      const chapterIds = questsConfig.chapters.map((c: { id: string }) => c.id);
      expect(chapterIds).toEqual([
        "first_steps",
        "trainers_journey",
        "pack_and_provisions",
        "frontier_biomes",
        "architect_and_towns"
      ]);

      const events = new Set(
        (questsConfig.quests as QuestDef[]).map((q) => q.trigger.event)
      );
      expect(questsConfig.quests).toHaveLength(25);
      for (const ch of chapterIds) {
        const count = (questsConfig.quests as QuestDef[]).filter(
          (q) => q.chapterId === ch
        ).length;
        expect(count, `chapter ${ch} quest count`).toBe(5);
      }
      expect(events.has("CHUNK_CLAIMED")).toBe(true);
      expect(events.has("POKEMON_CAUGHT")).toBe(true);
      expect(events.has("BACKPACK_CRAFTED")).toBe(true);
      expect(events.has("BIOME_DISCOVERED")).toBe(true);
      expect(events.has("BLOCK_ARCHITECTED")).toBe(true);
      expect(events.has("VILLAGER_INTERACTED")).toBe(true);
      expect(events.has("TRAINER_DEFEATED")).toBe(true);
      expect(events.has("WAYSTONE_UNLOCKED")).toBe(true);
      expect(events.has("GRAVE_CLAIMED")).toBe(true);
    });

    it("completes quests for the whole team via EventBus while tracking individual reward claims", () => {
      const store = createMemoryStore();
      const bus = new EventBus();
      const teams = new TeamStore(store);
      const defs = questsConfig.quests as QuestDef[];
      const quests = new QuestEngine(store, bus, teams, defs);

      const team = teams.createTeam("alice", "Adventurers");
      teams.addMemberDirect(team.id, "bob");

      // Alice triggers POKEMON_CAUGHT -> completed for both Alice and Bob
      bus.emit("POKEMON_CAUGHT", {
        playerId: "alice",
        speciesId: "pikachu",
        shiny: false
      });

      const catchQuest = defs.find((q) => q.trigger.event === "POKEMON_CAUGHT")!;
      const bobStatus = quests.getChapterStatus("bob");
      const bobCatch = bobStatus
        .flatMap((c) => c.quests)
        .find((q) => q.questId === catchQuest.id)!;
      expect(bobCatch.completed).toBe(true);
      expect(bobCatch.claimed).toBe(false);

      // Alice claims her reward once; second claim fails
      const aliceClaim1 = quests.claimReward("alice", catchQuest.id);
      expect(aliceClaim1.ok).toBe(true);
      expect(aliceClaim1.rewards?.length).toBeGreaterThan(0);

      const aliceClaim2 = quests.claimReward("alice", catchQuest.id);
      expect(aliceClaim2.ok).toBe(false);

      // Bob can still claim his own individual reward once
      const bobClaim1 = quests.claimReward("bob", catchQuest.id);
      expect(bobClaim1.ok).toBe(true);
      expect(bobClaim1.rewards).toEqual(aliceClaim1.rewards);

      const bobClaim2 = quests.claimReward("bob", catchQuest.id);
      expect(bobClaim2.ok).toBe(false);

      // Solo player without team is unaffected
      const soloClaim = quests.claimReward("charlie", catchQuest.id);
      expect(soloClaim.ok).toBe(false);

      // Solo player completes their own quest
      bus.emit("BACKPACK_CRAFTED", { playerId: "charlie", tier: "leather" });
      const packQuest = defs.find((q) => q.trigger.event === "BACKPACK_CRAFTED")!;
      expect(quests.claimReward("charlie", packQuest.id).ok).toBe(true);
      expect(quests.claimReward("alice", packQuest.id).ok).toBe(false);

      // Trigger filter: unrelated biome does NOT complete discover_autumn_maple_grove
      const biomeQuest = defs.find((q) => q.trigger.event === "BIOME_DISCOVERED")!;
      bus.emit("BIOME_DISCOVERED", { playerId: "alice", biomeId: "minecraft:plains" });
      expect(quests.claimReward("bob", biomeQuest.id).ok).toBe(false);

      // Matching biome DOES complete it for the team
      bus.emit("BIOME_DISCOVERED", {
        playerId: "alice",
        biomeId: "livingrealms:autumn_maple_grove"
      });
      expect(quests.claimReward("bob", biomeQuest.id).ok).toBe(true);

      // Remaining M1 event triggers complete quests cleanly
      bus.emit("CHUNK_CLAIMED", { playerId: "alice", teamId: team.id, chunkKey: "overworld:0:0" });
      bus.emit("BLOCK_ARCHITECTED", {
        playerId: "bob",
        themeId: "tudor",
        blockId: "livingrealms:tudor_plaster"
      });
      bus.emit("VILLAGER_INTERACTED", { playerId: "alice", npcId: "npc_1", role: "nurse" });

      const reloadedQuests = new QuestEngine(store, new EventBus(), teams, defs);
      const allAliceQuests = reloadedQuests.getChapterStatus("alice").flatMap((c) => c.quests);
      expect(allAliceQuests.filter((q) => q.completed).length).toBeGreaterThanOrEqual(5);
    });

    it("preserves solo progress and prevents double-claims when a player joins or creates a team, and handles empty teamId fallback", () => {
      const store = createMemoryStore();
      const bus = new EventBus();
      const teams = new TeamStore(store);
      const defs = questsConfig.quests as QuestDef[];
      const quests = new QuestEngine(store, bus, teams, defs);

      const catchQuest = defs.find((q) => q.trigger.event === "POKEMON_CAUGHT")!;
      const packQuest = defs.find((q) => q.trigger.event === "BACKPACK_CRAFTED")!;
      const claimQuest = defs.find((q) => q.trigger.event === "CHUNK_CLAIMED")!;

      // Solo player completes & claims catchQuest, completes packQuest without claiming
      bus.emit("POKEMON_CAUGHT", { playerId: "solo", speciesId: "eevee", shiny: false });
      bus.emit("BACKPACK_CRAFTED", { playerId: "solo", tier: "leather" });
      expect(quests.claimReward("solo", catchQuest.id).ok).toBe(true);

      // Solo player creates a team and adds a teammate
      const squad = teams.createTeam("solo", "Squad");
      teams.addMemberDirect(squad.id, "mate");

      // Solo player keeps packQuest completion and can claim it once
      expect(quests.claimReward("solo", packQuest.id).ok).toBe(true);
      // Solo player CANNOT double-claim catchQuest after forming a team
      expect(quests.claimReward("solo", catchQuest.id).ok).toBe(false);
      // Teammate can claim both shared quests once
      expect(quests.claimReward("mate", catchQuest.id).ok).toBe(true);
      expect(quests.claimReward("mate", packQuest.id).ok).toBe(true);

      // Empty teamId in CHUNK_CLAIMED falls back to playerId instead of dropping the event
      bus.emit("CHUNK_CLAIMED", { playerId: "mate", teamId: "", chunkKey: "overworld:1:1" });
      expect(quests.claimReward("solo", claimQuest.id).ok).toBe(true);
    });
  });

  describe("TeleportService", () => {
    it("enforces 3-home cap, TPA 60s expiry, and Back location tracking", () => {
      const store = createMemoryStore();
      const tp = new TeleportService(store);

      const base = { dimensionId: "minecraft:overworld", x: 10, y: 64, z: 20 };
      expect(tp.setHome("p1", "   ", base).ok).toBe(false);
      expect(tp.setHome("p1", "__proto__", base).ok).toBe(false);
      expect(tp.setHome("p1", "base", base)).toEqual({ ok: true });
      expect(tp.setHome("p1", "mine", { ...base, y: 12 })).toEqual({ ok: true });
      expect(tp.setHome("p1", "farm", { ...base, x: 100 })).toEqual({ ok: true });

      // 4th distinct home rejected
      expect(tp.setHome("p1", "nether", { dimensionId: "minecraft:nether", x: 0, y: 64, z: 0 }).ok).toBe(false);
      // Updating existing home succeeds
      expect(tp.setHome("p1", "base", { ...base, x: 15 })).toEqual({ ok: true });
      expect(tp.getHome("p1", "base")?.x).toBe(15);
      expect(tp.listHomes("p1")).toHaveLength(3);

      expect(tp.deleteHome("p1", "mine")).toBe(true);
      expect(tp.deleteHome("p1", "mine")).toBe(false);
      expect(tp.setHome("p1", "nether", { dimensionId: "minecraft:nether", x: 0, y: 64, z: 0 })).toEqual({ ok: true });

      // TPA valid within 60s TTL
      tp.requestTpa("alice", "bob", 1000);
      expect(tp.acceptTpa("bob", 61000)).toEqual({ fromId: "alice" });
      // Consumed once accepted
      expect(tp.acceptTpa("bob", 61000)).toBeUndefined();

      // TPA expired after 60s TTL or NaN timestamp
      tp.requestTpa("alice", "bob", 1000);
      expect(tp.acceptTpa("bob", 61001)).toBeUndefined();

      tp.requestTpa("alice", "bob", 1000);
      expect(tp.acceptTpa("bob", Number.NaN)).toBeUndefined();

      // Back tracking & persistence
      expect(tp.getBack("p1")).toBeUndefined();
      tp.recordBack("p1", { dimensionId: "minecraft:overworld", x: 5, y: 70, z: -5 });
      const reloadedTp = new TeleportService(store);
      expect(reloadedTp.getBack("p1")).toEqual({
        dimensionId: "minecraft:overworld",
        x: 5,
        y: 70,
        z: -5
      });
      expect(reloadedTp.getHome("p1", "nether")).toEqual({
        dimensionId: "minecraft:nether",
        x: 0,
        y: 64,
        z: 0
      });
    });
  });
});

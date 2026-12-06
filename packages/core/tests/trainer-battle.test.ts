import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EventBus, type LivingRealmsEventMap } from "../src/events/event-bus.js";
import { createPokemonInstance } from "../src/pokemon/party-store.js";
import { SPECIES_BY_ID } from "../src/pokemon/species.generated.js";
import {
  TrainerBattleEngine,
  TrainerProgressService
} from "../src/pokemon/trainer-battle-engine.js";
import {
  ChunkedPropertyStore,
  type KeyValueBackend
} from "../src/storage/chunked-property-store.js";

const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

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

describe("TrainerBattleEngine & TrainerProgressService", () => {
  it("keeps trainer-battle-engine.ts free of @minecraft/server, fs, Buffer, and emojis", () => {
    const content = fs.readFileSync(
      path.resolve(process.cwd(), "packages/core/src/pokemon/trainer-battle-engine.ts"),
      "utf8"
    );
    expect(EMOJI_PATTERN.test(content)).toBe(false);
    expect(content).not.toMatch(/@minecraft\/server/);
    expect(content).not.toMatch(/node:fs|from\s+["']fs["']/);
    expect(content).not.toMatch(/\bBuffer\b/);
  });

  it("runs multi-Pokemon trainer battles with 1.5x XP, auto-switches opponent, and emits TRAINER_DEFEATED", () => {
    const bus = new EventBus();
    const engine = new TrainerBattleEngine(bus);
    const defeatedEvents: Array<LivingRealmsEventMap["TRAINER_DEFEATED"]> = [];
    bus.on("TRAINER_DEFEATED", (ev) => defeatedEvents.push(ev));

    // Level 15 Charmander (needs 16 to evolve into Charmeleon) vs 2 weak Level 2 Caterpies
    const charmander = createPokemonInstance("charmander", 15);
    const foe1 = createPokemonInstance("caterpie", 2, { uid: "foe_1" });
    const foe2 = createPokemonInstance("caterpie", 2, { uid: "foe_2" });
    foe1.hp = 1;
    foe2.hp = 1;

    const session = engine.startTrainerBattle({
      playerId: "p1",
      trainerEntityId: "npc_1",
      trainerDefId: "bug_catcher",
      trainerName: "Bug Catcher Sammy",
      role: "trainer",
      playerParty: [charmander],
      trainerParty: [foe1, foe2]
    });

    expect(engine.isTrainerLocked("npc_1")).toBe(true);
    expect(() =>
      engine.startTrainerBattle({
        playerId: "p2",
        trainerEntityId: "npc_1",
        trainerDefId: "bug_catcher",
        trainerName: "Bug Catcher Sammy",
        role: "trainer",
        playerParty: [createPokemonInstance("pikachu", 10)],
        trainerParty: [createPokemonInstance("caterpie", 2)]
      })
    ).toThrow();

    // Find damaging move
    const atkIdx = session.playerParty[0]!.moves.findIndex((m) => m.moveId === "scratch" || m.moveId === "ember");
    const moveIdx = atkIdx >= 0 ? atkIdx : 0;

    // KO 1st trainer mon -> trainer sends out 2nd mon, battle remains active
    const turn1 = engine.executeTurn("p1", { type: "move", moveIndex: moveIdx }, () => 0.1);
    expect(turn1.session.status).toBe("active");
    expect(turn1.session.trainerActiveIndex).toBe(1);
    expect(turn1.session.trainerParty[0]!.hp).toBe(0);
    expect(defeatedEvents).toHaveLength(0);

    // Verify 1.5x XP math: floor(((baseExp * 2) / 5) * 1.5)
    const expectedSingleXp = Math.max(
      1,
      Math.floor((((SPECIES_BY_ID["caterpie"]?.baseExp ?? 64) * 2) / 5) * 1.5)
    );
    expect(turn1.session.playerParty[0]!.xp).toBe(expectedSingleXp);
    expect(turn1.session.playerParty[0]!.friendship).toBe(58);

    // Give enough XP close to Lv.16 threshold to confirm level-up + evolutionReadyTarget on 2nd KO
    turn1.session.playerParty[0]!.xp = Math.pow(16, 3) - Math.pow(15, 3) - 1;

    const turn2 = engine.executeTurn("p1", { type: "move", moveIndex: moveIdx }, () => 0.1);
    expect(turn2.session.status).toBe("player_won");
    expect(turn2.leveledUp).toBe(true);
    expect(turn2.newLevel).toBe(16);
    expect(turn2.evolutionReadyTarget).toBe("charmeleon");
    expect(engine.isTrainerLocked("npc_1")).toBe(false);
    expect(engine.getActiveBattle("p1")).toBeUndefined();

    expect(defeatedEvents).toEqual([
      {
        playerId: "p1",
        trainerId: "bug_catcher",
        role: "trainer",
        badgeId: undefined
      }
    ]);
  });

  it("emits TRAINER_DEFEATED with badgeId on every Gym Leader victory including rematches", () => {
    const bus = new EventBus();
    const engine = new TrainerBattleEngine(bus);
    const defeated: Array<LivingRealmsEventMap["TRAINER_DEFEATED"]> = [];
    bus.on("TRAINER_DEFEATED", (ev) => defeated.push(ev));

    for (let match = 0; match < 2; match++) {
      const foe = createPokemonInstance("geodude", 2, { uid: `brock_foe_${match}` });
      foe.hp = 1;
      const hero = createPokemonInstance("bulbasaur", 20);
      const s = engine.startTrainerBattle({
        playerId: "p1",
        trainerEntityId: `gym_${match}`,
        trainerDefId: "brock_boulder",
        trainerName: "Brock",
        role: "gym_leader",
        badgeId: "boulder_badge",
        badgeName: "Boulder Badge",
        playerParty: [hero],
        trainerParty: [foe]
      });
      const moveIdx = Math.max(
        0,
        s.playerParty[0]!.moves.findIndex((m) => m.moveId === "vinewhip" || m.moveId === "razorleaf" || m.moveId === "tackle")
      );
      const res = engine.executeTurn("p1", { type: "move", moveIndex: moveIdx }, () => 0.1);
      expect(res.session.status).toBe("player_won");
    }

    expect(defeated).toHaveLength(2);
    expect(defeated[0]).toEqual({
      playerId: "p1",
      trainerId: "brock_boulder",
      role: "gym_leader",
      badgeId: "boulder_badge"
    });
    expect(defeated[1]).toEqual(defeated[0]);
  });

  it("enters awaiting_switch on active faint and switches via switchFaintedMon without giving trainer a free hit", () => {
    const bus = new EventBus();
    const engine = new TrainerBattleEngine(bus);

    const fragile = createPokemonInstance("caterpie", 2, { uid: "p_fragile" });
    fragile.hp = 1;
    const backup = createPokemonInstance("snorlax", 30, { uid: "p_backup" });
    const initialBackupHp = backup.hp;

    const boss = createPokemonInstance("tyranitar", 50, { uid: "t_boss" });
    const initialBossPp = boss.moves.reduce((acc, m) => acc + m.pp, 0);

    engine.startTrainerBattle({
      playerId: "p1",
      trainerEntityId: "npc_boss",
      trainerDefId: "giovanni_earth",
      trainerName: "Giovanni",
      role: "gym_leader",
      badgeId: "earth_badge",
      badgeName: "Earth Badge",
      playerParty: [fragile, backup],
      trainerParty: [boss]
    });

    // Healing on fragile mon while boss attacks -> fragile mon faints, backup exists -> awaiting_switch
    const t1 = engine.executeTurn("p1", { type: "heal", amount: 0 }, () => 0.5);
    expect(t1.session.status).toBe("awaiting_switch");
    expect(t1.session.playerParty[0]!.hp).toBe(0);
    const bossPpAfterT1 = t1.session.trainerParty[0]!.moves.reduce((acc, m) => acc + m.pp, 0);
    expect(bossPpAfterT1).toBe(initialBossPp - 1);

    // Cannot execute a move while awaiting_switch
    expect(() => engine.executeTurn("p1", { type: "move", moveIndex: 0 })).toThrow();

    // Cannot switch to fainted mon
    expect(() => engine.switchFaintedMon("p1", 0)).toThrow();

    // Switch in backup mon: status returns to active, trainer does NOT get a free hit
    const sw = engine.switchFaintedMon("p1", 1);
    expect(sw.session.status).toBe("active");
    expect(sw.session.playerActiveIndex).toBe(1);
    expect(sw.session.playerParty[1]!.hp).toBe(initialBackupHp);
    const bossPpAfterSwitch = sw.session.trainerParty[0]!.moves.reduce((acc, m) => acc + m.pp, 0);
    expect(bossPpAfterSwitch).toBe(bossPpAfterT1);

    // Voluntary switch DOES allow trainer counter-attack
    const fragileAlive = createPokemonInstance("bulbasaur", 20, { uid: "p_alive1" });
    const secondAlive = createPokemonInstance("squirtle", 20, { uid: "p_alive2" });
    const tForfeit = engine.executeTurn("p1", { type: "flee" });
    expect(tForfeit.session.status).toBe("player_fled");
    expect(engine.isTrainerLocked("npc_boss")).toBe(false);

    engine.startTrainerBattle({
      playerId: "p1",
      trainerEntityId: "npc_vol",
      trainerDefId: "youngster",
      trainerName: "Youngster Joey",
      role: "trainer",
      playerParty: [fragileAlive, secondAlive],
      trainerParty: [createPokemonInstance("arcanine", 25)]
    });
    const volRes = engine.executeTurn("p1", { type: "switch", partyIndex: 1 }, () => 0.5);
    expect(volRes.session.playerActiveIndex).toBe(1);
    expect(volRes.session.playerParty[1]!.hp).toBeLessThan(secondAlive.maxHp);
  });

  it("marks player_lost when the last healthy player Pokemon faints", () => {
    const bus = new EventBus();
    const engine = new TrainerBattleEngine(bus);

    const mon = createPokemonInstance("caterpie", 2);
    mon.hp = 1;
    const foe = createPokemonInstance("garchomp", 50);

    engine.startTrainerBattle({
      playerId: "p1",
      trainerEntityId: "npc_champ",
      trainerDefId: "dragon_tamer",
      trainerName: "Dragon Tamer Lance",
      role: "trainer",
      playerParty: [mon],
      trainerParty: [foe]
    });

    const res = engine.executeTurn("p1", { type: "heal", amount: 0 }, () => 0.5);
    expect(res.session.status).toBe("player_lost");
    expect(engine.isTrainerLocked("npc_champ")).toBe(false);
    expect(engine.getActiveBattle("p1")).toBeUndefined();
  });

  it("tracks Gym Badges idempotently, enforces cooldowns, and rolls rewards within bounds", () => {
    const store = createMemoryStore();
    const progress = new TrainerProgressService(store);

    expect(progress.getBadges("p1")).toEqual([]);
    expect(progress.awardBadge("p1", "boulder_badge")).toBe(true);
    expect(progress.awardBadge("p1", "boulder_badge")).toBe(false);
    expect(progress.awardBadge("p1", "cascade_badge")).toBe(true);
    expect(progress.hasBadge("p1", "boulder_badge")).toBe(true);

    // Persistence check across reload
    const reloaded = new TrainerProgressService(store);
    expect(reloaded.getBadges("p1")).toEqual(["boulder_badge", "cascade_badge"]);

    // Cooldown check (10 minutes = 600_000 ms)
    const cooldownMs = 600_000;
    expect(reloaded.canChallengeTrainer("p1", "trainer:youngster", 1_000_000, cooldownMs)).toBe(true);
    reloaded.recordChallengeDefeat("p1", "trainer:youngster", 1_000_000);
    expect(reloaded.canChallengeTrainer("p1", "trainer:youngster", 1_300_000, cooldownMs)).toBe(false);
    expect(reloaded.getRemainingCooldownMs("p1", "trainer:youngster", 1_300_000, cooldownMs)).toBe(300_000);
    expect(reloaded.canChallengeTrainer("p1", "trainer:youngster", 1_600_000, cooldownMs)).toBe(true);

    // Reward rolling
    const lowRoll = reloaded.rollTrainerRewards(
      {
        emeraldReward: { min: 10, max: 16 },
        rareItems: [
          { itemId: "livingrealms:ultra_ball", count: 3, chance: 1.0 },
          { itemId: "livingrealms:sun_stone", count: 1, chance: 0.25 }
        ]
      },
      () => 0.0
    );
    expect(lowRoll.emeralds).toBe(10);
    expect(lowRoll.items).toEqual([
      { itemId: "livingrealms:ultra_ball", count: 3 },
      { itemId: "livingrealms:sun_stone", count: 1 }
    ]);

    const highRoll = reloaded.rollTrainerRewards(
      {
        emeraldReward: { min: 10, max: 16 },
        rareItems: [
          { itemId: "livingrealms:ultra_ball", count: 3, chance: 1.0 },
          { itemId: "livingrealms:sun_stone", count: 1, chance: 0.25 }
        ]
      },
      () => 0.99
    );
    expect(highRoll.emeralds).toBe(16);
    expect(highRoll.items).toEqual([{ itemId: "livingrealms:ultra_ball", count: 3 }]);
  });
});

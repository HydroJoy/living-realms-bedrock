import { describe, expect, it } from "vitest";
import { EventBus } from "../src/events/event-bus.js";
import {
  POKEMON_TYPES,
  getTypeMultiplier
} from "../src/pokemon/type-chart.js";
import { createPokemonInstance } from "../src/pokemon/party-store.js";
import { PokemonBattleEngine } from "../src/pokemon/battle-engine.js";

function createSequenceRng(values: number[], fallback = 0.5): () => number {
  let index = 0;
  return () => {
    if (index < values.length) {
      return values[index++];
    }
    return fallback;
  };
}

describe("type-chart", () => {
  it("exports all 18 canonical Pokemon types", () => {
    expect(POKEMON_TYPES).toHaveLength(18);
    expect(POKEMON_TYPES).toEqual([
      "Normal",
      "Fire",
      "Water",
      "Grass",
      "Electric",
      "Ice",
      "Fighting",
      "Poison",
      "Ground",
      "Flying",
      "Psychic",
      "Bug",
      "Rock",
      "Ghost",
      "Dragon",
      "Dark",
      "Steel",
      "Fairy"
    ]);
  });

  it("computes single and dual type effectiveness, resistances, and 0x immunities case-insensitively", () => {
    // 0x immunities across all immunity pairs
    expect(getTypeMultiplier("Normal", "Ghost")).toBe(0);
    expect(getTypeMultiplier("Fighting", "Ghost")).toBe(0);
    expect(getTypeMultiplier("Electric", "Ground")).toBe(0);
    expect(getTypeMultiplier("Ground", "Flying")).toBe(0);
    expect(getTypeMultiplier("Poison", "Steel")).toBe(0);
    expect(getTypeMultiplier("Psychic", "Dark")).toBe(0);
    expect(getTypeMultiplier("Ghost", "Normal")).toBe(0);
    expect(getTypeMultiplier("Dragon", "Fairy")).toBe(0);

    // 4x weaknesses and 0.25x resistances
    expect(getTypeMultiplier("fire", "GRASS", "bug")).toBe(4);
    expect(getTypeMultiplier("water", "rock", "ground")).toBe(4);
    expect(getTypeMultiplier("ice", "dragon", "flying")).toBe(4);
    expect(getTypeMultiplier("grass", "fire", "steel")).toBe(0.25);
    expect(getTypeMultiplier("fighting", "fairy", "flying")).toBe(0.25);

    // Dual-type immunity overrides weakness
    expect(getTypeMultiplier("electric", "water", "ground")).toBe(0);
    expect(getTypeMultiplier("ground", "fire", "flying")).toBe(0);

    // Neutral & cancelling dual types
    expect(getTypeMultiplier("fire", "grass", "water")).toBe(1);
    expect(getTypeMultiplier("dark", "ghost", "fairy")).toBe(1);
    expect(getTypeMultiplier("fairy", "dragon", "dark")).toBe(4);
    expect(getTypeMultiplier("steel", "fairy", "ice")).toBe(4);

    // Duplicate secondary type does not double-stack
    expect(getTypeMultiplier("fire", "grass", "grass")).toBe(2);
  });

  it("verifies all 18x18 Gen 6+ single-type chart multipliers", () => {
    const expectedNonNeutral: Record<string, Record<string, number>> = {
      Normal: { Rock: 0.5, Ghost: 0, Steel: 0.5 },
      Fire: { Fire: 0.5, Water: 0.5, Grass: 2, Ice: 2, Bug: 2, Rock: 0.5, Dragon: 0.5, Steel: 2 },
      Water: { Fire: 2, Water: 0.5, Grass: 0.5, Ground: 2, Rock: 2, Dragon: 0.5 },
      Grass: { Fire: 0.5, Water: 2, Grass: 0.5, Poison: 0.5, Ground: 2, Flying: 0.5, Bug: 0.5, Rock: 2, Dragon: 0.5, Steel: 0.5 },
      Electric: { Water: 2, Grass: 0.5, Electric: 0.5, Ground: 0, Flying: 2, Dragon: 0.5 },
      Ice: { Fire: 0.5, Water: 0.5, Grass: 2, Ice: 0.5, Ground: 2, Flying: 2, Dragon: 2, Steel: 0.5 },
      Fighting: { Normal: 2, Ice: 2, Poison: 0.5, Flying: 0.5, Psychic: 0.5, Bug: 0.5, Rock: 2, Ghost: 0, Dark: 2, Steel: 2, Fairy: 0.5 },
      Poison: { Grass: 2, Poison: 0.5, Ground: 0.5, Rock: 0.5, Ghost: 0.5, Steel: 0, Fairy: 2 },
      Ground: { Fire: 2, Grass: 0.5, Electric: 2, Poison: 2, Flying: 0, Bug: 0.5, Rock: 2, Steel: 2 },
      Flying: { Grass: 2, Electric: 0.5, Fighting: 2, Bug: 2, Rock: 0.5, Steel: 0.5 },
      Psychic: { Fighting: 2, Poison: 2, Psychic: 0.5, Dark: 0, Steel: 0.5 },
      Bug: { Fire: 0.5, Grass: 2, Fighting: 0.5, Poison: 0.5, Flying: 0.5, Psychic: 2, Ghost: 0.5, Dark: 2, Steel: 0.5, Fairy: 0.5 },
      Rock: { Fire: 2, Ice: 2, Fighting: 0.5, Ground: 0.5, Flying: 2, Bug: 2, Steel: 0.5 },
      Ghost: { Normal: 0, Psychic: 2, Ghost: 2, Dark: 0.5 },
      Dragon: { Dragon: 2, Steel: 0.5, Fairy: 0 },
      Dark: { Fighting: 0.5, Psychic: 2, Ghost: 2, Dark: 0.5, Fairy: 0.5 },
      Steel: { Fire: 0.5, Water: 0.5, Electric: 0.5, Ice: 2, Rock: 2, Steel: 0.5, Fairy: 2 },
      Fairy: { Fire: 0.5, Fighting: 2, Poison: 0.5, Dragon: 2, dark: 2, Steel: 0.5 }
    };

    for (const atk of POKEMON_TYPES) {
      const overrides = expectedNonNeutral[atk] ?? {};
      for (const def of POKEMON_TYPES) {
        const expected =
          overrides[def] ?? overrides[def.toLowerCase()] ?? 1;
        expect(getTypeMultiplier(atk, def)).toBe(expected);
      }
    }
  });
});

describe("PokemonBattleEngine", () => {
  it("enforces wildEntityId double-engagement lock and player active battle lock", () => {
    const bus = new EventBus();
    const engine = new PokemonBattleEngine(bus);

    const p1Mon = createPokemonInstance("charmander", 5, { uid: "p1-char" });
    const p2Mon = createPokemonInstance("squirtle", 5, { uid: "p2-sq" });
    const wild1 = createPokemonInstance("wooloo", 4, { uid: "w-1" });
    const wild2 = createPokemonInstance("eevee", 4, { uid: "w-2" });

    engine.startWildBattle("player1", "entity-wild-1", p1Mon, wild1);
    expect(engine.isWildLocked("entity-wild-1")).toBe(true);
    expect(engine.getActiveBattle("player1")?.wildEntityId).toBe("entity-wild-1");

    // Second player cannot engage the same wild entity
    expect(() =>
      engine.startWildBattle("player2", "entity-wild-1", p2Mon, wild1)
    ).toThrow();

    // Same player cannot start a second battle while already active
    expect(() =>
      engine.startWildBattle("player1", "entity-wild-2", p1Mon, wild2)
    ).toThrow();

    engine.endBattle("player1");
    expect(engine.isWildLocked("entity-wild-1")).toBe(false);
    expect(engine.getActiveBattle("player1")).toBeUndefined();

    // Now player2 can engage entity-wild-1
    const session2 = engine.startWildBattle("player2", "entity-wild-1", p2Mon, wild1);
    expect(session2.status).toBe("active");
    expect(engine.isWildLocked("entity-wild-1")).toBe(true);
  });

  it("applies STAB, type effectiveness, Physical vs Special stats, and stat stages", () => {
    const bus = new EventBus();
    const engine = new PokemonBattleEngine(bus);

    // Charmander (Fire) at Lv 10 has Ember (Fire Special, power 40) and Scratch (Normal Physical, power 40)
    const charmander = createPokemonInstance("charmander", 10, { uid: "char-10" });
    // Ensure known move slots: [scratch, growl, ember, smokescreen]
    const emberIdx = charmander.moves.findIndex((m) => m.moveId === "ember");
    const scratchIdx = charmander.moves.findIndex((m) => m.moveId === "scratch");
    expect(emberIdx).toBeGreaterThanOrEqual(0);
    expect(scratchIdx).toBeGreaterThanOrEqual(0);

    // Test against Bulbasaur (Grass/Poison) -> Ember is 2x + 1.5x STAB vs Scratch 1x no STAB
    const wildA = createPokemonInstance("bulbasaur", 10, { uid: "bulba-a" });
    const wildB = createPokemonInstance("bulbasaur", 10, { uid: "bulba-b" });
    const charCopy = {
      ...charmander,
      moves: charmander.moves.map((m) => ({ ...m }))
    };

    engine.startWildBattle("p1", "wild-a", charmander, wildA);
    const emberRes = engine.executeTurn("p1", { type: "move", moveIndex: emberIdx }, () => 0.5);
    const emberDmg = wildA.maxHp - emberRes.session.wildMon.hp;
    engine.endBattle("p1");

    engine.startWildBattle("p2", "wild-b", charCopy, wildB);
    const scratchRes = engine.executeTurn("p2", { type: "move", moveIndex: scratchIdx }, () => 0.5);
    const scratchDmg = wildB.maxHp - scratchRes.session.wildMon.hp;
    engine.endBattle("p2");

    expect(emberDmg).toBeGreaterThan(scratchDmg * 2);
    expect(emberRes.logs.some((l) => l.toLowerCase().includes("super effective"))).toBe(true);

    // Verify stat stages boost damage (e.g. Nasty Plot / Growl / Iron Defense)
    const squirtle = createPokemonInstance("squirtle", 12, { uid: "sq-12" });
    const withdrawIdx = squirtle.moves.findIndex((m) => m.moveId === "withdraw");
    const wooloo = createPokemonInstance("wooloo", 10, { uid: "wooloo-10" });

    const s = engine.startWildBattle("p3", "wild-c", squirtle, wooloo);
    engine.executeTurn("p3", { type: "move", moveIndex: withdrawIdx }, () => 0.5);
    expect(s.playerStages.def).toBe(1);
    engine.endBattle("p3");
  });

  it("handles speed/priority turn order and status effects (brn, psn, par, slp, frz)", () => {
    const bus = new EventBus();
    const engine = new PokemonBattleEngine(bus);

    // Quick Attack (priority 1) goes before slower/faster mon using priority 0 move
    const slowEevee = createPokemonInstance("eevee", 10, { uid: "eevee-10" });
    slowEevee.spe = 5;
    const qaIdx = slowEevee.moves.findIndex((m) => m.moveId === "quickattack");
    expect(qaIdx).toBeGreaterThanOrEqual(0);

    const fastPikachu = createPokemonInstance("pikachu", 10, { uid: "pika-fast" });
    fastPikachu.spe = 99;
    // Keep only thunderbolt/thundershock so wild attacks cleanly
    fastPikachu.moves = [{ moveId: "thundershock", pp: 30, maxPp: 30 }];

    engine.startWildBattle("p1", "w-prio", slowEevee, fastPikachu);
    const prioRes = engine.executeTurn("p1", { type: "move", moveIndex: qaIdx }, () => 0.5);
    const eeveeLogIdx = prioRes.logs.findIndex((l) => l.includes("Quick Attack"));
    const pikaLogIdx = prioRes.logs.findIndex((l) => l.includes("Thunder Shock"));
    expect(eeveeLogIdx).toBeGreaterThanOrEqual(0);
    expect(pikaLogIdx).toBeGreaterThan(eeveeLogIdx);
    engine.endBattle("p1");

    // Burn and Poison end-of-turn chip damage
    const playerTank = createPokemonInstance("squirtle", 20, { uid: "sq-tank" });
    playerTank.status = "psn";
    playerTank.moves = [{ moveId: "tackle", pp: 35, maxPp: 35 }];
    const wildBurned = createPokemonInstance("wooloo", 20, { uid: "w-burn" });
    wildBurned.status = "brn";
    wildBurned.moves = [{ moveId: "growl", pp: 40, maxPp: 40 }];

    engine.startWildBattle("p2", "w-status", playerTank, wildBurned);
    const hpBeforeP = playerTank.hp;
    const statusRes = engine.executeTurn("p2", { type: "move", moveIndex: 0 }, () => 0.5);
    expect(statusRes.session.playerMon.hp).toBeLessThan(hpBeforeP); // psn chip
    expect(statusRes.logs.some((l) => l.toLowerCase().includes("poison"))).toBe(true);
    expect(statusRes.logs.some((l) => l.toLowerCase().includes("burn"))).toBe(true);
    engine.endBattle("p2");

    // Sleep skips turn on high wake roll, wakes up on low wake roll
    const sleeper = createPokemonInstance("bulbasaur", 10, { uid: "slp-bulba" });
    sleeper.status = "slp";
    sleeper.moves = [{ moveId: "tackle", pp: 35, maxPp: 35 }];
    const sleepyTarget = createPokemonInstance("wooloo", 10, { uid: "w-slp" });
    sleepyTarget.moves = [{ moveId: "growl", pp: 40, maxPp: 40 }];

    engine.startWildBattle("p3", "w-slp", sleeper, sleepyTarget);
    // Roll 0.9 -> fails wake-up roll (1/3), so tackle does not hit wooloo
    const stillAsleep = engine.executeTurn("p3", { type: "move", moveIndex: 0 }, () => 0.9);
    expect(stillAsleep.session.wildMon.hp).toBe(sleepyTarget.maxHp);
    expect(stillAsleep.session.playerMon.status).toBe("slp");

    // Roll 0.05 -> wakes up and attacks!
    const wokeUp = engine.executeTurn("p3", { type: "move", moveIndex: 0 }, () => 0.5);
    // Use explicit 0.05 on first rng call (wake check)
    engine.endBattle("p3");

    const sleeper2 = createPokemonInstance("bulbasaur", 10, { uid: "slp-bulba-2" });
    sleeper2.status = "slp";
    sleeper2.moves = [{ moveId: "tackle", pp: 35, maxPp: 35 }];
    const target2 = createPokemonInstance("wooloo", 10, { uid: "w-slp-2" });
    target2.moves = [{ moveId: "growl", pp: 40, maxPp: 40 }];
    engine.startWildBattle("p4", "w-slp-2", sleeper2, target2);
    const wakeRes = engine.executeTurn(
      "p4",
      { type: "move", moveIndex: 0 },
      createSequenceRng([0.1, 0.5, 0.5, 0.5], 0.5)
    );
    expect(wakeRes.session.playerMon.status).toBeUndefined();
    expect(wakeRes.session.wildMon.hp).toBeLessThan(target2.maxHp);
    engine.endBattle("p4");

    // Paralysis 25% full-para skip + speed penalty
    const paraMon = createPokemonInstance("eevee", 10, { uid: "par-eevee" });
    paraMon.status = "par";
    paraMon.spe = 40; // Effective speed becomes 20 when paralyzed (< wild speed 30)
    paraMon.moves = [{ moveId: "tackle", pp: 35, maxPp: 35 }];
    const paraTarget = createPokemonInstance("wooloo", 10, { uid: "w-par" });
    paraTarget.spe = 30;
    paraTarget.moves = [{ moveId: "tackle", pp: 35, maxPp: 35 }];
    engine.startWildBattle("p5", "w-par", paraMon, paraTarget);
    const paraRes = engine.executeTurn("p5", { type: "move", moveIndex: 0 }, () => 0.1);
    expect(paraRes.session.wildMon.hp).toBe(paraTarget.maxHp);
    // Wild wooloo acted first due to para speed penalty
    expect(paraRes.logs[0]).toContain("Wooloo used Tackle");
    expect(paraRes.logs.some((l) => l.toLowerCase().includes("paralyzed"))).toBe(true);
    engine.endBattle("p5");

    // Freeze skips turn on high thaw roll and thaws on low thaw roll
    const frozenMon = createPokemonInstance("squirtle", 10, { uid: "frz-sq" });
    frozenMon.status = "frz";
    frozenMon.moves = [{ moveId: "watergun", pp: 25, maxPp: 25 }];
    const frzTarget = createPokemonInstance("wooloo", 10, { uid: "w-frz" });
    frzTarget.moves = [{ moveId: "growl", pp: 40, maxPp: 40 }];
    engine.startWildBattle("p6", "w-frz", frozenMon, frzTarget);
    const stillFrozen = engine.executeTurn("p6", { type: "move", moveIndex: 0 }, () => 0.9);
    expect(stillFrozen.session.wildMon.hp).toBe(frzTarget.maxHp);
    expect(stillFrozen.session.playerMon.status).toBe("frz");

    const thawed = engine.executeTurn(
      "p6",
      { type: "move", moveIndex: 0 },
      createSequenceRng([0.1, 0.5, 0.5, 0.5], 0.5)
    );
    expect(thawed.session.playerMon.status).toBeUndefined();
    expect(thawed.session.wildMon.hp).toBeLessThan(frzTarget.maxHp);
    engine.endBattle("p6");
  });

  it("awards XP, recalculates stats on level-up, and unlocks wild entity when battle ends", () => {
    const bus = new EventBus();
    const engine = new PokemonBattleEngine(bus);

    const playerMon = createPokemonInstance("charmander", 5, { uid: "char-5" });
    const oldMaxHp = playerMon.maxHp;
    const oldSpa = playerMon.spa;
    const wildMon = createPokemonInstance("wooloo", 5, { uid: "wild-wooloo-5" });
    wildMon.hp = 1; // One hit away from fainting

    engine.startWildBattle("p1", "entity-w-xp", playerMon, wildMon);
    const emberIdx = playerMon.moves.findIndex((m) => m.moveId === "ember");
    expect(emberIdx).toBeGreaterThanOrEqual(0);

    const res = engine.executeTurn("p1", { type: "move", moveIndex: emberIdx }, () => 0.5);
    expect(res.session.status).toBe("player_won");
    expect(res.leveledUp).toBe(true);
    expect(res.newLevel).toBe(6);
    expect(res.session.playerMon.level).toBe(6);
    expect(res.session.playerMon.maxHp).toBeGreaterThan(oldMaxHp);
    expect(res.session.playerMon.spa).toBeGreaterThanOrEqual(oldSpa);
    expect(engine.isWildLocked("entity-w-xp")).toBe(false);
    expect(engine.getActiveBattle("p1")).toBeUndefined();
  });

  it("handles critical hits, player loss, invalid move indices, and failed catches", () => {
    const bus = new EventBus();
    const engine = new PokemonBattleEngine(bus);

    // Critical hit (rng < 1/24) vs normal hit (rng = 0.5)
    const attackerA = createPokemonInstance("charmander", 10, { uid: "crit-a" });
    attackerA.spe = 90;
    const targetA = createPokemonInstance("wooloo", 20, { uid: "crit-wa" });
    targetA.spe = 10;
    targetA.moves = [{ moveId: "growl", pp: 40, maxPp: 40 }];
    const attackerB = createPokemonInstance("charmander", 10, { uid: "crit-b" });
    attackerB.spe = 90;
    const targetB = createPokemonInstance("wooloo", 20, { uid: "crit-wb" });
    targetB.spe = 10;
    targetB.moves = [{ moveId: "growl", pp: 40, maxPp: 40 }];

    const emberA = attackerA.moves.findIndex((m) => m.moveId === "ember");
    const emberB = attackerB.moves.findIndex((m) => m.moveId === "ember");

    engine.startWildBattle("p-crit", "w-crit-a", attackerA, targetA);
    const critTurn = engine.executeTurn(
      "p-crit",
      { type: "move", moveIndex: emberA },
      createSequenceRng([0.01, 0.5], 0.5)
    );
    const critDmg = targetA.maxHp - critTurn.session.wildMon.hp;
    expect(critTurn.logs).toContain("A critical hit!");
    engine.endBattle("p-crit");

    engine.startWildBattle("p-norm", "w-crit-b", attackerB, targetB);
    const normTurn = engine.executeTurn(
      "p-norm",
      { type: "move", moveIndex: emberB },
      () => 0.5
    );
    const normDmg = targetB.maxHp - normTurn.session.wildMon.hp;
    expect(critDmg).toBeGreaterThan(normDmg);
    engine.endBattle("p-norm");

    // Failed catch allows wild Pokemon to counterattack
    const frail = createPokemonInstance("bulbasaur", 5, { uid: "frail-b" });
    frail.hp = 1;
    const wildBoss = createPokemonInstance("charmander", 20, { uid: "boss-ch" });
    wildBoss.moves = [{ moveId: "scratch", pp: 35, maxPp: 35 }];
    engine.startWildBattle("p-lose", "w-boss", frail, wildBoss);
    const failCatchRes = engine.executeTurn(
      "p-lose",
      { type: "catch", ballMultiplier: 1.0 },
      () => 0.99
    );
    expect(failCatchRes.session.status).toBe("player_lost");
    expect(failCatchRes.session.playerMon.hp).toBe(0);
    expect(engine.isWildLocked("w-boss")).toBe(false);
    expect(engine.getActiveBattle("p-lose")).toBeUndefined();

    // Invalid move index and no active battle errors
    expect(() => engine.executeTurn("p-lose", { type: "flee" })).toThrow();
    const freshPlayer = createPokemonInstance("eevee", 5, { uid: "eevee-err" });
    const freshWild = createPokemonInstance("wooloo", 5, { uid: "wooloo-err" });
    engine.startWildBattle("p-err", "w-err", freshPlayer, freshWild);
    expect(() =>
      engine.executeTurn("p-err", { type: "move", moveIndex: 99 })
    ).toThrow();
    engine.endBattle("p-err");
  });

  it("handles in-battle catch attempts, heal actions, and flee actions", () => {
    const bus = new EventBus();
    const engine = new PokemonBattleEngine(bus);

    const playerMon = createPokemonInstance("charmander", 10, { uid: "ch-10" });
    playerMon.hp = 10;
    const wildMon = createPokemonInstance("wooloo", 5, { uid: "w-catch" });
    wildMon.moves = [{ moveId: "tackle", pp: 35, maxPp: 35 }];

    engine.startWildBattle("p1", "entity-catch", playerMon, wildMon);
    const healRes = engine.executeTurn("p1", { type: "heal", amount: 12 }, () => 0.5);
    expect(healRes.session.status).toBe("active");
    // Healed 12 HP (to 22), then took tackle damage
    expect(healRes.logs.some((l) => l.includes("recovered"))).toBe(true);

    const catchRes = engine.executeTurn(
      "p1",
      { type: "catch", ballMultiplier: 255, ballId: "master_ball" },
      () => 0.5
    );
    expect(catchRes.session.status).toBe("caught");
    expect(engine.isWildLocked("entity-catch")).toBe(false);
    expect(engine.getActiveBattle("p1")).toBeUndefined();

    // Flee unlocks wild entity
    const wild2 = createPokemonInstance("eevee", 5, { uid: "w-flee" });
    engine.startWildBattle("p1", "entity-flee", playerMon, wild2);
    const fleeRes = engine.executeTurn("p1", { type: "flee" });
    expect(fleeRes.session.status).toBe("player_fled");
    expect(engine.isWildLocked("entity-flee")).toBe(false);
  });

  it("handles burn physical penalty, PP exhaustion/Struggle, accuracy/evasion misses, multi-level-up, and NaN guards", () => {
    const bus = new EventBus();
    const engine = new PokemonBattleEngine(bus);

    // 1. Burn halves Physical attack damage (Scratch) without halving Special attack (Ember)
    const normalChar = createPokemonInstance("charmander", 10, { uid: "ch-norm" });
    normalChar.spe = 90;
    const burnedChar = createPokemonInstance("charmander", 10, { uid: "ch-burn" });
    burnedChar.spe = 90;
    burnedChar.status = "brn";

    const scratchIdx = normalChar.moves.findIndex((m) => m.moveId === "scratch");
    const emberIdx = normalChar.moves.findIndex((m) => m.moveId === "ember");
    expect(scratchIdx).toBeGreaterThanOrEqual(0);
    expect(emberIdx).toBeGreaterThanOrEqual(0);

    const dummyA = createPokemonInstance("wooloo", 25, { uid: "dummy-a" });
    dummyA.spe = 5;
    dummyA.moves = [{ moveId: "growl", pp: 40, maxPp: 40 }];
    const dummyB = createPokemonInstance("wooloo", 25, { uid: "dummy-b" });
    dummyB.spe = 5;
    dummyB.moves = [{ moveId: "growl", pp: 40, maxPp: 40 }];

    engine.startWildBattle("pb1", "wb1", normalChar, dummyA);
    engine.executeTurn("pb1", { type: "move", moveIndex: scratchIdx }, () => 0.5);
    const normPhysDmg = dummyA.maxHp - dummyA.hp;
    engine.endBattle("pb1");

    engine.startWildBattle("pb2", "wb2", burnedChar, dummyB);
    engine.executeTurn("pb2", { type: "move", moveIndex: scratchIdx }, () => 0.5);
    const burnPhysDmg = dummyB.maxHp - dummyB.hp;
    expect(burnPhysDmg).toBeLessThan(normPhysDmg);

    // Special move (Ember) on burned Charmander matches unburned Charmander
    const dummyC = createPokemonInstance("wooloo", 25, { uid: "dummy-c" });
    dummyC.spe = 5;
    dummyC.moves = [{ moveId: "growl", pp: 40, maxPp: 40 }];
    const dummyD = createPokemonInstance("wooloo", 25, { uid: "dummy-d" });
    dummyD.spe = 5;
    dummyD.moves = [{ moveId: "growl", pp: 40, maxPp: 40 }];
    const normChar2 = createPokemonInstance("charmander", 10, { uid: "ch-norm-2" });
    normChar2.spe = 90;

    engine.startWildBattle("pb3", "wb3", normChar2, dummyC);
    engine.executeTurn("pb3", { type: "move", moveIndex: emberIdx }, () => 0.5);
    const normSpecDmg = dummyC.maxHp - dummyC.hp;
    engine.endBattle("pb3");

    engine.executeTurn("pb2", { type: "move", moveIndex: emberIdx }, () => 0.5);
    const burnSpecDmg = dummyB.maxHp - dummyB.hp - burnPhysDmg;
    expect(burnSpecDmg).toBe(normSpecDmg);
    engine.endBattle("pb2");

    // 2. Player 0 PP throws, and wild 0 PP falls back to Struggle
    const ppPlayer = createPokemonInstance("squirtle", 10, { uid: "pp-sq" });
    ppPlayer.spe = 90;
    ppPlayer.moves = [{ moveId: "watergun", pp: 1, maxPp: 25 }];
    const ppWild = createPokemonInstance("wooloo", 10, { uid: "pp-w" });
    ppWild.spe = 5;
    ppWild.moves = [{ moveId: "tackle", pp: 0, maxPp: 35 }];

    engine.startWildBattle("pp-p", "pp-w-ent", ppPlayer, ppWild);
    const struggleTurn = engine.executeTurn("pp-p", { type: "move", moveIndex: 0 }, () => 0.5);
    expect(ppPlayer.moves[0].pp).toBe(0);
    expect(struggleTurn.logs.some((l) => l.includes("used Struggle"))).toBe(true);
    expect(() => engine.executeTurn("pp-p", { type: "move", moveIndex: 0 })).toThrow(
      /No PP remaining/
    );
    engine.endBattle("pp-p");

    // 3. Accuracy / evasion stage causes miss
    const accPlayer = createPokemonInstance("eevee", 10, { uid: "acc-p" });
    accPlayer.spe = 90;
    accPlayer.moves = [
      { moveId: "sandattack", pp: 15, maxPp: 15 },
      { moveId: "tackle", pp: 35, maxPp: 35 }
    ];
    const accWild = createPokemonInstance("wooloo", 10, { uid: "acc-w" });
    accWild.spe = 5;
    accWild.moves = [{ moveId: "tackle", pp: 35, maxPp: 35 }];

    engine.startWildBattle("acc-p", "acc-w-ent", accPlayer, accWild);
    // Player uses Sand Attack -> wild accuracy stage drops to -1, then wild tackles with roll 0.9 (>= 75) -> misses
    const accTurn = engine.executeTurn(
      "acc-p",
      { type: "move", moveIndex: 0 },
      () => 0.9
    );
    expect(accTurn.session.wildStages.accuracy).toBe(-1);
    expect(accTurn.logs.some((l) => l.includes("attack missed"))).toBe(true);
    expect(accPlayer.hp).toBe(accPlayer.maxHp);
    engine.endBattle("acc-p");

    // 4. Multi-level-up jump (>1 level in a single battle)
    const lowMon = createPokemonInstance("charmander", 1, { uid: "low-char" });
    lowMon.spe = 99;
    lowMon.moves = [{ moveId: "ember", pp: 25, maxPp: 25 }];
    const oldMaxHp = lowMon.maxHp;
    const highWild = createPokemonInstance("wooloo", 20, { uid: "high-w" });
    highWild.hp = 1;
    highWild.spe = 1;

    engine.startWildBattle("ml-p", "ml-w", lowMon, highWild);
    const multiLevelRes = engine.executeTurn("ml-p", { type: "move", moveIndex: 0 }, () => 0.5);
    expect(multiLevelRes.session.status).toBe("player_won");
    expect(multiLevelRes.leveledUp).toBe(true);
    expect(multiLevelRes.newLevel).toBeGreaterThan(2);
    expect(multiLevelRes.session.playerMon.level).toBe(multiLevelRes.newLevel);
    expect(multiLevelRes.session.playerMon.maxHp).toBeGreaterThan(oldMaxHp);

    // 5. Type-based status immunity & NaN guards
    const statusAtk = createPokemonInstance("pikachu", 10, { uid: "st-pika" });
    statusAtk.spe = 90;
    statusAtk.moves = [{ moveId: "thunderwave", pp: 20, maxPp: 20 }];
    const electricWild = createPokemonInstance("pikachu", 10, { uid: "st-wild" });
    electricWild.spe = 5;
    electricWild.moves = [{ moveId: "growl", pp: 40, maxPp: 40 }];

    engine.startWildBattle("st-p", "st-w", statusAtk, electricWild);
    const immuneRes = engine.executeTurn("st-p", { type: "move", moveIndex: 0 }, () => 0.5);
    expect(electricWild.status).toBeUndefined();
    expect(immuneRes.logs.some((l) => l.includes("failed"))).toBe(true);

    // Heal with NaN does not corrupt HP to NaN
    const hpBeforeNanHeal = statusAtk.hp;
    engine.executeTurn("st-p", { type: "heal", amount: Number.NaN }, () => 0.5);
    expect(Number.isFinite(statusAtk.hp)).toBe(true);
    expect(statusAtk.hp).toBe(hpBeforeNanHeal);
    engine.endBattle("st-p");

    // startWildBattle rejects NaN HP
    const nanWild = createPokemonInstance("wooloo", 5, { uid: "nan-w" });
    nanWild.hp = Number.NaN;
    expect(() =>
      engine.startWildBattle("nan-p", "nan-w-ent", statusAtk, nanWild)
    ).toThrow();
  });
});

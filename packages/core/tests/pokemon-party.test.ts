import { describe, expect, it } from "vitest";
import { EventBus } from "../src/events/event-bus.js";
import {
  ChunkedPropertyStore,
  type KeyValueBackend
} from "../src/storage/chunked-property-store.js";
import {
  PartyStore,
  createPokemonInstance,
  type PokemonInstance
} from "../src/pokemon/party-store.js";
import {
  calculateCatchChance,
  rollCatch
} from "../src/pokemon/catch-calculator.js";
import { SPECIES_BY_ID } from "../src/pokemon/species.generated.js";

function createMemoryBackend(): KeyValueBackend {
  const raw = new Map<string, string>();
  return {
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
}

describe("createPokemonInstance", () => {
  it("computes stats from species baseStats and populates up to 4 latest moves <= level", () => {
    const bulba = createPokemonInstance("bulbasaur", 15, {
      uid: "mon-bulba-15",
      shiny: true
    });

    expect(bulba.uid).toBe("mon-bulba-15");
    expect(bulba.speciesId).toBe("bulbasaur");
    expect(bulba.level).toBe(15);
    expect(bulba.xp).toBe(0);
    expect(bulba.shiny).toBe(true);
    expect(bulba.hp).toBe(bulba.maxHp);
    expect(bulba.maxHp).toBeGreaterThan(20);
    expect(bulba.atk).toBeGreaterThan(10);
    expect(bulba.def).toBeGreaterThan(10);
    expect(bulba.spa).toBeGreaterThan(10);
    expect(bulba.spd).toBeGreaterThan(10);
    expect(bulba.spe).toBeGreaterThan(10);

    // At level 15, Bulbasaur has learned tackle(1), growl(1), vinewhip(3), growth(6),
    // leechseed(9), razorleaf(12), poisonpowder(15), sleeppowder(15).
    // Latest 4 should be leechseed, razorleaf, poisonpowder, sleeppowder.
    expect(bulba.moves).toHaveLength(4);
    expect(bulba.moves.map((m) => m.moveId)).toEqual([
      "leechseed",
      "razorleaf",
      "poisonpowder",
      "sleeppowder"
    ]);
    for (const move of bulba.moves) {
      expect(move.pp).toBe(move.maxPp);
      expect(move.maxPp).toBeGreaterThan(0);
    }
  });

  it("handles low-level species with fewer than 4 moves and throws on unknown species", () => {
    const charmander = createPokemonInstance("charmander", 1);
    expect(charmander.moves.map((m) => m.moveId)).toEqual(["scratch", "growl"]);
    expect(charmander.shiny).toBe(false);

    expect(() => createPokemonInstance("missingno", 5)).toThrow();
    expect(() => createPokemonInstance("bulbasaur", 0)).toThrow();
  });
});

describe("catch-calculator", () => {
  it("increases catch chance with lower HP, status conditions, and higher ball multipliers", () => {
    const fullHp = createPokemonInstance("bulbasaur", 10);
    const catchRate = SPECIES_BY_ID.bulbasaur.catchRate;

    const baseChance = calculateCatchChance(fullHp, catchRate, 1.0);
    expect(baseChance).toBeGreaterThan(0);
    expect(baseChance).toBeLessThan(1);

    const lowHp: PokemonInstance = { ...fullHp, hp: 1 };
    const lowHpChance = calculateCatchChance(lowHp, catchRate, 1.0);
    expect(lowHpChance).toBeGreaterThan(baseChance);

    const burnedLowHp: PokemonInstance = { ...lowHp, status: "brn" };
    const paralyzedLowHp: PokemonInstance = { ...lowHp, status: "par" };
    const poisonedLowHp: PokemonInstance = { ...lowHp, status: "psn" };
    const asleepLowHp: PokemonInstance = { ...lowHp, status: "slp" };
    const frozenLowHp: PokemonInstance = { ...lowHp, status: "frz" };

    const brnChance = calculateCatchChance(burnedLowHp, catchRate, 1.0);
    const parChance = calculateCatchChance(paralyzedLowHp, catchRate, 1.0);
    const psnChance = calculateCatchChance(poisonedLowHp, catchRate, 1.0);
    const slpChance = calculateCatchChance(asleepLowHp, catchRate, 1.0);
    const frzChance = calculateCatchChance(frozenLowHp, catchRate, 1.0);

    expect(brnChance).toBeGreaterThan(lowHpChance);
    expect(parChance).toBeCloseTo(brnChance, 6);
    expect(psnChance).toBeCloseTo(brnChance, 6);
    expect(slpChance).toBeGreaterThan(brnChance);
    expect(frzChance).toBeCloseTo(slpChance, 6);

    const ultraChance = calculateCatchChance(lowHp, catchRate, 2.0);
    expect(ultraChance).toBeGreaterThan(lowHpChance);

    const masterChance = calculateCatchChance(fullHp, 3, 255);
    expect(masterChance).toBe(1);
  });

  it("clamps probabilities to [0, 1] and rolls deterministic catches", () => {
    const target = createPokemonInstance("wooloo", 5);
    const catchRate = SPECIES_BY_ID.wooloo.catchRate;

    expect(calculateCatchChance(target, catchRate, 0)).toBe(0);
    expect(calculateCatchChance(target, 0, 1)).toBe(0);

    const guaranteed = rollCatch(target, catchRate, 255, () => 0.99);
    expect(guaranteed.caught).toBe(true);
    expect(guaranteed.shakes).toBe(3);
    expect(guaranteed.chance).toBe(1);

    const missed = rollCatch(target, catchRate, 1.0, () => 0.99);
    expect(missed.caught).toBe(false);
    expect(missed.shakes).toBeGreaterThanOrEqual(0);
    expect(missed.shakes).toBeLessThanOrEqual(2);

    const caughtLowRoll = rollCatch(target, catchRate, 1.0, () => 0.01);
    expect(caughtLowRoll.caught).toBe(true);
    expect(caughtLowRoll.shakes).toBe(3);

    // Non-finite HP / maxHp / rng guards
    expect(calculateCatchChance({ ...target, hp: Number.NaN }, catchRate, 1.0)).toBe(0);
    expect(calculateCatchChance({ ...target, maxHp: Number.NaN }, catchRate, 1.0)).toBe(0);
    const nanRoll = rollCatch(target, catchRate, 1.0, () => Number.NaN);
    expect(Number.isFinite(nanRoll.shakes)).toBe(true);
  });
});

describe("PartyStore", () => {
  it("stores up to 6 Pokemon in party and routes the 7th to PC box 0 while emitting POKEMON_CAUGHT", () => {
    const store = new ChunkedPropertyStore(createMemoryBackend());
    const bus = new EventBus();
    const partyStore = new PartyStore(store, bus);

    const caughtEvents: Array<{ playerId: string; speciesId: string; shiny: boolean }> = [];
    bus.on("POKEMON_CAUGHT", (payload) => {
      caughtEvents.push(payload);
    });

    for (let i = 0; i < 6; i++) {
      const mon = createPokemonInstance("wooloo", 5, { uid: `wooloo-${i}` });
      const res = partyStore.addCaught("player1", mon);
      expect(res).toEqual({ destination: "party", slotIndex: i });
    }

    expect(partyStore.getParty("player1")).toHaveLength(6);

    const seventh = createPokemonInstance("pikachu", 7, { uid: "pika-7", shiny: true });
    const seventhRes = partyStore.addCaught("player1", seventh);
    expect(seventhRes).toEqual({ destination: "pc", boxIndex: 0, slotIndex: 0 });

    const box0 = partyStore.getPcBox("player1", 0);
    expect(box0).toHaveLength(30);
    expect(box0[0]?.uid).toBe("pika-7");
    expect(box0[1]).toBeNull();

    expect(caughtEvents).toHaveLength(7);
    expect(caughtEvents[6]).toEqual({
      playerId: "player1",
      speciesId: "pikachu",
      shiny: true
    });
  });

  it("fills PC boxes 0..5 across 180 slots and rejects when completely full", () => {
    const store = new ChunkedPropertyStore(createMemoryBackend());
    const bus = new EventBus();
    const partyStore = new PartyStore(store, bus);

    // Fill 6 party slots
    for (let i = 0; i < 6; i++) {
      partyStore.addCaught("p1", createPokemonInstance("eevee", 5, { uid: `party-${i}` }));
    }

    // Fill 31 PC slots -> box 0 gets 30 (slots 0..29), box 1 gets slot 0
    for (let i = 0; i < 31; i++) {
      const res = partyStore.addCaught("p1", createPokemonInstance("wooloo", 5, { uid: `pc-${i}` }));
      if (i < 30) {
        expect(res).toEqual({ destination: "pc", boxIndex: 0, slotIndex: i });
      } else {
        expect(res).toEqual({ destination: "pc", boxIndex: 1, slotIndex: 0 });
      }
    }

    expect(partyStore.getPcBox("p1", 1)[0]?.uid).toBe("pc-30");
    expect(() => partyStore.getPcBox("p1", 6)).toThrow();
    expect(() => partyStore.getPcBox("p1", -1)).toThrow();

    // Fill remaining 149 PC slots (boxes 1..5) and ensure 187th caught throws without emitting
    let count = 0;
    bus.on("POKEMON_CAUGHT", () => {
      count += 1;
    });
    for (let i = 31; i < 180; i++) {
      partyStore.addCaught("p1", createPokemonInstance("wooloo", 5, { uid: `pc-${i}` }));
    }
    expect(count).toBe(149);
    expect(() =>
      partyStore.addCaught("p1", createPokemonInstance("wooloo", 5, { uid: "overflow" }))
    ).toThrow();
    expect(count).toBe(149);
  });

  it("heals HP, status, and move PP for all Pokemon via healAll and rejects >6 in setParty", () => {
    const store = new ChunkedPropertyStore(createMemoryBackend());
    const bus = new EventBus();
    const partyStore = new PartyStore(store, bus);

    const injured = createPokemonInstance("squirtle", 12, { uid: "sq-1" });
    injured.hp = 3;
    injured.status = "par";
    injured.moves[0].pp = 0;

    partyStore.setParty("p1", [injured]);

    // Also add 5 more to fill party, then 1 injured in PC box 0
    for (let i = 0; i < 5; i++) {
      partyStore.addCaught("p1", createPokemonInstance("wooloo", 5, { uid: `w-${i}` }));
    }
    const pcInjured = createPokemonInstance("charmander", 10, { uid: "ch-pc" });
    pcInjured.hp = 1;
    pcInjured.status = "brn";
    pcInjured.moves[0].pp = 1;
    partyStore.addCaught("p1", pcInjured);

    partyStore.healAll("p1");

    const healedParty = partyStore.getParty("p1");
    expect(healedParty[0].hp).toBe(healedParty[0].maxHp);
    expect(healedParty[0].status).toBeUndefined();
    expect(healedParty[0].moves[0].pp).toBe(healedParty[0].moves[0].maxPp);

    const healedPc = partyStore.getPcBox("p1", 0)[0];
    expect(healedPc?.hp).toBe(healedPc?.maxHp);
    expect(healedPc?.status).toBeUndefined();
    expect(healedPc?.moves[0].pp).toBe(healedPc?.moves[0].maxPp);

    const tooMany = Array.from({ length: 7 }, (_, i) =>
      createPokemonInstance("wooloo", 5, { uid: `over-${i}` })
    );
    expect(() => partyStore.setParty("p1", tooMany)).toThrow();
  });
});

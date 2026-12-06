import { describe, expect, it } from "vitest";
import {
  ChunkedPropertyStore,
  EventBus,
  type KeyValueBackend
} from "../src/index.js";
import { getBallCatchMultiplier } from "../src/pokemon/ball-multipliers.js";
import {
  evolvePokemon,
  findItemEvolution,
  findLevelEvolution
} from "../src/pokemon/evolution-service.js";
import {
  PartyStore,
  addFriendship,
  createPokemonInstance
} from "../src/pokemon/party-store.js";
import { PokemonBattleEngine } from "../src/pokemon/battle-engine.js";

function createStore() {
  const map = new Map<string, string>();
  const backend: KeyValueBackend = {
    get: (k) => map.get(k),
    set: (k, v) => {
      if (v === undefined) map.delete(k);
      else map.set(k, v);
    }
  };
  return {
    store: new ChunkedPropertyStore(backend),
    bus: new EventBus()
  };
}

describe("Milestone 2 Ball Multipliers", () => {
  it("computes multipliers for poke, great, ultra, nest, and dusk balls", () => {
    expect(
      getBallCatchMultiplier("livingrealms:poke_ball", {
        targetLevel: 10,
        isNightOrUnderground: false
      })
    ).toBe(1.0);
    expect(
      getBallCatchMultiplier("livingrealms:great_ball", {
        targetLevel: 10,
        isNightOrUnderground: false
      })
    ).toBe(1.5);
    expect(
      getBallCatchMultiplier("livingrealms:ultra_ball", {
        targetLevel: 10,
        isNightOrUnderground: false
      })
    ).toBe(2.0);
    expect(
      getBallCatchMultiplier("livingrealms:nest_ball", {
        targetLevel: 6,
        isNightOrUnderground: false
      })
    ).toBe(3.5);
    expect(
      getBallCatchMultiplier("livingrealms:nest_ball", {
        targetLevel: 40,
        isNightOrUnderground: false
      })
    ).toBe(1.0);
    expect(
      getBallCatchMultiplier("livingrealms:dusk_ball", {
        targetLevel: 20,
        isNightOrUnderground: true
      })
    ).toBe(3.0);
    expect(
      getBallCatchMultiplier("livingrealms:dusk_ball", {
        targetLevel: 20,
        isNightOrUnderground: false
      })
    ).toBe(1.0);
  });
});

describe("Milestone 2 Evolution Service", () => {
  it("supports level-up, stone, link_cable, and friendship + timeOfDay evolutions", () => {
    const bulba = createPokemonInstance("bulbasaur", 16);
    expect(findLevelEvolution(bulba)).toBe("ivysaur");

    const bulba15 = createPokemonInstance("bulbasaur", 15);
    expect(findLevelEvolution(bulba15)).toBeUndefined();

    const pika = createPokemonInstance("pikachu", 12);
    expect(findItemEvolution(pika, "livingrealms:thunder_stone")).toBe("raichu");
    expect(findItemEvolution(pika, "livingrealms:fire_stone")).toBeUndefined();

    const haunter = createPokemonInstance("haunter", 25);
    expect(findItemEvolution(haunter, "livingrealms:link_cable")).toBe("gengar");

    const eevee = createPokemonInstance("eevee", 15);
    expect(findLevelEvolution(eevee, { isNight: false })).toBeUndefined();
    addFriendship(eevee, 120); // 50 + 120 = 170 >= 160
    expect(findLevelEvolution(eevee, { isNight: false })).toBe("espeon");
    expect(findLevelEvolution(eevee, { isNight: true })).toBe("umbreon");
  });

  it("recalculates stats proportionally and learns evolution moves", () => {
    const pika = createPokemonInstance("pikachu", 20);
    pika.hp = Math.floor(pika.maxHp / 2);
    const raichu = evolvePokemon(pika, "raichu");

    expect(raichu.speciesId).toBe("raichu");
    expect(raichu.maxHp).toBeGreaterThan(pika.maxHp);
    expect(raichu.hp).toBeGreaterThan(0);
    expect(raichu.hp).toBeLessThanOrEqual(raichu.maxHp);
  });
});

describe("Milestone 2 Full PC Operations & Mid-Battle Switch", () => {
  it("deposits, withdraws, swaps, releases, and protects last party Pokemon", () => {
    const { store, bus } = createStore();
    const partyStore = new PartyStore(store, bus);

    const starter = createPokemonInstance("charmander", 5);
    const second = createPokemonInstance("wooloo", 4);
    partyStore.setParty("p1", [starter, second]);

    // Deposit second into Box 0
    const dep = partyStore.depositToPc("p1", 1, 0);
    expect(dep.ok).toBe(true);
    expect(dep.slotIndex).toBe(0);
    expect(partyStore.getParty("p1")).toHaveLength(1);
    expect(partyStore.getPcBox("p1", 0)[0]?.speciesId).toBe("wooloo");

    // Cannot deposit last remaining party Pokemon
    const blocked = partyStore.depositToPc("p1", 0, 0);
    expect(blocked.ok).toBe(false);

    // Swap party[0] (charmander) with box[0][0] (wooloo)
    const swapped = partyStore.swapPartyAndPc("p1", 0, 0, 0);
    expect(swapped.ok).toBe(true);
    expect(partyStore.getParty("p1")[0]?.speciesId).toBe("wooloo");
    expect(partyStore.getPcBox("p1", 0)[0]?.speciesId).toBe("charmander");

    // Withdraw back to party
    const withdrawn = partyStore.withdrawFromPc("p1", 0, 0);
    expect(withdrawn.ok).toBe(true);
    expect(partyStore.getParty("p1")).toHaveLength(2);
    expect(partyStore.getPcBox("p1", 0)[0]).toBeNull();

    // Deposit and release from PC
    const dep2 = partyStore.depositToPc("p1", 1, 2);
    expect(dep2.ok).toBe(true);
    const rel = partyStore.releaseFromPc("p1", 2, 0);
    expect(rel.ok).toBe(true);
    expect(rel.released?.speciesId).toBe("charmander");
    expect(partyStore.getPcBox("p1", 2)[0]).toBeNull();
  });

  it("supports mid-battle Pokemon switching and level-up evolution readiness", () => {
    const { bus } = createStore();
    const engine = new PokemonBattleEngine(bus);
    const lead = createPokemonInstance("bulbasaur", 15);
    const backup = createPokemonInstance("charmander", 12);
    const wild = createPokemonInstance("wooloo", 5);

    engine.startWildBattle("p1", "wild_1", lead, wild);
    const sw = engine.switchActiveMon("p1", backup, () => 0.5);
    expect(sw.session.playerMon.speciesId).toBe("charmander");
    expect(sw.logs.some((l) => l.includes("Charmander"))).toBe(true);
    engine.endBattle("p1");

    // Level up Bulbasaur from 15 -> 16 should signal evolutionReadyTarget = "ivysaur"
    const bulba = createPokemonInstance("bulbasaur", 15);
    bulba.xp = Math.pow(16, 3) - Math.pow(15, 3) - 1;
    const dmgIdx = Math.max(
      0,
      bulba.moves.findIndex((m) => m.moveId === "vinewhip" || m.moveId === "razorleaf" || m.moveId === "tackle")
    );
    const weakWild = createPokemonInstance("wooloo", 3);
    weakWild.hp = 1;
    engine.startWildBattle("p1", "wild_2", bulba, weakWild);
    const res = engine.executeTurn("p1", { type: "move", moveIndex: dmgIdx }, () => 0.5);
    expect(res.leveledUp).toBe(true);
    expect(res.newLevel).toBe(16);
    expect(res.evolutionReadyTarget).toBe("ivysaur");
  });
});

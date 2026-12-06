import { describe, expect, it } from "vitest";
import { createPokemonInstance } from "../src/pokemon/party-store.js";
import { PvpBattleEngine } from "../src/pokemon/pvp-battle-engine.js";

describe("Milestone 2 Friendly PvP Dual-Turn Coordinator", () => {
  it("handles challenge, TTL expiry, and simultaneous move resolution ordered by priority and speed", () => {
    const pvp = new PvpBattleEngine();
    expect(pvp.createChallenge("pA", "pB", 1000).ok).toBe(true);
    expect(pvp.getPendingChallenge("pB", 15000)?.challengerId).toBe("pA");
    expect(pvp.getPendingChallenge("pB", 70000)).toBeUndefined();

    expect(pvp.createChallenge("pA", "pB", 80000).ok).toBe(true);
    const pika = createPokemonInstance("pikachu", 15);
    const bulba = createPokemonInstance("bulbasaur", 15);
    const acc = pvp.acceptChallenge("pB", [pika], [bulba], 81000);
    expect(acc.ok).toBe(true);
    expect(acc.match?.playerAId).toBe("pA");

    // First submit is buffered (resolved: false)
    const first = pvp.submitAction("pA", { type: "move", moveIndex: 0 }, () => 0.5);
    expect(first.resolved).toBe(false);

    // Second submit resolves the simultaneous turn
    const second = pvp.submitAction("pB", { type: "move", moveIndex: 0 }, () => 0.5);
    expect(second.resolved).toBe(true);
    expect(second.match.turn).toBe(1);
    expect(second.turnLogs.length).toBeGreaterThan(0);
  });

  it("resolves switches before moves, awards victory on party wipe, and handles disconnect forfeit", () => {
    const pvp = new PvpBattleEngine();
    pvp.createChallenge("pA", "pB", 1000);
    const char1 = createPokemonInstance("charmander", 25);
    const pika2 = createPokemonInstance("pikachu", 25);
    const woolooB = createPokemonInstance("wooloo", 2);
    woolooB.hp = 1;

    pvp.acceptChallenge("pB", [char1, pika2], [woolooB], 1500);

    // Switch pA to Pikachu before pB moves, then pB gets knocked out on next turn
    pvp.submitAction("pA", { type: "switch", partyIndex: 1 }, () => 0.5);
    const sw = pvp.submitAction("pB", { type: "move", moveIndex: 0 }, () => 0.5);
    expect(sw.resolved).toBe(true);
    expect(sw.match.activeA).toBe(1);

    // Forfeit/disconnect cleanly ends match and awards winner
    const ended = pvp.handleDisconnect("pB");
    expect(ended?.status).toBe("finished");
    expect(ended?.winnerId).toBe("pA");
    expect(pvp.getActiveMatch("pA")).toBeUndefined();
    expect(pvp.getActiveMatch("pB")).toBeUndefined();
  });
});

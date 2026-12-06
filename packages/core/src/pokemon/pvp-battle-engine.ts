import {
  applyEndOfTurnStatus,
  createInitialStages,
  executeCombatantMove,
  getDisplayName,
  getEffectiveSpeed
} from "./combat-math.js";
import { MOVES, type MoveDef } from "./moves.generated.js";
import type { PokemonInstance } from "./party-store.js";

export type PvpAction =
  | { type: "move"; moveIndex: number }
  | { type: "switch"; partyIndex: number }
  | { type: "forfeit" };

export interface PvpChallenge {
  challengerId: string;
  targetId: string;
  createdAtMs: number;
}

export interface PvpMatch {
  id: string;
  playerAId: string;
  playerBId: string;
  partyA: PokemonInstance[];
  partyB: PokemonInstance[];
  activeA: number;
  activeB: number;
  stagesA: Record<string, number>;
  stagesB: Record<string, number>;
  pendingA?: PvpAction;
  pendingB?: PvpAction;
  turn: number;
  status: "active" | "finished";
  winnerId?: string;
  log: string[];
}

const CHALLENGE_TTL_MS = 60_000;
let pvpSeq = 0;

function nextMatchId(): string {
  pvpSeq += 1;
  return `pvp_${Date.now().toString(36)}_${pvpSeq.toString(36)}`;
}

function cloneMon(mon: PokemonInstance): PokemonInstance {
  return {
    ...mon,
    moves: mon.moves.map((m) => ({ ...m }))
  };
}

function findNextHealthyIndex(party: PokemonInstance[]): number {
  return party.findIndex((m) => m.hp > 0);
}

export class PvpBattleEngine {
  private readonly challengesByTarget = new Map<string, PvpChallenge>();
  private readonly matchByPlayer = new Map<string, PvpMatch>();

  createChallenge(
    challengerId: string,
    targetId: string,
    nowMs: number
  ): { ok: boolean; error?: string } {
    if (!challengerId || !targetId || challengerId === targetId) {
      return { ok: false, error: "Invalid duel target." };
    }
    if (this.getActiveMatch(challengerId) || this.getActiveMatch(targetId)) {
      return { ok: false, error: "One of the players is already in a PvP match." };
    }
    this.challengesByTarget.set(targetId, {
      challengerId,
      targetId,
      createdAtMs: nowMs
    });
    return { ok: true };
  }

  getPendingChallenge(
    targetId: string,
    nowMs: number
  ): PvpChallenge | undefined {
    const c = this.challengesByTarget.get(targetId);
    if (!c) {
      return undefined;
    }
    if (!Number.isFinite(nowMs) || nowMs - c.createdAtMs > CHALLENGE_TTL_MS || nowMs < c.createdAtMs) {
      this.challengesByTarget.delete(targetId);
      return undefined;
    }
    return c;
  }

  declineChallenge(targetId: string): void {
    this.challengesByTarget.delete(targetId);
  }

  acceptChallenge(
    targetId: string,
    partyAInput: PokemonInstance[],
    partyBInput: PokemonInstance[],
    nowMs: number
  ): { ok: boolean; match?: PvpMatch; error?: string } {
    const ch = this.getPendingChallenge(targetId, nowMs);
    if (!ch) {
      return { ok: false, error: "No valid pending duel challenge." };
    }
    const partyA = partyAInput.map(cloneMon);
    const partyB = partyBInput.map(cloneMon);
    const activeA = findNextHealthyIndex(partyA);
    const activeB = findNextHealthyIndex(partyB);
    if (activeA === -1 || activeB === -1) {
      return { ok: false, error: "Both trainers need at least one healthy Pokemon." };
    }

    this.challengesByTarget.delete(targetId);
    const match: PvpMatch = {
      id: nextMatchId(),
      playerAId: ch.challengerId,
      playerBId: ch.targetId,
      partyA,
      partyB,
      activeA,
      activeB,
      stagesA: createInitialStages(),
      stagesB: createInitialStages(),
      turn: 0,
      status: "active",
      log: ["Friendly PvP duel started!"]
    };
    this.matchByPlayer.set(match.playerAId, match);
    this.matchByPlayer.set(match.playerBId, match);
    return { ok: true, match };
  }

  getActiveMatch(playerId: string): PvpMatch | undefined {
    const match = this.matchByPlayer.get(playerId);
    if (!match || match.status !== "active") {
      return undefined;
    }
    return match;
  }

  handleDisconnect(playerId: string): PvpMatch | undefined {
    this.challengesByTarget.delete(playerId);
    for (const [target, ch] of this.challengesByTarget.entries()) {
      if (ch.challengerId === playerId) {
        this.challengesByTarget.delete(target);
      }
    }
    const match = this.getActiveMatch(playerId);
    if (!match) {
      return undefined;
    }
    match.status = "finished";
    match.winnerId = match.playerAId === playerId ? match.playerBId : match.playerAId;
    match.log.push(`${playerId} disconnected. ${match.winnerId} wins the duel!`);
    this.matchByPlayer.delete(match.playerAId);
    this.matchByPlayer.delete(match.playerBId);
    return match;
  }

  submitAction(
    playerId: string,
    action: PvpAction,
    rng: () => number = Math.random
  ): { resolved: boolean; match: PvpMatch; turnLogs: string[] } {
    const match = this.getActiveMatch(playerId);
    if (!match) {
      throw new Error(`No active PvP match for player "${playerId}"`);
    }

    if (action.type === "forfeit") {
      match.status = "finished";
      match.winnerId =
        match.playerAId === playerId ? match.playerBId : match.playerAId;
      const turnLogs = [`${playerId} forfeited! ${match.winnerId} wins!`];
      match.log.push(...turnLogs);
      this.matchByPlayer.delete(match.playerAId);
      this.matchByPlayer.delete(match.playerBId);
      return { resolved: true, match, turnLogs };
    }

    if (playerId === match.playerAId) {
      match.pendingA = action;
    } else {
      match.pendingB = action;
    }

    if (!match.pendingA || !match.pendingB) {
      return { resolved: false, match, turnLogs: [] };
    }

    const actA = match.pendingA;
    const actB = match.pendingB;
    match.pendingA = undefined;
    match.pendingB = undefined;
    match.turn += 1;

    const turnLogs: string[] = [];

    // 1. Switches always resolve before moves
    if (actA.type === "switch") {
      if (
        Number.isInteger(actA.partyIndex) &&
        actA.partyIndex >= 0 &&
        actA.partyIndex < match.partyA.length &&
        match.partyA[actA.partyIndex]!.hp > 0
      ) {
        match.activeA = actA.partyIndex;
        match.stagesA = createInitialStages();
        turnLogs.push(`${match.playerAId} sent out ${getDisplayName(match.partyA[match.activeA]!)}!`);
      }
    }
    if (actB.type === "switch") {
      if (
        Number.isInteger(actB.partyIndex) &&
        actB.partyIndex >= 0 &&
        actB.partyIndex < match.partyB.length &&
        match.partyB[actB.partyIndex]!.hp > 0
      ) {
        match.activeB = actB.partyIndex;
        match.stagesB = createInitialStages();
        turnLogs.push(`${match.playerBId} sent out ${getDisplayName(match.partyB[match.activeB]!)}!`);
      }
    }

    const resolveMoveInfo = (
      mon: PokemonInstance,
      act: PvpAction
    ): { slot: { moveId: string; pp: number; maxPp: number }; def: MoveDef } | undefined => {
      if (act.type !== "move") return undefined;
      const slot = mon.moves[act.moveIndex];
      if (!slot || slot.pp <= 0) return undefined;
      const def = MOVES[slot.moveId];
      if (!def) return undefined;
      return { slot, def };
    };

    const monA = match.partyA[match.activeA]!;
    const monB = match.partyB[match.activeB]!;
    const moveA = resolveMoveInfo(monA, actA);
    const moveB = resolveMoveInfo(monB, actB);

    let aFirst = true;
    if (moveA && moveB) {
      if (moveA.def.priority !== moveB.def.priority) {
        aFirst = moveA.def.priority > moveB.def.priority;
      } else {
        const speA = getEffectiveSpeed(monA, match.stagesA);
        const speB = getEffectiveSpeed(monB, match.stagesB);
        aFirst = speA !== speB ? speA > speB : rng() < 0.5;
      }
    } else if (moveB && !moveA) {
      aFirst = false;
    }

    const runSideMove = (side: "A" | "B"): void => {
      const attacker = side === "A" ? match.partyA[match.activeA]! : match.partyB[match.activeB]!;
      const defender = side === "A" ? match.partyB[match.activeB]! : match.partyA[match.activeA]!;
      const atkStages = side === "A" ? match.stagesA : match.stagesB;
      const defStages = side === "A" ? match.stagesB : match.stagesA;
      const moveInfo = side === "A" ? moveA : moveB;
      if (!moveInfo || attacker.hp <= 0 || defender.hp <= 0) {
        return;
      }
      executeCombatantMove(
        attacker,
        defender,
        atkStages,
        defStages,
        moveInfo.slot,
        moveInfo.def,
        `${side === "A" ? match.playerAId : match.playerBId}'s `,
        `${side === "A" ? match.playerBId : match.playerAId}'s `,
        rng,
        turnLogs
      );
    };

    if (aFirst) {
      runSideMove("A");
      runSideMove("B");
    } else {
      runSideMove("B");
      runSideMove("A");
    }

    if (monA.hp > 0 && monB.hp > 0) {
      applyEndOfTurnStatus(monA, `${match.playerAId}'s `, turnLogs);
      if (monB.hp > 0) {
        applyEndOfTurnStatus(monB, `${match.playerBId}'s `, turnLogs);
      }
    }

    // Check fainted & auto-switch or finish
    if (monA.hp <= 0) {
      turnLogs.push(`${match.playerAId}'s ${getDisplayName(monA)} fainted!`);
      const nextA = findNextHealthyIndex(match.partyA);
      if (nextA === -1) {
        match.status = "finished";
        match.winnerId = match.playerBId;
        turnLogs.push(`${match.playerBId} wins the duel!`);
      } else {
        match.activeA = nextA;
        match.stagesA = createInitialStages();
        turnLogs.push(`${match.playerAId} sent out ${getDisplayName(match.partyA[nextA]!)}!`);
      }
    }
    if (match.status === "active" && monB.hp <= 0) {
      turnLogs.push(`${match.playerBId}'s ${getDisplayName(monB)} fainted!`);
      const nextB = findNextHealthyIndex(match.partyB);
      if (nextB === -1) {
        match.status = "finished";
        match.winnerId = match.playerAId;
        turnLogs.push(`${match.playerAId} wins the duel!`);
      } else {
        match.activeB = nextB;
        match.stagesB = createInitialStages();
        turnLogs.push(`${match.playerBId} sent out ${getDisplayName(match.partyB[nextB]!)}!`);
      }
    }

    match.log.push(...turnLogs);
    if (match.status === "finished") {
      this.matchByPlayer.delete(match.playerAId);
      this.matchByPlayer.delete(match.playerBId);
    }
    return { resolved: true, match, turnLogs };
  }
}

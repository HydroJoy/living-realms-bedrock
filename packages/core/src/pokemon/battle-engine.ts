import { EventBus } from "../events/event-bus.js";
import { rollCatch } from "./catch-calculator.js";
import {
  applyEndOfTurnStatus,
  chooseFallbackOrMove,
  createInitialStages,
  executeCombatantMove,
  getDisplayName,
  getEffectiveSpeed
} from "./combat-math.js";
import { findLevelEvolution } from "./evolution-service.js";
import { MOVES, type MoveDef } from "./moves.generated.js";
import {
  addFriendship,
  computeStatsForLevel,
  type PokemonInstance
} from "./party-store.js";
import { SPECIES_BY_ID } from "./species.generated.js";

export type BattleAction =
  | { type: "move"; moveIndex: number }
  | { type: "catch"; ballMultiplier: number; ballId?: string }
  | { type: "flee" }
  | { type: "heal"; amount: number };

export interface BattleSession {
  id: string;
  playerId: string;
  wildEntityId: string;
  turn: number;
  playerMon: PokemonInstance;
  wildMon: PokemonInstance;
  playerStages: Record<string, number>;
  wildStages: Record<string, number>;
  status:
    | "active"
    | "player_won"
    | "wild_fled"
    | "caught"
    | "player_fled"
    | "player_lost";
  log: string[];
}

export interface TurnResult {
  session: BattleSession;
  logs: string[];
  leveledUp: boolean;
  newLevel?: number;
  evolutionReadyTarget?: string;
}

let battleIdSeq = 0;

function nextBattleId(): string {
  battleIdSeq += 1;
  return `battle_${Date.now().toString(36)}_${battleIdSeq.toString(36)}`;
}

function xpRequiredForNextLevel(level: number): number {
  return Math.pow(level + 1, 3) - Math.pow(level, 3);
}

export class PokemonBattleEngine {
  private readonly bus: EventBus;
  private readonly activeByPlayer = new Map<string, BattleSession>();
  private readonly lockedWildEntities = new Set<string>();

  constructor(bus: EventBus) {
    this.bus = bus;
  }

  startWildBattle(
    playerId: string,
    wildEntityId: string,
    playerMon: PokemonInstance,
    wildMon: PokemonInstance
  ): BattleSession {
    if (this.isWildLocked(wildEntityId)) {
      throw new Error(
        `Wild entity "${wildEntityId}" is already engaged in an active battle`
      );
    }
    if (this.getActiveBattle(playerId) !== undefined) {
      throw new Error(`Player "${playerId}" already has an active battle`);
    }
    if (!Number.isFinite(playerMon.hp) || playerMon.hp <= 0) {
      throw new Error("Cannot start a battle with a fainted Pokemon");
    }
    if (!Number.isFinite(wildMon.hp) || wildMon.hp <= 0) {
      throw new Error("Cannot start a battle against a fainted wild Pokemon");
    }

    const wildName = getDisplayName(wildMon);
    const session: BattleSession = {
      id: nextBattleId(),
      playerId,
      wildEntityId,
      turn: 0,
      playerMon,
      wildMon,
      playerStages: createInitialStages(),
      wildStages: createInitialStages(),
      status: "active",
      log: [`A wild ${wildName} appeared!`]
    };

    this.activeByPlayer.set(playerId, session);
    this.lockedWildEntities.add(wildEntityId);
    return session;
  }

  getActiveBattle(playerId: string): BattleSession | undefined {
    const session = this.activeByPlayer.get(playerId);
    if (!session || session.status !== "active") {
      return undefined;
    }
    return session;
  }

  isWildLocked(wildEntityId: string): boolean {
    return this.lockedWildEntities.has(wildEntityId);
  }

  endBattle(playerId: string): void {
    const session = this.activeByPlayer.get(playerId);
    if (!session) {
      return;
    }
    this.lockedWildEntities.delete(session.wildEntityId);
    this.activeByPlayer.delete(playerId);
  }

  switchActiveMon(
    playerId: string,
    nextMon: PokemonInstance,
    rng: () => number = Math.random
  ): TurnResult {
    const session = this.getActiveBattle(playerId);
    if (!session) {
      throw new Error(`No active battle found for player "${playerId}"`);
    }
    if (!Number.isFinite(nextMon.hp) || nextMon.hp <= 0) {
      throw new Error("Cannot switch to a fainted Pokemon");
    }

    session.turn += 1;
    session.playerMon = nextMon;
    session.playerStages = createInitialStages();
    const logs: string[] = [`Go, ${getDisplayName(nextMon)}!`];

    const wildChoice = chooseFallbackOrMove(session.wildMon, rng);
    executeCombatantMove(
      session.wildMon,
      session.playerMon,
      session.wildStages,
      session.playerStages,
      wildChoice.slot,
      wildChoice.def,
      "The wild ",
      "",
      rng,
      logs
    );

    if (session.playerMon.hp > 0 && session.wildMon.hp > 0) {
      applyEndOfTurnStatus(session.playerMon, "", logs);
      if (session.wildMon.hp > 0 && session.playerMon.hp > 0) {
        applyEndOfTurnStatus(session.wildMon, "The wild ", logs);
      }
    }

    if (session.playerMon.hp <= 0) {
      session.status = "player_lost";
      logs.push(`${getDisplayName(session.playerMon)} fainted!`);
      this.endBattle(playerId);
    }

    session.log.push(...logs);
    return { session, logs, leveledUp: false };
  }

  executeTurn(
    playerId: string,
    action: BattleAction,
    rng: () => number = Math.random,
    opts?: { isNight?: boolean }
  ): TurnResult {
    const session = this.getActiveBattle(playerId);
    if (!session) {
      throw new Error(`No active battle found for player "${playerId}"`);
    }

    let playerMoveSlot: { moveId: string; pp: number; maxPp: number } | undefined;
    let playerMoveDef: MoveDef | undefined;

    if (action.type === "move") {
      if (
        !Number.isInteger(action.moveIndex) ||
        action.moveIndex < 0 ||
        action.moveIndex >= session.playerMon.moves.length
      ) {
        throw new Error(`Invalid moveIndex: ${action.moveIndex}`);
      }
      playerMoveSlot = session.playerMon.moves[action.moveIndex];
      if (playerMoveSlot.pp <= 0) {
        throw new Error(`No PP remaining for move "${playerMoveSlot.moveId}"`);
      }
      playerMoveDef = MOVES[playerMoveSlot.moveId];
      if (!playerMoveDef) {
        throw new Error(`Unknown move "${playerMoveSlot.moveId}"`);
      }
    }

    session.turn += 1;
    const logs: string[] = [];

    if (action.type === "flee") {
      session.status = "player_fled";
      logs.push("Got away safely!");
      session.log.push(...logs);
      this.endBattle(playerId);
      return { session, logs, leveledUp: false };
    }

    if (action.type === "catch") {
      const wildSpecies = SPECIES_BY_ID[session.wildMon.speciesId];
      const catchRate = wildSpecies?.catchRate ?? 45;
      const wildName = getDisplayName(session.wildMon);
      const ballLabel = action.ballId ?? "Pokeball";
      logs.push(`Player threw ${ballLabel}!`);

      const catchResult = rollCatch(
        session.wildMon,
        catchRate,
        action.ballMultiplier,
        rng
      );

      if (catchResult.caught) {
        session.status = "caught";
        logs.push(`Gotcha! ${wildName} was caught!`);
        session.log.push(...logs);
        this.endBattle(playerId);
        return { session, logs, leveledUp: false };
      }

      logs.push(
        `Oh no! The wild ${wildName} broke free after ${catchResult.shakes} shake(s)!`
      );

      const wildChoice = chooseFallbackOrMove(session.wildMon, rng);
      executeCombatantMove(
        session.wildMon,
        session.playerMon,
        session.wildStages,
        session.playerStages,
        wildChoice.slot,
        wildChoice.def,
        "The wild ",
        "",
        rng,
        logs
      );
    } else if (action.type === "heal") {
      const healAmount = Number.isFinite(action.amount)
        ? Math.max(0, Math.floor(action.amount))
        : 0;
      const beforeHp = session.playerMon.hp;
      session.playerMon.hp = Math.min(
        session.playerMon.maxHp,
        session.playerMon.hp + healAmount
      );
      const recovered = session.playerMon.hp - beforeHp;
      logs.push(`${getDisplayName(session.playerMon)} recovered ${recovered} HP!`);

      const wildChoice = chooseFallbackOrMove(session.wildMon, rng);
      executeCombatantMove(
        session.wildMon,
        session.playerMon,
        session.wildStages,
        session.playerStages,
        wildChoice.slot,
        wildChoice.def,
        "The wild ",
        "",
        rng,
        logs
      );
    } else if (action.type === "move" && playerMoveSlot && playerMoveDef) {
      const wildChoice = chooseFallbackOrMove(session.wildMon, rng);

      const playerPrio = playerMoveDef.priority;
      const wildPrio = wildChoice.def.priority;

      let playerFirst: boolean;
      if (playerPrio !== wildPrio) {
        playerFirst = playerPrio > wildPrio;
      } else {
        const playerSpeed = getEffectiveSpeed(session.playerMon, session.playerStages);
        const wildSpeed = getEffectiveSpeed(session.wildMon, session.wildStages);
        if (playerSpeed !== wildSpeed) {
          playerFirst = playerSpeed > wildSpeed;
        } else {
          playerFirst = rng() < 0.5;
        }
      }

      if (playerFirst) {
        executeCombatantMove(
          session.playerMon,
          session.wildMon,
          session.playerStages,
          session.wildStages,
          playerMoveSlot,
          playerMoveDef,
          "",
          "the wild ",
          rng,
          logs
        );
        if (session.wildMon.hp > 0 && session.playerMon.hp > 0) {
          executeCombatantMove(
            session.wildMon,
            session.playerMon,
            session.wildStages,
            session.playerStages,
            wildChoice.slot,
            wildChoice.def,
            "The wild ",
            "",
            rng,
            logs
          );
        }
      } else {
        executeCombatantMove(
          session.wildMon,
          session.playerMon,
          session.wildStages,
          session.playerStages,
          wildChoice.slot,
          wildChoice.def,
          "The wild ",
          "",
          rng,
          logs
        );
        if (session.playerMon.hp > 0 && session.wildMon.hp > 0) {
          executeCombatantMove(
            session.playerMon,
            session.wildMon,
            session.playerStages,
            session.wildStages,
            playerMoveSlot,
            playerMoveDef,
            "",
            "the wild ",
            rng,
            logs
          );
        }
      }
    }

    if (session.playerMon.hp > 0 && session.wildMon.hp > 0) {
      applyEndOfTurnStatus(session.playerMon, "", logs);
      if (session.wildMon.hp > 0 && session.playerMon.hp > 0) {
        applyEndOfTurnStatus(session.wildMon, "The wild ", logs);
      }
    }

    let leveledUp = false;
    let newLevel: number | undefined;
    let evolutionReadyTarget: string | undefined;

    if (session.wildMon.hp <= 0) {
      session.status = "player_won";
      logs.push(`The wild ${getDisplayName(session.wildMon)} fainted!`);

      const wildSpecies = SPECIES_BY_ID[session.wildMon.speciesId];
      const baseExp = wildSpecies?.baseExp ?? 64;
      const gainedXp = Math.max(1, Math.floor((baseExp * session.wildMon.level) / 5));
      session.playerMon.xp += gainedXp;
      addFriendship(session.playerMon, 5);
      logs.push(`${getDisplayName(session.playerMon)} gained ${gainedXp} EXP. Points!`);

      const playerSpecies = SPECIES_BY_ID[session.playerMon.speciesId];
      while (session.playerMon.xp >= xpRequiredForNextLevel(session.playerMon.level)) {
        session.playerMon.xp -= xpRequiredForNextLevel(session.playerMon.level);
        session.playerMon.level += 1;
        leveledUp = true;
        newLevel = session.playerMon.level;

        if (playerSpecies) {
          const oldMaxHp = session.playerMon.maxHp;
          const updated = computeStatsForLevel(playerSpecies, session.playerMon.level);
          const hpDelta = Math.max(0, updated.maxHp - oldMaxHp);
          session.playerMon.maxHp = updated.maxHp;
          session.playerMon.hp = Math.min(
            session.playerMon.maxHp,
            session.playerMon.hp + hpDelta
          );
          session.playerMon.atk = updated.atk;
          session.playerMon.def = updated.def;
          session.playerMon.spa = updated.spa;
          session.playerMon.spd = updated.spd;
          session.playerMon.spe = updated.spe;
        }

        logs.push(
          `${getDisplayName(session.playerMon)} grew to Lv. ${session.playerMon.level}!`
        );
      }

      evolutionReadyTarget = findLevelEvolution(session.playerMon, opts);
      this.endBattle(playerId);
    } else if (session.playerMon.hp <= 0) {
      session.status = "player_lost";
      logs.push(`${getDisplayName(session.playerMon)} fainted!`);
      this.endBattle(playerId);
    }

    session.log.push(...logs);
    void this.bus;
    return { session, logs, leveledUp, newLevel, evolutionReadyTarget };
  }
}

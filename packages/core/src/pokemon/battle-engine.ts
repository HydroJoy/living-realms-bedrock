import { EventBus } from "../events/event-bus.js";
import { rollCatch } from "./catch-calculator.js";
import { MOVES, type MoveDef } from "./moves.generated.js";
import {
  computeStatsForLevel,
  type PokemonInstance,
  type StatusCondition
} from "./party-store.js";
import { SPECIES_BY_ID } from "./species.generated.js";
import { getTypeMultiplier } from "./type-chart.js";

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
}

const STRUGGLE_MOVE: MoveDef = {
  id: "struggle",
  name: "Struggle",
  type: "Normal",
  category: "Physical",
  power: 50,
  accuracy: 100,
  pp: 1,
  priority: 0
};

let battleIdSeq = 0;

function nextBattleId(): string {
  battleIdSeq += 1;
  return `battle_${Date.now().toString(36)}_${battleIdSeq.toString(36)}`;
}

function createInitialStages(): Record<string, number> {
  return {
    atk: 0,
    def: 0,
    spa: 0,
    spd: 0,
    spe: 0,
    accuracy: 0,
    evasion: 0
  };
}

function clampStage(stage: number): number {
  return Math.max(-6, Math.min(6, stage));
}

function statStageMultiplier(stage: number): number {
  const clamped = clampStage(stage);
  return clamped >= 0 ? (2 + clamped) / 2 : 2 / (2 - clamped);
}

function accuracyStageMultiplier(stage: number): number {
  const clamped = clampStage(stage);
  return clamped >= 0 ? (3 + clamped) / 3 : 3 / (3 - clamped);
}

function getDisplayName(mon: PokemonInstance): string {
  if (mon.nickname && mon.nickname.trim().length > 0) {
    return mon.nickname;
  }
  return SPECIES_BY_ID[mon.speciesId]?.name ?? mon.speciesId;
}

function xpRequiredForNextLevel(currentLevel: number): number {
  return Math.pow(currentLevel + 1, 3) - Math.pow(currentLevel, 3);
}

function getEffectiveSpeed(mon: PokemonInstance, stages: Record<string, number>): number {
  let speed = mon.spe * statStageMultiplier(stages.spe ?? 0);
  if (mon.status === "par") {
    speed *= 0.5;
  }
  return speed;
}

function canInflictStatus(target: PokemonInstance, status: StatusCondition): boolean {
  if (target.status !== undefined) {
    return false;
  }
  const species = SPECIES_BY_ID[target.speciesId];
  if (!species) {
    return true;
  }
  const types = [
    species.primaryType.toLowerCase(),
    species.secondaryType?.toLowerCase() ?? ""
  ];
  if (status === "brn" && types.includes("fire")) {
    return false;
  }
  if (status === "par" && types.includes("electric")) {
    return false;
  }
  if (status === "psn" && (types.includes("poison") || types.includes("steel"))) {
    return false;
  }
  if (status === "frz" && types.includes("ice")) {
    return false;
  }
  return true;
}

function statusLabel(status: StatusCondition): string {
  switch (status) {
    case "brn":
      return "burned";
    case "par":
      return "paralyzed";
    case "slp":
      return "put to sleep";
    case "psn":
      return "poisoned";
    case "frz":
      return "frozen solid";
  }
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

  executeTurn(
    playerId: string,
    action: BattleAction,
    rng: () => number = Math.random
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

      const wildChoice = this.chooseWildMove(session.wildMon, rng);
      this.executeCombatantMove(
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

      const wildChoice = this.chooseWildMove(session.wildMon, rng);
      this.executeCombatantMove(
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
      const wildChoice = this.chooseWildMove(session.wildMon, rng);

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
        this.executeCombatantMove(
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
          this.executeCombatantMove(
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
        this.executeCombatantMove(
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
          this.executeCombatantMove(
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

    // End-of-turn status chip damage if neither fainted yet
    if (session.playerMon.hp > 0 && session.wildMon.hp > 0) {
      this.applyEndOfTurnStatus(session.playerMon, "", logs);
      if (session.wildMon.hp > 0 && session.playerMon.hp > 0) {
        this.applyEndOfTurnStatus(session.wildMon, "The wild ", logs);
      }
    }

    let leveledUp = false;
    let newLevel: number | undefined;

    if (session.wildMon.hp <= 0) {
      session.status = "player_won";
      logs.push(`The wild ${getDisplayName(session.wildMon)} fainted!`);

      const wildSpecies = SPECIES_BY_ID[session.wildMon.speciesId];
      const baseExp = wildSpecies?.baseExp ?? 64;
      const gainedXp = Math.max(1, Math.floor((baseExp * session.wildMon.level) / 5));
      session.playerMon.xp += gainedXp;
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

      this.endBattle(playerId);
    } else if (session.playerMon.hp <= 0) {
      session.status = "player_lost";
      logs.push(`${getDisplayName(session.playerMon)} fainted!`);
      this.endBattle(playerId);
    }

    session.log.push(...logs);
    void this.bus;
    return { session, logs, leveledUp, newLevel };
  }

  private chooseWildMove(
    wildMon: PokemonInstance,
    rng: () => number
  ): { slot: { moveId: string; pp: number; maxPp: number } | undefined; def: MoveDef } {
    const available = wildMon.moves.filter(
      (m) => m.pp > 0 && MOVES[m.moveId] !== undefined
    );
    if (available.length === 0) {
      return { slot: undefined, def: STRUGGLE_MOVE };
    }
    const chosen =
      available.length === 1
        ? available[0]
        : available[Math.floor(rng() * available.length)];
    return { slot: chosen, def: MOVES[chosen.moveId] };
  }

  private executeCombatantMove(
    attacker: PokemonInstance,
    defender: PokemonInstance,
    attackerStages: Record<string, number>,
    defenderStages: Record<string, number>,
    moveSlot: { moveId: string; pp: number; maxPp: number } | undefined,
    move: MoveDef,
    atkPrefix: string,
    defPrefix: string,
    rng: () => number,
    logs: string[]
  ): void {
    const atkName = `${atkPrefix}${getDisplayName(attacker)}`;
    const defName = `${defPrefix}${getDisplayName(defender)}`;

    // Pre-action status checks (slp, frz, par)
    if (attacker.status === "slp") {
      if (rng() < 1 / 3) {
        delete attacker.status;
        logs.push(`${atkName} woke up!`);
      } else {
        logs.push(`${atkName} is fast asleep.`);
        return;
      }
    } else if (attacker.status === "frz") {
      if (move.type.toLowerCase() === "fire" || rng() < 0.2) {
        delete attacker.status;
        logs.push(`${atkName} thawed out!`);
      } else {
        logs.push(`${atkName} is frozen solid!`);
        return;
      }
    } else if (attacker.status === "par") {
      if (rng() < 0.25) {
        logs.push(`${atkName} is paralyzed! It can't move!`);
        return;
      }
    }

    if (moveSlot) {
      moveSlot.pp = Math.max(0, moveSlot.pp - 1);
    }

    logs.push(`${atkName} used ${move.name}!`);

    // Accuracy check
    const netAccStage = clampStage(
      (attackerStages.accuracy ?? 0) - (defenderStages.evasion ?? 0)
    );
    const effectiveAccuracy = move.accuracy * accuracyStageMultiplier(netAccStage);
    if (effectiveAccuracy < 100) {
      if (rng() * 100 >= effectiveAccuracy) {
        logs.push(`${atkName}'s attack missed!`);
        return;
      }
    }

    if (move.category === "Status") {
      if (move.status) {
        const defSpecies = SPECIES_BY_ID[defender.speciesId];
        const statusImmuneByType =
          move.type.toLowerCase() === "electric" &&
          defSpecies !== undefined &&
          getTypeMultiplier(
            move.type,
            defSpecies.primaryType,
            defSpecies.secondaryType
          ) === 0;

        if (statusImmuneByType) {
          logs.push(`It doesn't affect ${defName}...`);
          return;
        }
        if (!canInflictStatus(defender, move.status)) {
          logs.push(`But it failed!`);
        } else {
          const statusRollPass =
            move.statusChance === undefined ||
            move.statusChance >= 100 ||
            rng() * 100 < move.statusChance;
          if (statusRollPass) {
            defender.status = move.status;
            logs.push(`${defName} was ${statusLabel(move.status)}!`);
          }
        }
      }

      if (move.statBoosts) {
        this.applyStatBoosts(
          move.statBoosts,
          attackerStages,
          defenderStages,
          atkName,
          defName,
          logs
        );
      }
      return;
    }

    // Physical or Special damaging move
    const defSpecies = SPECIES_BY_ID[defender.speciesId];
    const typeMult = defSpecies
      ? getTypeMultiplier(move.type, defSpecies.primaryType, defSpecies.secondaryType)
      : 1;

    if (typeMult === 0) {
      logs.push(`It doesn't affect ${defName}...`);
      return;
    }

    const isCrit = rng() < 1 / 24;
    const critMult = isCrit ? 1.5 : 1;

    const isPhysical = move.category === "Physical";
    const atkStageRaw = isPhysical
      ? (attackerStages.atk ?? 0)
      : (attackerStages.spa ?? 0);
    const defStageRaw = isPhysical
      ? (defenderStages.def ?? 0)
      : (defenderStages.spd ?? 0);

    const atkStage = isCrit ? Math.max(0, atkStageRaw) : atkStageRaw;
    const defStage = isCrit ? Math.min(0, defStageRaw) : defStageRaw;

    let effectiveAtk =
      (isPhysical ? attacker.atk : attacker.spa) * statStageMultiplier(atkStage);
    if (isPhysical && attacker.status === "brn") {
      effectiveAtk *= 0.5;
    }

    const effectiveDef =
      (isPhysical ? defender.def : defender.spd) * statStageMultiplier(defStage);

    const atkSpecies = SPECIES_BY_ID[attacker.speciesId];
    const moveTypeLower = move.type.toLowerCase();
    const isStab =
      atkSpecies !== undefined &&
      (atkSpecies.primaryType.toLowerCase() === moveTypeLower ||
        atkSpecies.secondaryType?.toLowerCase() === moveTypeLower);
    const stab = isStab ? 1.5 : 1;

    const power = move.power > 0 ? move.power : 60;
    const levelFactor = Math.floor((2 * attacker.level) / 5) + 2;
    const baseDamage =
      Math.floor((levelFactor * power * (effectiveAtk / Math.max(1, effectiveDef))) / 50) +
      2;
    const randomFactor = 0.85 + rng() * 0.15;
    const damage = Math.max(
      1,
      Math.floor(baseDamage * stab * typeMult * critMult * randomFactor)
    );

    defender.hp = Math.max(0, defender.hp - damage);

    if (isCrit) {
      logs.push("A critical hit!");
    }
    if (typeMult > 1) {
      logs.push("It's super effective!");
    } else if (typeMult < 1) {
      logs.push("It's not very effective...");
    }

    if (defender.hp > 0) {
      if (moveTypeLower === "fire" && defender.status === "frz") {
        delete defender.status;
        logs.push(`${defName} thawed out!`);
      }
      if (move.status && canInflictStatus(defender, move.status)) {
        const statusChance = move.statusChance ?? 100;
        if (statusChance >= 100 || rng() * 100 < statusChance) {
          defender.status = move.status;
          logs.push(`${defName} was ${statusLabel(move.status)}!`);
        }
      }
      if (move.statBoosts) {
        this.applyStatBoosts(
          move.statBoosts,
          attackerStages,
          defenderStages,
          atkName,
          defName,
          logs
        );
      }
    }
  }

  private applyStatBoosts(
    statBoosts: Record<string, number>,
    attackerStages: Record<string, number>,
    defenderStages: Record<string, number>,
    atkName: string,
    defName: string,
    logs: string[]
  ): void {
    const entries = Object.entries(statBoosts);
    const hasPositiveBoost = entries.some(([, delta]) => delta > 0);
    const targetStages = hasPositiveBoost ? attackerStages : defenderStages;
    const targetName = hasPositiveBoost ? atkName : defName;

    for (const [stat, delta] of entries) {
      const prev = targetStages[stat] ?? 0;
      const next = clampStage(prev + delta);
      targetStages[stat] = next;
      if (next > prev) {
        logs.push(`${targetName}'s ${stat.toUpperCase()} rose!`);
      } else if (next < prev) {
        logs.push(`${targetName}'s ${stat.toUpperCase()} fell!`);
      }
    }
  }

  private applyEndOfTurnStatus(
    mon: PokemonInstance,
    prefix: string,
    logs: string[]
  ): void {
    if (mon.hp <= 0 || !mon.status) {
      return;
    }
    const name = `${prefix}${getDisplayName(mon)}`;
    if (mon.status === "brn") {
      const chip = Math.max(1, Math.floor(mon.maxHp / 16));
      mon.hp = Math.max(0, mon.hp - chip);
      logs.push(`${name} was hurt by its burn!`);
    } else if (mon.status === "psn") {
      const chip = Math.max(1, Math.floor(mon.maxHp / 8));
      mon.hp = Math.max(0, mon.hp - chip);
      logs.push(`${name} was hurt by poison!`);
    }
  }
}

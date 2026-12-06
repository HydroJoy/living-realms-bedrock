import type { EventBus } from "../events/event-bus.js";
import type { ChunkedPropertyStore } from "../storage/chunked-property-store.js";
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

export interface TrainerPokemonSpec {
  speciesId: string;
  level: number;
}

export interface TrainerRareItem {
  itemId: string;
  count: number;
  chance: number;
}

export interface TrainerDef {
  id: string;
  displayName: string;
  title: string;
  specialty: string;
  variant: number;
  slimArms: boolean;
  party: TrainerPokemonSpec[];
  biomes: string[];
  emeraldReward: { min: number; max: number };
  rareItems: TrainerRareItem[];
  cooldownMinutes: number;
  introLine: string;
  defeatLine: string;
}

export interface GymLeaderDef {
  id: string;
  displayName: string;
  title: string;
  specialty: string;
  variant: number;
  slimArms: boolean;
  badgeId: string;
  badgeName: string;
  party: TrainerPokemonSpec[];
  emeraldReward: { min: number; max: number };
  rareItems: TrainerRareItem[];
  cooldownMinutes: number;
  introLine: string;
  defeatLine: string;
}

export type TrainerBattleAction =
  | { type: "move"; moveIndex: number }
  | { type: "switch"; partyIndex: number }
  | { type: "heal"; amount: number }
  | { type: "flee" };

export interface TrainerBattleSession {
  id: string;
  playerId: string;
  trainerEntityId: string;
  trainerDefId: string;
  trainerName: string;
  role: "trainer" | "gym_leader";
  badgeId?: string;
  badgeName?: string;
  turn: number;
  playerParty: PokemonInstance[];
  playerActiveIndex: number;
  trainerParty: PokemonInstance[];
  trainerActiveIndex: number;
  playerStages: Record<string, number>;
  trainerStages: Record<string, number>;
  status: "active" | "awaiting_switch" | "player_won" | "player_lost" | "player_fled";
  log: string[];
}

export interface TrainerTurnResult {
  session: TrainerBattleSession;
  logs: string[];
  leveledUp: boolean;
  newLevel?: number;
  evolutionReadyTarget?: string;
}

let trainerBattleSeq = 0;

function nextTrainerBattleId(): string {
  trainerBattleSeq += 1;
  return `tbattle_${Date.now().toString(36)}_${trainerBattleSeq.toString(36)}`;
}

function cloneMon(mon: PokemonInstance): PokemonInstance {
  return {
    ...mon,
    moves: mon.moves.map((m) => ({ ...m }))
  };
}

function xpRequiredForNextLevel(level: number): number {
  return Math.pow(level + 1, 3) - Math.pow(level, 3);
}

function findNextHealthyIndex(party: PokemonInstance[]): number {
  return party.findIndex((m) => Number.isFinite(m.hp) && m.hp > 0);
}

export class TrainerBattleEngine {
  private readonly bus: EventBus;
  private readonly activeByPlayer = new Map<string, TrainerBattleSession>();
  private readonly lockedTrainers = new Set<string>();

  constructor(bus: EventBus) {
    this.bus = bus;
  }

  startTrainerBattle(opts: {
    playerId: string;
    trainerEntityId: string;
    trainerDefId: string;
    trainerName: string;
    role: "trainer" | "gym_leader";
    badgeId?: string;
    badgeName?: string;
    playerParty: PokemonInstance[];
    trainerParty: PokemonInstance[];
  }): TrainerBattleSession {
    if (this.isTrainerLocked(opts.trainerEntityId)) {
      throw new Error(
        `Trainer entity "${opts.trainerEntityId}" is already engaged in an active battle`
      );
    }
    if (this.getActiveBattle(opts.playerId) !== undefined) {
      throw new Error(`Player "${opts.playerId}" already has an active trainer battle`);
    }

    const playerParty = opts.playerParty.map(cloneMon);
    const trainerParty = opts.trainerParty.map(cloneMon);
    const playerActiveIndex = findNextHealthyIndex(playerParty);
    const trainerActiveIndex = findNextHealthyIndex(trainerParty);

    if (playerActiveIndex === -1) {
      throw new Error("Cannot start a trainer battle without a healthy Pokemon");
    }
    if (trainerActiveIndex === -1) {
      throw new Error("Cannot start a trainer battle against a trainer with no healthy Pokemon");
    }

    const playerLead = playerParty[playerActiveIndex]!;
    const trainerLead = trainerParty[trainerActiveIndex]!;

    const session: TrainerBattleSession = {
      id: nextTrainerBattleId(),
      playerId: opts.playerId,
      trainerEntityId: opts.trainerEntityId,
      trainerDefId: opts.trainerDefId,
      trainerName: opts.trainerName,
      role: opts.role,
      badgeId: opts.badgeId,
      badgeName: opts.badgeName,
      turn: 0,
      playerParty,
      playerActiveIndex,
      trainerParty,
      trainerActiveIndex,
      playerStages: createInitialStages(),
      trainerStages: createInitialStages(),
      status: "active",
      log: [
        `${opts.trainerName} challenges you to a Pokemon battle!`,
        `${opts.trainerName} sent out ${getDisplayName(trainerLead)}!`,
        `Go, ${getDisplayName(playerLead)}!`
      ]
    };

    this.activeByPlayer.set(opts.playerId, session);
    this.lockedTrainers.add(opts.trainerEntityId);
    return session;
  }

  getActiveBattle(playerId: string): TrainerBattleSession | undefined {
    const session = this.activeByPlayer.get(playerId);
    if (
      !session ||
      (session.status !== "active" && session.status !== "awaiting_switch")
    ) {
      return undefined;
    }
    return session;
  }

  isTrainerLocked(trainerEntityId: string): boolean {
    return this.lockedTrainers.has(trainerEntityId);
  }

  endBattle(playerId: string): void {
    const session = this.activeByPlayer.get(playerId);
    if (!session) {
      return;
    }
    this.lockedTrainers.delete(session.trainerEntityId);
    this.activeByPlayer.delete(playerId);
  }

  switchFaintedMon(playerId: string, partyIndex: number): TrainerTurnResult {
    const session = this.getActiveBattle(playerId);
    if (!session) {
      throw new Error(`No active trainer battle found for player "${playerId}"`);
    }
    if (session.status !== "awaiting_switch") {
      throw new Error("switchFaintedMon is only valid when status is awaiting_switch");
    }
    if (
      !Number.isInteger(partyIndex) ||
      partyIndex < 0 ||
      partyIndex >= session.playerParty.length
    ) {
      throw new Error(`Invalid partyIndex: ${partyIndex}`);
    }
    const nextMon = session.playerParty[partyIndex]!;
    if (!Number.isFinite(nextMon.hp) || nextMon.hp <= 0) {
      throw new Error("Cannot switch to a fainted Pokemon");
    }

    session.playerActiveIndex = partyIndex;
    session.playerStages = createInitialStages();
    session.status = "active";
    const logs = [`Go, ${getDisplayName(nextMon)}!`];
    session.log.push(...logs);

    return {
      session,
      logs,
      leveledUp: false
    };
  }

  executeTurn(
    playerId: string,
    action: TrainerBattleAction,
    rng: () => number = Math.random,
    opts?: { isNight?: boolean }
  ): TrainerTurnResult {
    const session = this.getActiveBattle(playerId);
    if (!session) {
      throw new Error(`No active trainer battle found for player "${playerId}"`);
    }

    if (action.type === "flee") {
      session.turn += 1;
      session.status = "player_fled";
      const logs = ["You forfeited the trainer battle!"];
      session.log.push(...logs);
      this.endBattle(playerId);
      return { session, logs, leveledUp: false };
    }

    if (session.status !== "active") {
      throw new Error(
        `Cannot execute "${action.type}" while battle status is "${session.status}"`
      );
    }

    let playerMon = session.playerParty[session.playerActiveIndex]!;
    const trainerMon = session.trainerParty[session.trainerActiveIndex]!;

    let playerMoveSlot: { moveId: string; pp: number; maxPp: number } | undefined;
    let playerMoveDef: MoveDef | undefined;

    if (action.type === "move") {
      if (
        !Number.isInteger(action.moveIndex) ||
        action.moveIndex < 0 ||
        action.moveIndex >= playerMon.moves.length
      ) {
        throw new Error(`Invalid moveIndex: ${action.moveIndex}`);
      }
      playerMoveSlot = playerMon.moves[action.moveIndex]!;
      if (playerMoveSlot.pp <= 0) {
        throw new Error(`No PP remaining for move "${playerMoveSlot.moveId}"`);
      }
      playerMoveDef = MOVES[playerMoveSlot.moveId];
      if (!playerMoveDef) {
        throw new Error(`Unknown move "${playerMoveSlot.moveId}"`);
      }
    } else if (action.type === "switch") {
      if (
        !Number.isInteger(action.partyIndex) ||
        action.partyIndex < 0 ||
        action.partyIndex >= session.playerParty.length
      ) {
        throw new Error(`Invalid partyIndex: ${action.partyIndex}`);
      }
      if (action.partyIndex === session.playerActiveIndex) {
        throw new Error("Selected Pokemon is already in battle");
      }
      const nextMon = session.playerParty[action.partyIndex]!;
      if (!Number.isFinite(nextMon.hp) || nextMon.hp <= 0) {
        throw new Error("Cannot switch to a fainted Pokemon");
      }
    }

    session.turn += 1;
    const logs: string[] = [];
    const trainerPrefix = `${session.trainerName}'s `;

    if (action.type === "switch") {
      session.playerActiveIndex = action.partyIndex;
      session.playerStages = createInitialStages();
      playerMon = session.playerParty[session.playerActiveIndex]!;
      logs.push(`Go, ${getDisplayName(playerMon)}!`);

      const trainerChoice = chooseFallbackOrMove(trainerMon, rng);
      executeCombatantMove(
        trainerMon,
        playerMon,
        session.trainerStages,
        session.playerStages,
        trainerChoice.slot,
        trainerChoice.def,
        trainerPrefix,
        "",
        rng,
        logs
      );
    } else if (action.type === "heal") {
      const healAmount = Number.isFinite(action.amount)
        ? Math.max(0, Math.floor(action.amount))
        : 0;
      const beforeHp = playerMon.hp;
      playerMon.hp = Math.min(playerMon.maxHp, playerMon.hp + healAmount);
      const recovered = playerMon.hp - beforeHp;
      logs.push(`${getDisplayName(playerMon)} recovered ${recovered} HP!`);

      const trainerChoice = chooseFallbackOrMove(trainerMon, rng);
      executeCombatantMove(
        trainerMon,
        playerMon,
        session.trainerStages,
        session.playerStages,
        trainerChoice.slot,
        trainerChoice.def,
        trainerPrefix,
        "",
        rng,
        logs
      );
    } else if (action.type === "move" && playerMoveSlot && playerMoveDef) {
      const trainerChoice = chooseFallbackOrMove(trainerMon, rng);
      const playerPrio = playerMoveDef.priority;
      const trainerPrio = trainerChoice.def.priority;

      let playerFirst: boolean;
      if (playerPrio !== trainerPrio) {
        playerFirst = playerPrio > trainerPrio;
      } else {
        const playerSpeed = getEffectiveSpeed(playerMon, session.playerStages);
        const trainerSpeed = getEffectiveSpeed(trainerMon, session.trainerStages);
        if (playerSpeed !== trainerSpeed) {
          playerFirst = playerSpeed > trainerSpeed;
        } else {
          playerFirst = rng() < 0.5;
        }
      }

      if (playerFirst) {
        executeCombatantMove(
          playerMon,
          trainerMon,
          session.playerStages,
          session.trainerStages,
          playerMoveSlot,
          playerMoveDef,
          "",
          trainerPrefix,
          rng,
          logs
        );
        if (trainerMon.hp > 0 && playerMon.hp > 0) {
          executeCombatantMove(
            trainerMon,
            playerMon,
            session.trainerStages,
            session.playerStages,
            trainerChoice.slot,
            trainerChoice.def,
            trainerPrefix,
            "",
            rng,
            logs
          );
        }
      } else {
        executeCombatantMove(
          trainerMon,
          playerMon,
          session.trainerStages,
          session.playerStages,
          trainerChoice.slot,
          trainerChoice.def,
          trainerPrefix,
          "",
          rng,
          logs
        );
        if (playerMon.hp > 0 && trainerMon.hp > 0) {
          executeCombatantMove(
            playerMon,
            trainerMon,
            session.playerStages,
            session.trainerStages,
            playerMoveSlot,
            playerMoveDef,
            "",
            trainerPrefix,
            rng,
            logs
          );
        }
      }
    }

    if (playerMon.hp > 0 && trainerMon.hp > 0) {
      applyEndOfTurnStatus(playerMon, "", logs);
      if (trainerMon.hp > 0 && playerMon.hp > 0) {
        applyEndOfTurnStatus(trainerMon, trainerPrefix, logs);
      }
    }

    let leveledUp = false;
    let newLevel: number | undefined;
    let evolutionReadyTarget: string | undefined;

    if (trainerMon.hp <= 0) {
      logs.push(`${trainerPrefix}${getDisplayName(trainerMon)} fainted!`);

      if (playerMon.hp > 0) {
        const defeatedSpecies = SPECIES_BY_ID[trainerMon.speciesId];
        const baseExp = defeatedSpecies?.baseExp ?? 64;
        const gainedXp = Math.max(
          1,
          Math.floor(((baseExp * trainerMon.level) / 5) * 1.5)
        );
        playerMon.xp += gainedXp;
        addFriendship(playerMon, 8);
        logs.push(`${getDisplayName(playerMon)} gained ${gainedXp} EXP. Points!`);

        const playerSpecies = SPECIES_BY_ID[playerMon.speciesId];
        while (playerMon.xp >= xpRequiredForNextLevel(playerMon.level)) {
          playerMon.xp -= xpRequiredForNextLevel(playerMon.level);
          playerMon.level += 1;
          leveledUp = true;
          newLevel = playerMon.level;

          if (playerSpecies) {
            const oldMaxHp = playerMon.maxHp;
            const updated = computeStatsForLevel(playerSpecies, playerMon.level);
            const hpDelta = Math.max(0, updated.maxHp - oldMaxHp);
            playerMon.maxHp = updated.maxHp;
            playerMon.hp = Math.min(playerMon.maxHp, playerMon.hp + hpDelta);
            playerMon.atk = updated.atk;
            playerMon.def = updated.def;
            playerMon.spa = updated.spa;
            playerMon.spd = updated.spd;
            playerMon.spe = updated.spe;
          }

          logs.push(`${getDisplayName(playerMon)} grew to Lv. ${playerMon.level}!`);
        }

        evolutionReadyTarget = findLevelEvolution(playerMon, opts);
      }

      const nextTrainerIdx = findNextHealthyIndex(session.trainerParty);
      if (nextTrainerIdx !== -1) {
        session.trainerActiveIndex = nextTrainerIdx;
        session.trainerStages = createInitialStages();
        const nextTrainerMon = session.trainerParty[nextTrainerIdx]!;
        logs.push(`${session.trainerName} sent out ${getDisplayName(nextTrainerMon)}!`);
      } else {
        session.status = "player_won";
        logs.push(`You defeated ${session.trainerName}!`);
        this.bus.emit("TRAINER_DEFEATED", {
          playerId: session.playerId,
          trainerId: session.trainerDefId,
          role: session.role,
          badgeId: session.badgeId
        });
        this.endBattle(playerId);
      }
    }

    if (playerMon.hp <= 0 && session.status === "active") {
      logs.push(`${getDisplayName(playerMon)} fainted!`);
      const hasHealthyBench = session.playerParty.some(
        (m) => Number.isFinite(m.hp) && m.hp > 0
      );
      if (hasHealthyBench) {
        session.status = "awaiting_switch";
      } else {
        session.status = "player_lost";
        logs.push("You have no more usable Pokemon!");
        this.endBattle(playerId);
      }
    }

    session.log.push(...logs);
    return {
      session,
      logs,
      leveledUp,
      newLevel,
      evolutionReadyTarget
    };
  }
}

interface PersistedTrainerProgress {
  badges: string[];
  cooldowns: Record<string, number>;
}

function progressKey(playerId: string): string {
  return `lr:trainer:progress:${playerId}`;
}

function clampUnitRng(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(0.999999999, value));
}

export class TrainerProgressService {
  private readonly store: ChunkedPropertyStore;

  constructor(store: ChunkedPropertyStore) {
    this.store = store;
  }

  getBadges(playerId: string): string[] {
    const cleanPlayer = playerId.trim();
    if (!cleanPlayer) {
      return [];
    }
    return [...this.readProgress(cleanPlayer).badges];
  }

  hasBadge(playerId: string, badgeId: string): boolean {
    return this.getBadges(playerId).includes(badgeId.trim());
  }

  awardBadge(playerId: string, badgeId: string): boolean {
    const cleanPlayer = playerId.trim();
    const cleanBadge = badgeId.trim();
    if (!cleanPlayer) {
      throw new Error("playerId must be a non-empty string.");
    }
    if (!cleanBadge) {
      throw new Error("badgeId must be a non-empty string.");
    }
    const record = this.readProgress(cleanPlayer);
    if (record.badges.includes(cleanBadge)) {
      return false;
    }
    record.badges.push(cleanBadge);
    this.store.writeJson<PersistedTrainerProgress>(progressKey(cleanPlayer), record);
    return true;
  }

  getRemainingCooldownMs(
    playerId: string,
    trainerKey: string,
    nowMs: number,
    cooldownMs: number
  ): number {
    const cleanPlayer = playerId.trim();
    const cleanTrainer = trainerKey.trim();
    if (!cleanPlayer || !cleanTrainer || !Number.isFinite(nowMs) || !Number.isFinite(cooldownMs) || cooldownMs <= 0) {
      return 0;
    }
    const record = this.readProgress(cleanPlayer);
    const lastDefeatedAt = record.cooldowns[cleanTrainer];
    if (typeof lastDefeatedAt !== "number" || !Number.isFinite(lastDefeatedAt)) {
      return 0;
    }
    const elapsed = nowMs - lastDefeatedAt;
    if (elapsed < 0 || elapsed >= cooldownMs) {
      return 0;
    }
    return cooldownMs - elapsed;
  }

  canChallengeTrainer(
    playerId: string,
    trainerKey: string,
    nowMs: number,
    cooldownMs: number
  ): boolean {
    return this.getRemainingCooldownMs(playerId, trainerKey, nowMs, cooldownMs) === 0;
  }

  recordChallengeDefeat(playerId: string, trainerKey: string, nowMs: number): void {
    const cleanPlayer = playerId.trim();
    const cleanTrainer = trainerKey.trim();
    if (!cleanPlayer) {
      throw new Error("playerId must be a non-empty string.");
    }
    if (!cleanTrainer) {
      throw new Error("trainerKey must be a non-empty string.");
    }
    if (!Number.isFinite(nowMs)) {
      throw new Error("nowMs must be a finite number.");
    }
    const record = this.readProgress(cleanPlayer);
    record.cooldowns[cleanTrainer] = nowMs;
    this.store.writeJson<PersistedTrainerProgress>(progressKey(cleanPlayer), record);
  }

  rollTrainerRewards(
    def: {
      emeraldReward: { min: number; max: number };
      rareItems?: TrainerRareItem[];
    },
    rng: () => number = Math.random
  ): { emeralds: number; items: Array<{ itemId: string; count: number }> } {
    const min = Math.max(0, Math.floor(def.emeraldReward.min));
    const max = Math.max(min, Math.floor(def.emeraldReward.max));
    const roll = clampUnitRng(rng());
    const emeralds = min + Math.floor(roll * (max - min + 1));

    const items: Array<{ itemId: string; count: number }> = [];
    for (const rare of def.rareItems ?? []) {
      const chance = Number.isFinite(rare.chance) ? Math.max(0, Math.min(1, rare.chance)) : 0;
      const count = Number.isFinite(rare.count) ? Math.max(1, Math.floor(rare.count)) : 1;
      if (chance > 0 && clampUnitRng(rng()) < chance) {
        items.push({ itemId: rare.itemId, count });
      }
    }

    return { emeralds, items };
  }

  private readProgress(playerId: string): PersistedTrainerProgress {
    const stored = this.store.readJson<PersistedTrainerProgress>(progressKey(playerId));
    return {
      badges: Array.isArray(stored?.badges) ? [...stored.badges] : [],
      cooldowns:
        stored?.cooldowns && typeof stored.cooldowns === "object"
          ? { ...stored.cooldowns }
          : {}
    };
  }
}

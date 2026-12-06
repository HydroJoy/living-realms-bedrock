import { EventBus } from "../events/event-bus.js";
import { ChunkedPropertyStore } from "../storage/chunked-property-store.js";
import { MOVES } from "./moves.generated.js";
import { SPECIES_BY_ID, type SpeciesDef } from "./species.generated.js";

export type StatusCondition = "brn" | "par" | "slp" | "psn" | "frz";

export interface PokemonInstance {
  uid: string;
  speciesId: string;
  nickname?: string;
  level: number;
  xp: number;
  hp: number;
  maxHp: number;
  atk: number;
  def: number;
  spa: number;
  spd: number;
  spe: number;
  status?: StatusCondition;
  shiny: boolean;
  friendship?: number;
  moves: Array<{ moveId: string; pp: number; maxPp: number }>;
}

export function addFriendship(mon: PokemonInstance, delta: number): number {
  const cur = typeof mon.friendship === "number" && Number.isFinite(mon.friendship) ? mon.friendship : 50;
  const next = Math.max(0, Math.min(255, Math.round(cur + delta)));
  mon.friendship = next;
  return next;
}

const MAX_PARTY_SIZE = 6;
const PC_BOX_COUNT = 6;
const PC_BOX_SLOTS = 30;
const DEFAULT_IV = 15;

let uidSequence = 0;

function generateUid(): string {
  uidSequence += 1;
  const rand = Math.floor(Math.random() * 0xffffff).toString(36);
  return `mon_${Date.now().toString(36)}_${uidSequence.toString(36)}_${rand}`;
}

export function computeStatsForLevel(
  species: SpeciesDef,
  level: number
): { maxHp: number; atk: number; def: number; spa: number; spd: number; spe: number } {
  const calcStat = (base: number): number =>
    Math.floor(((2 * base + DEFAULT_IV) * level) / 100) + 5;

  const maxHp =
    Math.floor(((2 * species.baseStats.hp + DEFAULT_IV) * level) / 100) + level + 10;

  return {
    maxHp,
    atk: calcStat(species.baseStats.atk),
    def: calcStat(species.baseStats.def),
    spa: calcStat(species.baseStats.spa),
    spd: calcStat(species.baseStats.spd),
    spe: calcStat(species.baseStats.spe)
  };
}

export function createPokemonInstance(
  speciesId: string,
  level: number,
  opts?: { uid?: string; shiny?: boolean }
): PokemonInstance {
  const species = SPECIES_BY_ID[speciesId];
  if (!species) {
    throw new Error(`Unknown Pokemon species: "${speciesId}"`);
  }
  const normalizedLevel = Math.floor(level);
  if (!Number.isFinite(level) || normalizedLevel < 1) {
    throw new Error(`Pokemon level must be >= 1, received ${level}`);
  }

  const stats = computeStatsForLevel(species, normalizedLevel);

  const eligibleMoves: Array<{ moveId: string; level: number }> = [];
  const seenMoves = new Set<string>();
  const sortedLearnset = [...species.learnset].sort((a, b) => a.level - b.level);

  for (const entry of sortedLearnset) {
    if (entry.level <= normalizedLevel && MOVES[entry.moveId] !== undefined) {
      if (!seenMoves.has(entry.moveId)) {
        seenMoves.add(entry.moveId);
        eligibleMoves.push(entry);
      }
    }
  }

  const selectedMoves = eligibleMoves.slice(-4).map((entry) => {
    const moveDef = MOVES[entry.moveId];
    return {
      moveId: moveDef.id,
      pp: moveDef.pp,
      maxPp: moveDef.pp
    };
  });

  return {
    uid: opts?.uid ?? generateUid(),
    speciesId: species.id,
    level: normalizedLevel,
    xp: 0,
    hp: stats.maxHp,
    maxHp: stats.maxHp,
    atk: stats.atk,
    def: stats.def,
    spa: stats.spa,
    spd: stats.spd,
    spe: stats.spe,
    shiny: opts?.shiny ?? false,
    friendship: 50,
    moves: selectedMoves
  };
}

function partyKey(playerId: string): string {
  return `lr:party:${playerId}`;
}

function pcBoxKey(playerId: string, boxIndex: number): string {
  return `lr:pc:${playerId}:box:${boxIndex}`;
}

function healMon(mon: PokemonInstance): void {
  mon.hp = mon.maxHp;
  delete mon.status;
  for (const move of mon.moves) {
    move.pp = move.maxPp;
  }
}

export class PartyStore {
  private readonly store: ChunkedPropertyStore;
  private readonly bus: EventBus;

  constructor(store: ChunkedPropertyStore, bus: EventBus) {
    this.store = store;
    this.bus = bus;
  }

  getParty(playerId: string): PokemonInstance[] {
    const stored = this.store.readJson<PokemonInstance[]>(partyKey(playerId));
    return stored ?? [];
  }

  setParty(playerId: string, party: PokemonInstance[]): void {
    if (party.length > MAX_PARTY_SIZE) {
      throw new Error(
        `Party cannot exceed ${MAX_PARTY_SIZE} Pokemon, received ${party.length}`
      );
    }
    this.store.writeJson(partyKey(playerId), party);
  }

  getPcBox(playerId: string, boxIndex: number): Array<PokemonInstance | null> {
    if (!Number.isInteger(boxIndex) || boxIndex < 0 || boxIndex >= PC_BOX_COUNT) {
      throw new Error(
        `PC boxIndex must be an integer between 0 and ${PC_BOX_COUNT - 1}, received ${boxIndex}`
      );
    }
    const stored = this.store.readJson<Array<PokemonInstance | null>>(
      pcBoxKey(playerId, boxIndex)
    );
    if (!stored) {
      return Array.from({ length: PC_BOX_SLOTS }, () => null);
    }
    if (stored.length < PC_BOX_SLOTS) {
      return [
        ...stored,
        ...Array.from({ length: PC_BOX_SLOTS - stored.length }, () => null)
      ];
    }
    return stored.slice(0, PC_BOX_SLOTS);
  }

  addCaught(
    playerId: string,
    mon: PokemonInstance
  ): { destination: "party" | "pc"; boxIndex?: number; slotIndex: number } {
    const party = this.getParty(playerId);
    if (party.length < MAX_PARTY_SIZE) {
      const slotIndex = party.length;
      party.push(mon);
      this.setParty(playerId, party);
      this.bus.emit("POKEMON_CAUGHT", {
        playerId,
        speciesId: mon.speciesId,
        shiny: mon.shiny
      });
      return { destination: "party", slotIndex };
    }

    for (let boxIndex = 0; boxIndex < PC_BOX_COUNT; boxIndex++) {
      const box = this.getPcBox(playerId, boxIndex);
      const slotIndex = box.findIndex((slot) => slot === null);
      if (slotIndex !== -1) {
        box[slotIndex] = mon;
        this.store.writeJson(pcBoxKey(playerId, boxIndex), box);
        this.bus.emit("POKEMON_CAUGHT", {
          playerId,
          speciesId: mon.speciesId,
          shiny: mon.shiny
        });
        return { destination: "pc", boxIndex, slotIndex };
      }
    }

    throw new Error(`Party and all ${PC_BOX_COUNT} PC boxes are full for player "${playerId}"`);
  }

  healAll(playerId: string): void {
    const party = this.getParty(playerId);
    if (party.length > 0) {
      for (const mon of party) {
        healMon(mon);
      }
      this.setParty(playerId, party);
    }

    for (let boxIndex = 0; boxIndex < PC_BOX_COUNT; boxIndex++) {
      const stored = this.store.readJson<Array<PokemonInstance | null>>(
        pcBoxKey(playerId, boxIndex)
      );
      if (!stored) {
        continue;
      }
      let modified = false;
      for (const slot of stored) {
        if (slot !== null) {
          healMon(slot);
          modified = true;
        }
      }
      if (modified) {
        this.store.writeJson(pcBoxKey(playerId, boxIndex), stored);
      }
    }
  }

  depositToPc(
    playerId: string,
    partyIndex: number,
    boxIndex: number
  ): { ok: boolean; slotIndex?: number; error?: string } {
    const party = this.getParty(playerId);
    if (party.length <= 1) {
      return { ok: false, error: "Cannot deposit your last party Pokemon." };
    }
    if (!Number.isInteger(partyIndex) || partyIndex < 0 || partyIndex >= party.length) {
      return { ok: false, error: "Invalid party slot." };
    }
    const box = this.getPcBox(playerId, boxIndex);
    const slotIndex = box.findIndex((s) => s === null);
    if (slotIndex === -1) {
      return { ok: false, error: `PC Box ${boxIndex + 1} is full.` };
    }
    const [mon] = party.splice(partyIndex, 1);
    box[slotIndex] = mon;
    this.setParty(playerId, party);
    this.store.writeJson(pcBoxKey(playerId, boxIndex), box);
    return { ok: true, slotIndex };
  }

  withdrawFromPc(
    playerId: string,
    boxIndex: number,
    slotIndex: number
  ): { ok: boolean; error?: string } {
    const party = this.getParty(playerId);
    if (party.length >= MAX_PARTY_SIZE) {
      return { ok: false, error: "Your party is already full (6/6)." };
    }
    const box = this.getPcBox(playerId, boxIndex);
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= box.length) {
      return { ok: false, error: "Invalid PC slot." };
    }
    const mon = box[slotIndex];
    if (!mon) {
      return { ok: false, error: "Selected PC slot is empty." };
    }
    box[slotIndex] = null;
    party.push(mon);
    this.store.writeJson(pcBoxKey(playerId, boxIndex), box);
    this.setParty(playerId, party);
    return { ok: true };
  }

  swapPartyAndPc(
    playerId: string,
    partyIndex: number,
    boxIndex: number,
    slotIndex: number
  ): { ok: boolean; error?: string } {
    const party = this.getParty(playerId);
    if (!Number.isInteger(partyIndex) || partyIndex < 0 || partyIndex >= party.length) {
      return { ok: false, error: "Invalid party slot." };
    }
    const box = this.getPcBox(playerId, boxIndex);
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= box.length) {
      return { ok: false, error: "Invalid PC slot." };
    }
    const pcMon = box[slotIndex];
    if (!pcMon) {
      return { ok: false, error: "Selected PC slot is empty." };
    }
    const partyMon = party[partyIndex];
    party[partyIndex] = pcMon;
    box[slotIndex] = partyMon;
    this.setParty(playerId, party);
    this.store.writeJson(pcBoxKey(playerId, boxIndex), box);
    return { ok: true };
  }

  releaseFromPc(
    playerId: string,
    boxIndex: number,
    slotIndex: number
  ): { ok: boolean; released?: PokemonInstance; error?: string } {
    const box = this.getPcBox(playerId, boxIndex);
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= box.length) {
      return { ok: false, error: "Invalid PC slot." };
    }
    const mon = box[slotIndex];
    if (!mon) {
      return { ok: false, error: "Selected PC slot is empty." };
    }
    box[slotIndex] = null;
    this.store.writeJson(pcBoxKey(playerId, boxIndex), box);
    return { ok: true, released: mon };
  }
}

import type { TeamLookup } from "../architect/workbench-service.js";
import type { DimVec3 } from "../ftb/teleport-service.js";
import type { Vec3 } from "../ftb/ultimine.js";
import type { ChunkedPropertyStore } from "../storage/chunked-property-store.js";

export interface WaystoneRecord {
  id: string;
  name: string;
  dimensionId: string;
  x: number;
  y: number;
  z: number;
  ownerId: string;
  teamId?: string;
  isGlobal: boolean;
  unlockedByTeamIds: string[];
  unlockedByPlayerIds: string[];
  createdAtMs: number;
}

export interface WaystoneEventEmitter {
  emit(
    event: "WAYSTONE_UNLOCKED",
    payload: { playerId: string; waystoneId: string; dimensionId: string }
  ): void;
}

interface PersistedWaystoneState {
  nextCounter: number;
  waystones: WaystoneRecord[];
}

const WAYSTONE_STORAGE_KEY = "lr:waystones:state";
const MAX_WAYSTONE_NAME_LEN = 40;
const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

function normalizeDimensionId(dimensionId: string): string {
  const trimmed = dimensionId.trim().toLowerCase();
  const stripped = trimmed.replace(/^minecraft:/, "");
  return stripped || "overworld";
}

function toBlockCoord(n: number): number {
  if (!Number.isFinite(n)) {
    return 0;
  }
  return Math.floor(n) || 0;
}

function generateWaystoneId(counter: number): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return `ws_${cryptoObj.randomUUID()}`;
  }
  return `ws_${counter}_${Date.now().toString(36)}`;
}

function validateWaystoneName(rawName: string): { ok: boolean; name?: string; error?: string } {
  const trimmed = rawName.trim();
  if (!trimmed) {
    return { ok: false, error: "Waystone name cannot be empty" };
  }
  if (trimmed.length > MAX_WAYSTONE_NAME_LEN) {
    return {
      ok: false,
      error: `Waystone name must be at most ${MAX_WAYSTONE_NAME_LEN} characters`
    };
  }
  if (EMOJI_PATTERN.test(trimmed)) {
    return { ok: false, error: "Waystone name cannot contain emojis" };
  }
  return { ok: true, name: trimmed };
}

function cloneWaystone(record: WaystoneRecord): WaystoneRecord {
  return {
    ...record,
    unlockedByTeamIds: [...record.unlockedByTeamIds],
    unlockedByPlayerIds: [...record.unlockedByPlayerIds]
  };
}

export class WaystoneService {
  private readonly store: ChunkedPropertyStore;
  private readonly teams: TeamLookup;
  private readonly bus?: WaystoneEventEmitter;
  private state: PersistedWaystoneState;

  constructor(store: ChunkedPropertyStore, teams: TeamLookup, bus?: WaystoneEventEmitter) {
    this.store = store;
    this.teams = teams;
    this.bus = bus;

    const loaded = store.readJson<PersistedWaystoneState>(WAYSTONE_STORAGE_KEY);
    this.state = loaded
      ? {
          nextCounter:
            typeof loaded.nextCounter === "number" && loaded.nextCounter >= 1
              ? loaded.nextCounter
              : (loaded.waystones?.length ?? 0) + 1,
          waystones: Array.isArray(loaded.waystones)
            ? loaded.waystones.map(cloneWaystone)
            : []
        }
      : {
          nextCounter: 1,
          waystones: []
        };
  }

  registerWaystone(input: {
    id?: string;
    name?: string;
    dimensionId: string;
    x: number;
    y: number;
    z: number;
    ownerId: string;
    isGlobal?: boolean;
    createdAtMs?: number;
  }): { ok: boolean; waystone?: WaystoneRecord; error?: string } {
    const ownerId = input.ownerId.trim();
    if (!ownerId) {
      return { ok: false, error: "ownerId must be a non-empty string" };
    }

    const dimensionId = normalizeDimensionId(input.dimensionId);
    const x = toBlockCoord(input.x);
    const y = toBlockCoord(input.y);
    const z = toBlockCoord(input.z);

    if (this.findIndexAt(dimensionId, x, y, z) >= 0) {
      return { ok: false, error: "A waystone is already registered at this location" };
    }

    const seq = this.state.nextCounter;
    let resolvedName: string;
    if (input.name !== undefined) {
      const check = validateWaystoneName(input.name);
      if (!check.ok || !check.name) {
        return { ok: false, error: check.error };
      }
      resolvedName = check.name;
    } else {
      resolvedName = `Waystone #${seq}`;
    }

    const team = this.teams.getPlayerTeam(ownerId);
    const unlockedByPlayerIds = [ownerId];
    const unlockedByTeamIds = team?.id ? [team.id] : [];

    const record: WaystoneRecord = {
      id: input.id?.trim() || generateWaystoneId(seq),
      name: resolvedName,
      dimensionId,
      x,
      y,
      z,
      ownerId,
      teamId: team?.id,
      isGlobal: Boolean(input.isGlobal),
      unlockedByTeamIds,
      unlockedByPlayerIds,
      createdAtMs:
        typeof input.createdAtMs === "number" && Number.isFinite(input.createdAtMs)
          ? input.createdAtMs
          : Date.now()
    };

    this.state.nextCounter = seq + 1;
    this.state.waystones.push(record);
    this.persist();

    this.bus?.emit("WAYSTONE_UNLOCKED", {
      playerId: ownerId,
      waystoneId: record.id,
      dimensionId: record.dimensionId
    });

    return { ok: true, waystone: cloneWaystone(record) };
  }

  unlockWaystone(
    waystoneId: string,
    playerId: string
  ): { ok: boolean; waystone?: WaystoneRecord; newlyUnlocked?: boolean; error?: string } {
    const cleanPlayer = playerId.trim();
    if (!cleanPlayer) {
      return { ok: false, error: "playerId must be a non-empty string" };
    }

    const record = this.state.waystones.find((w) => w.id === waystoneId);
    if (!record) {
      return { ok: false, error: "Waystone not found" };
    }

    const team = this.teams.getPlayerTeam(cleanPlayer);
    let newlyUnlocked = false;

    if (!record.unlockedByPlayerIds.includes(cleanPlayer)) {
      record.unlockedByPlayerIds.push(cleanPlayer);
      newlyUnlocked = true;
    }
    if (team?.id && !record.unlockedByTeamIds.includes(team.id)) {
      record.unlockedByTeamIds.push(team.id);
      newlyUnlocked = true;
    }

    if (newlyUnlocked) {
      this.persist();
      this.bus?.emit("WAYSTONE_UNLOCKED", {
        playerId: cleanPlayer,
        waystoneId: record.id,
        dimensionId: record.dimensionId
      });
    }

    return { ok: true, waystone: cloneWaystone(record), newlyUnlocked };
  }

  renameWaystone(
    waystoneId: string,
    playerId: string,
    newName: string
  ): { ok: boolean; waystone?: WaystoneRecord; error?: string } {
    const cleanPlayer = playerId.trim();
    if (!cleanPlayer) {
      return { ok: false, error: "playerId must be a non-empty string" };
    }

    const nameCheck = validateWaystoneName(newName);
    if (!nameCheck.ok || !nameCheck.name) {
      return { ok: false, error: nameCheck.error };
    }

    const record = this.state.waystones.find((w) => w.id === waystoneId);
    if (!record) {
      return { ok: false, error: "Waystone not found" };
    }

    const team = this.teams.getPlayerTeam(cleanPlayer);
    const hasAccess =
      record.isGlobal ||
      record.ownerId === cleanPlayer ||
      record.unlockedByPlayerIds.includes(cleanPlayer) ||
      Boolean(
        team?.id &&
          (record.teamId === team.id || record.unlockedByTeamIds.includes(team.id))
      );

    if (!hasAccess) {
      return { ok: false, error: "You do not have permission to rename this waystone" };
    }

    record.name = nameCheck.name;
    this.persist();
    return { ok: true, waystone: cloneWaystone(record) };
  }

  removeWaystoneAt(dimensionId: string, x: number, y: number, z: number): boolean {
    const idx = this.findIndexAt(dimensionId, x, y, z);
    if (idx < 0) {
      return false;
    }
    this.state.waystones.splice(idx, 1);
    this.persist();
    return true;
  }

  getWaystoneAt(dimensionId: string, x: number, y: number, z: number): WaystoneRecord | undefined {
    const idx = this.findIndexAt(dimensionId, x, y, z);
    return idx >= 0 ? cloneWaystone(this.state.waystones[idx]!) : undefined;
  }

  getWaystoneById(waystoneId: string): WaystoneRecord | undefined {
    const record = this.state.waystones.find((w) => w.id === waystoneId);
    return record ? cloneWaystone(record) : undefined;
  }

  listAccessibleWaystones(playerId: string): WaystoneRecord[] {
    const cleanPlayer = playerId.trim();
    if (!cleanPlayer) {
      return this.state.waystones.filter((w) => w.isGlobal).map(cloneWaystone);
    }
    const team = this.teams.getPlayerTeam(cleanPlayer);
    return this.state.waystones
      .filter(
        (w) =>
          w.isGlobal ||
          w.unlockedByPlayerIds.includes(cleanPlayer) ||
          Boolean(team?.id && w.unlockedByTeamIds.includes(team.id))
      )
      .map(cloneWaystone);
  }

  computeTeleportDestination(
    waystone: Pick<WaystoneRecord, "dimensionId" | "x" | "y" | "z">,
    isStandable?: (pos: Vec3) => boolean
  ): DimVec3 {
    const dimensionId = normalizeDimensionId(waystone.dimensionId);
    const bx = toBlockCoord(waystone.x);
    const by = toBlockCoord(waystone.y);
    const bz = toBlockCoord(waystone.z);

    const primaryBlock: Vec3 = { x: bx, y: by + 1, z: bz };
    if (!isStandable || isStandable(primaryBlock)) {
      return {
        dimensionId,
        x: primaryBlock.x + 0.5,
        y: primaryBlock.y,
        z: primaryBlock.z + 0.5
      };
    }

    const offsets: Array<{ dx: number; dy: number; dz: number }> = [
      { dx: 1, dy: 0, dz: 0 },
      { dx: -1, dy: 0, dz: 0 },
      { dx: 0, dy: 0, dz: 1 },
      { dx: 0, dy: 0, dz: -1 },
      { dx: 1, dy: 1, dz: 0 },
      { dx: -1, dy: 1, dz: 0 },
      { dx: 0, dy: 1, dz: 1 },
      { dx: 0, dy: 1, dz: -1 },
      { dx: 1, dy: -1, dz: 0 },
      { dx: -1, dy: -1, dz: 0 },
      { dx: 0, dy: -1, dz: 1 },
      { dx: 0, dy: -1, dz: -1 },
      { dx: 0, dy: 2, dz: 0 }
    ];

    for (const off of offsets) {
      const candidate: Vec3 = { x: bx + off.dx, y: by + off.dy, z: bz + off.dz };
      if (isStandable(candidate)) {
        return {
          dimensionId,
          x: candidate.x + 0.5,
          y: candidate.y,
          z: candidate.z + 0.5
        };
      }
    }

    return {
      dimensionId,
      x: primaryBlock.x + 0.5,
      y: primaryBlock.y,
      z: primaryBlock.z + 0.5
    };
  }

  private findIndexAt(dimensionId: string, x: number, y: number, z: number): number {
    const dim = normalizeDimensionId(dimensionId);
    const bx = toBlockCoord(x);
    const by = toBlockCoord(y);
    const bz = toBlockCoord(z);
    return this.state.waystones.findIndex(
      (w) => w.dimensionId === dim && w.x === bx && w.y === by && w.z === bz
    );
  }

  private persist(): void {
    this.store.writeJson(WAYSTONE_STORAGE_KEY, this.state);
  }
}

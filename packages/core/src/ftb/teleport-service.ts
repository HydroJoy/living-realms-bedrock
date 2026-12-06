import type { ChunkedPropertyStore } from "../storage/chunked-property-store.js";

export interface DimVec3 {
  dimensionId: string;
  x: number;
  y: number;
  z: number;
}

interface PendingTpa {
  fromId: string;
  requestedAtMs: number;
}

interface PersistedTeleportState {
  homesByPlayer: Record<string, Record<string, DimVec3>>;
  backByPlayer: Record<string, DimVec3>;
  deathByPlayer?: Record<string, DimVec3>;
  tpaByTarget: Record<string, PendingTpa>;
}

const TELEPORT_STORAGE_KEY = "lr:ftb:teleport";

function cloneVec(loc: DimVec3): DimVec3 {
  return {
    dimensionId: loc.dimensionId,
    x: loc.x,
    y: loc.y,
    z: loc.z
  };
}

export class TeleportService {
  private readonly store: ChunkedPropertyStore;
  private readonly maxHomes: number;
  private readonly tpaTtlMs: number;
  private state: PersistedTeleportState;

  constructor(store: ChunkedPropertyStore, maxHomes = 3, tpaTtlMs = 60000) {
    this.store = store;
    this.maxHomes = maxHomes;
    this.tpaTtlMs = tpaTtlMs;

    const loaded = store.readJson<PersistedTeleportState>(TELEPORT_STORAGE_KEY);
    this.state = loaded
      ? {
          homesByPlayer: loaded.homesByPlayer ? { ...loaded.homesByPlayer } : {},
          backByPlayer: loaded.backByPlayer ? { ...loaded.backByPlayer } : {},
          deathByPlayer: loaded.deathByPlayer ? { ...loaded.deathByPlayer } : {},
          tpaByTarget: loaded.tpaByTarget ? { ...loaded.tpaByTarget } : {}
        }
      : {
          homesByPlayer: {},
          backByPlayer: {},
          deathByPlayer: {},
          tpaByTarget: {}
        };
  }

  setHome(playerId: string, name: string, loc: DimVec3): { ok: boolean; error?: string } {
    const trimmedPlayer = playerId.trim();
    if (!trimmedPlayer) {
      return { ok: false, error: "playerId cannot be empty" };
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      return { ok: false, error: "Home name cannot be empty" };
    }
    if (
      trimmedName === "__proto__" ||
      trimmedName === "constructor" ||
      trimmedName === "prototype"
    ) {
      return { ok: false, error: "Invalid home name" };
    }
    if (
      !loc ||
      !loc.dimensionId.trim() ||
      !Number.isFinite(loc.x) ||
      !Number.isFinite(loc.y) ||
      !Number.isFinite(loc.z)
    ) {
      return { ok: false, error: "Invalid home location" };
    }

    let playerHomes = this.state.homesByPlayer[trimmedPlayer];
    if (!playerHomes) {
      playerHomes = {};
      this.state.homesByPlayer[trimmedPlayer] = playerHomes;
    }

    const isUpdate = Object.prototype.hasOwnProperty.call(playerHomes, trimmedName);
    if (!isUpdate && Object.keys(playerHomes).length >= this.maxHomes) {
      return { ok: false, error: `Home limit reached (max ${this.maxHomes})` };
    }

    playerHomes[trimmedName] = cloneVec(loc);
    this.persist();
    return { ok: true };
  }

  listHomes(playerId: string): Array<{ name: string; loc: DimVec3 }> {
    const playerHomes = this.state.homesByPlayer[playerId.trim()];
    if (!playerHomes) {
      return [];
    }
    return Object.entries(playerHomes).map(([name, loc]) => ({
      name,
      loc: cloneVec(loc)
    }));
  }

  getHome(playerId: string, name: string): DimVec3 | undefined {
    const trimmedName = name.trim();
    const playerHomes = this.state.homesByPlayer[playerId.trim()];
    if (!playerHomes || !Object.prototype.hasOwnProperty.call(playerHomes, trimmedName)) {
      return undefined;
    }
    const loc = playerHomes[trimmedName];
    return loc ? cloneVec(loc) : undefined;
  }

  deleteHome(playerId: string, name: string): boolean {
    const trimmedName = name.trim();
    const playerHomes = this.state.homesByPlayer[playerId.trim()];
    if (!playerHomes || !Object.prototype.hasOwnProperty.call(playerHomes, trimmedName)) {
      return false;
    }
    delete playerHomes[trimmedName];
    this.persist();
    return true;
  }

  requestTpa(fromId: string, toId: string, nowMs: number): void {
    const trimmedFrom = fromId.trim();
    const trimmedTo = toId.trim();
    if (!trimmedFrom || !trimmedTo || !Number.isFinite(nowMs)) {
      return;
    }
    this.state.tpaByTarget[trimmedTo] = {
      fromId: trimmedFrom,
      requestedAtMs: nowMs
    };
    this.persist();
  }

  acceptTpa(toId: string, nowMs: number): { fromId: string } | undefined {
    const trimmedTo = toId.trim();
    const pending = this.state.tpaByTarget[trimmedTo];
    if (!pending) {
      return undefined;
    }

    delete this.state.tpaByTarget[trimmedTo];
    this.persist();

    const elapsed = nowMs - pending.requestedAtMs;
    if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > this.tpaTtlMs) {
      return undefined;
    }

    return { fromId: pending.fromId };
  }

  recordBack(playerId: string, loc: DimVec3): void {
    this.state.backByPlayer[playerId] = cloneVec(loc);
    this.persist();
  }

  getBack(playerId: string): DimVec3 | undefined {
    const loc = this.state.backByPlayer[playerId];
    return loc ? cloneVec(loc) : undefined;
  }

  recordDeath(playerId: string, loc: DimVec3): void {
    if (!this.state.deathByPlayer) {
      this.state.deathByPlayer = {};
    }
    this.state.deathByPlayer[playerId] = cloneVec(loc);
    this.persist();
  }

  getDeath(playerId: string): DimVec3 | undefined {
    const loc = this.state.deathByPlayer?.[playerId];
    return loc ? cloneVec(loc) : undefined;
  }

  clearDeath(playerId: string): void {
    if (this.state.deathByPlayer && playerId in this.state.deathByPlayer) {
      delete this.state.deathByPlayer[playerId];
      this.persist();
    }
  }

  private persist(): void {
    this.store.writeJson(TELEPORT_STORAGE_KEY, this.state);
  }
}

import type { EventBus } from "../events/event-bus.js";
import type { ChunkedPropertyStore } from "../storage/chunked-property-store.js";
import type { TeamStore } from "./team-store.js";

export const MAX_FORCE_LOAD_PER_TEAM = 1;
export const MAX_FORCE_LOAD_WORLD = 8;

interface ClaimRecord {
  teamId: string;
  dim: string;
  cx: number;
  cz: number;
  forceLoaded: boolean;
  tickingAreaName?: string;
}

interface PersistedClaimsState {
  claims: Record<string, ClaimRecord>;
}

const CLAIMS_STORAGE_KEY = "lr:ftb:claims";

export function toChunkCoords(x: number, z: number): { cx: number; cz: number } {
  const cx = Math.floor(x / 16) || 0;
  const cz = Math.floor(z / 16) || 0;
  return { cx, cz };
}

function makeChunkKey(dim: string, cx: number, cz: number): string {
  return `${dim}:${cx}:${cz}`;
}

function makeTickingAreaName(teamId: string, dim: string, cx: number, cz: number): string {
  const safeDim = dim.replace(/[^a-zA-Z0-9_]/g, "_");
  const safeTeam = teamId.replace(/[^a-zA-Z0-9_]/g, "_");
  return `lr_fl_${safeTeam}_${safeDim}_${cx}_${cz}`;
}

export class ChunkClaimService {
  private readonly store: ChunkedPropertyStore;
  private readonly bus: EventBus;
  private readonly teams: TeamStore;
  private claims: Record<string, ClaimRecord>;

  constructor(store: ChunkedPropertyStore, bus: EventBus, teams: TeamStore) {
    this.store = store;
    this.bus = bus;
    this.teams = teams;
    const loaded = store.readJson<PersistedClaimsState>(CLAIMS_STORAGE_KEY);
    this.claims = loaded?.claims ? { ...loaded.claims } : {};
  }

  claimChunk(
    teamId: string,
    dim: string,
    cx: number,
    cz: number,
    actorPlayerId?: string
  ): { ok: boolean; error?: string } {
    if (!Number.isInteger(cx) || !Number.isInteger(cz)) {
      return { ok: false, error: "Chunk coordinates must be integers" };
    }
    if (!dim.trim()) {
      return { ok: false, error: "Dimension must be non-empty" };
    }

    const team = this.teams.getTeam(teamId);
    if (!team) {
      return { ok: false, error: `Unknown team "${teamId}"` };
    }
    if (actorPlayerId !== undefined && !team.memberIds.includes(actorPlayerId)) {
      return { ok: false, error: `Player "${actorPlayerId}" is not a member of team "${teamId}"` };
    }

    const chunkKey = makeChunkKey(dim, cx, cz);
    const existing = this.claims[chunkKey];
    if (existing) {
      if (existing.teamId === teamId) {
        return { ok: false, error: "Chunk is already claimed by this team" };
      }
      return { ok: false, error: "Chunk is already claimed by another team" };
    }

    this.claims[chunkKey] = {
      teamId,
      dim,
      cx,
      cz,
      forceLoaded: false
    };
    this.persist();

    this.bus.emit("CHUNK_CLAIMED", {
      playerId: actorPlayerId ?? team.leaderId,
      teamId,
      chunkKey
    });

    return { ok: true };
  }

  unclaimChunk(
    teamId: string,
    dim: string,
    cx: number,
    cz: number
  ): { ok: boolean; error?: string } {
    const chunkKey = makeChunkKey(dim, cx, cz);
    const existing = this.claims[chunkKey];
    if (!existing) {
      return { ok: false, error: "Chunk is not claimed" };
    }
    if (existing.teamId !== teamId) {
      return { ok: false, error: "Chunk is owned by another team" };
    }

    delete this.claims[chunkKey];
    this.persist();
    return { ok: true };
  }

  getOwnerTeamId(dim: string, cx: number, cz: number): string | undefined {
    return this.claims[makeChunkKey(dim, cx, cz)]?.teamId;
  }

  canPlayerModify(playerId: string, dim: string, x: number, z: number): boolean {
    const { cx, cz } = toChunkCoords(x, z);
    const ownerTeamId = this.getOwnerTeamId(dim, cx, cz);
    if (!ownerTeamId) {
      return true;
    }
    const playerTeam = this.teams.getPlayerTeam(playerId);
    return playerTeam?.id === ownerTeamId;
  }

  toggleForceLoad(
    teamId: string,
    dim: string,
    cx: number,
    cz: number
  ): { ok: boolean; forceLoaded?: boolean; tickingAreaName?: string; error?: string } {
    const team = this.teams.getTeam(teamId);
    if (!team) {
      return { ok: false, error: `Unknown team "${teamId}"` };
    }

    const chunkKey = makeChunkKey(dim, cx, cz);
    const claim = this.claims[chunkKey];
    if (!claim || claim.teamId !== teamId) {
      return { ok: false, error: "Team must own this chunk to force-load it" };
    }

    if (claim.forceLoaded) {
      claim.forceLoaded = false;
      delete claim.tickingAreaName;
      this.persist();
      return { ok: true, forceLoaded: false };
    }

    let teamLoadedCount = 0;
    let worldLoadedCount = 0;
    for (const record of Object.values(this.claims)) {
      if (record.forceLoaded) {
        worldLoadedCount += 1;
        if (record.teamId === teamId) {
          teamLoadedCount += 1;
        }
      }
    }

    if (teamLoadedCount >= MAX_FORCE_LOAD_PER_TEAM) {
      return {
        ok: false,
        error: `Team force-load limit reached (max ${MAX_FORCE_LOAD_PER_TEAM})`
      };
    }

    if (worldLoadedCount >= MAX_FORCE_LOAD_WORLD) {
      return {
        ok: false,
        error: `World force-load limit reached (max ${MAX_FORCE_LOAD_WORLD})`
      };
    }

    const tickingAreaName = makeTickingAreaName(teamId, dim, cx, cz);
    claim.forceLoaded = true;
    claim.tickingAreaName = tickingAreaName;
    this.persist();

    return { ok: true, forceLoaded: true, tickingAreaName };
  }

  renderGlyphMap7x7(
    viewerId: string,
    dim: string,
    centerCx: number,
    centerCz: number
  ): string {
    const viewerTeamId = this.teams.getPlayerTeam(viewerId)?.id;
    const rows: string[] = [];

    for (let dz = -3; dz <= 3; dz++) {
      const cells: string[] = [];
      for (let dx = -3; dx <= 3; dx++) {
        const cx = centerCx + dx;
        const cz = centerCz + dz;
        if (dx === 0 && dz === 0) {
          cells.push("§e[@]");
          continue;
        }
        const claim = this.claims[makeChunkKey(dim, cx, cz)];
        if (!claim) {
          cells.push("§7[.]");
        } else if (claim.forceLoaded) {
          cells.push("§b[L]");
        } else if (viewerTeamId && claim.teamId === viewerTeamId) {
          cells.push("§a[T]");
        } else {
          cells.push("§c[R]");
        }
      }
      rows.push(cells.join(" "));
    }

    return rows.join("\n");
  }

  private persist(): void {
    const payload: PersistedClaimsState = { claims: this.claims };
    this.store.writeJson(CLAIMS_STORAGE_KEY, payload);
  }
}

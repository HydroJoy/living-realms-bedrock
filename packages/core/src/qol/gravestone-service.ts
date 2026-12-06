import type { TeamLookup } from "../architect/workbench-service.js";
import type { SerializedItem } from "../backpack/backpack-store.js";
import type { Vec3 } from "../ftb/ultimine.js";
import type { ChunkedPropertyStore } from "../storage/chunked-property-store.js";

export interface GravestoneRecord {
  id: string;
  ownerId: string;
  ownerName: string;
  dimensionId: string;
  x: number;
  y: number;
  z: number;
  createdAtMs: number;
  xpPoints: number;
  items: SerializedItem[];
}

export interface GraveEventEmitter {
  emit(event: "GRAVE_CLAIMED", payload: { playerId: string; graveId: string }): void;
}

interface GravestoneIndex {
  byLocation: Record<string, string>;
}

const GRAVE_INDEX_KEY = "lr:grave:index";
const GRAVE_DATA_PREFIX = "lr:grave:data:";

export const DEFAULT_GRAVE_EXCLUDED_ITEMS: ReadonlySet<string> = new Set([
  "livingrealms:party_roster",
  "livingrealms:coop_guidebook"
]);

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

function makeLocKey(dimensionId: string, x: number, y: number, z: number): string {
  return `${normalizeDimensionId(dimensionId)}:${toBlockCoord(x)}:${toBlockCoord(y)}:${toBlockCoord(z)}`;
}

function generateGraveId(): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return `grave_${cryptoObj.randomUUID()}`;
  }
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0");
  return `grave_${Date.now().toString(36)}_${rand}`;
}

function cloneSerializedItem(item: SerializedItem): SerializedItem {
  const cloned: SerializedItem = {
    typeId: item.typeId,
    amount: item.amount
  };
  if (item.maxStackSize !== undefined) {
    cloned.maxStackSize = item.maxStackSize;
  }
  if (item.nameTag !== undefined) {
    cloned.nameTag = item.nameTag;
  }
  if (item.durabilityDamage !== undefined) {
    cloned.durabilityDamage = item.durabilityDamage;
  }
  if (item.lore !== undefined) {
    cloned.lore = [...item.lore];
  }
  if (item.enchantments !== undefined) {
    cloned.enchantments = item.enchantments.map((e) => ({ id: e.id, level: e.level }));
  }
  if (item.dynamicProperties !== undefined) {
    cloned.dynamicProperties = { ...item.dynamicProperties };
  }
  return cloned;
}

function cloneGraveRecord(record: GravestoneRecord): GravestoneRecord {
  return {
    ...record,
    items: record.items.map(cloneSerializedItem)
  };
}

function clampY(y: number, minY: number, maxY: number): number {
  const lo = minY + 1 <= maxY - 1 ? minY + 1 : minY;
  const hi = minY + 1 <= maxY - 1 ? maxY - 1 : maxY;
  const floored = toBlockCoord(y);
  if (floored < lo) {
    return lo;
  }
  if (floored > hi) {
    return hi;
  }
  return floored;
}

export class GravestoneService {
  private readonly store: ChunkedPropertyStore;
  private readonly bus?: GraveEventEmitter;
  private readonly excludedItemIds: Set<string>;
  private index: GravestoneIndex;

  constructor(
    store: ChunkedPropertyStore,
    opts?: { bus?: GraveEventEmitter; excludedItemIds?: ReadonlySet<string> }
  ) {
    this.store = store;
    this.bus = opts?.bus;
    const rawExcluded = opts?.excludedItemIds ?? DEFAULT_GRAVE_EXCLUDED_ITEMS;
    this.excludedItemIds = new Set(
      Array.from(rawExcluded, (id) => id.trim().toLowerCase()).filter(Boolean)
    );

    const loaded = store.readJson<GravestoneIndex>(GRAVE_INDEX_KEY);
    this.index = loaded?.byLocation
      ? { byLocation: { ...loaded.byLocation } }
      : { byLocation: {} };
  }

  isExcludedItem(typeId: string): boolean {
    if (typeof typeId !== "string") {
      return false;
    }
    const normalized = typeId.trim().toLowerCase();
    if (!normalized) {
      return false;
    }
    return this.excludedItemIds.has(normalized);
  }

  createGrave(input: {
    id?: string;
    ownerId: string;
    ownerName: string;
    dimensionId: string;
    x: number;
    y: number;
    z: number;
    createdAtMs?: number;
    xpPoints: number;
    items: Array<SerializedItem | null | undefined>;
  }): GravestoneRecord {
    const ownerId = input.ownerId.trim();
    if (!ownerId) {
      throw new Error("ownerId must be a non-empty string");
    }
    const ownerName = input.ownerName.trim() || ownerId;
    const dimensionId = normalizeDimensionId(input.dimensionId);
    const x = toBlockCoord(input.x);
    const y = toBlockCoord(input.y);
    const z = toBlockCoord(input.z);
    const xpPoints =
      Number.isFinite(input.xpPoints) && input.xpPoints > 0 ? Math.floor(input.xpPoints) : 0;

    const filteredItems: SerializedItem[] = [];
    for (const rawItem of input.items) {
      if (!rawItem || typeof rawItem.typeId !== "string") {
        continue;
      }
      const trimmedId = rawItem.typeId.trim();
      if (!trimmedId) {
        continue;
      }
      if (!Number.isFinite(rawItem.amount) || rawItem.amount <= 0) {
        continue;
      }
      if (this.isExcludedItem(trimmedId)) {
        continue;
      }
      filteredItems.push(cloneSerializedItem({ ...rawItem, typeId: trimmedId }));
    }

    const id = input.id?.trim() || generateGraveId();
    const createdAtMs =
      typeof input.createdAtMs === "number" && Number.isFinite(input.createdAtMs)
        ? input.createdAtMs
        : Date.now();

    const record: GravestoneRecord = {
      id,
      ownerId,
      ownerName,
      dimensionId,
      x,
      y,
      z,
      createdAtMs,
      xpPoints,
      items: filteredItems
    };

    const locKey = makeLocKey(dimensionId, x, y, z);
    this.store.writeJson(`${GRAVE_DATA_PREFIX}${id}`, record);
    this.index.byLocation[locKey] = id;
    this.persistIndex();

    return cloneGraveRecord(record);
  }

  getGraveAt(dimensionId: string, x: number, y: number, z: number): GravestoneRecord | undefined {
    const locKey = makeLocKey(dimensionId, x, y, z);
    const graveId = this.index.byLocation[locKey];
    if (!graveId) {
      return undefined;
    }
    const record = this.store.readJson<GravestoneRecord>(`${GRAVE_DATA_PREFIX}${graveId}`);
    if (!record) {
      return undefined;
    }
    return cloneGraveRecord(record);
  }

  getGravesForOwner(ownerId: string): GravestoneRecord[] {
    const cleanOwner = ownerId.trim();
    if (!cleanOwner) {
      return [];
    }
    const results: GravestoneRecord[] = [];
    for (const graveId of Object.values(this.index.byLocation)) {
      const record = this.store.readJson<GravestoneRecord>(`${GRAVE_DATA_PREFIX}${graveId}`);
      if (record && record.ownerId === cleanOwner) {
        results.push(cloneGraveRecord(record));
      }
    }
    results.sort((a, b) => a.createdAtMs - b.createdAtMs);
    return results;
  }

  claimGrave(
    dimensionId: string,
    x: number,
    y: number,
    z: number,
    claimerId: string,
    teams?: TeamLookup
  ): { ok: boolean; grave?: GravestoneRecord; error?: string } {
    const cleanClaimer = claimerId.trim();
    if (!cleanClaimer) {
      return { ok: false, error: "claimerId must be a non-empty string" };
    }

    const locKey = makeLocKey(dimensionId, x, y, z);
    const graveId = this.index.byLocation[locKey];
    if (!graveId) {
      return { ok: false, error: "No gravestone found at this location" };
    }

    const record = this.store.readJson<GravestoneRecord>(`${GRAVE_DATA_PREFIX}${graveId}`);
    if (!record) {
      delete this.index.byLocation[locKey];
      this.persistIndex();
      return { ok: false, error: "Gravestone data not found" };
    }

    const isOwner = cleanClaimer === record.ownerId;
    let isTeammate = false;
    if (!isOwner && teams) {
      const claimerTeam = teams.getPlayerTeam(cleanClaimer);
      const ownerTeam = teams.getPlayerTeam(record.ownerId);
      isTeammate = Boolean(claimerTeam && ownerTeam && claimerTeam.id === ownerTeam.id);
    }

    if (!isOwner && !isTeammate) {
      return {
        ok: false,
        error: `Only ${record.ownerName} or a teammate can claim this gravestone`
      };
    }

    delete this.index.byLocation[locKey];
    this.persistIndex();
    this.store.delete(`${GRAVE_DATA_PREFIX}${graveId}`);

    this.bus?.emit("GRAVE_CLAIMED", {
      playerId: cleanClaimer,
      graveId: record.id
    });

    return { ok: true, grave: cloneGraveRecord(record) };
  }

  findSafeGravePos(
    origin: Vec3,
    minY: number,
    maxY: number,
    isReplaceable: (pos: Vec3) => boolean
  ): Vec3 {
    const baseX = toBlockCoord(origin.x);
    const baseY = clampY(origin.y, minY, maxY);
    const baseZ = toBlockCoord(origin.z);
    const clampedOrigin: Vec3 = { x: baseX, y: baseY, z: baseZ };

    if (isReplaceable(clampedOrigin)) {
      return clampedOrigin;
    }

    const candidates: Array<{ pos: Vec3; distSq: number }> = [];
    for (let dx = -3; dx <= 3; dx++) {
      for (let dy = -3; dy <= 3; dy++) {
        for (let dz = -3; dz <= 3; dz++) {
          if (dx === 0 && dy === 0 && dz === 0) {
            continue;
          }
          const cy = clampY(baseY + dy, minY, maxY);
          const actualDy = cy - baseY;
          candidates.push({
            pos: { x: baseX + dx, y: cy, z: baseZ + dz },
            distSq: dx * dx + actualDy * actualDy + dz * dz
          });
        }
      }
    }

    candidates.sort((a, b) => {
      if (a.distSq !== b.distSq) {
        return a.distSq - b.distSq;
      }
      if (a.pos.y !== b.pos.y) {
        return a.pos.y - b.pos.y;
      }
      if (a.pos.x !== b.pos.x) {
        return a.pos.x - b.pos.x;
      }
      return a.pos.z - b.pos.z;
    });

    const seen = new Set<string>([`${clampedOrigin.x},${clampedOrigin.y},${clampedOrigin.z}`]);
    for (const candidate of candidates) {
      const key = `${candidate.pos.x},${candidate.pos.y},${candidate.pos.z}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      if (isReplaceable(candidate.pos)) {
        return candidate.pos;
      }
    }

    return clampedOrigin;
  }

  private persistIndex(): void {
    this.store.writeJson(GRAVE_INDEX_KEY, this.index);
  }
}

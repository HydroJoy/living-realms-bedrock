import { type EventBus } from "../events/event-bus.js";
import { type ChunkedPropertyStore } from "../storage/chunked-property-store.js";
import { isBlockedNbtItem } from "./nbt-blocklist.js";

export interface SerializedItem {
  typeId: string;
  amount: number;
  maxStackSize?: number;
  nameTag?: string;
  durabilityDamage?: number;
  lore?: string[];
  enchantments?: Array<{ id: string; level: number }>;
  dynamicProperties?: Record<string, string | number | boolean>;
}

export type BackpackTier = "leather" | "iron" | "gold" | "diamond" | "netherite";

export interface BackpackData {
  uuid: string;
  ownerId: string;
  tier: BackpackTier;
  activePage: number;
  pages: Array<Array<SerializedItem | null>>;
  chips: string[];
  filterMode: "whitelist" | "blacklist";
  filterList: string[];
}

export const BACKPACK_TIER_CONFIG: Record<
  BackpackTier,
  { pages: number; slotsPerPage: number; maxChips: number }
> = {
  leather: { pages: 1, slotsPerPage: 18, maxChips: 1 },
  iron: { pages: 1, slotsPerPage: 27, maxChips: 2 },
  gold: { pages: 2, slotsPerPage: 27, maxChips: 3 },
  diamond: { pages: 3, slotsPerPage: 27, maxChips: 4 },
  netherite: { pages: 4, slotsPerPage: 27, maxChips: 5 }
};

const MAX_NATIVE_PAGE_SLOTS = 27;
const BACKPACK_KEY_PREFIX = "lr:backpack:";
const BACKPACK_TIER_ORDER: readonly BackpackTier[] = [
  "leather",
  "iron",
  "gold",
  "diamond",
  "netherite"
];

const CHIP_ALIASES: Record<string, string> = {
  magnet: "livingrealms:magnet_chip",
  "livingrealms:magnet_chip": "livingrealms:magnet_chip",
  autofeed: "livingrealms:autofeed_chip",
  auto_feed: "livingrealms:autofeed_chip",
  "livingrealms:autofeed_chip": "livingrealms:autofeed_chip",
  crafting: "livingrealms:crafting_chip",
  portable_crafting: "livingrealms:crafting_chip",
  "livingrealms:crafting_chip": "livingrealms:crafting_chip",
  void_filter: "livingrealms:void_filter_chip",
  filter: "livingrealms:void_filter_chip",
  "livingrealms:void_filter_chip": "livingrealms:void_filter_chip",
  pokecare: "livingrealms:pokecare_chip",
  poke_care: "livingrealms:pokecare_chip",
  "livingrealms:pokecare_chip": "livingrealms:pokecare_chip"
};

export function normalizeChipKey(chipId: string): string {
  const key = chipId.trim().toLowerCase();
  return CHIP_ALIASES[key] ?? chipId.trim();
}

export function hasChipInstalled(pack: Pick<BackpackData, "chips">, chipId: string): boolean {
  const target = normalizeChipKey(chipId);
  return pack.chips.some((existing) => normalizeChipKey(existing) === target);
}

function generateUuid(): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID();
  }
  const hex = (): string =>
    Math.floor(Math.random() * 0x10000)
      .toString(16)
      .padStart(4, "0");
  const variant = (8 + Math.floor(Math.random() * 4)).toString(16);
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-${variant}${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

export class BackpackStore {
  private readonly store: ChunkedPropertyStore;
  private readonly bus: EventBus;
  private readonly openLocks = new Map<string, string>();

  constructor(store: ChunkedPropertyStore, bus: EventBus) {
    this.store = store;
    this.bus = bus;
  }

  private storageKey(uuid: string): string {
    return `${BACKPACK_KEY_PREFIX}${uuid}`;
  }

  createBackpack(tier: BackpackTier, ownerId: string, uuid?: string): BackpackData {
    const config = BACKPACK_TIER_CONFIG[tier];
    if (!config) {
      throw new Error(`Unknown backpack tier: ${String(tier)}`);
    }
    if (!ownerId || ownerId.trim() === "") {
      throw new Error("ownerId must be a non-empty string");
    }
    const resolvedUuid = uuid !== undefined ? uuid.trim() : generateUuid();
    if (!resolvedUuid) {
      throw new Error("uuid must be a non-empty string");
    }
    if (this.load(resolvedUuid) !== undefined) {
      throw new Error(`Backpack "${resolvedUuid}" already exists`);
    }

    const pack: BackpackData = {
      uuid: resolvedUuid,
      ownerId,
      tier,
      activePage: 0,
      pages: Array.from({ length: config.pages }, () =>
        Array<SerializedItem | null>(config.slotsPerPage).fill(null)
      ),
      chips: [],
      filterMode: "blacklist",
      filterList: []
    };

    this.save(pack);
    this.bus.emit("BACKPACK_CRAFTED", { playerId: ownerId, tier });
    return pack;
  }

  load(uuid: string): BackpackData | undefined {
    const normalizedUuid = typeof uuid === "string" ? uuid.trim() : "";
    if (!normalizedUuid) {
      return undefined;
    }
    return this.store.readJson<BackpackData>(this.storageKey(normalizedUuid));
  }

  save(pack: BackpackData): void {
    const config = BACKPACK_TIER_CONFIG[pack.tier];
    if (!config) {
      throw new Error(`Unknown backpack tier: ${String(pack.tier)}`);
    }
    const normalizedUuid = typeof pack.uuid === "string" ? pack.uuid.trim() : "";
    if (!normalizedUuid) {
      throw new Error("Backpack uuid must be a non-empty string");
    }
    if (pack.pages.length > config.pages) {
      throw new Error(
        `Backpack ${normalizedUuid} exceeds page limit (${pack.pages.length} > ${config.pages})`
      );
    }
    for (let i = 0; i < pack.pages.length; i++) {
      const page = pack.pages[i];
      if (page.length > config.slotsPerPage || page.length > MAX_NATIVE_PAGE_SLOTS) {
        throw new Error(
          `Backpack ${normalizedUuid} page ${i} exceeds slot limit (${page.length} > ${config.slotsPerPage})`
        );
      }
    }
    const toPersist =
      normalizedUuid === pack.uuid ? pack : { ...pack, uuid: normalizedUuid };
    this.store.writeJson(this.storageKey(normalizedUuid), toPersist);
  }

  acquireOpenLock(uuid: string, holderId: string): boolean {
    const normalizedUuid = typeof uuid === "string" ? uuid.trim() : "";
    const normalizedHolder = typeof holderId === "string" ? holderId.trim() : "";
    if (!normalizedUuid || !normalizedHolder) {
      return false;
    }
    const currentHolder = this.openLocks.get(normalizedUuid);
    if (currentHolder === undefined || currentHolder === normalizedHolder) {
      this.openLocks.set(normalizedUuid, normalizedHolder);
      return true;
    }
    return false;
  }

  releaseOpenLock(uuid: string, holderId: string): void {
    const normalizedUuid = typeof uuid === "string" ? uuid.trim() : "";
    const normalizedHolder = typeof holderId === "string" ? holderId.trim() : "";
    if (!normalizedUuid || !normalizedHolder) {
      return;
    }
    if (this.openLocks.get(normalizedUuid) === normalizedHolder) {
      this.openLocks.delete(normalizedUuid);
    }
  }

  savePage(
    uuid: string,
    pageIndex: number,
    items: Array<SerializedItem | null>
  ): { saved: boolean; rejectedItems: SerializedItem[] } {
    const pack = this.load(uuid);
    if (!pack) {
      return { saved: false, rejectedItems: [] };
    }

    const config = BACKPACK_TIER_CONFIG[pack.tier];
    if (
      !Number.isInteger(pageIndex) ||
      pageIndex < 0 ||
      pageIndex >= config.pages ||
      items.length > config.slotsPerPage ||
      items.length > MAX_NATIVE_PAGE_SLOTS
    ) {
      return { saved: false, rejectedItems: [] };
    }

    const rejectedItems: SerializedItem[] = [];
    const sanitizedPage: Array<SerializedItem | null> = Array<SerializedItem | null>(
      config.slotsPerPage
    ).fill(null);

    for (let slot = 0; slot < config.slotsPerPage; slot++) {
      const item = slot < items.length ? items[slot] : null;
      if (!item || typeof item.typeId !== "string" || item.typeId.trim() === "") {
        sanitizedPage[slot] = null;
        continue;
      }
      if (isBlockedNbtItem(item.typeId).blocked) {
        rejectedItems.push(item);
        sanitizedPage[slot] = null;
        continue;
      }
      if (!Number.isFinite(item.amount) || item.amount <= 0) {
        sanitizedPage[slot] = null;
        continue;
      }
      sanitizedPage[slot] = item;
    }

    while (pack.pages.length < config.pages) {
      pack.pages.push(Array<SerializedItem | null>(config.slotsPerPage).fill(null));
    }
    pack.pages[pageIndex] = sanitizedPage;
    this.save(pack);

    return { saved: true, rejectedItems };
  }

  installChip(uuid: string, chipId: string): { ok: boolean; error?: string } {
    const pack = this.load(uuid);
    if (!pack) {
      return { ok: false, error: "Backpack not found" };
    }

    const normalizedChip = typeof chipId === "string" ? chipId.trim() : "";
    if (!normalizedChip) {
      return { ok: false, error: "Invalid chip id" };
    }

    const chipKey = normalizeChipKey(normalizedChip);
    if (pack.chips.some((existing) => normalizeChipKey(existing.trim()) === chipKey)) {
      return { ok: false, error: "Chip already installed" };
    }

    const config = BACKPACK_TIER_CONFIG[pack.tier];
    if (pack.chips.length >= config.maxChips) {
      return {
        ok: false,
        error: `Maximum chip slots (${config.maxChips}) reached for ${pack.tier} tier`
      };
    }

    pack.chips.push(normalizedChip);
    this.save(pack);
    return { ok: true };
  }

  upgradeTier(
    uuid: string,
    targetTier: BackpackTier
  ): { ok: boolean; error?: string; pack?: BackpackData } {
    const pack = this.load(uuid);
    if (!pack) {
      return { ok: false, error: "Backpack not found" };
    }
    const targetConfig = BACKPACK_TIER_CONFIG[targetTier];
    if (!targetConfig) {
      return { ok: false, error: `Unknown backpack tier: ${String(targetTier)}` };
    }
    const currentIdx = BACKPACK_TIER_ORDER.indexOf(pack.tier);
    const targetIdx = BACKPACK_TIER_ORDER.indexOf(targetTier);
    if (targetIdx <= currentIdx) {
      return { ok: false, error: `Cannot upgrade from ${pack.tier} to ${targetTier}` };
    }

    const nextPages = pack.pages.map((page) => {
      const expanded = [...page];
      while (expanded.length < targetConfig.slotsPerPage) {
        expanded.push(null);
      }
      return expanded;
    });
    while (nextPages.length < targetConfig.pages) {
      nextPages.push(Array<SerializedItem | null>(targetConfig.slotsPerPage).fill(null));
    }

    const upgraded: BackpackData = {
      ...pack,
      tier: targetTier,
      pages: nextPages
    };
    this.save(upgraded);
    this.bus.emit("BACKPACK_CRAFTED", { playerId: pack.ownerId, tier: targetTier });
    return { ok: true, pack: upgraded };
  }

  setActivePage(uuid: string, pageIndex: number): boolean {
    const pack = this.load(uuid);
    if (!pack) return false;
    const config = BACKPACK_TIER_CONFIG[pack.tier];
    if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= config.pages) {
      return false;
    }
    pack.activePage = pageIndex;
    this.save(pack);
    return true;
  }

  updateFilter(
    uuid: string,
    filterMode: "whitelist" | "blacklist",
    filterList: string[]
  ): boolean {
    const pack = this.load(uuid);
    if (!pack) return false;
    const cleaned = [
      ...new Set(
        filterList
          .map((id) => id.trim().toLowerCase())
          .filter((id) => id.length > 0 && id.length <= 64)
      )
    ];
    pack.filterMode = filterMode;
    pack.filterList = cleaned;
    this.save(pack);
    return true;
  }
}

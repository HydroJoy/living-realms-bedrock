import {
  BACKPACK_TIER_CONFIG,
  type BackpackData,
  type SerializedItem
} from "./backpack-store.js";
import { isBlockedNbtItem } from "./nbt-blocklist.js";

const MAX_NATIVE_PAGE_SLOTS = 27;
const DEFAULT_MAX_STACK_SIZE = 64;

function normalizeTypeId(typeId: string): string {
  const trimmed = typeId.trim().toLowerCase();
  if (!trimmed) {
    return "";
  }
  return trimmed.includes(":") ? trimmed : `minecraft:${trimmed}`;
}

function resolveMaxStackSize(
  primary: number | undefined,
  secondary?: number | undefined
): number {
  const candidate =
    typeof primary === "number" && Number.isFinite(primary) && primary >= 1
      ? Math.floor(primary)
      : typeof secondary === "number" && Number.isFinite(secondary) && secondary >= 1
        ? Math.floor(secondary)
        : DEFAULT_MAX_STACK_SIZE;
  return candidate;
}

function hasMagnetChip(chips: readonly string[]): boolean {
  return chips.some((chip) => {
    const trimmed = chip.trim();
    return trimmed === "magnet" || trimmed === "livingrealms:magnet_chip";
  });
}

function loreEquals(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) {
    return false;
  }
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) {
      return false;
    }
  }
  return true;
}

function enchantmentsEquals(
  a: ReadonlyArray<{ id: string; level: number }> | undefined,
  b: ReadonlyArray<{ id: string; level: number }> | undefined
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) {
    return false;
  }
  if (left.length === 0) {
    return true;
  }
  const sortFn = (x: { id: string; level: number }, y: { id: string; level: number }): number => {
    if (x.id < y.id) return -1;
    if (x.id > y.id) return 1;
    return x.level - y.level;
  };
  const sortedLeft = [...left].sort(sortFn);
  const sortedRight = [...right].sort(sortFn);
  for (let i = 0; i < sortedLeft.length; i++) {
    if (
      sortedLeft[i].id !== sortedRight[i].id ||
      sortedLeft[i].level !== sortedRight[i].level
    ) {
      return false;
    }
  }
  return true;
}

function canStackItems(existing: SerializedItem, incoming: SerializedItem): boolean {
  if (normalizeTypeId(existing.typeId) !== normalizeTypeId(incoming.typeId)) {
    return false;
  }
  if ((existing.nameTag ?? undefined) !== (incoming.nameTag ?? undefined)) {
    return false;
  }
  if ((existing.durabilityDamage ?? 0) !== (incoming.durabilityDamage ?? 0)) {
    return false;
  }
  if (!loreEquals(existing.lore, incoming.lore)) {
    return false;
  }
  if (!enchantmentsEquals(existing.enchantments, incoming.enchantments)) {
    return false;
  }
  return true;
}

function cloneItemWithAmount(item: SerializedItem, amount: number): SerializedItem {
  const cloned: SerializedItem = {
    typeId: item.typeId,
    amount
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
  return cloned;
}

export function tryMagnetInsert(
  pack: BackpackData,
  item: SerializedItem
): { inserted: number; remaining: number; blockedReason?: string } {
  if (!Number.isFinite(item.amount) || item.amount <= 0) {
    return { inserted: 0, remaining: 0 };
  }

  if (typeof item.typeId !== "string" || item.typeId.trim() === "") {
    return {
      inserted: 0,
      remaining: item.amount,
      blockedReason: "Invalid item typeId"
    };
  }

  if (!hasMagnetChip(pack.chips)) {
    return {
      inserted: 0,
      remaining: item.amount,
      blockedReason: "Magnet chip not installed"
    };
  }

  const nbtCheck = isBlockedNbtItem(item.typeId);
  if (nbtCheck.blocked) {
    return {
      inserted: 0,
      remaining: item.amount,
      blockedReason: nbtCheck.reason ?? "Blocked NBT item"
    };
  }

  const normalizedTypeId = normalizeTypeId(item.typeId);
  const inFilterList = pack.filterList.some(
    (entry) => normalizeTypeId(entry) === normalizedTypeId
  );

  if (pack.filterMode === "whitelist" && !inFilterList) {
    return {
      inserted: 0,
      remaining: item.amount,
      blockedReason: "Item not in backpack magnet whitelist"
    };
  }
  if (pack.filterMode === "blacklist" && inFilterList) {
    return {
      inserted: 0,
      remaining: item.amount,
      blockedReason: "Item is in backpack magnet blacklist"
    };
  }

  const tierConfig = BACKPACK_TIER_CONFIG[pack.tier];
  if (!tierConfig) {
    return {
      inserted: 0,
      remaining: item.amount,
      blockedReason: `Unknown backpack tier: ${String(pack.tier)}`
    };
  }

  const maxPages = Math.min(pack.pages.length, tierConfig.pages);
  let remaining = item.amount;

  // Pass 1: Merge into matching partial stacks across available pages within slot bounds
  for (let p = 0; p < maxPages && remaining > 0; p++) {
    const page = pack.pages[p];
    const slotLimit = Math.min(page.length, tierConfig.slotsPerPage, MAX_NATIVE_PAGE_SLOTS);
    for (let s = 0; s < slotLimit && remaining > 0; s++) {
      const existing = page[s];
      if (!existing || !canStackItems(existing, item)) {
        continue;
      }
      const maxStack = resolveMaxStackSize(item.maxStackSize, existing.maxStackSize);
      if (existing.amount < maxStack) {
        const add = Math.min(remaining, maxStack - existing.amount);
        existing.amount += add;
        remaining -= add;
      }
    }
  }

  // Pass 2: Fill empty slots across available pages within slot bounds
  const itemMaxStack = resolveMaxStackSize(item.maxStackSize);
  for (let p = 0; p < maxPages && remaining > 0; p++) {
    const page = pack.pages[p];
    const slotLimit = Math.min(page.length, tierConfig.slotsPerPage, MAX_NATIVE_PAGE_SLOTS);
    for (let s = 0; s < slotLimit && remaining > 0; s++) {
      const existing = page[s];
      if (existing !== null && existing !== undefined) {
        continue;
      }
      const toPlace = Math.min(remaining, itemMaxStack);
      page[s] = cloneItemWithAmount(item, toPlace);
      remaining -= toPlace;
    }
  }

  return {
    inserted: item.amount - remaining,
    remaining
  };
}

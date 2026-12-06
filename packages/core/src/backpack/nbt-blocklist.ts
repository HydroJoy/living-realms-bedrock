const BLOCKED_BOOKS = new Set([
  "minecraft:written_book",
  "minecraft:writable_book",
  "written_book",
  "writable_book"
]);

const BLOCKED_MAPS = new Set([
  "minecraft:filled_map",
  "minecraft:map",
  "filled_map",
  "map"
]);

const BLOCKED_FIREWORKS = new Set([
  "minecraft:firework_rocket",
  "minecraft:firework_star",
  "firework_rocket",
  "firework_star"
]);

const BLOCKED_MOB_BUCKETS = new Set([
  "minecraft:axolotl_bucket",
  "minecraft:tropical_fish_bucket",
  "minecraft:tadpole_bucket",
  "minecraft:pufferfish_bucket",
  "minecraft:salmon_bucket",
  "minecraft:cod_bucket",
  "axolotl_bucket",
  "tropical_fish_bucket",
  "tadpole_bucket",
  "pufferfish_bucket",
  "salmon_bucket",
  "cod_bucket"
]);

export function isBlockedNbtItem(typeId: string): { blocked: boolean; reason?: string } {
  if (typeof typeId !== "string") {
    return { blocked: false };
  }
  const normalized = typeId.trim().toLowerCase();
  if (!normalized) {
    return { blocked: false };
  }

  if (normalized.startsWith("livingrealms:") && normalized.includes("backpack")) {
    return {
      blocked: true,
      reason: "Nested backpacks cannot be stored inside a backpack"
    };
  }

  if (normalized.includes("shulker_box")) {
    return {
      blocked: true,
      reason: "Shulker boxes contain nested container NBT not supported by Script API serialization"
    };
  }

  if (normalized.includes("bundle")) {
    return {
      blocked: true,
      reason: "Bundles contain nested item NBT not supported by Script API serialization"
    };
  }

  if (BLOCKED_BOOKS.has(normalized)) {
    return {
      blocked: true,
      reason: "Written and writable books contain page NBT not supported by Script API serialization"
    };
  }

  if (BLOCKED_MAPS.has(normalized)) {
    return {
      blocked: true,
      reason: "Filled maps rely on map ID NBT not supported by Script API serialization"
    };
  }

  if (normalized.includes("banner")) {
    return {
      blocked: true,
      reason: "Banners and banner patterns contain pattern NBT not supported by Script API serialization"
    };
  }

  if (normalized.endsWith("_armor_trim_smithing_template")) {
    return {
      blocked: true,
      reason: "Armor trim smithing templates are blocked from backpack serialization"
    };
  }

  if (BLOCKED_FIREWORKS.has(normalized)) {
    return {
      blocked: true,
      reason: "Firework rockets and stars contain explosion NBT not supported by Script API serialization"
    };
  }

  if (BLOCKED_MOB_BUCKETS.has(normalized)) {
    return {
      blocked: true,
      reason: "Mob buckets contain entity NBT not supported by Script API serialization"
    };
  }

  return { blocked: false };
}

import { hasChipInstalled, type BackpackData } from "./backpack-store.js";

export const FOOD_HUNGER_VALUES: Record<string, number> = {
  "minecraft:cooked_beef": 8,
  "minecraft:cooked_porkchop": 8,
  "minecraft:cooked_mutton": 6,
  "minecraft:cooked_chicken": 6,
  "minecraft:cooked_salmon": 6,
  "minecraft:cooked_cod": 5,
  "minecraft:baked_potato": 5,
  "minecraft:bread": 5,
  "minecraft:apple": 4,
  "minecraft:golden_apple": 4,
  "minecraft:golden_carrot": 6,
  "minecraft:carrot": 3,
  "minecraft:sweet_berries": 2,
  "minecraft:melon_slice": 2,
  "minecraft:cookie": 2
};

export const DEFAULT_VOID_JUNK: readonly string[] = [
  "minecraft:rotten_flesh",
  "minecraft:poisonous_potato",
  "minecraft:spider_eye"
];

export interface PortableRecipeDef {
  id: string;
  label: string;
  outputItemId: string;
  outputCount: number;
  ingredients: Array<{ itemId: string; count: number; label: string }>;
}

export const PORTABLE_CRAFT_RECIPES: readonly PortableRecipeDef[] = [
  {
    id: "torch",
    label: "Torch x4",
    outputItemId: "minecraft:torch",
    outputCount: 4,
    ingredients: [
      { itemId: "minecraft:coal", count: 1, label: "Coal" },
      { itemId: "minecraft:stick", count: 1, label: "Stick" }
    ]
  },
  {
    id: "stick",
    label: "Stick x4",
    outputItemId: "minecraft:stick",
    outputCount: 4,
    ingredients: [{ itemId: "minecraft:oak_planks", count: 2, label: "Oak Planks" }]
  },
  {
    id: "crafting_table",
    label: "Crafting Table",
    outputItemId: "minecraft:crafting_table",
    outputCount: 1,
    ingredients: [{ itemId: "minecraft:oak_planks", count: 4, label: "Oak Planks" }]
  },
  {
    id: "chest",
    label: "Chest",
    outputItemId: "minecraft:chest",
    outputCount: 1,
    ingredients: [{ itemId: "minecraft:oak_planks", count: 8, label: "Oak Planks" }]
  },
  {
    id: "furnace",
    label: "Furnace",
    outputItemId: "minecraft:furnace",
    outputCount: 1,
    ingredients: [{ itemId: "minecraft:cobblestone", count: 8, label: "Cobblestone" }]
  },
  {
    id: "bread",
    label: "Bread",
    outputItemId: "minecraft:bread",
    outputCount: 1,
    ingredients: [{ itemId: "minecraft:wheat", count: 3, label: "Wheat" }]
  },
  {
    id: "ladder",
    label: "Ladder x3",
    outputItemId: "minecraft:ladder",
    outputCount: 3,
    ingredients: [{ itemId: "minecraft:stick", count: 7, label: "Stick" }]
  },
  {
    id: "campfire",
    label: "Campfire",
    outputItemId: "minecraft:campfire",
    outputCount: 1,
    ingredients: [
      { itemId: "minecraft:stick", count: 3, label: "Stick" },
      { itemId: "minecraft:coal", count: 1, label: "Coal" },
      { itemId: "minecraft:oak_log", count: 1, label: "Oak Log" }
    ]
  },
  {
    id: "poke_ball",
    label: "Poke Ball x2",
    outputItemId: "livingrealms:poke_ball",
    outputCount: 2,
    ingredients: [
      { itemId: "minecraft:copper_ingot", count: 2, label: "Copper Ingot" },
      { itemId: "minecraft:redstone", count: 1, label: "Redstone" },
      { itemId: "minecraft:iron_ingot", count: 1, label: "Iron Ingot" }
    ]
  },
  {
    id: "great_ball",
    label: "Great Ball x2",
    outputItemId: "livingrealms:great_ball",
    outputCount: 2,
    ingredients: [
      { itemId: "livingrealms:poke_ball", count: 2, label: "Poke Ball" },
      { itemId: "minecraft:lapis_lazuli", count: 2, label: "Lapis Lazuli" }
    ]
  }
];

export function tryAutoFeedFromBackpack(
  pack: BackpackData,
  currentHunger: number
): { fed: boolean; hungerRestored: number; itemId?: string } {
  if (!hasChipInstalled(pack, "autofeed") || currentHunger > 16) {
    return { fed: false, hungerRestored: 0 };
  }

  let bestPage = -1;
  let bestSlot = -1;
  let bestGain = 0;
  let bestItemId = "";

  for (let p = 0; p < pack.pages.length; p++) {
    const page = pack.pages[p];
    for (let s = 0; s < page.length; s++) {
      const item = page[s];
      if (!item || item.amount <= 0) continue;
      const gain = FOOD_HUNGER_VALUES[item.typeId];
      if (gain && gain > bestGain) {
        bestGain = gain;
        bestPage = p;
        bestSlot = s;
        bestItemId = item.typeId;
      }
    }
  }

  if (bestPage < 0 || bestSlot < 0) {
    return { fed: false, hungerRestored: 0 };
  }

  const slotItem = pack.pages[bestPage][bestSlot]!;
  if (slotItem.amount <= 1) {
    pack.pages[bestPage][bestSlot] = null;
  } else {
    slotItem.amount -= 1;
  }
  return { fed: true, hungerRestored: bestGain, itemId: bestItemId };
}

export function shouldVoidItem(pack: BackpackData, itemId: string): boolean {
  if (!hasChipInstalled(pack, "void_filter")) {
    return false;
  }
  const normalized = itemId.trim().toLowerCase();
  const list =
    pack.filterList.length > 0
      ? pack.filterList
      : pack.filterMode === "blacklist"
        ? DEFAULT_VOID_JUNK
        : [];
  const inList = list.includes(normalized);
  return pack.filterMode === "blacklist" ? inList : !inList;
}

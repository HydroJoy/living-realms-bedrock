export interface CropHarvestSpec {
  blockId: string;
  stateName: "growth" | "age";
  matureValue: number;
  resetValue: number;
  seedItemId?: string;
  fallbackDrops: Array<{ itemId: string; count: number }>;
}

const CROP_SPECS: Record<string, CropHarvestSpec> = {
  "minecraft:wheat": {
    blockId: "minecraft:wheat",
    stateName: "growth",
    matureValue: 7,
    resetValue: 0,
    seedItemId: "minecraft:wheat_seeds",
    fallbackDrops: [
      { itemId: "minecraft:wheat", count: 1 },
      { itemId: "minecraft:wheat_seeds", count: 2 }
    ]
  },
  "minecraft:carrots": {
    blockId: "minecraft:carrots",
    stateName: "growth",
    matureValue: 7,
    resetValue: 0,
    seedItemId: "minecraft:carrot",
    fallbackDrops: [{ itemId: "minecraft:carrot", count: 3 }]
  },
  "minecraft:potatoes": {
    blockId: "minecraft:potatoes",
    stateName: "growth",
    matureValue: 7,
    resetValue: 0,
    seedItemId: "minecraft:potato",
    fallbackDrops: [{ itemId: "minecraft:potato", count: 3 }]
  },
  "minecraft:beetroot": {
    blockId: "minecraft:beetroot",
    stateName: "growth",
    matureValue: 7,
    resetValue: 0,
    seedItemId: "minecraft:beetroot_seeds",
    fallbackDrops: [
      { itemId: "minecraft:beetroot", count: 1 },
      { itemId: "minecraft:beetroot_seeds", count: 2 }
    ]
  },
  "minecraft:nether_wart": {
    blockId: "minecraft:nether_wart",
    stateName: "age",
    matureValue: 3,
    resetValue: 0,
    seedItemId: "minecraft:nether_wart",
    fallbackDrops: [{ itemId: "minecraft:nether_wart", count: 3 }]
  },
  "minecraft:sweet_berry_bush": {
    blockId: "minecraft:sweet_berry_bush",
    stateName: "growth",
    matureValue: 2,
    resetValue: 1,
    fallbackDrops: [{ itemId: "minecraft:sweet_berries", count: 2 }]
  },
  "minecraft:cocoa": {
    blockId: "minecraft:cocoa",
    stateName: "age",
    matureValue: 2,
    resetValue: 0,
    seedItemId: "minecraft:cocoa_beans",
    fallbackDrops: [{ itemId: "minecraft:cocoa_beans", count: 3 }]
  }
};

export function getMatureCropHarvestSpec(
  blockId: string,
  states: Record<string, string | number | boolean> | undefined
): CropHarvestSpec | undefined {
  if (typeof blockId !== "string" || !states) {
    return undefined;
  }
  const normalizedId = blockId.trim().toLowerCase();
  const spec = CROP_SPECS[normalizedId];
  if (!spec) {
    return undefined;
  }

  const stateVal = states[spec.stateName];
  if (typeof stateVal !== "number" || !Number.isFinite(stateVal)) {
    return undefined;
  }
  if (stateVal < spec.matureValue) {
    return undefined;
  }

  return {
    ...spec,
    fallbackDrops: spec.fallbackDrops.map((d) => ({ ...d }))
  };
}

export function deductReplantSeed(
  drops: ReadonlyArray<{ itemId: string; count: number }>,
  seedItemId?: string
): Array<{ itemId: string; count: number }> {
  const result: Array<{ itemId: string; count: number }> = [];
  let deducted = !seedItemId;
  const normalizedSeed = seedItemId?.trim().toLowerCase();

  for (const drop of drops) {
    if (!drop || typeof drop.itemId !== "string" || !Number.isFinite(drop.count) || drop.count <= 0) {
      continue;
    }
    let count = Math.floor(drop.count);
    if (!deducted && normalizedSeed && drop.itemId.trim().toLowerCase() === normalizedSeed) {
      count -= 1;
      deducted = true;
    }
    if (count > 0) {
      result.push({ itemId: drop.itemId, count });
    }
  }

  return result;
}

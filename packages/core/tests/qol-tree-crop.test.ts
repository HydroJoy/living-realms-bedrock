import { describe, expect, it } from "vitest";
import {
  isAxeItem,
  isLeafBlock,
  isLogBlock,
  planTreeCapitator
} from "../src/qol/tree-capitator.js";
import {
  deductReplantSeed,
  getMatureCropHarvestSpec
} from "../src/qol/crop-harvest.js";
import type { Vec3 } from "../src/ftb/ultimine.js";

function key(p: Vec3): string {
  return `${p.x},${p.y},${p.z}`;
}

describe("TreeCapitator", () => {
  it("recognizes vanilla and custom logs, leaves, and axes including minecraft:copper_axe", () => {
    expect(isLogBlock("minecraft:oak_log")).toBe(true);
    expect(isLogBlock("minecraft:dark_oak_wood")).toBe(true);
    expect(isLogBlock("minecraft:crimson_stem")).toBe(true);
    expect(isLogBlock("livingrealms:maple_log")).toBe(true);
    expect(isLogBlock("livingrealms:sakura_log")).toBe(true);
    expect(isLogBlock("minecraft:oak_planks")).toBe(false);

    expect(isLeafBlock("minecraft:oak_leaves")).toBe(true);
    expect(isLeafBlock("minecraft:cherry_leaves")).toBe(true);
    expect(isLeafBlock("minecraft:azalea_leaves_flowered")).toBe(true);
    expect(isLeafBlock("minecraft:nether_wart_block")).toBe(true);
    expect(isLeafBlock("livingrealms:frostpine_leaves")).toBe(true);
    expect(isLeafBlock("minecraft:grass_block")).toBe(false);

    expect(isAxeItem("minecraft:wooden_axe")).toBe(true);
    expect(isAxeItem("minecraft:copper_axe")).toBe(true);
    expect(isAxeItem("minecraft:netherite_axe")).toBe(true);
    expect(isAxeItem("minecraft:diamond_pickaxe")).toBe(false);
    expect(isAxeItem(undefined)).toBe(false);
  });

  it("collects 26-connected tree logs of matching species and ignores adjacent different-wood cabins", () => {
    const blocks = new Map<string, string>();
    // Oak trunk + diagonal branch
    blocks.set("0,64,0", "minecraft:oak_log");
    blocks.set("0,65,0", "minecraft:oak_log");
    blocks.set("0,66,0", "minecraft:oak_log");
    blocks.set("1,67,1", "minecraft:oak_log");
    // Leaves touching the top
    blocks.set("0,67,0", "minecraft:oak_leaves");
    blocks.set("1,68,1", "minecraft:oak_leaves");
    blocks.set("-1,67,0", "minecraft:oak_leaves");
    // Adjacent spruce log cabin wall touching the oak trunk
    blocks.set("1,64,0", "minecraft:spruce_log");
    blocks.set("1,65,0", "minecraft:spruce_log");

    const planned = planTreeCapitator({
      origin: { x: 0, y: 64, z: 0 },
      originTypeId: "minecraft:oak_log",
      toolDurabilityRemaining: 50,
      getBlockType: (p) => blocks.get(key(p)),
      canModify: () => true
    });

    expect(planned).toHaveLength(4);
    expect(planned).toContainEqual({ x: 1, y: 67, z: 1 });
    expect(planned).not.toContainEqual({ x: 1, y: 64, z: 0 });
  });

  it("refuses to fell bare log structures without enough leaves, enforces durability stop-at-1, and respects claims", () => {
    const cabin = new Map<string, string>();
    for (let y = 64; y <= 68; y++) {
      cabin.set(`0,${y},0`, "minecraft:oak_log");
    }
    cabin.set("0,69,0", "minecraft:oak_leaves"); // Only 1 leaf (< minLeaves=2)

    const cabinRes = planTreeCapitator({
      origin: { x: 0, y: 64, z: 0 },
      toolDurabilityRemaining: 50,
      getBlockType: (p) => cabin.get(key(p)),
      canModify: () => true
    });
    expect(cabinRes).toEqual([]);

    // Add second leaf -> becomes valid tree
    cabin.set("1,68,0", "minecraft:oak_leaves");

    // Durability = 1 -> stops immediately
    expect(
      planTreeCapitator({
        origin: { x: 0, y: 64, z: 0 },
        toolDurabilityRemaining: 1,
        getBlockType: (p) => cabin.get(key(p)),
        canModify: () => true
      })
    ).toEqual([]);

    // Durability = 4 -> capped at 3 logs
    const capped = planTreeCapitator({
      origin: { x: 0, y: 64, z: 0 },
      toolDurabilityRemaining: 4,
      getBlockType: (p) => cabin.get(key(p)),
      canModify: () => true
    });
    expect(capped).toHaveLength(3);

    // Claim guard blocks logs at y >= 66
    const claimed = planTreeCapitator({
      origin: { x: 0, y: 64, z: 0 },
      toolDurabilityRemaining: 50,
      getBlockType: (p) => cabin.get(key(p)),
      canModify: (p) => p.y < 66
    });
    expect(claimed).toEqual([
      { x: 0, y: 64, z: 0 },
      { x: 0, y: 65, z: 0 }
    ]);
  });
});

describe("CropHarvest", () => {
  it("matches mature states for wheat, carrots, potatoes, beetroot, nether_wart, sweet_berry_bush, and cocoa", () => {
    expect(getMatureCropHarvestSpec("minecraft:wheat", { growth: 6 })).toBeUndefined();
    expect(getMatureCropHarvestSpec("minecraft:wheat", { growth: 7 })).toMatchObject({
      stateName: "growth",
      resetValue: 0,
      seedItemId: "minecraft:wheat_seeds"
    });

    expect(getMatureCropHarvestSpec("minecraft:carrots", { growth: 7 })?.resetValue).toBe(0);
    expect(getMatureCropHarvestSpec("minecraft:potatoes", { growth: 7 })?.resetValue).toBe(0);
    expect(getMatureCropHarvestSpec("minecraft:beetroot", { growth: 6 })).toBeUndefined();
    expect(getMatureCropHarvestSpec("minecraft:beetroot", { growth: 7 })?.resetValue).toBe(0);

    expect(getMatureCropHarvestSpec("minecraft:nether_wart", { age: 2 })).toBeUndefined();
    expect(getMatureCropHarvestSpec("minecraft:nether_wart", { age: 3 })).toMatchObject({
      stateName: "age",
      resetValue: 0,
      seedItemId: "minecraft:nether_wart"
    });

    expect(getMatureCropHarvestSpec("minecraft:sweet_berry_bush", { growth: 1 })).toBeUndefined();
    const berrySpec = getMatureCropHarvestSpec("minecraft:sweet_berry_bush", { growth: 2 });
    expect(berrySpec).toMatchObject({
      stateName: "growth",
      resetValue: 1
    });
    expect(berrySpec?.seedItemId).toBeUndefined();
    expect(getMatureCropHarvestSpec("minecraft:sweet_berry_bush", { growth: 3 })?.resetValue).toBe(1);

    expect(getMatureCropHarvestSpec("minecraft:cocoa", { age: 1, direction: 2 })).toBeUndefined();
    expect(getMatureCropHarvestSpec("minecraft:cocoa", { age: 2, direction: 2 })).toMatchObject({
      stateName: "age",
      resetValue: 0,
      seedItemId: "minecraft:cocoa_beans"
    });
  });

  it("deducts 1 replant seed from drops and drops zero-count entries", () => {
    const wheatHarvest = deductReplantSeed(
      [
        { itemId: "minecraft:wheat", count: 1 },
        { itemId: "minecraft:wheat_seeds", count: 1 }
      ],
      "minecraft:wheat_seeds"
    );
    expect(wheatHarvest).toEqual([{ itemId: "minecraft:wheat", count: 1 }]);

    const carrotHarvest = deductReplantSeed(
      [{ itemId: "minecraft:carrot", count: 4 }],
      "minecraft:carrot"
    );
    expect(carrotHarvest).toEqual([{ itemId: "minecraft:carrot", count: 3 }]);

    const berryHarvest = deductReplantSeed(
      [{ itemId: "minecraft:sweet_berries", count: 3 }],
      undefined
    );
    expect(berryHarvest).toEqual([{ itemId: "minecraft:sweet_berries", count: 3 }]);
  });
});

import type { Player, Vector3 } from "@minecraft/server";

export function detectBiomeId(player: Player): string | undefined {
  const dim = player.dimension as {
    getBiome?: (location: Vector3) => { id: string } | undefined;
    getBlock: (location: Vector3) => { typeId: string } | undefined;
  };
  if (typeof dim.getBiome === "function") {
    try {
      return dim.getBiome(player.location)?.id;
    } catch {
      return undefined;
    }
  }

  // Fallback for @minecraft/server 2.2.0 (Bedrock 1.21.114): detect custom biomes by signature blocks
  const bx = Math.floor(player.location.x);
  const by = Math.floor(player.location.y);
  const bz = Math.floor(player.location.z);
  let hasBirchLog = false;
  let hasFloweringAzaleaLeaves = false;
  let hasRedSand = false;
  let hasTerracotta = false;

  for (const dx of [-4, 0, 4]) {
    for (const dz of [-4, 0, 4]) {
      for (const dy of [-3, -2, -1, 0, 2, 4, 6]) {
        try {
          const block = dim.getBlock({ x: bx + dx, y: by + dy, z: bz + dz });
          if (!block) {
            continue;
          }
          const id = block.typeId;
          if (id === "livingrealms:maple_log" || id === "livingrealms:maple_leaves") {
            return "livingrealms:autumn_maple_grove";
          }
          if (id === "livingrealms:sakura_log" || id === "livingrealms:sakura_leaves") {
            return "livingrealms:sakura_blossom_meadow";
          }
          if (id === "livingrealms:cypress_log" || id === "livingrealms:cypress_leaves") {
            return "livingrealms:cypress_bayou";
          }
          if (id === "livingrealms:frostpine_log" || id === "livingrealms:frostpine_leaves") {
            return "livingrealms:frostpine_taiga";
          }
          if (id === "livingrealms:cottage_lavender_brick" || id === "livingrealms:cottage_limestone") {
            return "livingrealms:lavender_highlands";
          }
          if (id === "livingrealms:adobe_stucco" || id === "livingrealms:adobe_sun_brick") {
            return "livingrealms:sunstone_canyon";
          }
          if (id === "minecraft:birch_log") {
            hasBirchLog = true;
          } else if (id === "minecraft:azalea_leaves_flowered") {
            hasFloweringAzaleaLeaves = true;
          } else if (id === "minecraft:red_sand") {
            hasRedSand = true;
          } else if (id === "minecraft:hardened_clay") {
            hasTerracotta = true;
          }
        } catch {
          // ignore unloaded blocks
        }
      }
    }
  }

  if (hasBirchLog && hasFloweringAzaleaLeaves) {
    return "livingrealms:lavender_highlands";
  }
  if (hasRedSand && hasTerracotta) {
    return "livingrealms:sunstone_canyon";
  }
  return undefined;
}

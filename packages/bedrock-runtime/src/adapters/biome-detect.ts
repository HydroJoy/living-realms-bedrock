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

  // Fallback for @minecraft/server 2.2.0 (Bedrock 1.21.114): detect Autumn Maple Grove by nearby maple blocks
  const bx = Math.floor(player.location.x);
  const by = Math.floor(player.location.y);
  const bz = Math.floor(player.location.z);
  for (const dx of [-4, 0, 4]) {
    for (const dz of [-4, 0, 4]) {
      for (const dy of [0, 2, 4, 6]) {
        try {
          const block = dim.getBlock({ x: bx + dx, y: by + dy, z: bz + dz });
          if (
            block &&
            (block.typeId === "livingrealms:maple_log" ||
              block.typeId === "livingrealms:maple_leaves")
          ) {
            return "livingrealms:autumn_maple_grove";
          }
        } catch {
          // ignore unloaded blocks
        }
      }
    }
  }
  return undefined;
}

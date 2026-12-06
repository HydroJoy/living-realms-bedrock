import type { Vec3 } from "../ftb/ultimine.js";

const AXE_ITEM_IDS = new Set([
  "minecraft:wooden_axe",
  "minecraft:stone_axe",
  "minecraft:iron_axe",
  "minecraft:golden_axe",
  "minecraft:diamond_axe",
  "minecraft:netherite_axe",
  "minecraft:copper_axe"
]);

const SPECIAL_LEAF_IDS = new Set([
  "minecraft:azalea_leaves",
  "minecraft:azalea_leaves_flowered",
  "minecraft:mangrove_leaves",
  "minecraft:cherry_leaves",
  "minecraft:nether_wart_block",
  "minecraft:warped_wart_block"
]);

const SPECIAL_LOG_IDS = new Set([
  "minecraft:crimson_stem",
  "minecraft:warped_stem",
  "minecraft:stripped_crimson_stem",
  "minecraft:stripped_warped_stem",
  "minecraft:crimson_hyphae",
  "minecraft:warped_hyphae",
  "minecraft:stripped_crimson_hyphae",
  "minecraft:stripped_warped_hyphae"
]);

const NEIGHBOR_OFFSETS_26: readonly Vec3[] = (() => {
  const offsets: Vec3[] = [];
  // Prefer orthogonal neighbors before diagonals for deterministic BFS expansion
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (dx === 0 && dy === 0 && dz === 0) {
          continue;
        }
        if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) === 1) {
          offsets.push({ x: dx, y: dy, z: dz });
        }
      }
    }
  }
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) >= 2) {
          offsets.push({ x: dx, y: dy, z: dz });
        }
      }
    }
  }
  return offsets;
})();

function posKey(pos: Vec3): string {
  return `${pos.x},${pos.y},${pos.z}`;
}

export function isLogBlock(typeId: string): boolean {
  if (typeof typeId !== "string") {
    return false;
  }
  const normalized = typeId.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  if (SPECIAL_LOG_IDS.has(normalized)) {
    return true;
  }
  if (normalized.startsWith("minecraft:")) {
    return normalized.endsWith("_log") || normalized.endsWith("_wood");
  }
  if (normalized.startsWith("livingrealms:")) {
    return normalized.endsWith("_log");
  }
  return false;
}

export function isLeafBlock(typeId: string): boolean {
  if (typeof typeId !== "string") {
    return false;
  }
  const normalized = typeId.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  if (SPECIAL_LEAF_IDS.has(normalized)) {
    return true;
  }
  if (normalized.startsWith("minecraft:") || normalized.startsWith("livingrealms:")) {
    return normalized.endsWith("_leaves");
  }
  return false;
}

export function isAxeItem(typeId: string | undefined): boolean {
  if (typeof typeId !== "string") {
    return false;
  }
  return AXE_ITEM_IDS.has(typeId.trim().toLowerCase());
}

export function planTreeCapitator(opts: {
  origin: Vec3;
  originTypeId?: string;
  maxLogs?: number;
  minLeaves?: number;
  toolDurabilityRemaining: number;
  getBlockType: (pos: Vec3) => string | undefined;
  canModify: (pos: Vec3) => boolean;
}): Vec3[] {
  if (
    !Number.isFinite(opts.origin.x) ||
    !Number.isFinite(opts.origin.y) ||
    !Number.isFinite(opts.origin.z) ||
    Number.isNaN(opts.toolDurabilityRemaining)
  ) {
    return [];
  }

  const maxLogsRaw = opts.maxLogs ?? 96;
  const minLeavesRaw = opts.minLeaves ?? 2;
  if (!Number.isFinite(maxLogsRaw) || !Number.isFinite(minLeavesRaw)) {
    return [];
  }

  const durabilityCap = Math.max(0, Math.floor(opts.toolDurabilityRemaining) - 1);
  const maxLogs = Math.max(0, Math.floor(maxLogsRaw));
  const cap = Math.min(maxLogs, durabilityCap);
  if (!Number.isFinite(cap) || cap <= 0) {
    return [];
  }

  const origin: Vec3 = {
    x: Math.floor(opts.origin.x) || 0,
    y: Math.floor(opts.origin.y) || 0,
    z: Math.floor(opts.origin.z) || 0
  };

  const resolvedOriginTypeId = opts.originTypeId ?? opts.getBlockType(origin);
  if (!resolvedOriginTypeId || !isLogBlock(resolvedOriginTypeId)) {
    return [];
  }
  if (!opts.canModify(origin)) {
    return [];
  }

  const normalizedOriginType = resolvedOriginTypeId.trim().toLowerCase();
  const modifiableLogs: Vec3[] = [origin];
  const visitedTree = new Set<string>([posKey(origin)]);
  const queue: Array<{ pos: Vec3; reachableModifiable: boolean }> = [
    { pos: origin, reachableModifiable: true }
  ];
  const adjacentLeaves = new Set<string>();
  let totalTreeLogs = 1;

  let head = 0;
  while (head < queue.length) {
    const { pos: current, reachableModifiable } = queue[head]!;
    head += 1;

    for (const offset of NEIGHBOR_OFFSETS_26) {
      const next: Vec3 = {
        x: current.x + offset.x,
        y: current.y + offset.y,
        z: current.z + offset.z
      };

      const dx = Math.abs(next.x - origin.x);
      const dz = Math.abs(next.z - origin.z);
      const dy = next.y - origin.y;
      if (dx > 8 || dz > 8 || dy < -2 || dy > 32) {
        continue;
      }

      const key = posKey(next);
      const blockType = opts.getBlockType(next);
      if (!blockType) {
        continue;
      }

      const normalizedBlockType = blockType.trim().toLowerCase();
      if (isLeafBlock(normalizedBlockType)) {
        adjacentLeaves.add(key);
        continue;
      }

      if (
        totalTreeLogs < maxLogs &&
        !visitedTree.has(key) &&
        normalizedBlockType === normalizedOriginType
      ) {
        visitedTree.add(key);
        totalTreeLogs += 1;
        const canMod = reachableModifiable && opts.canModify(next);
        if (canMod) {
          modifiableLogs.push(next);
        }
        queue.push({ pos: next, reachableModifiable: canMod });
      }
    }
  }

  const minLeaves = Math.max(0, Math.floor(minLeavesRaw));
  if (adjacentLeaves.size < minLeaves) {
    return [];
  }

  return modifiableLogs.slice(0, cap);
}

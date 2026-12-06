export type UltimineShape =
  | "shapeless"
  | "tunnel_3x3"
  | "corridor_1x2"
  | "stairs_up"
  | "stairs_down";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type CardinalFacing = "north" | "south" | "east" | "west";

const FACING_VECTORS: Record<CardinalFacing, { dx: number; dz: number }> = {
  north: { dx: 0, dz: -1 },
  south: { dx: 0, dz: 1 },
  east: { dx: 1, dz: 0 },
  west: { dx: -1, dz: 0 }
};

const ORTHOGONAL_AND_DIAGONAL_OFFSETS: readonly Vec3[] = (() => {
  const orthogonal: Vec3[] = [
    { x: 1, y: 0, z: 0 },
    { x: -1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: -1, z: 0 },
    { x: 0, y: 0, z: 1 },
    { x: 0, y: 0, z: -1 }
  ];
  const diagonals: Vec3[] = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        const manhattan = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
        if (manhattan >= 2) {
          diagonals.push({ x: dx, y: dy, z: dz });
        }
      }
    }
  }
  return [...orthogonal, ...diagonals];
})();

function posKey(pos: Vec3): string {
  return `${pos.x},${pos.y},${pos.z}`;
}

/**
 * Plans the deterministic list of block coordinates to break for an Ultimine operation.
 *
 * Durability stop-at-1 invariant:
 * `toolDurabilityRemaining` represents remaining durability before Ultimine breaks blocks.
 * At most `Math.max(0, toolDurabilityRemaining - 1)` blocks (starting with `origin`) are
 * returned so tool durability never drops below `1`. When `toolDurabilityRemaining <= 1`,
 * returns `[]`. Any coordinate where `!canModify(pos)` or `!isMatch(pos)` is pruned.
 */
export function planUltimineBlocks(opts: {
  origin: Vec3;
  shape: UltimineShape;
  maxBlocks: number;
  toolDurabilityRemaining: number;
  facing?: CardinalFacing;
  isMatch: (pos: Vec3) => boolean;
  canModify: (pos: Vec3) => boolean;
}): Vec3[] {
  if (
    !Number.isFinite(opts.maxBlocks) ||
    Number.isNaN(opts.toolDurabilityRemaining) ||
    !Number.isFinite(opts.origin.x) ||
    !Number.isFinite(opts.origin.y) ||
    !Number.isFinite(opts.origin.z)
  ) {
    return [];
  }

  const durabilityCap = Math.max(0, Math.floor(opts.toolDurabilityRemaining) - 1);
  const maxCap = Math.max(0, Math.floor(opts.maxBlocks));
  const cap = Math.min(maxCap, durabilityCap);

  if (!Number.isFinite(cap) || cap <= 0) {
    return [];
  }

  const origin: Vec3 = {
    x: Math.trunc(opts.origin.x) || 0,
    y: Math.trunc(opts.origin.y) || 0,
    z: Math.trunc(opts.origin.z) || 0
  };

  if (!opts.canModify(origin) || !opts.isMatch(origin)) {
    return [];
  }

  if (opts.shape === "shapeless") {
    return planShapelessBfs(origin, cap, opts.isMatch, opts.canModify);
  }

  const facing = opts.facing ?? "north";
  const candidates = buildDirectionalCandidates(origin, opts.shape, facing, cap);
  const result: Vec3[] = [];
  const seen = new Set<string>();

  for (const pos of candidates) {
    if (result.length >= cap) {
      break;
    }
    const key = posKey(pos);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (opts.canModify(pos) && opts.isMatch(pos)) {
      result.push(pos);
    }
  }

  return result;
}

function planShapelessBfs(
  origin: Vec3,
  cap: number,
  isMatch: (pos: Vec3) => boolean,
  canModify: (pos: Vec3) => boolean
): Vec3[] {
  const result: Vec3[] = [origin];
  const visited = new Set<string>([posKey(origin)]);
  const queue: Vec3[] = [origin];
  let head = 0;

  while (head < queue.length && result.length < cap) {
    const current = queue[head];
    head += 1;

    for (const offset of ORTHOGONAL_AND_DIAGONAL_OFFSETS) {
      if (result.length >= cap) {
        break;
      }
      const next: Vec3 = {
        x: current.x + offset.x,
        y: current.y + offset.y,
        z: current.z + offset.z
      };
      const key = posKey(next);
      if (visited.has(key)) {
        continue;
      }
      visited.add(key);

      if (!canModify(next) || !isMatch(next)) {
        continue;
      }

      result.push(next);
      queue.push(next);
    }
  }

  return result;
}

function buildDirectionalCandidates(
  origin: Vec3,
  shape: Exclude<UltimineShape, "shapeless">,
  facing: CardinalFacing,
  cap: number
): Vec3[] {
  const { dx, dz } = FACING_VECTORS[facing];
  const candidates: Vec3[] = [origin];

  if (shape === "tunnel_3x3") {
    // 3x3 plane perpendicular to facing direction, centered on origin.
    const perpX = dz !== 0 ? 1 : 0;
    const perpZ = dx !== 0 ? 1 : 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let side = -1; side <= 1; side++) {
        if (dy === 0 && side === 0) {
          continue;
        }
        candidates.push({
          x: origin.x + perpX * side,
          y: origin.y + dy,
          z: origin.z + perpZ * side
        });
      }
    }
    return candidates;
  }

  if (shape === "corridor_1x2") {
    for (let step = 0; step < cap; step++) {
      const baseX = origin.x + dx * step;
      const baseZ = origin.z + dz * step;
      if (step > 0) {
        candidates.push({ x: baseX, y: origin.y, z: baseZ });
      }
      candidates.push({ x: baseX, y: origin.y + 1, z: baseZ });
    }
    return candidates;
  }

  if (shape === "stairs_up") {
    for (let step = 0; step < cap; step++) {
      const x = origin.x + dx * step;
      const y = origin.y + step;
      const z = origin.z + dz * step;
      if (step > 0) {
        candidates.push({ x, y, z });
      }
      candidates.push({ x, y: y + 1, z });
    }
    return candidates;
  }

  // stairs_down
  for (let step = 0; step < cap; step++) {
    const x = origin.x + dx * step;
    const y = origin.y - step;
    const z = origin.z + dz * step;
    if (step > 0) {
      candidates.push({ x, y, z });
    }
    candidates.push({ x, y: y + 1, z });
  }
  return candidates;
}

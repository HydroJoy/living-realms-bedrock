import type { PokemonInstance, StatusCondition } from "./party-store.js";

function getStatusCatchBonus(status?: StatusCondition): number {
  if (status === "slp" || status === "frz") {
    return 2.0;
  }
  if (status === "brn" || status === "par" || status === "psn") {
    return 1.5;
  }
  return 1.0;
}

export function calculateCatchChance(
  target: PokemonInstance,
  speciesCatchRate: number,
  ballMultiplier: number
): number {
  if (
    !Number.isFinite(speciesCatchRate) ||
    !Number.isFinite(ballMultiplier) ||
    !Number.isFinite(target.maxHp) ||
    !Number.isFinite(target.hp) ||
    speciesCatchRate <= 0 ||
    ballMultiplier <= 0 ||
    target.maxHp <= 0
  ) {
    return 0;
  }

  if (ballMultiplier >= 255) {
    return 1;
  }

  const clampedHp = Math.max(0, Math.min(target.maxHp, target.hp));
  const hpFactor = (3 * target.maxHp - 2 * clampedHp) / (3 * target.maxHp);
  const statusBonus = getStatusCatchBonus(target.status);
  const modifiedRate = hpFactor * speciesCatchRate * ballMultiplier * statusBonus;
  const probability = modifiedRate / 255;

  return Math.max(0, Math.min(1, probability));
}

export function rollCatch(
  target: PokemonInstance,
  speciesCatchRate: number,
  ballMultiplier: number,
  rng: () => number = Math.random
): { caught: boolean; shakes: number; chance: number } {
  const chance = calculateCatchChance(target, speciesCatchRate, ballMultiplier);

  if (chance >= 1) {
    return { caught: true, shakes: 3, chance: 1 };
  }
  if (chance <= 0) {
    return { caught: false, shakes: 0, chance: 0 };
  }

  const rawRoll = rng();
  const roll = Number.isFinite(rawRoll) ? rawRoll : 0.5;
  const caught = roll < chance;
  if (caught) {
    return { caught: true, shakes: 3, chance };
  }

  const span = 1 - chance;
  const closeness = span > 0 ? Math.max(0, Math.min(1, (1 - roll) / span)) : 0;
  const shakes = Math.max(0, Math.min(2, Math.floor(closeness * 3)));
  return { caught: false, shakes, chance };
}

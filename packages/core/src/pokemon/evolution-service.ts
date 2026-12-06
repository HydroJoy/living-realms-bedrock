import { MOVES } from "./moves.generated.js";
import { computeStatsForLevel, type PokemonInstance } from "./party-store.js";
import { SPECIES_BY_ID } from "./species.generated.js";

export function findLevelEvolution(
  mon: PokemonInstance,
  opts?: { isNight?: boolean }
): string | undefined {
  const species = SPECIES_BY_ID[mon.speciesId];
  if (!species) {
    return undefined;
  }
  const friendship = mon.friendship ?? 50;
  for (const evo of species.evolutions) {
    if (evo.item) {
      continue;
    }
    if (!SPECIES_BY_ID[evo.targetId]) {
      continue;
    }
    if (evo.timeOfDay) {
      const wantNight = evo.timeOfDay === "night";
      if ((opts?.isNight ?? false) !== wantNight) {
        continue;
      }
    }
    const levelOk = evo.level === undefined || mon.level >= evo.level;
    const friendshipOk = evo.friendship === undefined || friendship >= evo.friendship;
    if (levelOk && friendshipOk && (evo.level !== undefined || evo.friendship !== undefined)) {
      return evo.targetId;
    }
  }
  return undefined;
}

export function findItemEvolution(
  mon: PokemonInstance,
  itemId: string
): string | undefined {
  const species = SPECIES_BY_ID[mon.speciesId];
  if (!species) {
    return undefined;
  }
  const norm = itemId.includes(":") ? itemId.trim().toLowerCase() : `livingrealms:${itemId.trim().toLowerCase()}`;
  for (const evo of species.evolutions) {
    if (evo.item && evo.item.toLowerCase() === norm && SPECIES_BY_ID[evo.targetId]) {
      return evo.targetId;
    }
  }
  return undefined;
}

export function evolvePokemon(
  mon: PokemonInstance,
  targetSpeciesId: string
): PokemonInstance {
  const target = SPECIES_BY_ID[targetSpeciesId];
  if (!target) {
    throw new Error(`Cannot evolve into unknown species: "${targetSpeciesId}"`);
  }
  const oldMaxHp = Math.max(1, mon.maxHp);
  const hpRatio = mon.hp > 0 ? mon.hp / oldMaxHp : 0;
  const stats = computeStatsForLevel(target, mon.level);
  const nextHp = mon.hp > 0 ? Math.max(1, Math.min(stats.maxHp, Math.round(stats.maxHp * hpRatio))) : 0;

  const nextMoves = mon.moves.map((m) => ({ ...m }));
  const known = new Set(nextMoves.map((m) => m.moveId));
  for (const entry of target.learnset) {
    if (entry.level <= mon.level && !known.has(entry.moveId) && MOVES[entry.moveId]) {
      if (nextMoves.length < 4) {
        const def = MOVES[entry.moveId];
        nextMoves.push({ moveId: def.id, pp: def.pp, maxPp: def.pp });
        known.add(entry.moveId);
      }
    }
  }

  return {
    ...mon,
    speciesId: target.id,
    hp: nextHp,
    maxHp: stats.maxHp,
    atk: stats.atk,
    def: stats.def,
    spa: stats.spa,
    spd: stats.spd,
    spe: stats.spe,
    moves: nextMoves
  };
}

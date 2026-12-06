import { MOVES, type MoveDef } from "./moves.generated.js";
import type { PokemonInstance, StatusCondition } from "./party-store.js";
import { SPECIES_BY_ID } from "./species.generated.js";
import { getTypeMultiplier } from "./type-chart.js";

export const STRUGGLE_MOVE: MoveDef = {
  id: "struggle",
  name: "Struggle",
  type: "Normal",
  category: "Physical",
  power: 50,
  accuracy: 100,
  pp: 1,
  priority: 0
};

export function createInitialStages(): Record<string, number> {
  return {
    atk: 0,
    def: 0,
    spa: 0,
    spd: 0,
    spe: 0,
    accuracy: 0,
    evasion: 0
  };
}

export function clampStage(stage: number): number {
  return Math.max(-6, Math.min(6, Math.trunc(stage)));
}

export function statStageMultiplier(stage: number): number {
  const s = clampStage(stage);
  return s >= 0 ? (2 + s) / 2 : 2 / (2 - s);
}

export function accuracyStageMultiplier(stage: number): number {
  const s = clampStage(stage);
  return s >= 0 ? (3 + s) / 3 : 3 / (3 - s);
}

export function getDisplayName(mon: PokemonInstance): string {
  if (mon.nickname && mon.nickname.trim().length > 0) {
    return mon.nickname;
  }
  return SPECIES_BY_ID[mon.speciesId]?.name ?? mon.speciesId;
}

export function getEffectiveSpeed(
  mon: PokemonInstance,
  stages: Record<string, number>
): number {
  let spe = mon.spe * statStageMultiplier(stages.spe ?? 0);
  if (mon.status === "par") {
    spe *= 0.5;
  }
  return spe;
}

export function canInflictStatus(
  target: PokemonInstance,
  status: StatusCondition
): boolean {
  if (target.status !== undefined || target.hp <= 0) {
    return false;
  }
  const species = SPECIES_BY_ID[target.speciesId];
  if (!species) {
    return true;
  }
  const types = [
    species.primaryType.toLowerCase(),
    species.secondaryType?.toLowerCase()
  ];
  if (status === "brn" && types.includes("fire")) return false;
  if (status === "par" && types.includes("electric")) return false;
  if (status === "frz" && types.includes("ice")) return false;
  if (status === "psn" && (types.includes("poison") || types.includes("steel"))) {
    return false;
  }
  return true;
}

export function statusLabel(status: StatusCondition): string {
  switch (status) {
    case "brn":
      return "burned";
    case "par":
      return "paralyzed";
    case "slp":
      return "put to sleep";
    case "psn":
      return "poisoned";
    case "frz":
      return "frozen solid";
  }
}

export function chooseFallbackOrMove(
  mon: PokemonInstance,
  rng: () => number
): { slot: { moveId: string; pp: number; maxPp: number } | undefined; def: MoveDef } {
  const available = mon.moves.filter(
    (m) => m.pp > 0 && MOVES[m.moveId] !== undefined
  );
  if (available.length === 0) {
    return { slot: undefined, def: STRUGGLE_MOVE };
  }
  const chosen =
    available.length === 1
      ? available[0]
      : available[Math.floor(rng() * available.length)];
  return { slot: chosen, def: MOVES[chosen.moveId] };
}

export function applyStatBoosts(
  statBoosts: Record<string, number>,
  attackerStages: Record<string, number>,
  defenderStages: Record<string, number>,
  atkName: string,
  defName: string,
  logs: string[]
): void {
  const entries = Object.entries(statBoosts);
  const hasPositiveBoost = entries.some(([, delta]) => delta > 0);
  const targetStages = hasPositiveBoost ? attackerStages : defenderStages;
  const targetName = hasPositiveBoost ? atkName : defName;

  for (const [stat, delta] of entries) {
    const prev = targetStages[stat] ?? 0;
    const next = clampStage(prev + delta);
    targetStages[stat] = next;
    if (next > prev) {
      logs.push(`${targetName}'s ${stat.toUpperCase()} rose!`);
    } else if (next < prev) {
      logs.push(`${targetName}'s ${stat.toUpperCase()} fell!`);
    }
  }
}

export function executeCombatantMove(
  attacker: PokemonInstance,
  defender: PokemonInstance,
  attackerStages: Record<string, number>,
  defenderStages: Record<string, number>,
  moveSlot: { moveId: string; pp: number; maxPp: number } | undefined,
  move: MoveDef,
  atkPrefix: string,
  defPrefix: string,
  rng: () => number,
  logs: string[]
): void {
  const atkName = `${atkPrefix}${getDisplayName(attacker)}`;
  const defName = `${defPrefix}${getDisplayName(defender)}`;

  if (attacker.status === "slp") {
    if (rng() < 1 / 3) {
      delete attacker.status;
      logs.push(`${atkName} woke up!`);
    } else {
      logs.push(`${atkName} is fast asleep.`);
      return;
    }
  } else if (attacker.status === "frz") {
    if (move.type.toLowerCase() === "fire" || rng() < 0.2) {
      delete attacker.status;
      logs.push(`${atkName} thawed out!`);
    } else {
      logs.push(`${atkName} is frozen solid!`);
      return;
    }
  } else if (attacker.status === "par") {
    if (rng() < 0.25) {
      logs.push(`${atkName} is paralyzed! It can't move!`);
      return;
    }
  }

  if (moveSlot) {
    moveSlot.pp = Math.max(0, moveSlot.pp - 1);
  }

  logs.push(`${atkName} used ${move.name}!`);

  const netAccStage = clampStage(
    (attackerStages.accuracy ?? 0) - (defenderStages.evasion ?? 0)
  );
  const effectiveAccuracy = move.accuracy * accuracyStageMultiplier(netAccStage);
  if (effectiveAccuracy < 100) {
    if (rng() * 100 >= effectiveAccuracy) {
      logs.push(`${atkName}'s attack missed!`);
      return;
    }
  }

  if (move.category === "Status") {
    if (move.status) {
      const defSpecies = SPECIES_BY_ID[defender.speciesId];
      const statusImmuneByType =
        move.type.toLowerCase() === "electric" &&
        defSpecies !== undefined &&
        getTypeMultiplier(
          move.type,
          defSpecies.primaryType,
          defSpecies.secondaryType
        ) === 0;

      if (statusImmuneByType) {
        logs.push(`It doesn't affect ${defName}...`);
        return;
      }
      if (!canInflictStatus(defender, move.status)) {
        logs.push(`But it failed!`);
      } else {
        const statusRollPass =
          move.statusChance === undefined ||
          move.statusChance >= 100 ||
          rng() * 100 < move.statusChance;
        if (statusRollPass) {
          defender.status = move.status;
          logs.push(`${defName} was ${statusLabel(move.status)}!`);
        }
      }
    }

    if (move.statBoosts) {
      applyStatBoosts(
        move.statBoosts,
        attackerStages,
        defenderStages,
        atkName,
        defName,
        logs
      );
    }
    return;
  }

  const defSpecies = SPECIES_BY_ID[defender.speciesId];
  const typeMult = defSpecies
    ? getTypeMultiplier(move.type, defSpecies.primaryType, defSpecies.secondaryType)
    : 1;

  if (typeMult === 0) {
    logs.push(`It doesn't affect ${defName}...`);
    return;
  }

  const isCrit = rng() < 1 / 24;
  const critMult = isCrit ? 1.5 : 1;

  const isPhysical = move.category === "Physical";
  const atkStageRaw = isPhysical
    ? (attackerStages.atk ?? 0)
    : (attackerStages.spa ?? 0);
  const defStageRaw = isPhysical
    ? (defenderStages.def ?? 0)
    : (defenderStages.spd ?? 0);

  const atkStage = isCrit ? Math.max(0, atkStageRaw) : atkStageRaw;
  const defStage = isCrit ? Math.min(0, defStageRaw) : defStageRaw;

  let effectiveAtk =
    (isPhysical ? attacker.atk : attacker.spa) * statStageMultiplier(atkStage);
  if (isPhysical && attacker.status === "brn") {
    effectiveAtk *= 0.5;
  }

  const effectiveDef =
    (isPhysical ? defender.def : defender.spd) * statStageMultiplier(defStage);

  const atkSpecies = SPECIES_BY_ID[attacker.speciesId];
  const moveTypeLower = move.type.toLowerCase();
  const isStab =
    atkSpecies !== undefined &&
    (atkSpecies.primaryType.toLowerCase() === moveTypeLower ||
      atkSpecies.secondaryType?.toLowerCase() === moveTypeLower);
  const stab = isStab ? 1.5 : 1;

  const power = move.power > 0 ? move.power : 60;
  const levelFactor = Math.floor((2 * attacker.level) / 5) + 2;
  const baseDamage =
    Math.floor((levelFactor * power * (effectiveAtk / Math.max(1, effectiveDef))) / 50) +
    2;
  const randomFactor = 0.85 + rng() * 0.15;
  const damage = Math.max(
    1,
    Math.floor(baseDamage * stab * typeMult * critMult * randomFactor)
  );

  defender.hp = Math.max(0, defender.hp - damage);

  if (isCrit) {
    logs.push("A critical hit!");
  }
  if (typeMult > 1) {
    logs.push("It's super effective!");
  } else if (typeMult < 1) {
    logs.push("It's not very effective...");
  }

  if (defender.hp > 0) {
    if (moveTypeLower === "fire" && defender.status === "frz") {
      delete defender.status;
      logs.push(`${defName} thawed out!`);
    }
    if (move.status && canInflictStatus(defender, move.status)) {
      const statusChance = move.statusChance ?? 100;
      if (statusChance >= 100 || rng() * 100 < statusChance) {
        defender.status = move.status;
        logs.push(`${defName} was ${statusLabel(move.status)}!`);
      }
    }
    if (move.statBoosts) {
      applyStatBoosts(
        move.statBoosts,
        attackerStages,
        defenderStages,
        atkName,
        defName,
        logs
      );
    }
  }
}

export function applyEndOfTurnStatus(
  mon: PokemonInstance,
  prefix: string,
  logs: string[]
): void {
  if (mon.hp <= 0 || !mon.status) {
    return;
  }
  const name = `${prefix}${getDisplayName(mon)}`;
  if (mon.status === "brn") {
    const chip = Math.max(1, Math.floor(mon.maxHp / 16));
    mon.hp = Math.max(0, mon.hp - chip);
    logs.push(`${name} was hurt by its burn!`);
  } else if (mon.status === "psn") {
    const chip = Math.max(1, Math.floor(mon.maxHp / 8));
    mon.hp = Math.max(0, mon.hp - chip);
    logs.push(`${name} was hurt by poison!`);
  }
}

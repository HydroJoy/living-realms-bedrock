import { SPECIES_BY_ID, type SpeciesDef } from "../pokemon/species.generated.js";

export interface JadeEntityInput {
  typeId: string;
  nameTag?: string;
  hp?: number;
  maxHp?: number;
  isCompanion?: boolean;
  isShiny?: boolean;
  level?: number;
  villagerTier?: string;
  villagerPoints?: number;
  trainerTitle?: string;
  trainerSpecialty?: string;
}

export interface JadeBlockInput {
  typeId: string;
  states?: Record<string, string | number | boolean>;
  claimedByTeam?: string;
  graveOwner?: string;
  graveItemCount?: number;
  graveXp?: number;
  waystoneName?: string;
}

function titleCaseWords(slug: string): string {
  return slug
    .split(/[_\s]+/)
    .filter((w) => w.length > 0)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

export function humanizeIdentifier(typeId: string): {
  displayName: string;
  sourcePack: string;
} {
  const colonIdx = typeId.indexOf(":");
  const ns = colonIdx >= 0 ? typeId.slice(0, colonIdx) : "minecraft";
  const rawSlug = colonIdx >= 0 ? typeId.slice(colonIdx + 1) : typeId;
  const cleanSlug = rawSlug.startsWith("mon_") ? rawSlug.slice(4) : rawSlug;

  const sourcePack =
    ns === "livingrealms"
      ? "Living Realms"
      : ns === "minecraft"
        ? "Minecraft"
        : titleCaseWords(ns);

  return {
    displayName: titleCaseWords(cleanSlug),
    sourcePack
  };
}

export function formatEvolutionHint(species: SpeciesDef): string | undefined {
  if (!species.evolutions || species.evolutions.length === 0) {
    return undefined;
  }
  const hints: string[] = [];
  for (const evo of species.evolutions.slice(0, 2)) {
    const targetName = SPECIES_BY_ID[evo.targetId]?.name ?? titleCaseWords(evo.targetId);
    const reqParts: string[] = [];
    if (evo.item) {
      reqParts.push(humanizeIdentifier(evo.item).displayName);
    } else if (typeof evo.level === "number") {
      reqParts.push(`Lv.${evo.level}`);
    } else if (typeof evo.friendship === "number") {
      reqParts.push("Friendship");
    }
    if (evo.timeOfDay) {
      reqParts.push(evo.timeOfDay === "day" ? "Day" : "Night");
    }
    hints.push(reqParts.length > 0 ? `${targetName} (${reqParts.join(" ")})` : targetName);
  }
  return hints.join(", ");
}

function formatHpPart(hp?: number, maxHp?: number): string | undefined {
  if (typeof hp !== "number" || typeof maxHp !== "number" || maxHp <= 0) {
    return undefined;
  }
  return `${Math.max(0, Math.ceil(hp))}/${Math.ceil(maxHp)}`;
}

export function formatJadeEntityTooltip(input: JadeEntityInput): string {
  const hpText = formatHpPart(input.hp, input.maxHp);

  if (input.typeId.startsWith("livingrealms:mon_")) {
    const speciesId = input.typeId.slice("livingrealms:mon_".length);
    const sp = SPECIES_BY_ID[speciesId];
    if (sp) {
      const levelText = typeof input.level === "number" ? ` §eLv.${input.level}§r` : "";
      const shinyText = input.isShiny ? " §6[Shiny]§r" : "";
      const roleText = input.isCompanion ? " §a[Companion]§r" : " §7[Wild]§r";
      const line1 = `§f§l${sp.name}§r${levelText}${shinyText}${roleText}`;

      const types = sp.secondaryType ? `${sp.primaryType} / ${sp.secondaryType}` : sp.primaryType;
      const line2 = `§b${types}§r${hpText ? `  §cHP ${hpText}§r` : ""}  §7Catch ${sp.catchRate}`;

      const lines = [line1, line2];
      const evoHint = formatEvolutionHint(sp);
      if (evoHint) {
        lines.push(`§aEvolves: ${evoHint}§r`);
      }
      lines.push("§9§oLiving Realms");
      return lines.join("\n");
    }
  }

  if (input.typeId === "livingrealms:npc_nurse" || input.typeId === "livingrealms:npc_nurse_joy") {
    return ["§f§lNurse Joy§r", "§aRight-click to heal party§r", "§9§oLiving Realms"].join("\n");
  }
  if (input.typeId === "livingrealms:npc_trainer") {
    const title =
      input.nameTag && input.nameTag.trim().length > 0
        ? input.nameTag.trim()
        : "Pokemon Trainer";
    const lines = [`§f§l${title}§r`];
    if (input.trainerTitle || input.trainerSpecialty) {
      const sub = [input.trainerTitle, input.trainerSpecialty].filter(Boolean).join(" | ");
      lines.push(`§e${sub}§r`);
    }
    lines.push("§aRight-click to battle§r", "§9§oLiving Realms");
    return lines.join("\n");
  }
  if (input.typeId === "livingrealms:npc_gym_leader") {
    const title =
      input.nameTag && input.nameTag.trim().length > 0
        ? input.nameTag.trim()
        : "Gym Leader";
    const lines = [`§f§l${title}§r`];
    if (input.trainerTitle || input.trainerSpecialty) {
      const sub = [input.trainerTitle, input.trainerSpecialty].filter(Boolean).join(" | ");
      lines.push(`§6${sub}§r`);
    } else {
      lines.push("§6Gym Leader§r");
    }
    lines.push("§aRight-click to challenge§r", "§9§oLiving Realms");
    return lines.join("\n");
  }
  if (input.typeId === "livingrealms:npc_traveler") {
    const title =
      input.nameTag && input.nameTag.trim().length > 0
        ? input.nameTag.trim()
        : "Safari Scout";
    const specialty =
      input.trainerSpecialty && input.trainerSpecialty.trim().length > 0
        ? input.trainerSpecialty.trim()
        : "Balls, Stones & Mystery Eggs";
    return [
      `§f§l${title}§r`,
      `§e${specialty}§r`,
      "§9§oLiving Realms"
    ].join("\n");
  }
  if (input.typeId === "livingrealms:npc_villager") {
    const lines = ["§f§lLiving Villager§r"];
    if (hpText) {
      lines.push(`§cHP ${hpText}§r`);
    }
    if (input.villagerTier !== undefined && input.villagerPoints !== undefined) {
      lines.push(`§aFriendship: ${input.villagerTier} (${input.villagerPoints} pts)§r`);
    }
    lines.push("§9§oLiving Realms");
    return lines.join("\n");
  }

  const { displayName, sourcePack } = humanizeIdentifier(input.typeId);
  const title = input.nameTag && input.nameTag.trim().length > 0 ? input.nameTag.trim() : displayName;
  const lines = [`§f§l${title}§r`];
  if (hpText) {
    lines.push(`§cHP ${hpText}§r`);
  }
  lines.push(`§9§o${sourcePack}`);
  return lines.join("\n");
}

function formatCropOrBlockDetail(input: JadeBlockInput): string | undefined {
  if (input.typeId === "livingrealms:pc_terminal") {
    return "§b6x30 Pokemon PC Storage§r";
  }
  if (input.typeId === "livingrealms:healing_machine") {
    return "§aRight-click to heal party§r";
  }
  if (input.typeId === "livingrealms:architect_workbench") {
    return "§6Architectural Blueprint Converter§r";
  }
  if (input.typeId === "livingrealms:gravestone") {
    const lines: string[] = [];
    if (input.graveOwner) {
      lines.push(`§eOwner: ${input.graveOwner}§r`);
    }
    if (typeof input.graveItemCount === "number" || typeof input.graveXp === "number") {
      lines.push(`§7${input.graveItemCount ?? 0} stacks | ${input.graveXp ?? 0} XP§r`);
    }
    lines.push("§aRight-click or break to claim§r");
    return lines.join("\n");
  }
  if (input.typeId === "livingrealms:waystone") {
    if (input.waystoneName) {
      return [`§b${input.waystoneName}§r`, "§aRight-click to fast travel§r"].join("\n");
    }
    return "§aRight-click to activate or fast travel§r";
  }

  const states = input.states;
  if (!states) {
    return undefined;
  }

  if (typeof states.growth === "number") {
    const maxStage = input.typeId.includes("sweet_berry") ? 3 : 7;
    const pct = Math.min(100, Math.round((states.growth / maxStage) * 100));
    return pct >= 100 ? "§aMature (100%)§r" : `§aGrowth: ${pct}%§r`;
  }
  if (input.typeId === "minecraft:nether_wart" && typeof states.age === "number") {
    const pct = Math.min(100, Math.round((states.age / 3) * 100));
    return pct >= 100 ? "§aMature (100%)§r" : `§aGrowth: ${pct}%§r`;
  }
  if (typeof states.redstone_signal === "number" && states.redstone_signal > 0) {
    return `§cPower: ${states.redstone_signal}§r`;
  }
  return undefined;
}

export function formatJadeBlockTooltip(input: JadeBlockInput): string {
  const { displayName, sourcePack } = humanizeIdentifier(input.typeId);
  const lines = [`§f§l${displayName}§r`];
  const detail = formatCropOrBlockDetail(input);
  if (detail) {
    lines.push(detail);
  }
  if (input.claimedByTeam) {
    lines.push(`§eClaimed: ${input.claimedByTeam}§r`);
  }
  lines.push(`§9§o${sourcePack}`);
  return lines.join("\n");
}

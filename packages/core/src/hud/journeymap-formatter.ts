export type CompassDir = "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";

const YAW_DIRS: readonly CompassDir[] = ["S", "SW", "W", "NW", "N", "NE", "E", "SE"];
const BEARING_DIRS: readonly CompassDir[] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

export interface RadarPing {
  name: string;
  distance: number;
  dir: CompassDir;
}

export interface JourneyMapHudInput {
  x: number;
  y: number;
  z: number;
  yaw: number;
  dimensionId: string;
  timeOfDay: number;
  claimedByTeam?: string;
  nearestWaypoint?: RadarPing;
  deathWaypoint?: { distance: number; dir: CompassDir };
  shinyRadar?: RadarPing;
  monRadar?: RadarPing;
  playerRadar?: RadarPing;
}

export function getCompassDirection(yaw: number): CompassDir {
  if (!Number.isFinite(yaw)) return "S";
  const norm = ((yaw % 360) + 360) % 360;
  return YAW_DIRS[Math.round(norm / 45) % 8];
}

export function getBearingAndDistance(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number
): { distance: number; dir: CompassDir } {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const distance = Math.round(Math.hypot(dx, dz));
  if (distance === 0) {
    return { distance: 0, dir: "N" };
  }
  // Minecraft North is -Z, East is +X
  const deg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
  return {
    distance,
    dir: BEARING_DIRS[Math.round(deg / 45) % 8]
  };
}

export function formatClockTime(timeOfDay: number): string {
  const ticks = ((Math.floor(timeOfDay) % 24000) + 24000) % 24000;
  const totalMinutes = Math.floor((((ticks + 6000) % 24000) / 24000) * 1440);
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, "0");
  const mm = String(totalMinutes % 60).padStart(2, "0");
  const period = ticks >= 13000 && ticks <= 23000 ? "Night" : "Day";
  return `${hh}:${mm} ${period}`;
}

function formatDimensionLabel(dimId: string): string {
  const clean = dimId.replace(/^minecraft:/, "");
  if (clean === "nether") return "Nether";
  if (clean === "the_end") return "End";
  return "Overworld";
}

export function formatJourneyMapHud(input: JourneyMapHudInput): string {
  const xi = Math.floor(input.x);
  const yi = Math.floor(input.y);
  const zi = Math.floor(input.z);
  const compass = getCompassDirection(input.yaw);
  const line1 = `§f§lXYZ§r §b${xi} ${yi} ${zi}§r §e[${compass}]§r`;

  const dimLabel = formatDimensionLabel(input.dimensionId);
  const clock = formatClockTime(input.timeOfDay);
  const zoneBadge = input.claimedByTeam ? `§e${input.claimedByTeam}§r` : "§7Wild§r";
  const line2 = `§7${dimLabel} ${clock}§r | ${zoneBadge}`;

  const lines = [line1, line2];
  if (input.deathWaypoint) {
    lines.push(`§cDeath: ${input.deathWaypoint.distance}m ${input.deathWaypoint.dir}§r`);
  } else if (input.nearestWaypoint) {
    lines.push(
      `§a${input.nearestWaypoint.name}: ${input.nearestWaypoint.distance}m ${input.nearestWaypoint.dir}§r`
    );
  }

  if (input.shinyRadar) {
    lines.push(
      `§6§lSHINY ${input.shinyRadar.name} §f(${input.shinyRadar.distance}m ${input.shinyRadar.dir})§r`
    );
  } else if (input.monRadar) {
    lines.push(
      `§d${input.monRadar.name} §f(${input.monRadar.distance}m ${input.monRadar.dir})§r`
    );
  }

  if (input.playerRadar) {
    lines.push(
      `§b${input.playerRadar.name} §f(${input.playerRadar.distance}m ${input.playerRadar.dir})§r`
    );
  }

  return lines.join("\n");
}

export function classifyTerrainBlock(blockTypeId: string): string {
  const id = blockTypeId.toLowerCase();
  if (id.includes("water") || id.includes("ice") || id.includes("kelp")) {
    return "§9~";
  }
  if (id.includes("lava") || id.includes("magma") || id.includes("netherrack")) {
    return "§c*";
  }
  if (id.includes("sand")) {
    return "§e.";
  }
  if (id.includes("leaves") || id.includes("vine")) {
    return "§2#";
  }
  if (id.includes("grass") || id.includes("moss") || id.includes("fern") || id.includes("flower")) {
    return "§a#";
  }
  if (id.includes("snow")) {
    return "§f#";
  }
  if (id.includes("wood") || id.includes("log") || id.includes("plank")) {
    return "§6=";
  }
  if (
    id.includes("stone") ||
    id.includes("deepslate") ||
    id.includes("andesite") ||
    id.includes("granite") ||
    id.includes("diorite") ||
    id.includes("ore") ||
    id.includes("gravel")
  ) {
    return "§7#";
  }
  return "§8+";
}

export function renderTerrainMinimap(grid: string[][], facingDir: CompassDir): string {
  const rows = grid.map((row) => [...row]);
  if (rows.length > 0 && rows[0].length > 0) {
    const cy = Math.floor(rows.length / 2);
    const cx = Math.floor(rows[cy].length / 2);
    rows[cy][cx] = "§f§l@§r";
  }
  const mapBody = rows.map((row) => row.join("") + "§r").join("\n");
  return [
    `§e[N up | Facing ${facingDir}]§r`,
    mapBody,
    "§a#Grass §2#Tree §9~Water §e.Sand §7#Stone §f@You§r"
  ].join("\n");
}

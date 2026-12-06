import { describe, expect, it } from "vitest";
import {
  ChunkedPropertyStore,
  TeleportService,
  classifyTerrainBlock,
  formatClockTime,
  formatJourneyMapHud,
  getBearingAndDistance,
  getCompassDirection,
  renderTerrainMinimap,
  type KeyValueBackend
} from "../src/index.js";

function createMemoryBackend(): KeyValueBackend {
  const map = new Map<string, string>();
  return {
    get: (k) => map.get(k),
    set: (k, v) => {
      if (v === undefined) map.delete(k);
      else map.set(k, v);
    }
  };
}

describe("journeymap-formatter", () => {
  it("computes 8-way compass facing and relative bearing/distance", () => {
    expect(getCompassDirection(0)).toBe("S");
    expect(getCompassDirection(90)).toBe("W");
    expect(getCompassDirection(180)).toBe("N");
    expect(getCompassDirection(270)).toBe("E");
    expect(getCompassDirection(-90)).toBe("E");

    expect(getBearingAndDistance(0, 0, 0, -25)).toEqual({ distance: 25, dir: "N" });
    expect(getBearingAndDistance(10, 10, 40, 10)).toEqual({ distance: 30, dir: "E" });
    expect(getBearingAndDistance(0, 0, -10, 10)).toEqual({ distance: 14, dir: "SW" });
  });

  it("formats Minecraft tick clock cleanly", () => {
    expect(formatClockTime(0)).toBe("06:00 Day");
    expect(formatClockTime(6000)).toBe("12:00 Day");
    expect(formatClockTime(18000)).toBe("00:00 Night");
  });

  it("formats JourneyMap HUD prioritizing death waypoint and shiny radar", () => {
    const text = formatJourneyMapHud({
      x: 120.7,
      y: 64.2,
      z: -42.9,
      yaw: 180,
      dimensionId: "minecraft:overworld",
      timeOfDay: 6000,
      claimedByTeam: "Homestead",
      nearestWaypoint: { name: "Base", distance: 45, dir: "W" },
      deathWaypoint: { distance: 80, dir: "NW" },
      shinyRadar: { name: "Pikachu", distance: 19, dir: "NE" },
      monRadar: { name: "Bulbasaur", distance: 12, dir: "S" },
      playerRadar: { name: "Alex", distance: 34, dir: "E" }
    });
    expect(text).toContain("XYZ");
    expect(text).toContain("120 64 -43");
    expect(text).toContain("[N]");
    expect(text).toContain("Overworld 12:00 Day");
    expect(text).toContain("Homestead");
    expect(text).toContain("Death: 80m NW");
    expect(text).not.toContain("Base: 45m W");
    expect(text).toContain("SHINY Pikachu §f(19m NE)");
    expect(text).toContain("Alex §f(34m E)");

    const noDeath = formatJourneyMapHud({
      x: 0,
      y: 64,
      z: 0,
      yaw: 0,
      dimensionId: "nether",
      timeOfDay: 18000,
      nearestWaypoint: { name: "Portal", distance: 12, dir: "S" },
      monRadar: { name: "Litwick", distance: 15, dir: "W" }
    });
    expect(noDeath).toContain("Nether 00:00 Night");
    expect(noDeath).toContain("Wild");
    expect(noDeath).toContain("Portal: 12m S");
    expect(noDeath).toContain("Litwick §f(15m W)");
  });

  it("classifies terrain glyphs and renders an 11x11 minimap with player center", () => {
    expect(classifyTerrainBlock("minecraft:water")).toBe("§9~");
    expect(classifyTerrainBlock("livingrealms:maple_leaves")).toBe("§2#");
    expect(classifyTerrainBlock("minecraft:sand")).toBe("§e.");
    expect(classifyTerrainBlock("minecraft:grass_block")).toBe("§a#");
    expect(classifyTerrainBlock("minecraft:deepslate")).toBe("§7#");

    const grid = Array.from({ length: 5 }, () => Array.from({ length: 5 }, () => "§a#"));
    const rendered = renderTerrainMinimap(grid, "N");
    expect(rendered).toContain("[N up | Facing N]");
    expect(rendered).toContain("§f§l@§r");
    expect(rendered).toContain("@You");
  });

  it("persists recordDeath / getDeath / clearDeath in TeleportService", () => {
    const store = new ChunkedPropertyStore(createMemoryBackend());
    const svc = new TeleportService(store, 8);
    expect(svc.getDeath("p1")).toBeUndefined();
    svc.recordDeath("p1", { dimensionId: "overworld", x: 100, y: 65, z: -200 });
    expect(svc.getDeath("p1")).toEqual({ dimensionId: "overworld", x: 100, y: 65, z: -200 });

    const reloaded = new TeleportService(store, 8);
    expect(reloaded.getDeath("p1")).toEqual({ dimensionId: "overworld", x: 100, y: 65, z: -200 });
    reloaded.clearDeath("p1");
    expect(reloaded.getDeath("p1")).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import {
  ArchitectWorkbenchService,
  ChunkedPropertyStore,
  EventBus,
  TeamStore,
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

describe("architect-chisel & furniture theme", () => {
  it("cycles block variants within unlocked themes and unlocks furniture by default", () => {
    const store = new ChunkedPropertyStore(createMemoryBackend());
    const bus = new EventBus();
    const teams = new TeamStore(store);
    const arch = new ArchitectWorkbenchService(store, bus, teams);

    // Locked architectural theme rejects chiseling
    expect(arch.cycleChiselVariant("p1", "livingrealms:tudor_plaster").ok).toBe(false);

    // Unlocking Tudor enables cycling all 4 blocks cleanly in wrap-around order
    arch.unlockTheme("p1", "tudor");
    expect(arch.cycleChiselVariant("p1", "livingrealms:tudor_plaster")).toEqual({
      ok: true,
      nextBlockId: "livingrealms:tudor_beam",
      themeId: "tudor"
    });
    expect(arch.cycleChiselVariant("p1", "livingrealms:tudor_lantern")).toEqual({
      ok: true,
      nextBlockId: "livingrealms:tudor_plaster",
      themeId: "tudor"
    });

    // Cozy Trainer Furniture cycles without needing biome discovery unlock
    const furn = arch.cycleChiselVariant("p1", "livingrealms:pokeball_display_case");
    expect(furn).toEqual({
      ok: true,
      nextBlockId: "livingrealms:trainer_plush_shelf",
      themeId: "furniture"
    });
    expect(arch.cycleChiselVariant("p1", "minecraft:dirt").ok).toBe(false);
  });
});

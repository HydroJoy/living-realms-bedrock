import { describe, expect, it } from "vitest";
import {
  BackpackStore,
  ChunkedPropertyStore,
  EventBus,
  PORTABLE_CRAFT_RECIPES,
  hasChipInstalled,
  shouldVoidItem,
  tryAutoFeedFromBackpack,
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

describe("backpack-upgrades & 5 chips", () => {
  it("upgrades tiers sequentially from leather through netherite preserving stored items", () => {
    const store = new ChunkedPropertyStore(createMemoryBackend());
    const bus = new EventBus();
    const crafted: string[] = [];
    bus.on("BACKPACK_CRAFTED", (ev) => crafted.push(ev.tier));

    const backpacks = new BackpackStore(store, bus);
    const created = backpacks.createBackpack("leather", "p1");
    backpacks.savePage(created.uuid, 0, [{ typeId: "minecraft:diamond", amount: 5 }]);

    // Cannot downgrade or skip backward
    expect(backpacks.upgradeTier(created.uuid, "leather").ok).toBe(false);

    const ironRes = backpacks.upgradeTier(created.uuid, "iron");
    expect(ironRes.ok).toBe(true);
    expect(ironRes.pack?.pages).toHaveLength(1);
    expect(ironRes.pack?.pages[0]).toHaveLength(27);
    expect(ironRes.pack?.pages[0][0]).toEqual({ typeId: "minecraft:diamond", amount: 5 });

    const netheriteRes = backpacks.upgradeTier(created.uuid, "netherite");
    expect(netheriteRes.ok).toBe(true);
    expect(netheriteRes.pack?.pages).toHaveLength(4);
    expect(netheriteRes.pack?.pages[0][0]?.typeId).toBe("minecraft:diamond");
    expect(backpacks.setActivePage(created.uuid, 3)).toBe(true);
    expect(backpacks.load(created.uuid)?.activePage).toBe(3);
    expect(backpacks.setActivePage(created.uuid, 4)).toBe(false);
    expect(crafted).toEqual(["leather", "iron", "netherite"]);
  });

  it("installs all 5 chips using aliases and honors tier chip limits", () => {
    const backpacks = new BackpackStore(new ChunkedPropertyStore(createMemoryBackend()), new EventBus());
    const pack = backpacks.createBackpack("netherite", "p1");
    for (const alias of ["magnet", "autofeed", "crafting", "void_filter", "pokecare"]) {
      expect(backpacks.installChip(pack.uuid, alias)).toEqual({ ok: true });
    }
    const loaded = backpacks.load(pack.uuid)!;
    expect(hasChipInstalled(loaded, "livingrealms:magnet_chip")).toBe(true);
    expect(hasChipInstalled(loaded, "livingrealms:autofeed_chip")).toBe(true);
    expect(hasChipInstalled(loaded, "livingrealms:crafting_chip")).toBe(true);
    expect(hasChipInstalled(loaded, "livingrealms:void_filter_chip")).toBe(true);
    expect(hasChipInstalled(loaded, "livingrealms:pokecare_chip")).toBe(true);
    expect(backpacks.installChip(pack.uuid, "autofeed").ok).toBe(false);
  });

  it("auto-feeds highest hunger food when below threshold and decrements stack", () => {
    const backpacks = new BackpackStore(new ChunkedPropertyStore(createMemoryBackend()), new EventBus());
    const pack = backpacks.createBackpack("gold", "p1");
    backpacks.savePage(pack.uuid, 1, [
      { typeId: "minecraft:cookie", amount: 2 },
      { typeId: "minecraft:cooked_beef", amount: 1 }
    ]);

    // Without chip: does not feed
    expect(tryAutoFeedFromBackpack(backpacks.load(pack.uuid)!, 10)).toEqual({
      fed: false,
      hungerRestored: 0
    });

    backpacks.installChip(pack.uuid, "autofeed");
    const loaded = backpacks.load(pack.uuid)!;
    // Full hunger: does not feed
    expect(tryAutoFeedFromBackpack(loaded, 18).fed).toBe(false);

    const fed1 = tryAutoFeedFromBackpack(loaded, 12);
    expect(fed1).toEqual({ fed: true, hungerRestored: 8, itemId: "minecraft:cooked_beef" });
    expect(loaded.pages[1][1]).toBeNull();
  });

  it("voids junk in blacklist mode and protects whitelisted items in whitelist mode", () => {
    const backpacks = new BackpackStore(new ChunkedPropertyStore(createMemoryBackend()), new EventBus());
    const pack = backpacks.createBackpack("iron", "p1");
    backpacks.installChip(pack.uuid, "void_filter");

    // Default blacklist junk
    const loaded1 = backpacks.load(pack.uuid)!;
    expect(shouldVoidItem(loaded1, "minecraft:rotten_flesh")).toBe(true);
    expect(shouldVoidItem(loaded1, "minecraft:diamond")).toBe(false);

    // Custom whitelist
    backpacks.updateFilter(pack.uuid, "whitelist", ["minecraft:diamond", "minecraft:emerald"]);
    const loaded2 = backpacks.load(pack.uuid)!;
    expect(shouldVoidItem(loaded2, "minecraft:diamond")).toBe(false);
    expect(shouldVoidItem(loaded2, "minecraft:cobblestone")).toBe(true);
    expect(PORTABLE_CRAFT_RECIPES.length).toBeGreaterThanOrEqual(8);
  });
});

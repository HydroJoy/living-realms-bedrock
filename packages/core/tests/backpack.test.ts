import { describe, expect, it } from "vitest";
import { EventBus } from "../src/events/event-bus.js";
import {
  ChunkedPropertyStore,
  type KeyValueBackend
} from "../src/storage/chunked-property-store.js";
import { isBlockedNbtItem } from "../src/backpack/nbt-blocklist.js";
import {
  BACKPACK_TIER_CONFIG,
  BackpackStore,
  type BackpackData,
  type SerializedItem
} from "../src/backpack/backpack-store.js";
import { tryMagnetInsert } from "../src/backpack/magnet-chip.js";

function createMemoryStore(): {
  store: ChunkedPropertyStore;
  raw: Map<string, string>;
} {
  const raw = new Map<string, string>();
  const backend: KeyValueBackend = {
    get(key: string): string | undefined {
      return raw.get(key);
    },
    set(key: string, value: string | undefined): void {
      if (value === undefined) {
        raw.delete(key);
      } else {
        raw.set(key, value);
      }
    }
  };
  return { store: new ChunkedPropertyStore(backend), raw };
}

describe("isBlockedNbtItem", () => {
  it("blocks shulker boxes, bundles, books, maps, banners, trims, fireworks, mob buckets, and nested backpacks", () => {
    const blockedIds = [
      "minecraft:shulker_box",
      "minecraft:undyed_shulker_box",
      "minecraft:cyan_shulker_box",
      "minecraft:bundle",
      "minecraft:red_bundle",
      "minecraft:written_book",
      "minecraft:writable_book",
      "minecraft:filled_map",
      "minecraft:map",
      "minecraft:white_banner",
      "minecraft:flower_banner_pattern",
      "minecraft:coast_armor_trim_smithing_template",
      "minecraft:firework_rocket",
      "minecraft:firework_star",
      "minecraft:axolotl_bucket",
      "minecraft:tropical_fish_bucket",
      "minecraft:tadpole_bucket",
      "minecraft:pufferfish_bucket",
      "minecraft:salmon_bucket",
      "minecraft:cod_bucket",
      "livingrealms:leather_backpack",
      "livingrealms:netherite_backpack"
    ];

    for (const id of blockedIds) {
      const result = isBlockedNbtItem(id);
      expect(result.blocked, `expected ${id} to be blocked`).toBe(true);
      expect(result.reason).toBeTruthy();
    }
  });

  it("allows safe items including enchanted books, empty maps, upgrade templates, and regular buckets", () => {
    const allowedIds = [
      "minecraft:diamond",
      "minecraft:cobblestone",
      "minecraft:enchanted_book",
      "minecraft:book",
      "minecraft:empty_map",
      "minecraft:netherite_upgrade_smithing_template",
      "minecraft:water_bucket",
      "minecraft:lava_bucket",
      "minecraft:bucket",
      "livingrealms:magnet_chip"
    ];

    for (const id of allowedIds) {
      const result = isBlockedNbtItem(id);
      expect(result.blocked, `expected ${id} to be allowed`).toBe(false);
    }
  });

  it("handles case-insensitive whitespace-trimmed IDs, empty input, and non-string runtime input cleanly", () => {
    expect(isBlockedNbtItem("  MINECRAFT:SHULKER_BOX  ").blocked).toBe(true);
    expect(isBlockedNbtItem("LivingRealms:Gold_Backpack").blocked).toBe(true);
    expect(isBlockedNbtItem("minecraft:red_wall_banner").blocked).toBe(true);
    expect(isBlockedNbtItem("")).toEqual({ blocked: false });
    expect(isBlockedNbtItem(undefined as unknown as string)).toEqual({ blocked: false });
  });
});

describe("BackpackStore", () => {
  it("enforces <= 27 slots per page across all tiers and 1x18 for leather", () => {
    expect(BACKPACK_TIER_CONFIG.leather).toEqual({
      pages: 1,
      slotsPerPage: 18,
      maxChips: 1
    });
    expect(BACKPACK_TIER_CONFIG.iron).toEqual({
      pages: 1,
      slotsPerPage: 27,
      maxChips: 2
    });
    expect(BACKPACK_TIER_CONFIG.gold).toEqual({
      pages: 2,
      slotsPerPage: 27,
      maxChips: 3
    });
    expect(BACKPACK_TIER_CONFIG.diamond).toEqual({
      pages: 3,
      slotsPerPage: 27,
      maxChips: 4
    });
    expect(BACKPACK_TIER_CONFIG.netherite).toEqual({
      pages: 4,
      slotsPerPage: 27,
      maxChips: 5
    });

    for (const cfg of Object.values(BACKPACK_TIER_CONFIG)) {
      expect(cfg.slotsPerPage).toBeLessThanOrEqual(27);
    }
  });

  it("creates backpacks, persists them, and emits BACKPACK_CRAFTED", () => {
    const { store } = createMemoryStore();
    const bus = new EventBus();
    const craftedEvents: Array<{ playerId: string; tier: string }> = [];
    bus.on("BACKPACK_CRAFTED", (payload) => craftedEvents.push(payload));

    const backpacks = new BackpackStore(store, bus);
    const pack = backpacks.createBackpack("leather", "player-1", "bp-uuid-1");

    expect(pack.uuid).toBe("bp-uuid-1");
    expect(pack.ownerId).toBe("player-1");
    expect(pack.tier).toBe("leather");
    expect(pack.pages).toHaveLength(1);
    expect(pack.pages[0]).toHaveLength(18);
    expect(pack.chips).toEqual([]);
    expect(craftedEvents).toEqual([{ playerId: "player-1", tier: "leather" }]);

    const loaded = backpacks.load("bp-uuid-1");
    expect(loaded).toEqual(pack);

    const autoUuidPack = backpacks.createBackpack("iron", "player-2");
    expect(autoUuidPack.uuid.length).toBeGreaterThan(0);
    expect(backpacks.load(autoUuidPack.uuid)).toEqual(autoUuidPack);
    expect(() => backpacks.createBackpack("leather", "")).toThrow();
    expect(() => backpacks.createBackpack("leather", "player-1", "   ")).toThrow();
  });

  it("prevents duplicate-UUID concurrent access via acquireOpenLock and releaseOpenLock", () => {
    const { store } = createMemoryStore();
    const bus = new EventBus();
    const backpacks = new BackpackStore(store, bus);
    backpacks.createBackpack("iron", "player-1", "bp-lock-1");

    expect(backpacks.acquireOpenLock("bp-lock-1", "player-1")).toBe(true);
    // Same holder can re-acquire
    expect(backpacks.acquireOpenLock("bp-lock-1", "player-1")).toBe(true);
    // Concurrent different holder is rejected
    expect(backpacks.acquireOpenLock("bp-lock-1", "player-2")).toBe(false);
    // Non-holder cannot release the lock
    backpacks.releaseOpenLock("bp-lock-1", "player-2");
    expect(backpacks.acquireOpenLock("bp-lock-1", "player-2")).toBe(false);
    // Actual holder releases, then player-2 can acquire
    backpacks.releaseOpenLock("bp-lock-1", "player-1");
    expect(backpacks.acquireOpenLock("bp-lock-1", "player-2")).toBe(true);
  });

  it("strips blocked NBT items in savePage while persisting valid items", () => {
    const { store } = createMemoryStore();
    const bus = new EventBus();
    const backpacks = new BackpackStore(store, bus);
    backpacks.createBackpack("leather", "player-1", "bp-save-1");

    const diamond: SerializedItem = { typeId: "minecraft:diamond", amount: 12 };
    const shulker: SerializedItem = { typeId: "minecraft:shulker_box", amount: 1 };
    const nested: SerializedItem = { typeId: "livingrealms:iron_backpack", amount: 1 };
    const pickaxe: SerializedItem = {
      typeId: "minecraft:diamond_pickaxe",
      amount: 1,
      durabilityDamage: 15,
      enchantments: [{ id: "efficiency", level: 4 }]
    };

    const pageItems: Array<SerializedItem | null> = Array(18).fill(null);
    pageItems[0] = diamond;
    pageItems[1] = shulker;
    pageItems[2] = pickaxe;
    pageItems[3] = nested;

    const result = backpacks.savePage("bp-save-1", 0, pageItems);
    expect(result.saved).toBe(true);
    expect(result.rejectedItems).toEqual([shulker, nested]);

    const reloaded = backpacks.load("bp-save-1");
    expect(reloaded?.pages[0][0]).toEqual(diamond);
    expect(reloaded?.pages[0][1]).toBeNull();
    expect(reloaded?.pages[0][2]).toEqual(pickaxe);
    expect(reloaded?.pages[0][3]).toBeNull();
  });

  it("rejects out-of-range pageIndex or oversized slot arrays in savePage", () => {
    const { store } = createMemoryStore();
    const bus = new EventBus();
    const backpacks = new BackpackStore(store, bus);
    backpacks.createBackpack("leather", "player-1", "bp-bounds");

    expect(backpacks.savePage("bp-bounds", 1, [])).toEqual({
      saved: false,
      rejectedItems: []
    });
    expect(backpacks.savePage("bp-bounds", 0, Array(19).fill(null))).toEqual({
      saved: false,
      rejectedItems: []
    });
    expect(backpacks.savePage("missing-uuid", 0, [])).toEqual({
      saved: false,
      rejectedItems: []
    });
    expect(backpacks.savePage("bp-bounds", -1, [])).toEqual({
      saved: false,
      rejectedItems: []
    });
    expect(backpacks.savePage("bp-bounds", 0.5, [])).toEqual({
      saved: false,
      rejectedItems: []
    });
    // Short item arrays are padded to tier slotsPerPage (18 for leather)
    expect(backpacks.savePage("bp-bounds", 0, [{ typeId: "minecraft:apple", amount: 2 }])).toEqual({
      saved: true,
      rejectedItems: []
    });
    expect(backpacks.load("bp-bounds")?.pages[0]).toHaveLength(18);
  });

  it("enforces chip capacity limits and duplicates in installChip", () => {
    const { store } = createMemoryStore();
    const bus = new EventBus();
    const backpacks = new BackpackStore(store, bus);
    backpacks.createBackpack("leather", "player-1", "bp-chips");

    expect(backpacks.installChip("bp-chips", "livingrealms:magnet_chip")).toEqual({
      ok: true
    });
    const dupResult = backpacks.installChip("bp-chips", "livingrealms:magnet_chip");
    expect(dupResult.ok).toBe(false);

    const fullResult = backpacks.installChip("bp-chips", "livingrealms:pickup_filter_chip");
    expect(fullResult.ok).toBe(false);
    expect(backpacks.load("bp-chips")?.chips).toEqual(["livingrealms:magnet_chip"]);
  });

  it("rejects duplicate UUIDs in createBackpack, rejects whitespace lock holders, and treats magnet chip aliases as duplicates", () => {
    const { store } = createMemoryStore();
    const bus = new EventBus();
    const crafted: string[] = [];
    bus.on("BACKPACK_CRAFTED", (e) => crafted.push(e.tier));
    const backpacks = new BackpackStore(store, bus);

    backpacks.createBackpack("iron", "player-1", "  bp-dup  ");
    backpacks.savePage("bp-dup", 0, [{ typeId: "minecraft:diamond", amount: 5 }]);

    expect(() => backpacks.createBackpack("iron", "player-1", "bp-dup")).toThrow();
    expect(crafted).toEqual(["iron"]);
    expect(backpacks.load("  bp-dup  ")?.pages[0][0]).toEqual({
      typeId: "minecraft:diamond",
      amount: 5
    });

    expect(backpacks.acquireOpenLock("bp-dup", "   ")).toBe(false);
    expect(backpacks.acquireOpenLock("   ", "player-1")).toBe(false);
    expect(backpacks.acquireOpenLock("  bp-dup  ", "player-1")).toBe(true);
    expect(backpacks.acquireOpenLock("bp-dup", "player-2")).toBe(false);

    expect(backpacks.installChip("bp-dup", "magnet")).toEqual({ ok: true });
    expect(backpacks.installChip("bp-dup", "livingrealms:magnet_chip").ok).toBe(false);
  });

  it("sanitizes invalid zero-amount or blank-typeId slots to null in savePage and round-trips full 108-slot Netherite packs across chunks", () => {
    const { store, raw } = createMemoryStore();
    const bus = new EventBus();
    const backpacks = new BackpackStore(store, bus);

    backpacks.createBackpack("netherite", "player-1", "bp-netherite-full");
    const invalidRes = backpacks.savePage("bp-netherite-full", 0, [
      { typeId: "minecraft:emerald", amount: 0 },
      { typeId: "   ", amount: 4 },
      { typeId: "minecraft:diamond", amount: 3 }
    ]);
    expect(invalidRes).toEqual({ saved: true, rejectedItems: [] });
    expect(backpacks.load("bp-netherite-full")?.pages[0].slice(0, 3)).toEqual([
      null,
      null,
      { typeId: "minecraft:diamond", amount: 3 }
    ]);

    for (let p = 0; p < 4; p++) {
      const pageItems: Array<SerializedItem | null> = Array.from({ length: 27 }, (_, s) => ({
        typeId: "minecraft:netherite_sword",
        amount: 1,
        maxStackSize: 1,
        nameTag: `Relic Page ${p} Slot ${s} ${"x".repeat(80)}`,
        durabilityDamage: s,
        lore: ["Bound to Living Realms", `Tier Netherite P${p}S${s}`],
        enchantments: [
          { id: "sharpness", level: 5 },
          { id: "unbreaking", level: 3 },
          { id: "mending", level: 1 }
        ]
      }));
      expect(backpacks.savePage("bp-netherite-full", p, pageItems)).toEqual({
        saved: true,
        rejectedItems: []
      });
    }

    const metaRaw = raw.get("lr:backpack:bp-netherite-full:meta");
    expect(metaRaw).toBeDefined();
    expect(JSON.parse(metaRaw!).chunks).toBeGreaterThan(1);

    const reloaded = backpacks.load("bp-netherite-full");
    expect(reloaded?.pages).toHaveLength(4);
    expect(reloaded?.pages[3][26]?.durabilityDamage).toBe(26);
    expect(reloaded?.pages[3][26]?.enchantments).toHaveLength(3);
  });
});

describe("tryMagnetInsert", () => {
  function makeLeatherPack(overrides?: Partial<BackpackData>): BackpackData {
    return {
      uuid: "bp-mag-1",
      ownerId: "player-1",
      tier: "leather",
      activePage: 0,
      pages: [Array<SerializedItem | null>(18).fill(null)],
      chips: ["livingrealms:magnet_chip"],
      filterMode: "blacklist",
      filterList: [],
      ...overrides
    };
  }

  it("requires magnet or livingrealms:magnet_chip to be installed", () => {
    const pack = makeLeatherPack({ chips: [] });
    const res = tryMagnetInsert(pack, { typeId: "minecraft:iron_ingot", amount: 10 });
    expect(res.inserted).toBe(0);
    expect(res.remaining).toBe(10);

    const shortChipPack = makeLeatherPack({ chips: ["magnet"] });
    const res2 = tryMagnetInsert(shortChipPack, { typeId: "minecraft:iron_ingot", amount: 10 });
    expect(res2.inserted).toBe(10);
    expect(res2.remaining).toBe(0);
  });

  it("rejects blocked NBT items even with magnet chip installed", () => {
    const pack = makeLeatherPack();
    const res = tryMagnetInsert(pack, { typeId: "minecraft:bundle", amount: 1 });
    expect(res.inserted).toBe(0);
    expect(res.remaining).toBe(1);
    expect(res.blockedReason).toBeTruthy();
  });

  it("respects whitelist and blacklist filter modes", () => {
    const whitelistPack = makeLeatherPack({
      filterMode: "whitelist",
      filterList: ["minecraft:diamond"]
    });
    expect(tryMagnetInsert(whitelistPack, { typeId: "minecraft:cobblestone", amount: 8 })).toMatchObject({
      inserted: 0,
      remaining: 8
    });
    expect(tryMagnetInsert(whitelistPack, { typeId: "minecraft:diamond", amount: 3 })).toEqual({
      inserted: 3,
      remaining: 0
    });

    const blacklistPack = makeLeatherPack({
      filterMode: "blacklist",
      filterList: ["minecraft:cobblestone"]
    });
    expect(tryMagnetInsert(blacklistPack, { typeId: "minecraft:cobblestone", amount: 8 })).toMatchObject({
      inserted: 0,
      remaining: 8
    });
    expect(tryMagnetInsert(blacklistPack, { typeId: "minecraft:gold_ingot", amount: 5 })).toEqual({
      inserted: 5,
      remaining: 0
    });
  });

  it("merges partial stacks with matching metadata and avoids merging mismatched metadata", () => {
    const pack = makeLeatherPack();
    pack.pages[0][0] = null;
    pack.pages[0][1] = {
      typeId: "minecraft:iron_ingot",
      amount: 60,
      nameTag: "Special",
      lore: ["Line 1"],
      enchantments: [{ id: "unbreaking", level: 1 }]
    };
    pack.pages[0][2] = {
      typeId: "minecraft:iron_ingot",
      amount: 50
    };

    const res = tryMagnetInsert(pack, {
      typeId: "minecraft:iron_ingot",
      amount: 10,
      nameTag: "Special",
      lore: ["Line 1"],
      enchantments: [{ id: "unbreaking", level: 1 }]
    });

    expect(res).toEqual({ inserted: 10, remaining: 0 });
    // Merged 4 into slot 1 (up to 64), placed remaining 6 into slot 0 (first empty)
    expect(pack.pages[0][1]?.amount).toBe(64);
    expect(pack.pages[0][2]?.amount).toBe(50);
    expect(pack.pages[0][0]).toEqual({
      typeId: "minecraft:iron_ingot",
      amount: 6,
      nameTag: "Special",
      lore: ["Line 1"],
      enchantments: [{ id: "unbreaking", level: 1 }]
    });
  });

  it("respects Leather 18-slot cap and returns remaining overflow when full", () => {
    const pack = makeLeatherPack();
    for (let i = 0; i < 17; i++) {
      pack.pages[0][i] = { typeId: "minecraft:stone", amount: 64 };
    }
    pack.pages[0][17] = { typeId: "minecraft:emerald", amount: 60 };

    const res = tryMagnetInsert(pack, { typeId: "minecraft:emerald", amount: 10 });
    expect(res).toEqual({ inserted: 4, remaining: 6 });
    expect(pack.pages[0][17]?.amount).toBe(64);
    expect(pack.pages[0]).toHaveLength(18);
  });

  it("inserts across multiple pages for gold tier backpacks", () => {
    const pack: BackpackData = {
      uuid: "bp-gold-1",
      ownerId: "player-1",
      tier: "gold",
      activePage: 0,
      pages: [
        Array.from({ length: 27 }, () => ({ typeId: "minecraft:dirt", amount: 64 })),
        Array<SerializedItem | null>(27).fill(null)
      ],
      chips: ["magnet"],
      filterMode: "blacklist",
      filterList: []
    };

    const res = tryMagnetInsert(pack, { typeId: "minecraft:emerald", amount: 12 });
    expect(res).toEqual({ inserted: 12, remaining: 0 });
    expect(pack.pages[1][0]).toEqual({ typeId: "minecraft:emerald", amount: 12 });
  });

  it("handles maxStackSize=16, enchantment order independence, durability mismatch, and oversized page arrays", () => {
    const pack = makeLeatherPack({
      pages: [Array<SerializedItem | null>(27).fill(null)]
    });
    for (let i = 0; i < 17; i++) {
      pack.pages[0][i] = { typeId: "minecraft:stone", amount: 64 };
    }
    pack.pages[0][17] = {
      typeId: "minecraft:ender_pearl",
      amount: 10,
      maxStackSize: 16,
      enchantments: [
        { id: "sharpness", level: 5 },
        { id: "unbreaking", level: 3 }
      ]
    };

    // Enforces leather 18-slot cap even if pages[0] had 27 elements, and merges regardless of enchantment order
    const pearlRes = tryMagnetInsert(pack, {
      typeId: "minecraft:ender_pearl",
      amount: 10,
      maxStackSize: 16,
      enchantments: [
        { id: "unbreaking", level: 3 },
        { id: "sharpness", level: 5 }
      ]
    });
    expect(pearlRes).toEqual({ inserted: 6, remaining: 4 });
    expect(pack.pages[0][17]?.amount).toBe(16);
    expect(pack.pages[0][18]).toBeNull();

    // Non-positive amount does nothing
    expect(tryMagnetInsert(pack, { typeId: "minecraft:diamond", amount: 0 })).toEqual({
      inserted: 0,
      remaining: 0
    });

    // Empty whitelist blocks everything
    const emptyWhitelist = makeLeatherPack({ filterMode: "whitelist", filterList: [] });
    expect(tryMagnetInsert(emptyWhitelist, { typeId: "minecraft:diamond", amount: 1 }).inserted).toBe(0);

    // Durability mismatch does not merge
    const durPack = makeLeatherPack();
    durPack.pages[0][0] = { typeId: "minecraft:carrot_on_a_stick", amount: 1, maxStackSize: 64, durabilityDamage: 3 };
    const durRes = tryMagnetInsert(durPack, { typeId: "minecraft:carrot_on_a_stick", amount: 1, maxStackSize: 64 });
    expect(durRes).toEqual({ inserted: 1, remaining: 0 });
    expect(durPack.pages[0][0]?.amount).toBe(1);
    expect(durPack.pages[0][1]?.amount).toBe(1);
  });

  it("handles non-finite/invalid maxStackSize, unprefixed filter entries, and multi-slot stack splitting", () => {
    const pack = makeLeatherPack({
      filterMode: "whitelist",
      filterList: ["diamond", "minecraft:emerald"]
    });

    const nanStackRes = tryMagnetInsert(pack, {
      typeId: "minecraft:diamond",
      amount: 5,
      maxStackSize: Number.NaN
    });
    expect(nanStackRes).toEqual({ inserted: 5, remaining: 0 });
    expect(pack.pages[0][0]?.amount).toBe(5);

    const infStackRes = tryMagnetInsert(pack, {
      typeId: "minecraft:diamond",
      amount: 70,
      maxStackSize: Number.POSITIVE_INFINITY
    });
    expect(infStackRes).toEqual({ inserted: 70, remaining: 0 });
    expect(pack.pages[0][0]?.amount).toBe(64);
    expect(pack.pages[0][1]?.amount).toBe(11);

    // Custom namespace does not falsely match unprefixed vanilla whitelist entry
    const customNsRes = tryMagnetInsert(pack, { typeId: "custom:diamond", amount: 1 });
    expect(customNsRes.inserted).toBe(0);
    expect(customNsRes.remaining).toBe(1);
  });
});

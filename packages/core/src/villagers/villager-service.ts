import type { EventBus } from "../events/event-bus.js";
import type { ChunkedPropertyStore } from "../storage/chunked-property-store.js";

export type FriendshipTier =
  | "Stranger"
  | "Acquaintance"
  | "Friend"
  | "Trusted"
  | "Confidant";

export interface MysteryEggData {
  eggUid: string;
  hiddenSpeciesId: string;
  biomeTag: string;
  stepsWalked: number;
  requiredSteps: number;
}

export interface DailyFavorDef {
  id: string;
  title: string;
  prompt: string;
  itemId: string;
  itemLabel: string;
  quantity: number;
  emeraldReward: number;
  friendshipPoints: number;
}

const DEFAULT_EGG_REQUIRED_STEPS = 250;

const DEFAULT_EGG_POOLS: Record<string, string[]> = {
  "livingrealms:autumn_maple_grove": [
    "pikachu",
    "eevee",
    "bulbasaur",
    "charmander",
    "wooloo",
    "squirtle"
  ],
  default: [
    "pikachu",
    "eevee",
    "bulbasaur",
    "charmander",
    "wooloo",
    "squirtle"
  ]
};

const FAVORITE_GIFT_ITEMS = new Set<string>([
  "minecraft:emerald",
  "minecraft:diamond",
  "minecraft:golden_apple",
  "minecraft:cake",
  "minecraft:cookie",
  "minecraft:honey_bottle",
  "livingrealms:poke_ball",
  "livingrealms:magnet_chip"
]);

const DISLIKED_GIFT_ITEMS = new Set<string>([
  "minecraft:rotten_flesh",
  "minecraft:poisonous_potato",
  "minecraft:spider_eye"
]);

const RUMOR_POOL: readonly string[] = [
  "Travelers say the Autumn Maple Grove holds warm timber and rare companion sightings.",
  "Rumors around camp claim the Safari Scout carries Tudor Blueprint Scrolls for builders.",
  "A local mason mentioned that oak planks and cobblestone transform cleanly at the Architect Workbench.",
  "Nurse Joy keeps the clinic open day and night for trainers returning from rough wild battles.",
  "Scouts spotted Eevee and Pikachu resting beneath crimson maple canopies at dusk.",
  "Keep walking with a Mystery Egg in your pack; steady steps coax the shell to hatch.",
  "The Safari Scout trades Magnet Chips that pull stray drops straight into your backpack.",
  "Villagers remember kindness; thoughtful gifts open new trust and warmer conversations.",
  "Petals drift through the Sakura Blossom Meadow where Fairy-type Pokemon love to gather.",
  "High winds across the Lavender Highlands shelter Wooloo, Mareep, and Tinkatink near ridges.",
  "Mist lingers inside the Cypress Bayou; Dusk Balls perform best under its crooked boughs.",
  "Bundle up in the Frostpine Taiga where wild ice dwellers prowl beneath deep conifers.",
  "Deep underground below stone and slate, Amethyst Grottos shimmer with budding crystals.",
  "Eight Gym Leaders stand ready to test seasoned squads and award official Gym Badges.",
  "Five specialized Traveling Merchants roam the frontier, each with their own stock and skin.",
  "Attuning a physical Waystone lets your entire co-op team fast-travel safely between hubs.",
  "Strike any themed building block with an Architect Chisel to cycle through architectural styles.",
  "Cozy furniture crafted at the Architect Workbench unlocks display cases, hearths, and trophy pedestals."
];

const DAILY_FAVORS: readonly DailyFavorDef[] = [
  {
    id: "harvest_wheat",
    title: "Fresh Bakery Flour",
    prompt: "Could you bring 4 Wheat for the village hearth?",
    itemId: "minecraft:wheat",
    itemLabel: "Wheat",
    quantity: 4,
    emeraldReward: 3,
    friendshipPoints: 25
  },
  {
    id: "orchard_apples",
    title: "Sweet Orchard Treat",
    prompt: "Do you have 2 Apples to spare for today's pie?",
    itemId: "minecraft:apple",
    itemLabel: "Apple",
    quantity: 2,
    emeraldReward: 4,
    friendshipPoints: 25
  },
  {
    id: "campfire_logs",
    title: "Warm Hearth Timber",
    prompt: "Could you spare 4 Oak Logs to keep the town lantern posts stocked?",
    itemId: "minecraft:oak_log",
    itemLabel: "Oak Log",
    quantity: 4,
    emeraldReward: 3,
    friendshipPoints: 20
  },
  {
    id: "smithy_coal",
    title: "Furnace Fuel Run",
    prompt: "Our workshop kiln needs 4 Coal before sunset.",
    itemId: "minecraft:coal",
    itemLabel: "Coal",
    quantity: 4,
    emeraldReward: 4,
    friendshipPoints: 25
  },
  {
    id: "mason_cobble",
    title: "Pathway Repair Stone",
    prompt: "Could you drop off 8 Cobblestone for fixing the town plaza?",
    itemId: "minecraft:cobblestone",
    itemLabel: "Cobblestone",
    quantity: 8,
    emeraldReward: 3,
    friendshipPoints: 20
  },
  {
    id: "tinker_iron",
    title: "Trainer Gear Rivets",
    prompt: "I need 2 Iron Ingots to mend traveling packs.",
    itemId: "minecraft:iron_ingot",
    itemLabel: "Iron Ingot",
    quantity: 2,
    emeraldReward: 5,
    friendshipPoints: 30
  },
  {
    id: "trail_rations",
    title: "Scout Trail Rations",
    prompt: "Could you share 2 Bread for scouts heading into the frontier?",
    itemId: "minecraft:bread",
    itemLabel: "Bread",
    quantity: 2,
    emeraldReward: 3,
    friendshipPoints: 20
  },
  {
    id: "berry_tea",
    title: "Wild Berry Tea",
    prompt: "Do you have 4 Sweet Berries for afternoon tea?",
    itemId: "minecraft:sweet_berries",
    itemLabel: "Sweet Berries",
    quantity: 4,
    emeraldReward: 3,
    friendshipPoints: 25
  }
];

function computeFriendshipTier(points: number): FriendshipTier {
  if (points >= 180) return "Confidant";
  if (points >= 100) return "Trusted";
  if (points >= 50) return "Friend";
  if (points >= 20) return "Acquaintance";
  return "Stranger";
}

function inferNpcRole(npcId: string): string {
  const normalized = npcId.toLowerCase();
  if (normalized.includes("nurse_joy")) {
    return "nurse_joy";
  }
  if (normalized.includes("traveler") || normalized.includes("safari_scout")) {
    return "traveler";
  }
  return "villager";
}

function hashString(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function formatGiftReply(tier: FriendshipTier, delta: number): string {
  if (delta <= 2) {
    return "Oh, thank you for thinking of me, though that is not really to my taste.";
  }
  switch (tier) {
    case "Confidant":
      return "You always know just what brightens my day. Consider this village your second home.";
    case "Trusted":
      return "Thank you kindly! I always look forward to hearing tales from your travels.";
    case "Friend":
      return "What a thoughtful gift, friend. Good luck out in the groves today!";
    case "Acquaintance":
      return "Thank you! It is always nice seeing a familiar face around here.";
    case "Stranger":
    default:
      return "Oh, for me? Thank you for the kind gesture, traveler.";
  }
}

export class VillagerService {
  private readonly store: ChunkedPropertyStore;
  private readonly bus: EventBus;
  private readonly eggPools: Record<string, string[]>;

  constructor(
    store: ChunkedPropertyStore,
    bus: EventBus,
    eggPools?: Record<string, string[]>
  ) {
    this.store = store;
    this.bus = bus;
    this.eggPools = {};
    const sourcePools = eggPools ?? DEFAULT_EGG_POOLS;
    for (const [tag, pool] of Object.entries(sourcePools)) {
      if (Array.isArray(pool)) {
        this.eggPools[tag] = [...pool];
      }
    }
  }

  getFriendship(
    playerId: string,
    npcId: string
  ): { points: number; tier: FriendshipTier } {
    const map = this.readFriendshipMap(playerId);
    const raw = map[npcId];
    const points =
      typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, raw) : 0;
    return {
      points,
      tier: computeFriendshipTier(points)
    };
  }

  giveGift(
    playerId: string,
    npcId: string,
    itemId: string
  ): { points: number; tier: FriendshipTier; reply: string } {
    const cleanItem = itemId.trim();
    if (!cleanItem) {
      throw new Error("itemId must be a non-empty string.");
    }

    const delta = FAVORITE_GIFT_ITEMS.has(cleanItem)
      ? 20
      : DISLIKED_GIFT_ITEMS.has(cleanItem)
        ? 2
        : 10;

    const map = this.readFriendshipMap(playerId);
    const current =
      typeof map[npcId] === "number" && Number.isFinite(map[npcId])
        ? Math.max(0, map[npcId]!)
        : 0;
    const nextPoints = Math.max(0, current + delta);
    map[npcId] = nextPoints;
    this.writeFriendshipMap(playerId, map);

    const tier = computeFriendshipTier(nextPoints);
    const reply = formatGiftReply(tier, delta);

    this.bus.emit("VILLAGER_INTERACTED", {
      playerId,
      npcId,
      role: inferNpcRole(npcId)
    });

    return {
      points: nextPoints,
      tier,
      reply
    };
  }

  getRumor(npcId: string, seed: number): string {
    const intSeed = Number.isFinite(seed) ? Math.floor(seed) : 0;
    const base = hashString(`${npcId}:${intSeed}`);
    const idx = ((base % RUMOR_POOL.length) + RUMOR_POOL.length) % RUMOR_POOL.length;
    return RUMOR_POOL[idx]!;
  }

  getDailyFavor(npcId: string, dayIndex: number): DailyFavorDef {
    const cleanDay = Number.isFinite(dayIndex) ? Math.floor(dayIndex) : 0;
    const base = hashString(`favor:${npcId}:${cleanDay}`);
    const idx = ((base % DAILY_FAVORS.length) + DAILY_FAVORS.length) % DAILY_FAVORS.length;
    return { ...DAILY_FAVORS[idx]! };
  }

  hasCompletedDailyFavor(playerId: string, npcId: string, dayIndex: number): boolean {
    const cleanDay = Number.isFinite(dayIndex) ? Math.floor(dayIndex) : 0;
    const favors = this.readFavorCompletionMap(playerId);
    return favors[npcId] === cleanDay;
  }

  completeFavor(
    playerId: string,
    npcId: string,
    dayIndex: number
  ): {
    ok: boolean;
    alreadyCompleted?: boolean;
    favor: DailyFavorDef;
    points: number;
    tier: FriendshipTier;
    emeraldReward: number;
    message: string;
  } {
    const cleanDay = Number.isFinite(dayIndex) ? Math.floor(dayIndex) : 0;
    const favor = this.getDailyFavor(npcId, cleanDay);
    const favors = this.readFavorCompletionMap(playerId);
    if (favors[npcId] === cleanDay) {
      const current = this.getFriendship(playerId, npcId);
      return {
        ok: false,
        alreadyCompleted: true,
        favor,
        points: current.points,
        tier: current.tier,
        emeraldReward: 0,
        message: "Thank you again! Come back tomorrow for a fresh daily favor."
      };
    }

    favors[npcId] = cleanDay;
    this.writeFavorCompletionMap(playerId, favors);

    const map = this.readFriendshipMap(playerId);
    const prev =
      typeof map[npcId] === "number" && Number.isFinite(map[npcId])
        ? Math.max(0, map[npcId]!)
        : 0;
    const nextPoints = prev + favor.friendshipPoints;
    map[npcId] = nextPoints;
    this.writeFriendshipMap(playerId, map);

    const tier = computeFriendshipTier(nextPoints);
    this.bus.emit("VILLAGER_INTERACTED", {
      playerId,
      npcId,
      role: inferNpcRole(npcId)
    });

    return {
      ok: true,
      favor,
      points: nextPoints,
      tier,
      emeraldReward: favor.emeraldReward,
      message: `Thank you for the ${favor.itemLabel}! Here are ${favor.emeraldReward} Emeralds for your help.`
    };
  }

  recordNurseJoyHeal(playerId: string, npcId: string): string {
    const healKey = `lr:npc:heals:${playerId}`;
    const existing = this.store.readJson<{ count: number }>(healKey);
    const nextCount = (existing?.count ?? 0) + 1;
    this.store.writeJson(healKey, { count: nextCount });

    this.bus.emit("VILLAGER_INTERACTED", {
      playerId,
      npcId,
      role: "nurse_joy"
    });

    return "Welcome to the clinic! Your companions are fully rested and ready for the road ahead.";
  }

  rollMysteryEgg(
    biomeTag: string,
    rng?: () => number,
    uid?: string
  ): MysteryEggData {
    const rand = rng ?? Math.random;
    const pool = this.resolveEggPool(biomeTag);
    const raw = rand();
    const clamped = Number.isFinite(raw)
      ? Math.min(0.999999999999, Math.max(0, raw))
      : 0;
    const speciesIndex = Math.floor(clamped * pool.length);
    const hiddenSpeciesId = pool[speciesIndex]!;

    const trimmedUid = uid?.trim();
    let eggUid: string;
    if (trimmedUid && trimmedUid.length > 0) {
      eggUid = trimmedUid;
    } else {
      const seq = this.nextEggSequence();
      const entropy = Math.floor(
        (Number.isFinite(raw) ? Math.abs(raw) : 0) * 0xffffffff
      )
        .toString(16)
        .padStart(8, "0");
      eggUid = `egg_${Date.now().toString(36)}_${seq}_${entropy}`;
    }

    const egg: MysteryEggData = {
      eggUid,
      hiddenSpeciesId,
      biomeTag,
      stepsWalked: 0,
      requiredSteps: DEFAULT_EGG_REQUIRED_STEPS
    };

    this.store.writeJson(`lr:egg:${eggUid}`, egg);
    return { ...egg };
  }

  advanceEggSteps(
    egg: MysteryEggData,
    steps: number
  ): { egg: MysteryEggData; hatched: boolean; speciesId?: string } {
    const delta = Number.isFinite(steps) && steps > 0 ? Math.floor(steps) : 0;
    const baseSteps =
      Number.isFinite(egg.stepsWalked) && egg.stepsWalked > 0
        ? egg.stepsWalked
        : 0;
    const nextSteps = Math.max(0, baseSteps + delta);
    const nextEgg: MysteryEggData = {
      ...egg,
      stepsWalked: nextSteps
    };

    this.store.writeJson(`lr:egg:${nextEgg.eggUid}`, nextEgg);

    const hatched = nextEgg.stepsWalked >= nextEgg.requiredSteps;
    if (hatched) {
      return {
        egg: nextEgg,
        hatched: true,
        speciesId: nextEgg.hiddenSpeciesId
      };
    }

    return {
      egg: nextEgg,
      hatched: false
    };
  }

  private nextEggSequence(): number {
    const record = this.store.readJson<{ nextSeq: number }>("lr:egg:seq");
    const seq =
      record && Number.isInteger(record.nextSeq) && record.nextSeq >= 1
        ? record.nextSeq
        : 1;
    this.store.writeJson("lr:egg:seq", { nextSeq: seq + 1 });
    return seq;
  }

  private resolveEggPool(biomeTag: string): string[] {
    const direct = this.eggPools[biomeTag];
    if (Array.isArray(direct) && direct.length > 0) {
      return direct;
    }
    const fallback = this.eggPools["default"];
    if (Array.isArray(fallback) && fallback.length > 0) {
      return fallback;
    }
    for (const pool of Object.values(this.eggPools)) {
      if (Array.isArray(pool) && pool.length > 0) {
        return pool;
      }
    }
    return DEFAULT_EGG_POOLS["default"]!;
  }

  private readFriendshipMap(playerId: string): Record<string, number> {
    const stored = this.store.readJson<Record<string, number>>(
      `lr:npc:friendship:${playerId}`
    );
    if (!stored || typeof stored !== "object") {
      return {};
    }
    return { ...stored };
  }

  private writeFriendshipMap(
    playerId: string,
    map: Record<string, number>
  ): void {
    this.store.writeJson(`lr:npc:friendship:${playerId}`, map);
  }

  private readFavorCompletionMap(playerId: string): Record<string, number> {
    const stored = this.store.readJson<Record<string, number>>(
      `lr:npc:favors:${playerId}`
    );
    if (!stored || typeof stored !== "object") {
      return {};
    }
    return { ...stored };
  }

  private writeFavorCompletionMap(
    playerId: string,
    map: Record<string, number>
  ): void {
    this.store.writeJson(`lr:npc:favors:${playerId}`, map);
  }
}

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
  "Villagers remember kindness; thoughtful gifts open new trust and warmer conversations."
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
}

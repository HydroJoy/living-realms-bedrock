export interface LivingRealmsEventMap {
  BIOME_DISCOVERED: { playerId: string; biomeId: string };
  POKEMON_CAUGHT: { playerId: string; speciesId: string; shiny: boolean };
  BACKPACK_CRAFTED: { playerId: string; tier: string };
  BLOCK_ARCHITECTED: { playerId: string; themeId: string; blockId: string };
  VILLAGER_INTERACTED: { playerId: string; npcId: string; role: string };
  CHUNK_CLAIMED: { playerId: string; teamId: string; chunkKey: string };
  TRAINER_DEFEATED: {
    playerId: string;
    trainerId: string;
    role: "trainer" | "gym_leader";
    badgeId?: string;
  };
  WAYSTONE_UNLOCKED: {
    playerId: string;
    waystoneId: string;
    dimensionId: string;
  };
  GRAVE_CLAIMED: {
    playerId: string;
    graveId: string;
  };
}

export class EventBus {
  private readonly listeners = new Map<
    keyof LivingRealmsEventMap,
    Set<(payload: unknown) => void>
  >();

  on<K extends keyof LivingRealmsEventMap>(
    event: K,
    handler: (payload: LivingRealmsEventMap[K]) => void
  ): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const wrapped = handler as (payload: unknown) => void;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  emit<K extends keyof LivingRealmsEventMap>(
    event: K,
    payload: LivingRealmsEventMap[K]
  ): void {
    const set = this.listeners.get(event);
    if (!set) {
      return;
    }
    for (const handler of [...set]) {
      handler(payload);
    }
  }
}

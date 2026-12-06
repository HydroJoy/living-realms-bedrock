import { world } from "@minecraft/server";
import {
  ArchitectWorkbenchService,
  BackpackStore,
  ChunkClaimService,
  ChunkedPropertyStore,
  EventBus,
  GravestoneService,
  KEPT_ON_DEATH_ITEM_IDS,
  PartyStore,
  PokemonBattleEngine,
  PvpBattleEngine,
  QuestEngine,
  TeamStore,
  TeleportService,
  TrainerBattleEngine,
  TrainerProgressService,
  VillagerService,
  WaystoneService,
  type QuestDef
} from "@living-realms/core";
import questsConfig from "../../../config/quests.json" with { type: "json" };
import travelersConfig from "../../../config/travelers.json" with { type: "json" };
import { createWorldPropertyBackend } from "./adapters/property-backend.js";
import { registerPokemonRuntime } from "./adapters/pokemon-runtime.js";
import { registerBackpackRuntime } from "./adapters/backpack-runtime.js";
import { registerFtbRuntime } from "./adapters/ftb-runtime.js";
import { registerArchitectRuntime } from "./adapters/architect-runtime.js";
import { registerVillagerRuntime } from "./adapters/villager-runtime.js";
import { registerJadeRuntime } from "./adapters/jade-runtime.js";
import { registerQolRuntime } from "./adapters/qol-runtime.js";
import { registerTrainerRuntime } from "./adapters/trainer-runtime.js";

let initialized = false;

world.afterEvents.worldLoad.subscribe(() => {
  if (initialized) {
    return;
  }
  initialized = true;

  const bus = new EventBus();
  const store = new ChunkedPropertyStore(createWorldPropertyBackend());

  const teamStore = new TeamStore(store);
  const claimService = new ChunkClaimService(store, bus, teamStore);
  const questEngine = new QuestEngine(
    store,
    bus,
    teamStore,
    questsConfig.quests as QuestDef[]
  );
  const teleportService = new TeleportService(store, 8);
  const gravestoneService = new GravestoneService(store, {
    bus,
    excludedItemIds: new Set(KEPT_ON_DEATH_ITEM_IDS)
  });
  const waystoneService = new WaystoneService(store, teamStore, bus);

  const partyStore = new PartyStore(store, bus);
  const battleEngine = new PokemonBattleEngine(bus);
  const pvpEngine = new PvpBattleEngine();
  const trainerBattleEngine = new TrainerBattleEngine(bus);
  const trainerProgressService = new TrainerProgressService(store);
  const backpackStore = new BackpackStore(store, bus);
  const architectService = new ArchitectWorkbenchService(store, bus, teamStore);
  const villagerService = new VillagerService(store, bus, travelersConfig.mysteryEggPools);

  const jade = registerJadeRuntime({
    claimService,
    teamStore,
    villagerService,
    teleportService,
    hasActiveGraveAt: (dim, x, y, z) =>
      Boolean(
        gravestoneService.getGraveAt(dim, x, y, z) ||
          gravestoneService.getGraveAt(dim, x, y - 1, z)
      ),
    getGraveInfoAt: (dim, x, y, z) => {
      const grave = gravestoneService.getGraveAt(dim, x, y, z);
      return grave
        ? {
            ownerName: grave.ownerName,
            itemCount: grave.items.length,
            xpPoints: grave.xpPoints
          }
        : undefined;
    },
    getWaystoneInfoAt: (dim, x, y, z) => {
      const ws = waystoneService.getWaystoneAt(dim, x, y, z);
      return ws ? { name: ws.name } : undefined;
    }
  });

  registerPokemonRuntime({ partyStore, battleEngine, pvpEngine });
  registerBackpackRuntime({ backpackStore, partyStore });
  registerFtbRuntime({ teamStore, claimService, questEngine, teleportService, jade });
  registerArchitectRuntime({ architectService, bus, claimService, trainerProgressService });
  registerVillagerRuntime({ villagerService, partyStore, architectService });
  registerQolRuntime({
    gravestoneService,
    waystoneService,
    claimService,
    teleportService,
    teams: teamStore
  });
  registerTrainerRuntime({
    partyStore,
    trainerBattleEngine,
    trainerProgressService,
    villagerService
  });
});

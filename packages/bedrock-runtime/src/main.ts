import { world } from "@minecraft/server";
import {
  ArchitectWorkbenchService,
  BackpackStore,
  ChunkClaimService,
  ChunkedPropertyStore,
  EventBus,
  PartyStore,
  PokemonBattleEngine,
  PvpBattleEngine,
  QuestEngine,
  TeamStore,
  TeleportService,
  VillagerService,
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

  const partyStore = new PartyStore(store, bus);
  const battleEngine = new PokemonBattleEngine(bus);
  const pvpEngine = new PvpBattleEngine();
  const backpackStore = new BackpackStore(store, bus);
  const architectService = new ArchitectWorkbenchService(store, bus, teamStore);
  const villagerService = new VillagerService(store, bus, travelersConfig.mysteryEggPools);

  const jade = registerJadeRuntime({ claimService, teamStore, villagerService, teleportService });
  registerPokemonRuntime({ partyStore, battleEngine, pvpEngine });
  registerBackpackRuntime({ backpackStore });
  registerFtbRuntime({ teamStore, claimService, questEngine, teleportService, jade });
  registerArchitectRuntime({ architectService, bus });
  registerVillagerRuntime({ villagerService, partyStore, architectService });
});

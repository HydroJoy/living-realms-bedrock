export {
  BEDROCK_MAX_PROPERTY_BYTES,
  ChunkedPropertyStore,
  ChunkedStorageCorruptionError,
  DEFAULT_CHUNK_BYTES,
  type ChunkMeta,
  type KeyValueBackend
} from "./storage/chunked-property-store.js";
export { EventBus, type LivingRealmsEventMap } from "./events/event-bus.js";

export { MOVES, type MoveDef } from "./pokemon/moves.generated.js";
export { SPECIES, SPECIES_BY_ID, type SpeciesDef } from "./pokemon/species.generated.js";
export { POKEMON_TYPES, getTypeMultiplier } from "./pokemon/type-chart.js";
export { calculateCatchChance, rollCatch } from "./pokemon/catch-calculator.js";
export { getBallCatchMultiplier, type BallCatchContext } from "./pokemon/ball-multipliers.js";
export {
  evolvePokemon,
  findItemEvolution,
  findLevelEvolution
} from "./pokemon/evolution-service.js";
export {
  PartyStore,
  addFriendship,
  computeStatsForLevel,
  createPokemonInstance,
  type PokemonInstance,
  type StatusCondition
} from "./pokemon/party-store.js";
export {
  PokemonBattleEngine,
  type BattleAction,
  type BattleSession,
  type TurnResult
} from "./pokemon/battle-engine.js";
export {
  PvpBattleEngine,
  type PvpAction,
  type PvpChallenge,
  type PvpMatch
} from "./pokemon/pvp-battle-engine.js";

export { isBlockedNbtItem } from "./backpack/nbt-blocklist.js";
export {
  BACKPACK_TIER_CONFIG,
  BackpackStore,
  type BackpackData,
  type BackpackTier,
  type SerializedItem
} from "./backpack/backpack-store.js";
export { tryMagnetInsert } from "./backpack/magnet-chip.js";

export { TeamStore, type TeamRecord } from "./ftb/team-store.js";
export {
  ChunkClaimService,
  MAX_FORCE_LOAD_PER_TEAM,
  MAX_FORCE_LOAD_WORLD,
  toChunkCoords
} from "./ftb/chunk-claims.js";
export {
  planUltimineBlocks,
  type CardinalFacing,
  type UltimineShape,
  type Vec3
} from "./ftb/ultimine.js";
export {
  QuestEngine,
  type ChapterProgress,
  type QuestDef,
  type QuestProgress,
  type QuestReward,
  type QuestTrigger
} from "./ftb/quest-engine.js";
export { TeleportService, type DimVec3 } from "./ftb/teleport-service.js";

export {
  ArchitectWorkbenchService,
  type ConversionRecipe,
  type TeamLookup
} from "./architect/workbench-service.js";
export {
  VillagerService,
  type FriendshipTier,
  type MysteryEggData
} from "./villagers/villager-service.js";
export {
  formatEvolutionHint,
  formatJadeBlockTooltip,
  formatJadeEntityTooltip,
  humanizeIdentifier,
  type JadeBlockInput,
  type JadeEntityInput
} from "./hud/jade-formatter.js";
export {
  classifyTerrainBlock,
  formatClockTime,
  formatJourneyMapHud,
  getBearingAndDistance,
  getCompassDirection,
  renderTerrainMinimap,
  type CompassDir,
  type JourneyMapHudInput,
  type RadarPing
} from "./hud/journeymap-formatter.js";

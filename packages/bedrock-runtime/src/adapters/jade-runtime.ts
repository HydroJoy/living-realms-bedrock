import {
  EntityComponentTypes,
  Player,
  system,
  world,
  type EntityHealthComponent,
  type EntityVariantComponent
} from "@minecraft/server";
import {
  ChunkClaimService,
  SPECIES_BY_ID,
  TeamStore,
  TeleportService,
  VillagerService,
  formatJadeBlockTooltip,
  formatJadeEntityTooltip,
  formatJourneyMapHud,
  getBearingAndDistance,
  toChunkCoords,
  type RadarPing
} from "@living-realms/core";

const JADE_PREFIX = "lr_jade:";
const JM_PREFIX = "lr_jm:";
const JADE_DISABLED_PREFIX = "lr:jade_disabled:";
const JM_DISABLED_PREFIX = "lr:jm_disabled:";

const IGNORED_ENTITY_TYPES = new Set([
  "minecraft:item",
  "minecraft:xp_orb",
  "minecraft:arrow",
  "minecraft:snowball",
  "minecraft:egg"
]);

function normalizeDimId(dimId: string): string {
  return dimId.replace(/^minecraft:/, "");
}

function shouldIgnoreEntity(typeId: string): boolean {
  return (
    IGNORED_ENTITY_TYPES.has(typeId) ||
    (typeId.startsWith("livingrealms:") && typeId.endsWith("_projectile"))
  );
}

function parseLevelFromNameTag(nameTag: string | undefined): number | undefined {
  if (!nameTag) return undefined;
  const m = /\bLv\.(\d+)\b/i.exec(nameTag);
  return m ? Number.parseInt(m[1], 10) : undefined;
}

export interface HudControls {
  isJadeEnabled: (playerId: string) => boolean;
  toggleJade: (player: Player) => boolean;
  isJourneyMapEnabled: (playerId: string) => boolean;
  toggleJourneyMap: (player: Player) => boolean;
}

export type JadeControls = HudControls;

interface RadarSnapshot {
  tick: number;
  shinyRadar?: RadarPing;
  monRadar?: RadarPing;
  playerRadar?: RadarPing;
}

export function registerJadeRuntime(deps: {
  claimService: ChunkClaimService;
  teamStore: TeamStore;
  villagerService: VillagerService;
  teleportService: TeleportService;
}): HudControls {
  const { claimService, teamStore, villagerService, teleportService } = deps;
  const lastPayload = new Map<string, { jade: string; jm: string; tick: number }>();
  const radarCache = new Map<string, RadarSnapshot>();

  function isJadeEnabled(playerId: string): boolean {
    return world.getDynamicProperty(`${JADE_DISABLED_PREFIX}${playerId}`) !== true;
  }

  function isJourneyMapEnabled(playerId: string): boolean {
    return world.getDynamicProperty(`${JM_DISABLED_PREFIX}${playerId}`) !== true;
  }

  function toggleJade(player: Player): boolean {
    const nextEnabled = !isJadeEnabled(player.id);
    world.setDynamicProperty(`${JADE_DISABLED_PREFIX}${player.id}`, !nextEnabled);
    if (!nextEnabled) {
      lastPayload.delete(player.id);
    }
    return nextEnabled;
  }

  function toggleJourneyMap(player: Player): boolean {
    const nextEnabled = !isJourneyMapEnabled(player.id);
    world.setDynamicProperty(`${JM_DISABLED_PREFIX}${player.id}`, !nextEnabled);
    if (!nextEnabled) {
      lastPayload.delete(player.id);
    }
    return nextEnabled;
  }

  function getRadar(player: Player, nowTick: number): RadarSnapshot {
    const cached = radarCache.get(player.id);
    if (cached && nowTick - cached.tick < 20) {
      return cached;
    }

    let shinyRadar: RadarPing | undefined;
    let monRadar: RadarPing | undefined;
    let playerRadar: RadarPing | undefined;
    let bestShinyDist = Number.POSITIVE_INFINITY;
    let bestMonDist = Number.POSITIVE_INFINITY;
    let bestPlayerDist = Number.POSITIVE_INFINITY;

    const px = player.location.x;
    const pz = player.location.z;
    const playerDim = normalizeDimId(player.dimension.id);

    try {
      const nearby = player.dimension.getEntities({
        location: player.location,
        maxDistance: 48
      });
      for (const e of nearby) {
        if (e.id === player.id || !e.typeId.startsWith("livingrealms:mon_") || e.hasTag("lr_companion")) {
          continue;
        }
        const speciesId = e.typeId.slice("livingrealms:mon_".length);
        const name = SPECIES_BY_ID[speciesId]?.name ?? speciesId;
        const { distance, dir } = getBearingAndDistance(px, pz, e.location.x, e.location.z);
        const varComp = e.getComponent(EntityComponentTypes.Variant) as
          | EntityVariantComponent
          | undefined;
        const isShiny = varComp?.value === 1;
        if (isShiny && distance < bestShinyDist) {
          bestShinyDist = distance;
          shinyRadar = { name, distance, dir };
        } else if (!isShiny && distance <= 40 && distance < bestMonDist) {
          bestMonDist = distance;
          monRadar = { name, distance, dir };
        }
      }
    } catch {
      // ignore unloaded chunk scans
    }

    for (const other of world.getAllPlayers()) {
      if (other.id === player.id || normalizeDimId(other.dimension.id) !== playerDim) {
        continue;
      }
      const { distance, dir } = getBearingAndDistance(px, pz, other.location.x, other.location.z);
      if (distance <= 200 && distance < bestPlayerDist) {
        bestPlayerDist = distance;
        playerRadar = { name: other.name, distance, dir };
      }
    }

    const snap: RadarSnapshot = { tick: nowTick, shinyRadar, monRadar, playerRadar };
    radarCache.set(player.id, snap);
    return snap;
  }

  system.runInterval(() => {
    const nowTick = system.currentTick;
    let timeOfDay = 0;
    try {
      timeOfDay = world.getTimeOfDay();
    } catch {
      timeOfDay = 0;
    }

    for (const player of world.getAllPlayers()) {
      try {
        const prev = lastPayload.get(player.id);
        const jadeOn = isJadeEnabled(player.id);
        const jmOn = isJourneyMapEnabled(player.id);

        let jadeText = "";
        if (jadeOn) {
          const entityHits = player.getEntitiesFromViewDirection({ maxDistance: 10 });
          const targetEntity = entityHits.find(
            (h) => h.entity && h.entity.id !== player.id && !shouldIgnoreEntity(h.entity.typeId)
          )?.entity;

          if (targetEntity) {
            const hpComp = targetEntity.getComponent(EntityComponentTypes.Health) as
              | EntityHealthComponent
              | undefined;
            const varComp = targetEntity.getComponent(EntityComponentTypes.Variant) as
              | EntityVariantComponent
              | undefined;
            const isCompanion = targetEntity.hasTag("lr_companion");
            const isShiny = varComp?.value === 1;
            const level = parseLevelFromNameTag(targetEntity.nameTag);
            let villagerTier: string | undefined;
            let villagerPoints: number | undefined;
            if (targetEntity.typeId === "livingrealms:npc_villager") {
              const fr = villagerService.getFriendship(player.id, targetEntity.id);
              villagerTier = fr.tier;
              villagerPoints = fr.points;
            }

            jadeText = formatJadeEntityTooltip({
              typeId: targetEntity.typeId,
              nameTag: targetEntity.nameTag,
              hp: hpComp?.currentValue,
              maxHp: hpComp?.effectiveMax,
              isCompanion,
              isShiny,
              level,
              villagerTier,
              villagerPoints
            });
          } else {
            const blockHit = player.getBlockFromViewDirection({
              maxDistance: 7,
              includeLiquidBlocks: false,
              includePassableBlocks: false
            });
            if (blockHit?.block && blockHit.block.typeId !== "minecraft:air") {
              const block = blockHit.block;
              const dim = normalizeDimId(block.dimension.id);
              const { cx, cz } = toChunkCoords(block.location.x, block.location.z);
              const ownerTeamId = claimService.getOwnerTeamId(dim, cx, cz);
              const claimedByTeam = ownerTeamId
                ? teamStore.getTeam(ownerTeamId)?.name ?? ownerTeamId
                : undefined;
              const states = block.permutation.getAllStates();
              jadeText = formatJadeBlockTooltip({
                typeId: block.typeId,
                states,
                claimedByTeam
              });
            }
          }
        }

        let jmText = "";
        if (jmOn) {
          const dim = normalizeDimId(player.dimension.id);
          const { cx, cz } = toChunkCoords(player.location.x, player.location.z);
          const ownerTeamId = claimService.getOwnerTeamId(dim, cx, cz);
          const claimedByTeam = ownerTeamId
            ? teamStore.getTeam(ownerTeamId)?.name ?? ownerTeamId
            : undefined;

          const deathLoc = teleportService.getDeath(player.id);
          let deathWaypoint: { distance: number; dir: RadarPing["dir"] } | undefined;
          if (deathLoc && normalizeDimId(deathLoc.dimensionId) === dim) {
            const bd = getBearingAndDistance(
              player.location.x,
              player.location.z,
              deathLoc.x,
              deathLoc.z
            );
            if (bd.distance <= 6) {
              teleportService.clearDeath(player.id);
            } else {
              deathWaypoint = bd;
            }
          }

          let nearestWaypoint: RadarPing | undefined;
          let bestWpDist = Number.POSITIVE_INFINITY;
          for (const h of teleportService.listHomes(player.id)) {
            if (normalizeDimId(h.loc.dimensionId) !== dim) continue;
            const bd = getBearingAndDistance(
              player.location.x,
              player.location.z,
              h.loc.x,
              h.loc.z
            );
            if (bd.distance < bestWpDist) {
              bestWpDist = bd.distance;
              nearestWaypoint = { name: h.name, distance: bd.distance, dir: bd.dir };
            }
          }

          const radar = getRadar(player, nowTick);
          jmText = formatJourneyMapHud({
            x: player.location.x,
            y: player.location.y,
            z: player.location.z,
            yaw: player.getRotation().y,
            dimensionId: dim,
            timeOfDay,
            claimedByTeam,
            deathWaypoint,
            nearestWaypoint,
            shinyRadar: radar.shinyRadar,
            monRadar: radar.monRadar,
            playerRadar: radar.playerRadar
          });
        }

        if (jadeText.length > 0 || jmText.length > 0) {
          if (
            jadeText !== prev?.jade ||
            jmText !== prev?.jm ||
            nowTick - (prev?.tick ?? 0) >= 12
          ) {
            lastPayload.set(player.id, { jade: jadeText, jm: jmText, tick: nowTick });
            player.onScreenDisplay.setTitle(`${JADE_PREFIX}${jadeText}`, {
              subtitle: `${JM_PREFIX}${jmText}`,
              fadeInDuration: 0,
              stayDuration: 22,
              fadeOutDuration: 0
            });
          }
        } else if (prev && (prev.jade.length > 0 || prev.jm.length > 0)) {
          lastPayload.delete(player.id);
          player.onScreenDisplay.setTitle(JADE_PREFIX, {
            subtitle: JM_PREFIX,
            fadeInDuration: 0,
            stayDuration: 1,
            fadeOutDuration: 0
          });
        }
      } catch {
        // ignore unloaded chunk / mid-teleport raycast exceptions
      }
    }
  }, 5);

  return { isJadeEnabled, toggleJade, isJourneyMapEnabled, toggleJourneyMap };
}

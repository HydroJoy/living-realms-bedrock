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
import trainersConfig from "../../../../config/trainers.json" with { type: "json" };
import travelersConfig from "../../../../config/travelers.json" with { type: "json" };

const JADE_PREFIX = "lr_jade:";
const JM_PREFIX = "lr_jm:";
const JADE_DISABLED_PREFIX = "lr:jade_disabled:";
const JM_DISABLED_PREFIX = "lr:jm_disabled:";
const HUD_INTERVAL_TICKS = 10;
const HUD_STAY_TICKS = 6000;
const HUD_KEEPALIVE_TICKS = 2400;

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

function isPlayerAlive(player: Player): boolean {
  if (!player.isValid) {
    return false;
  }
  try {
    const hpComp = player.getComponent(EntityComponentTypes.Health) as
      | EntityHealthComponent
      | undefined;
    return hpComp ? hpComp.currentValue > 0 : true;
  } catch {
    return false;
  }
}

function deathLocKey(loc: { dimensionId: string; x: number; y: number; z: number }): string {
  return `${normalizeDimId(loc.dimensionId)}:${Math.floor(loc.x)}:${Math.floor(loc.y)}:${Math.floor(loc.z)}`;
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

interface PayloadSnapshot {
  jade: string;
  jm: string;
  tick: number;
  titleTick: number;
}

interface ArmedDeathWaypoint {
  key: string;
  movedAway: boolean;
}

export function registerJadeRuntime(deps: {
  claimService: ChunkClaimService;
  teamStore: TeamStore;
  villagerService: VillagerService;
  teleportService: TeleportService;
  hasActiveGraveAt?: (dimensionId: string, x: number, y: number, z: number) => boolean;
  getGraveInfoAt?: (
    dimensionId: string,
    x: number,
    y: number,
    z: number
  ) => { ownerName: string; itemCount: number; xpPoints: number } | undefined;
  getWaystoneInfoAt?: (
    dimensionId: string,
    x: number,
    y: number,
    z: number
  ) => { name: string } | undefined;
}): HudControls {
  const {
    claimService,
    teamStore,
    villagerService,
    teleportService,
    hasActiveGraveAt,
    getGraveInfoAt,
    getWaystoneInfoAt
  } = deps;
  const lastPayload = new Map<string, PayloadSnapshot>();
  const radarCache = new Map<string, RadarSnapshot>();
  const deathArmedByPlayer = new Map<string, ArmedDeathWaypoint>();

  function clearHudDisplay(player: Player): void {
    lastPayload.delete(player.id);
    try {
      player.onScreenDisplay.setTitle("", {
        subtitle: "",
        fadeInDuration: 0,
        stayDuration: 1,
        fadeOutDuration: 0
      });
    } catch {
      // ignore invalid or disconnected player
    }
  }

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
      clearHudDisplay(player);
    }
    return nextEnabled;
  }

  function toggleJourneyMap(player: Player): boolean {
    const nextEnabled = !isJourneyMapEnabled(player.id);
    world.setDynamicProperty(`${JM_DISABLED_PREFIX}${player.id}`, !nextEnabled);
    if (!nextEnabled) {
      clearHudDisplay(player);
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

  world.afterEvents.playerSpawn.subscribe((ev) => {
    if (ev.initialSpawn) {
      return;
    }
    const deathLoc = teleportService.getDeath(ev.player.id);
    if (deathLoc) {
      deathArmedByPlayer.set(ev.player.id, {
        key: deathLocKey(deathLoc),
        movedAway: false
      });
    } else {
      deathArmedByPlayer.delete(ev.player.id);
    }
  });

  world.afterEvents.playerLeave.subscribe((ev) => {
    lastPayload.delete(ev.playerId);
    radarCache.delete(ev.playerId);
    deathArmedByPlayer.delete(ev.playerId);
  });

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
        if (!isPlayerAlive(player)) {
          continue;
        }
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
            let trainerNameTag = targetEntity.nameTag;
            let trainerTitle: string | undefined;
            let trainerSpecialty: string | undefined;
            if (targetEntity.typeId === "livingrealms:npc_villager") {
              const fr = villagerService.getFriendship(player.id, targetEntity.id);
              villagerTier = fr.tier;
              villagerPoints = fr.points;
            } else if (targetEntity.typeId === "livingrealms:npc_trainer") {
              const idx = Math.max(0, Math.min(7, Math.floor(varComp?.value ?? 0)));
              const def =
                trainersConfig.trainers.find((t) => t.variant === idx) ??
                trainersConfig.trainers[0];
              if (def) {
                trainerNameTag = def.displayName;
                trainerTitle = def.title;
                trainerSpecialty = def.specialty;
              }
            } else if (targetEntity.typeId === "livingrealms:npc_gym_leader") {
              const idx = Math.max(0, Math.min(7, Math.floor(varComp?.value ?? 0)));
              const def =
                trainersConfig.gymLeaders.find((g) => g.variant === idx) ??
                trainersConfig.gymLeaders[0];
              if (def) {
                trainerNameTag = def.displayName;
                trainerTitle = def.title;
                trainerSpecialty = def.specialty;
              }
            } else if (targetEntity.typeId === "livingrealms:npc_traveler") {
              const idx = Math.max(0, Math.min(4, Math.floor(varComp?.value ?? 0)));
              const traveler =
                Object.values(travelersConfig.travelers).find((t) => t.variantIndex === idx) ??
                travelersConfig.travelers.safari_scout;
              trainerNameTag = traveler.displayName;
              trainerSpecialty = traveler.specialty;
            }

            jadeText = formatJadeEntityTooltip({
              typeId: targetEntity.typeId,
              nameTag: trainerNameTag,
              hp: hpComp?.currentValue,
              maxHp: hpComp?.effectiveMax,
              isCompanion,
              isShiny,
              level,
              villagerTier,
              villagerPoints,
              trainerTitle,
              trainerSpecialty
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
              const graveInfo =
                block.typeId === "livingrealms:gravestone"
                  ? getGraveInfoAt?.(dim, block.location.x, block.location.y, block.location.z)
                  : undefined;
              const waystoneInfo =
                block.typeId === "livingrealms:waystone"
                  ? getWaystoneInfoAt?.(dim, block.location.x, block.location.y, block.location.z)
                  : undefined;
              jadeText = formatJadeBlockTooltip({
                typeId: block.typeId,
                states,
                claimedByTeam,
                graveOwner: graveInfo?.ownerName,
                graveItemCount: graveInfo?.itemCount,
                graveXp: graveInfo?.xpPoints,
                waystoneName: waystoneInfo?.name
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
          if (!deathLoc) {
            deathArmedByPlayer.delete(player.id);
          } else if (normalizeDimId(deathLoc.dimensionId) === dim) {
            const bd = getBearingAndDistance(
              player.location.x,
              player.location.z,
              deathLoc.x,
              deathLoc.z
            );
            const dist3d = Math.hypot(
              player.location.x - deathLoc.x,
              player.location.y - deathLoc.y,
              player.location.z - deathLoc.z
            );
            const key = deathLocKey(deathLoc);
            const armed = deathArmedByPlayer.get(player.id);
            const graveActive =
              hasActiveGraveAt?.(dim, deathLoc.x, deathLoc.y, deathLoc.z) ?? false;

            if (armed && armed.key === key) {
              if (!armed.movedAway && dist3d > 8) {
                armed.movedAway = true;
              }
              if (armed.movedAway && !graveActive && dist3d <= 6) {
                teleportService.clearDeath(player.id);
                deathArmedByPlayer.delete(player.id);
              } else {
                deathWaypoint = bd;
              }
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
            !prev ||
            jadeText !== prev.jade ||
            nowTick - prev.titleTick >= HUD_KEEPALIVE_TICKS
          ) {
            lastPayload.set(player.id, {
              jade: jadeText,
              jm: jmText,
              tick: nowTick,
              titleTick: nowTick
            });
            player.onScreenDisplay.setTitle(`${JADE_PREFIX}${jadeText}`, {
              subtitle: `${JM_PREFIX}${jmText}`,
              fadeInDuration: 0,
              stayDuration: HUD_STAY_TICKS,
              fadeOutDuration: 0
            });
          } else if (jmText !== prev.jm) {
            lastPayload.set(player.id, {
              jade: jadeText,
              jm: jmText,
              tick: nowTick,
              titleTick: prev.titleTick
            });
            player.onScreenDisplay.updateSubtitle(`${JM_PREFIX}${jmText}`);
          }
        } else if (prev && (prev.jade.length > 0 || prev.jm.length > 0)) {
          clearHudDisplay(player);
        }
      } catch {
        // ignore unloaded chunk / mid-teleport raycast exceptions
      }
    }
  }, HUD_INTERVAL_TICKS);

  return { isJadeEnabled, toggleJade, isJourneyMapEnabled, toggleJourneyMap };
}

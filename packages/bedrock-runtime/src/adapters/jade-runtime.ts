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
  TeamStore,
  VillagerService,
  formatJadeBlockTooltip,
  formatJadeEntityTooltip,
  toChunkCoords
} from "@living-realms/core";

const JADE_PREFIX = "lr_jade:";
const JADE_DISABLED_PREFIX = "lr:jade_disabled:";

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

export interface JadeControls {
  isJadeEnabled: (playerId: string) => boolean;
  toggleJade: (player: Player) => boolean;
}

export function registerJadeRuntime(deps: {
  claimService: ChunkClaimService;
  teamStore: TeamStore;
  villagerService: VillagerService;
}): JadeControls {
  const { claimService, teamStore, villagerService } = deps;
  const lastPayload = new Map<string, { text: string; tick: number }>();

  function isJadeEnabled(playerId: string): boolean {
    return world.getDynamicProperty(`${JADE_DISABLED_PREFIX}${playerId}`) !== true;
  }

  function toggleJade(player: Player): boolean {
    const nextEnabled = !isJadeEnabled(player.id);
    world.setDynamicProperty(`${JADE_DISABLED_PREFIX}${player.id}`, !nextEnabled);
    if (!nextEnabled) {
      lastPayload.delete(player.id);
      try {
        player.onScreenDisplay.setTitle(JADE_PREFIX, {
          fadeInDuration: 0,
          stayDuration: 1,
          fadeOutDuration: 0
        });
      } catch {
        // ignore if player disconnected
      }
    }
    return nextEnabled;
  }

  system.runInterval(() => {
    const nowTick = system.currentTick;
    for (const player of world.getAllPlayers()) {
      try {
        const prev = lastPayload.get(player.id);
        if (!isJadeEnabled(player.id)) {
          if (prev?.text) {
            lastPayload.delete(player.id);
            player.onScreenDisplay.setTitle(JADE_PREFIX, {
              fadeInDuration: 0,
              stayDuration: 1,
              fadeOutDuration: 0
            });
          }
          continue;
        }

        let tooltipText = "";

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

          tooltipText = formatJadeEntityTooltip({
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
            tooltipText = formatJadeBlockTooltip({
              typeId: block.typeId,
              states,
              claimedByTeam
            });
          }
        }

        if (tooltipText.length > 0) {
          if (tooltipText !== prev?.text || nowTick - (prev?.tick ?? 0) >= 10) {
            lastPayload.set(player.id, { text: tooltipText, tick: nowTick });
            player.onScreenDisplay.setTitle(`${JADE_PREFIX}${tooltipText}`, {
              fadeInDuration: 0,
              stayDuration: 18,
              fadeOutDuration: 0
            });
          }
        } else if (prev?.text) {
          lastPayload.delete(player.id);
          player.onScreenDisplay.setTitle(JADE_PREFIX, {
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

  return { isJadeEnabled, toggleJade };
}

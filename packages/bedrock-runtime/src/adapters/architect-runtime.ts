import {
  EntityComponentTypes,
  ItemStack,
  Player,
  system,
  world,
  type EntityInventoryComponent
} from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import {
  ArchitectWorkbenchService,
  BIOME_THEME_UNLOCKS,
  ChunkClaimService,
  EventBus,
  TrainerProgressService
} from "@living-realms/core";
import { detectBiomeId } from "./biome-detect.js";

const BIOME_DISCOVERY_LABELS: Record<string, { biomeName: string; themeName: string }> = {
  "livingrealms:autumn_maple_grove": {
    biomeName: "Autumn Maple Grove",
    themeName: "Tudor"
  },
  "livingrealms:sakura_blossom_meadow": {
    biomeName: "Sakura Blossom Meadow",
    themeName: "Sakura Zen"
  },
  "livingrealms:lavender_highlands": {
    biomeName: "Lavender Highlands",
    themeName: "Lavender Cottage"
  },
  "livingrealms:frostpine_taiga": {
    biomeName: "Frostpine Taiga",
    themeName: "Frost Nordic"
  },
  "livingrealms:sunstone_canyon": {
    biomeName: "Sunstone Canyon",
    themeName: "Canyon Adobe"
  },
  "livingrealms:cypress_bayou": {
    biomeName: "Cypress Bayou",
    themeName: "Canyon Adobe"
  }
};

function countItemInInventory(player: Player, itemId: string): number {
  const inv = player.getComponent(EntityComponentTypes.Inventory) as
    | EntityInventoryComponent
    | undefined;
  const container = inv?.container;
  if (!container) {
    return 0;
  }
  let total = 0;
  for (let i = 0; i < container.size; i++) {
    const s = container.getItem(i);
    if (s && s.typeId === itemId) {
      total += s.amount;
    }
  }
  return total;
}

function consumeItems(player: Player, itemId: string, count: number): void {
  const inv = player.getComponent(EntityComponentTypes.Inventory) as
    | EntityInventoryComponent
    | undefined;
  const container = inv?.container;
  if (!container) {
    return;
  }
  let remaining = count;
  for (let i = 0; i < container.size && remaining > 0; i++) {
    const s = container.getItem(i);
    if (!s || s.typeId !== itemId) {
      continue;
    }
    if (s.amount <= remaining) {
      remaining -= s.amount;
      container.setItem(i, undefined);
    } else {
      s.amount -= remaining;
      remaining = 0;
      container.setItem(i, s);
    }
  }
}

function formatBadgeLabel(badgeId: string): string {
  return badgeId
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

async function openTrophyPedestal(
  player: Player,
  trainerProgressService?: TrainerProgressService
): Promise<void> {
  const badges = trainerProgressService?.getBadges(player.id) ?? [];
  const form = new ActionFormData()
    .title("Trophy Pedestal")
    .body(
      badges.length === 0
        ? "No Gym Badges displayed yet.\n\nChallenge Gym Leaders across the world to earn badges for your Trophy Pedestal."
        : `Trainer: ${player.name}\nBadges Earned: ${badges.length}\n\n${badges.map((b) => `- ${formatBadgeLabel(b)}`).join("\n")}`
    )
    .button("Close");
  await form.show(player);
}

export function registerArchitectRuntime(deps: {
  architectService: ArchitectWorkbenchService;
  bus: EventBus;
  claimService?: ChunkClaimService;
  trainerProgressService?: TrainerProgressService;
}): void {
  const { architectService, bus, claimService, trainerProgressService } = deps;
  const discoveredByPlayer = new Map<string, Set<string>>();

  async function openWorkbench(player: Player): Promise<void> {
    const unlocked = architectService.getUnlockedThemes(player.id);
    const recipes = architectService.getAvailableConversions(player.id);

    const form = new ActionFormData()
      .title("Architect's Workbench")
      .body(
        unlocked.length === 0
          ? "No architectural themes unlocked yet. Explore Living Realms biomes (Autumn Maple Grove, Sakura Blossom Meadow, Lavender Highlands, Frostpine Taiga, Sunstone Canyon) or purchase Blueprint Scrolls from the Safari Scout."
          : `Unlocked Themes: ${unlocked.join(", ")}\nSelect a conversion (crafts 4 at a time or all available up to 16):`
      );

    for (const r of recipes) {
      const have = countItemInInventory(player, r.inputBlockId);
      form.button(`${r.targetBlockId.replace("livingrealms:", "")} <- ${r.inputBlockId.replace("minecraft:", "").replace("livingrealms:", "")} (Have ${have})`);
    }
    if (recipes.length === 0) {
      form.button("Close");
    }

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined || recipes.length === 0) {
      return;
    }
    const recipe = recipes[res.selection];
    if (!recipe) {
      return;
    }
    const have = countItemInInventory(player, recipe.inputBlockId);
    const batch = Math.min(16, have);
    if (batch <= 0) {
      player.sendMessage(`You need ${recipe.inputBlockId} to craft ${recipe.targetBlockId}.`);
      return;
    }
    const conv = architectService.convertMaterial(
      player.id,
      recipe.inputBlockId,
      recipe.targetBlockId,
      batch
    );
    if (!conv.ok || !conv.outputCount) {
      player.sendMessage(conv.error ?? "Conversion failed.");
      return;
    }
    consumeItems(player, recipe.inputBlockId, batch);
    const inv = player.getComponent(EntityComponentTypes.Inventory) as
      | EntityInventoryComponent
      | undefined;
    const remainder = inv?.container?.addItem(
      new ItemStack(recipe.targetBlockId, conv.outputCount)
    );
    if (remainder) {
      try {
        player.dimension.spawnItem(remainder, player.location);
      } catch {
        // ignore spawn failure in unloaded chunks
      }
    }
    player.sendMessage(`Crafted ${conv.outputCount}x ${recipe.targetBlockId}.`);
  }

  world.beforeEvents.playerInteractWithBlock.subscribe((ev) => {
    if (ev.block.typeId === "livingrealms:architect_workbench") {
      ev.cancel = true;
      system.run(() => {
        void openWorkbench(ev.player);
      });
      return;
    }

    if (ev.itemStack?.typeId === "livingrealms:architect_chisel") {
      const dimensionId = ev.block.dimension.id.replace(/^minecraft:/, "");
      if (
        claimService &&
        !claimService.canPlayerModify(
          ev.player.id,
          dimensionId,
          Math.floor(ev.block.location.x),
          Math.floor(ev.block.location.z)
        )
      ) {
        ev.cancel = true;
        system.run(() => {
          ev.player.sendMessage("[Architect] Cannot chisel blocks inside a claimed chunk.");
        });
        return;
      }

      const cycled = architectService.cycleChiselVariant(ev.player.id, ev.block.typeId);
      if (cycled.ok && cycled.nextBlockId) {
        ev.cancel = true;
        const targetBlock = ev.block;
        const nextBlockId = cycled.nextBlockId;
        system.run(() => {
          targetBlock.setType(nextBlockId);
          ev.player.playSound("use.stone");
        });
      } else if (!cycled.ok && cycled.error) {
        ev.cancel = true;
        const msg = cycled.error;
        system.run(() => {
          ev.player.sendMessage(`[Architect] ${msg}`);
        });
      }
      return;
    }

    if (ev.block.typeId === "livingrealms:trophy_pedestal") {
      ev.cancel = true;
      system.run(() => {
        void openTrophyPedestal(ev.player, trainerProgressService);
      });
    }
  });

  // Periodic 40-tick biome discovery tracker
  system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
      try {
        const biomeId = detectBiomeId(player);
        if (!biomeId) {
          continue;
        }
        let seen = discoveredByPlayer.get(player.id);
        if (!seen) {
          seen = new Set<string>();
          discoveredByPlayer.set(player.id, seen);
        }
        if (!seen.has(biomeId)) {
          seen.add(biomeId);
          const themeId = BIOME_THEME_UNLOCKS[biomeId];
          const wasUnlocked = themeId
            ? architectService.isThemeUnlocked(player.id, themeId)
            : true;
          bus.emit("BIOME_DISCOVERED", {
            playerId: player.id,
            biomeId
          });
          const label = BIOME_DISCOVERY_LABELS[biomeId];
          if (label && themeId && !wasUnlocked) {
            player.sendMessage(
              `Discovered ${label.biomeName}! Unlocked ${label.themeName} architectural blueprints for your team.`
            );
          } else if (label) {
            player.sendMessage(`Discovered ${label.biomeName}!`);
          }
        }
      } catch {
        // ignore unloaded chunk locations
      }
    }
  }, 40);
}

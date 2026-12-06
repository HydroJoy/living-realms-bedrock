import {
  EntityComponentTypes,
  ItemStack,
  Player,
  system,
  world,
  type EntityInventoryComponent
} from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import { ArchitectWorkbenchService, EventBus } from "@living-realms/core";
import { detectBiomeId } from "./biome-detect.js";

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

export function registerArchitectRuntime(deps: {
  architectService: ArchitectWorkbenchService;
  bus: EventBus;
}): void {
  const { architectService, bus } = deps;
  const discoveredByPlayer = new Map<string, Set<string>>();

  async function openWorkbench(player: Player): Promise<void> {
    const unlocked = architectService.getUnlockedThemes(player.id);
    const recipes = architectService.getAvailableConversions(player.id);

    const form = new ActionFormData()
      .title("Architect's Workbench")
      .body(
        unlocked.length === 0
          ? "No architectural themes unlocked yet. Explore the Autumn Maple Grove biome or purchase a Tudor Blueprint Scroll from the Safari Scout."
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
    inv?.container?.addItem(new ItemStack(recipe.targetBlockId, conv.outputCount));
    player.sendMessage(`Crafted ${conv.outputCount}x ${recipe.targetBlockId}.`);
  }

  world.beforeEvents.playerInteractWithBlock.subscribe((ev) => {
    if (ev.block.typeId === "livingrealms:architect_workbench") {
      ev.cancel = true;
      system.run(() => {
        void openWorkbench(ev.player);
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
          bus.emit("BIOME_DISCOVERED", {
            playerId: player.id,
            biomeId
          });
          if (biomeId === "livingrealms:autumn_maple_grove") {
            player.sendMessage("Discovered Autumn Maple Grove! Unlocked Tudor architectural blueprints for your team.");
          }
        }
      } catch {
        // ignore unloaded chunk locations
      }
    }
  }, 40);
}

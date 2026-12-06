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
  PartyStore,
  SPECIES_BY_ID,
  VillagerService,
  createPokemonInstance,
  type MysteryEggData
} from "@living-realms/core";
import travelersConfig from "../../../../config/travelers.json" with { type: "json" };
import { detectBiomeId } from "./biome-detect.js";

const EGG_UID_PROP = "lr_mystery_egg_uid";
const EGG_DATA_PREFIX = "lr:egg:";

function countEmeralds(player: Player, costItemId: string): number {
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
    if (s && s.typeId === costItemId) {
      total += s.amount;
    }
  }
  return total;
}

function consumeCurrency(player: Player, itemId: string, amount: number): boolean {
  if (countEmeralds(player, itemId) < amount) {
    return false;
  }
  const inv = player.getComponent(EntityComponentTypes.Inventory) as
    | EntityInventoryComponent
    | undefined;
  const container = inv?.container;
  if (!container) {
    return false;
  }
  let rem = amount;
  for (let i = 0; i < container.size && rem > 0; i++) {
    const s = container.getItem(i);
    if (!s || s.typeId !== itemId) {
      continue;
    }
    if (s.amount <= rem) {
      rem -= s.amount;
      container.setItem(i, undefined);
    } else {
      s.amount -= rem;
      rem = 0;
      container.setItem(i, s);
    }
  }
  return true;
}

export function registerVillagerRuntime(deps: {
  villagerService: VillagerService;
  partyStore: PartyStore;
  architectService: ArchitectWorkbenchService;
}): void {
  const { villagerService, partyStore, architectService } = deps;
  const lastPlayerPos = new Map<string, { x: number; z: number }>();

  async function openVillagerMenu(player: Player, npcId: string): Promise<void> {
    const fr = villagerService.getFriendship(player.id, npcId);
    const form = new ActionFormData()
      .title("Living Villager")
      .body(`Friendship: ${fr.tier} (${fr.points} pts)`)
      .button("Talk / Local Rumor")
      .button("Give Emerald Gift")
      .button("Give Apple Gift");

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }
    if (res.selection === 0) {
      const rumor = villagerService.getRumor(npcId, Math.floor(Date.now() / 60000));
      player.sendMessage(`Villager: "${rumor}"`);
    } else if (res.selection === 1) {
      if (!consumeCurrency(player, "minecraft:emerald", 1)) {
        player.sendMessage("You need 1 Emerald to give as a gift.");
        return;
      }
      const g = villagerService.giveGift(player.id, npcId, "minecraft:emerald");
      player.sendMessage(`${g.reply} (${g.tier} - ${g.points} pts)`);
    } else {
      if (!consumeCurrency(player, "minecraft:apple", 1)) {
        player.sendMessage("You need 1 Apple to give as a gift.");
        return;
      }
      const g = villagerService.giveGift(player.id, npcId, "minecraft:apple");
      player.sendMessage(`${g.reply} (${g.tier} - ${g.points} pts)`);
    }
  }

  async function openSafariScoutMenu(player: Player): Promise<void> {
    const trades = travelersConfig.travelers.safari_scout.trades;
    const form = new ActionFormData()
      .title("Safari Scout")
      .body("Rare field supplies, Mystery Pokemon Eggs, and architectural scrolls.");

    for (const t of trades) {
      form.button(`${t.displayName} x${t.quantity} (${t.costAmount} Emeralds)`);
    }

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }
    const trade = trades[res.selection];
    if (!trade) {
      return;
    }
    if (!consumeCurrency(player, trade.costItemId, trade.costAmount)) {
      player.sendMessage(`You need ${trade.costAmount} Emeralds for ${trade.displayName}.`);
      return;
    }

    const inv = player.getComponent(EntityComponentTypes.Inventory) as
      | EntityInventoryComponent
      | undefined;

    if ("unlockTheme" in trade && typeof trade.unlockTheme === "string") {
      architectService.unlockTheme(player.id, trade.unlockTheme);
      player.sendMessage(`Safari Scout taught you the "${trade.unlockTheme}" architectural blueprint!`);
      return;
    }

    if (trade.itemId === "livingrealms:mystery_egg") {
      const biomeId = detectBiomeId(player) ?? "default";
      const egg = villagerService.rollMysteryEgg(biomeId);
      const stack = new ItemStack("livingrealms:mystery_egg", 1);
      stack.setDynamicProperty(EGG_UID_PROP, egg.eggUid);
      stack.setLore([
        "Mystery Pokemon Egg",
        `Steps: 0/${egg.requiredSteps}`,
        "Species: Unknown until hatched"
      ]);
      world.setDynamicProperty(`${EGG_DATA_PREFIX}${egg.eggUid}`, JSON.stringify(egg));
      inv?.container?.addItem(stack);
      player.sendMessage("Received a Mystery Pokemon Egg! Walk with it in your inventory to hatch it.");
      return;
    }

    inv?.container?.addItem(new ItemStack(trade.itemId, trade.quantity));
    player.sendMessage(`Purchased ${trade.quantity}x ${trade.displayName}.`);
  }

  world.beforeEvents.playerInteractWithEntity.subscribe((ev) => {
    const typeId = ev.target.typeId;
    if (typeId === "livingrealms:npc_nurse_joy") {
      ev.cancel = true;
      const player = ev.player;
      const npcId = ev.target.id;
      system.run(() => {
        partyStore.healAll(player.id);
        const msg = villagerService.recordNurseJoyHeal(player.id, npcId);
        player.sendMessage(msg);
      });
    } else if (typeId === "livingrealms:npc_villager") {
      ev.cancel = true;
      const player = ev.player;
      const npcId = ev.target.id;
      system.run(() => {
        void openVillagerMenu(player, npcId);
      });
    } else if (typeId === "livingrealms:npc_traveler") {
      ev.cancel = true;
      const player = ev.player;
      system.run(() => {
        void openSafariScoutMenu(player);
      });
    }
  });

  // Walking step tracker for Mystery Eggs in player inventories (every 20 ticks = 1 sec)
  system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
      const prev = lastPlayerPos.get(player.id);
      const cur = { x: player.location.x, z: player.location.z };
      lastPlayerPos.set(player.id, cur);
      if (!prev) {
        continue;
      }
      const dist = Math.hypot(cur.x - prev.x, cur.z - prev.z);
      const steps = Math.floor(dist);
      if (steps <= 0 || steps > 20) {
        continue;
      }

      const inv = player.getComponent(EntityComponentTypes.Inventory) as
        | EntityInventoryComponent
        | undefined;
      const container = inv?.container;
      if (!container) {
        continue;
      }

      for (let i = 0; i < container.size; i++) {
        const s = container.getItem(i);
        if (!s || s.typeId !== "livingrealms:mystery_egg") {
          continue;
        }
        const uid = s.getDynamicProperty(EGG_UID_PROP);
        if (typeof uid !== "string") {
          continue;
        }
        const raw = world.getDynamicProperty(`${EGG_DATA_PREFIX}${uid}`);
        if (typeof raw !== "string") {
          continue;
        }
        const egg = JSON.parse(raw) as MysteryEggData;
        const next = villagerService.advanceEggSteps(egg, steps);
        if (next.hatched && next.speciesId) {
          container.setItem(i, undefined);
          world.setDynamicProperty(`${EGG_DATA_PREFIX}${uid}`, undefined);
          const hatchedMon = createPokemonInstance(next.speciesId, 5);
          const added = partyStore.addCaught(player.id, hatchedMon);
          const name = SPECIES_BY_ID[next.speciesId]?.name ?? next.speciesId;
          player.sendMessage(
            `Your Mystery Egg hatched into ${name}! Added to ${added.destination === "party" ? "party" : `PC Box ${(added.boxIndex ?? 0) + 1}`}.`
          );
          try {
            player.playSound(`livingrealms.cry.${next.speciesId}`);
          } catch {
            // ignore
          }
        } else {
          world.setDynamicProperty(`${EGG_DATA_PREFIX}${uid}`, JSON.stringify(next.egg));
          s.setLore([
            "Mystery Pokemon Egg",
            `Steps: ${next.egg.stepsWalked}/${next.egg.requiredSteps}`,
            "Species: Unknown until hatched"
          ]);
          container.setItem(i, s);
        }
      }
    }
  }, 20);
}

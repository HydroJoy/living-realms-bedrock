import {
  EnchantmentType,
  EntityComponentTypes,
  ItemComponentTypes,
  ItemStack,
  Player,
  system,
  world,
  type Entity,
  type EntityHungerComponent,
  type EntityInventoryComponent,
  type EntityItemComponent,
  type ItemDurabilityComponent,
  type ItemEnchantableComponent
} from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import {
  BACKPACK_TIER_CONFIG,
  BackpackStore,
  DEFAULT_VOID_JUNK,
  PORTABLE_CRAFT_RECIPES,
  PartyStore,
  hasChipInstalled,
  isBlockedNbtItem,
  shouldVoidItem,
  tryAutoFeedFromBackpack,
  tryMagnetInsert,
  type BackpackData,
  type BackpackTier,
  type SerializedItem
} from "@living-realms/core";

const BACKPACK_UUID_PROP = "lr_backpack_uuid";
const ENTITY_OWNER_PROP = "lr_backpack_owner";

const BACKPACK_ITEM_TO_TIER: Record<string, BackpackTier> = {
  "livingrealms:leather_backpack": "leather",
  "livingrealms:iron_backpack": "iron",
  "livingrealms:gold_backpack": "gold",
  "livingrealms:diamond_backpack": "diamond",
  "livingrealms:netherite_backpack": "netherite"
};

const TIER_TO_BACKPACK_ITEM: Record<BackpackTier, string> = {
  leather: "livingrealms:leather_backpack",
  iron: "livingrealms:iron_backpack",
  gold: "livingrealms:gold_backpack",
  diamond: "livingrealms:diamond_backpack",
  netherite: "livingrealms:netherite_backpack"
};

const TIER_TO_PROP_ENTITY: Record<BackpackTier, string> = {
  leather: "livingrealms:leather_backpack_prop",
  iron: "livingrealms:iron_backpack_prop",
  gold: "livingrealms:gold_backpack_prop",
  diamond: "livingrealms:diamond_backpack_prop",
  netherite: "livingrealms:netherite_backpack_prop"
};

const PROP_ENTITY_SET = new Set(Object.values(TIER_TO_PROP_ENTITY));

const NEXT_TIER_UPGRADE: Partial<
  Record<
    BackpackTier,
    { targetTier: BackpackTier; costItemId: string; costAmount: number; costLabel: string }
  >
> = {
  leather: {
    targetTier: "iron",
    costItemId: "minecraft:iron_ingot",
    costAmount: 8,
    costLabel: "8 Iron Ingots"
  },
  iron: {
    targetTier: "gold",
    costItemId: "minecraft:gold_ingot",
    costAmount: 8,
    costLabel: "8 Gold Ingots"
  },
  gold: {
    targetTier: "diamond",
    costItemId: "minecraft:diamond",
    costAmount: 8,
    costLabel: "8 Diamonds"
  },
  diamond: {
    targetTier: "netherite",
    costItemId: "minecraft:netherite_ingot",
    costAmount: 1,
    costLabel: "1 Netherite Ingot"
  }
};

const CHIP_ITEMS = [
  { itemId: "livingrealms:magnet_chip", alias: "magnet", label: "Magnet Chip" },
  { itemId: "livingrealms:autofeed_chip", alias: "autofeed", label: "Auto-Feed Chip" },
  { itemId: "livingrealms:crafting_chip", alias: "crafting", label: "Portable Crafting Chip" },
  { itemId: "livingrealms:void_filter_chip", alias: "void_filter", label: "Void Filter Chip" },
  { itemId: "livingrealms:pokecare_chip", alias: "pokecare", label: "Field Poke-Care Chip" }
] as const;

function serializeItemStack(stack: ItemStack | undefined): SerializedItem | null {
  if (!stack) {
    return null;
  }
  const dur = stack.getComponent(ItemComponentTypes.Durability) as
    | ItemDurabilityComponent
    | undefined;
  const enchComp = stack.getComponent("minecraft:enchantable") as
    | ItemEnchantableComponent
    | undefined;
  const enchantments = enchComp
    ? enchComp.getEnchantments().map((e) => ({
        id: typeof e.type === "string" ? e.type : e.type.id,
        level: e.level
      }))
    : undefined;

  return {
    typeId: stack.typeId,
    amount: stack.amount,
    maxStackSize: stack.maxAmount,
    nameTag: stack.nameTag,
    durabilityDamage: dur?.damage,
    lore: stack.getLore(),
    enchantments: enchantments && enchantments.length > 0 ? enchantments : undefined
  };
}

function deserializeItemStack(item: SerializedItem | null): ItemStack | undefined {
  if (!item) {
    return undefined;
  }
  const stack = new ItemStack(item.typeId, item.amount);
  if (item.nameTag) {
    stack.nameTag = item.nameTag;
  }
  if (item.lore && item.lore.length > 0) {
    stack.setLore(item.lore);
  }
  if (typeof item.durabilityDamage === "number") {
    const dur = stack.getComponent("minecraft:durability") as ItemDurabilityComponent | undefined;
    if (dur) {
      dur.damage = Math.min(item.durabilityDamage, dur.maxDurability);
    }
  }
  if (item.enchantments && item.enchantments.length > 0) {
    const ench = stack.getComponent("minecraft:enchantable") as ItemEnchantableComponent | undefined;
    if (ench) {
      for (const e of item.enchantments) {
        try {
          ench.addEnchantment({ type: new EnchantmentType(e.id), level: e.level });
        } catch {
          // ignore incompatible enchantment
        }
      }
    }
  }
  return stack;
}

function getBackpackUuidFromItem(stack: ItemStack | undefined): string | undefined {
  if (!stack || !BACKPACK_ITEM_TO_TIER[stack.typeId]) {
    return undefined;
  }
  const val = stack.getDynamicProperty(BACKPACK_UUID_PROP);
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

function capitalizeWord(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function totalUsedSlots(data: BackpackData): number {
  let count = 0;
  for (const page of data.pages) {
    count += page.filter(Boolean).length;
  }
  return count;
}

function setBackpackItemMetadata(stack: ItemStack, data: BackpackData): void {
  const cfg = BACKPACK_TIER_CONFIG[data.tier];
  const totalSlots = cfg.pages * cfg.slotsPerPage;
  const used = totalUsedSlots(data);
  stack.setDynamicProperty(BACKPACK_UUID_PROP, data.uuid);
  stack.setLore([
    `Tier: ${capitalizeWord(data.tier)} (${used}/${totalSlots}) Page ${data.activePage + 1}/${cfg.pages}`,
    `Chips: ${data.chips.length > 0 ? data.chips.join(", ") : "None"}`,
    `ID: ${data.uuid.slice(0, 12)}`
  ]);
}

function ensureBackpackInitialized(
  store: BackpackStore,
  player: Player,
  slotIndex: number,
  stack: ItemStack
): string {
  const existingUuid = getBackpackUuidFromItem(stack);
  if (existingUuid && store.load(existingUuid)) {
    return existingUuid;
  }
  const tier = BACKPACK_ITEM_TO_TIER[stack.typeId] ?? "leather";
  const created = store.createBackpack(tier, player.id, existingUuid);
  const inv = player.getComponent(EntityComponentTypes.Inventory) as EntityInventoryComponent | undefined;
  setBackpackItemMetadata(stack, created);
  inv?.container?.setItem(slotIndex, stack);
  return created.uuid;
}

function countInventoryItem(player: Player, itemId: string): number {
  const inv = player.getComponent(EntityComponentTypes.Inventory) as EntityInventoryComponent | undefined;
  const container = inv?.container;
  if (!container) return 0;
  let total = 0;
  for (let i = 0; i < container.size; i++) {
    const s = container.getItem(i);
    if (s && s.typeId === itemId) total += s.amount;
  }
  return total;
}

function consumeInventoryItem(player: Player, itemId: string, amount: number): boolean {
  if (countInventoryItem(player, itemId) < amount) return false;
  const inv = player.getComponent(EntityComponentTypes.Inventory) as EntityInventoryComponent | undefined;
  const container = inv?.container;
  if (!container) return false;
  let rem = amount;
  for (let i = 0; i < container.size && rem > 0; i++) {
    const s = container.getItem(i);
    if (!s || s.typeId !== itemId) continue;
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

export function registerBackpackRuntime(deps: {
  backpackStore: BackpackStore;
  partyStore?: PartyStore;
}): void {
  const { backpackStore, partyStore } = deps;

  function flushAndPickUpPlacedBackpack(prop: Entity, player: Player): void {
    const uuid = prop.getDynamicProperty(BACKPACK_UUID_PROP);
    if (typeof uuid !== "string") {
      prop.remove();
      return;
    }
    const dataBefore = backpackStore.load(uuid);
    const tier = dataBefore?.tier ?? "leather";
    const cfg = BACKPACK_TIER_CONFIG[tier];
    const pageIdx = dataBefore?.activePage ?? 0;

    const inv = prop.getComponent(EntityComponentTypes.Inventory) as
      | EntityInventoryComponent
      | undefined;
    const container = inv?.container;
    if (container) {
      const items: Array<SerializedItem | null> = [];
      for (let i = 0; i < cfg.slotsPerPage; i++) {
        items.push(serializeItemStack(container.getItem(i)));
      }
      const res = backpackStore.savePage(uuid, pageIdx, items);
      if (res.rejectedItems.length > 0) {
        const playerInv = player.getComponent(EntityComponentTypes.Inventory) as
          | EntityInventoryComponent
          | undefined;
        for (const rej of res.rejectedItems) {
          const restored = deserializeItemStack(rej);
          if (restored) {
            playerInv?.container?.addItem(restored);
          }
        }
        player.sendMessage("Complex-NBT items (shulkers, books, maps) were returned to your inventory.");
      }
    }
    backpackStore.releaseOpenLock(uuid, prop.id);
    const data = backpackStore.load(uuid);
    const itemId = TIER_TO_BACKPACK_ITEM[data?.tier ?? tier];
    const item = new ItemStack(itemId, 1);
    if (data) {
      setBackpackItemMetadata(item, data);
    } else {
      item.setDynamicProperty(BACKPACK_UUID_PROP, uuid);
    }
    const pInv = player.getComponent(EntityComponentTypes.Inventory) as
      | EntityInventoryComponent
      | undefined;
    pInv?.container?.addItem(item);
    prop.remove();
  }

  async function openPortableCraftMenu(player: Player): Promise<void> {
    const form = new ActionFormData()
      .title("Portable Crafting Chip")
      .body("Craft essential field supplies directly from your inventory:");
    for (const r of PORTABLE_CRAFT_RECIPES) {
      const canCraft = r.ingredients.every((ing) => countInventoryItem(player, ing.itemId) >= ing.count);
      const reqText = r.ingredients.map((ing) => `${ing.count} ${ing.label}`).join(", ");
      form.button(`${r.label} [${reqText}]${canCraft ? " [Ready]" : ""}`);
    }
    form.button("Back");

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined || res.selection >= PORTABLE_CRAFT_RECIPES.length) {
      return;
    }
    const recipe = PORTABLE_CRAFT_RECIPES[res.selection];
    for (const ing of recipe.ingredients) {
      if (countInventoryItem(player, ing.itemId) < ing.count) {
        player.sendMessage(`Missing ingredients for ${recipe.label} (need ${ing.count}x ${ing.label}).`);
        return;
      }
    }
    for (const ing of recipe.ingredients) {
      consumeInventoryItem(player, ing.itemId, ing.count);
    }
    const pInv = player.getComponent(EntityComponentTypes.Inventory) as EntityInventoryComponent | undefined;
    pInv?.container?.addItem(new ItemStack(recipe.outputItemId, recipe.outputCount));
    player.sendMessage(`Crafted ${recipe.label}!`);
  }

  async function openVoidFilterMenu(player: Player, uuid: string, slotIndex: number): Promise<void> {
    const data = backpackStore.load(uuid);
    if (!data) return;
    const activeList = data.filterList.length > 0 ? data.filterList : [...DEFAULT_VOID_JUNK];
    const form = new ActionFormData()
      .title("Void Filter Chip")
      .body(
        `Mode: ${data.filterMode}\n` +
        `Entries (${activeList.length}): ${activeList.slice(0, 6).join(", ")}${activeList.length > 6 ? "..." : ""}`
      )
      .button(`Toggle Mode (${data.filterMode})`)
      .button("Add Offhand/Slot-0 Item to Filter")
      .button("Load Junk Blacklist Preset")
      .button("Clear Filter List")
      .button("Back");

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined || res.selection === 4) {
      return;
    }
    if (res.selection === 0) {
      const nextMode = data.filterMode === "blacklist" ? "whitelist" : "blacklist";
      backpackStore.updateFilter(uuid, nextMode, data.filterList);
      player.sendMessage(`Void Filter set to ${nextMode} mode.`);
    } else if (res.selection === 1) {
      const pInv = player.getComponent(EntityComponentTypes.Inventory) as EntityInventoryComponent | undefined;
      const sample = pInv?.container?.getItem(slotIndex === 0 ? 1 : 0);
      if (!sample) {
        player.sendMessage("Place the sample item in slot 1 (first hotbar slot) to add it to the filter.");
        return;
      }
      const nextList = [...new Set([...data.filterList, sample.typeId.toLowerCase()])];
      backpackStore.updateFilter(uuid, data.filterMode, nextList);
      player.sendMessage(`Added ${sample.typeId} to backpack filter.`);
    } else if (res.selection === 2) {
      backpackStore.updateFilter(uuid, "blacklist", [...DEFAULT_VOID_JUNK]);
      player.sendMessage("Loaded default junk blacklist preset.");
    } else if (res.selection === 3) {
      backpackStore.updateFilter(uuid, data.filterMode, []);
      player.sendMessage("Cleared custom filter entries.");
    }
  }

  async function openBackpackQuickMenu(player: Player, uuid: string, slotIndex: number): Promise<void> {
    const data = backpackStore.load(uuid);
    if (!data) {
      return;
    }
    const cfg = BACKPACK_TIER_CONFIG[data.tier];
    const used = totalUsedSlots(data);
    const totalSlots = cfg.pages * cfg.slotsPerPage;
    const upgradeInfo = NEXT_TIER_UPGRADE[data.tier];
    const hasCrafting = hasChipInstalled(data, "crafting");
    const hasVoid = hasChipInstalled(data, "void_filter");
    const hasPokecare = hasChipInstalled(data, "pokecare");

    const form = new ActionFormData()
      .title(`${capitalizeWord(data.tier)} Backpack Quick Menu`)
      .body(
        `Tier: ${capitalizeWord(data.tier)} (${used}/${totalSlots} slots) | Page ${data.activePage + 1}/${cfg.pages}\n` +
        `Chips (${data.chips.length}/${cfg.maxChips}): ${data.chips.length > 0 ? data.chips.join(", ") : "None"}\n` +
        `Sneak + Use on a block to place the 3D backpack and open its ${cfg.slotsPerPage}-slot grid.`
      );

    const actions: Array<() => Promise<void> | void> = [];

    if (cfg.pages > 1) {
      form.button(`Switch Active Page (${data.activePage + 1}/${cfg.pages})`);
      actions.push(async () => {
        const nextPage = (data.activePage + 1) % cfg.pages;
        backpackStore.setActivePage(uuid, nextPage);
        const updated = backpackStore.load(uuid);
        const pInv = player.getComponent(EntityComponentTypes.Inventory) as EntityInventoryComponent | undefined;
        const held = pInv?.container?.getItem(slotIndex);
        if (held && updated) {
          setBackpackItemMetadata(held, updated);
          pInv?.container?.setItem(slotIndex, held);
        }
        player.sendMessage(`Switched backpack active page to ${nextPage + 1}/${cfg.pages}.`);
      });
    }

    form.button("Install Upgrade Chip (from inventory)");
    actions.push(async () => {
      const available = CHIP_ITEMS.map((c) => ({
        ...c,
        count: countInventoryItem(player, c.itemId)
      })).filter((c) => c.count > 0);
      if (available.length === 0) {
        player.sendMessage("Carry any Upgrade Chip (Magnet, Auto-Feed, Crafting, Void Filter, Poke-Care) to install it.");
        return;
      }
      const chipForm = new ActionFormData()
        .title("Install Upgrade Chip")
        .body("Select a chip from your inventory to install:");
      for (const c of available) {
        chipForm.button(`${c.label} (x${c.count})`);
      }
      chipForm.button("Cancel");
      const cRes = await chipForm.show(player);
      if (cRes.canceled || cRes.selection === undefined || cRes.selection >= available.length) {
        return;
      }
      const picked = available[cRes.selection]!;
      const install = backpackStore.installChip(uuid, picked.alias);
      if (!install.ok) {
        player.sendMessage(install.error ?? "Cannot install chip.");
        return;
      }
      consumeInventoryItem(player, picked.itemId, 1);
      const updated = backpackStore.load(uuid);
      const pInv = player.getComponent(EntityComponentTypes.Inventory) as EntityInventoryComponent | undefined;
      const held = pInv?.container?.getItem(slotIndex);
      if (held && updated) {
        setBackpackItemMetadata(held, updated);
        pInv?.container?.setItem(slotIndex, held);
      }
      player.sendMessage(`Installed ${picked.label} into your ${capitalizeWord(data.tier)} Backpack!`);
    });

    if (upgradeInfo) {
      form.button(`Upgrade to ${capitalizeWord(upgradeInfo.targetTier)} (${upgradeInfo.costLabel})`);
      actions.push(() => {
        if (!consumeInventoryItem(player, upgradeInfo.costItemId, upgradeInfo.costAmount)) {
          player.sendMessage(`You need ${upgradeInfo.costLabel} to upgrade to ${capitalizeWord(upgradeInfo.targetTier)}.`);
          return;
        }
        const upRes = backpackStore.upgradeTier(uuid, upgradeInfo.targetTier);
        if (!upRes.ok || !upRes.pack) {
          player.sendMessage(upRes.error ?? "Upgrade failed.");
          return;
        }
        const pInv = player.getComponent(EntityComponentTypes.Inventory) as EntityInventoryComponent | undefined;
        const newStack = new ItemStack(TIER_TO_BACKPACK_ITEM[upgradeInfo.targetTier], 1);
        setBackpackItemMetadata(newStack, upRes.pack);
        pInv?.container?.setItem(slotIndex, newStack);
        player.sendMessage(`Upgraded backpack to ${capitalizeWord(upgradeInfo.targetTier)} tier!`);
      });
    }

    if (hasCrafting) {
      form.button("Portable Crafting Grid");
      actions.push(() => openPortableCraftMenu(player));
    }
    if (hasVoid) {
      form.button("Void Filter Settings");
      actions.push(() => openVoidFilterMenu(player, uuid, slotIndex));
    }
    if (hasPokecare && partyStore) {
      form.button("Field Poke-Care (Heal Party)");
      actions.push(() => {
        partyStore.healAll(player.id);
        player.sendMessage("Field Poke-Care Chip restored your Pokemon party to full HP and PP!");
      });
    }

    form.button("View Active Page Contents");
    actions.push(async () => {
      const pageItems = data.pages[data.activePage] ?? [];
      const lines = pageItems
        .filter((item): item is SerializedItem => item !== null)
        .map((item) => `- ${item.typeId} x${item.amount}`);
      await new ActionFormData()
        .title(`Backpack Page ${data.activePage + 1}/${cfg.pages}`)
        .body(lines.length > 0 ? lines.join("\n") : "Current page is empty.")
        .button("Close")
        .show(player);
    });

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }
    const handler = actions[res.selection];
    if (handler) {
      await handler();
    }
  }

  // Place 3D backpack when sneaking + using on a block; otherwise open Quick Menu
  world.beforeEvents.itemUse.subscribe((ev) => {
    const stack = ev.itemStack;
    const itemTier = BACKPACK_ITEM_TO_TIER[stack.typeId];
    if (!itemTier) {
      return;
    }
    const player = ev.source;
    const slotIndex = player.selectedSlotIndex;
    if (player.isSneaking) {
      const hit = player.getBlockFromViewDirection({ maxDistance: 5 });
      if (hit) {
        ev.cancel = true;
        system.run(() => {
          const uuid = ensureBackpackInitialized(backpackStore, player, slotIndex, stack);
          if (!backpackStore.acquireOpenLock(uuid, `placing:${player.id}`)) {
            player.sendMessage("This backpack UUID is already placed or open elsewhere.");
            return;
          }
          const data = backpackStore.load(uuid);
          const actualTier = data?.tier ?? itemTier;
          const propEntityId = TIER_TO_PROP_ENTITY[actualTier];
          const spawnLoc = {
            x: hit.block.location.x + 0.5,
            y: hit.block.location.y + 1,
            z: hit.block.location.z + 0.5
          };
          const prop = player.dimension.spawnEntity(propEntityId, spawnLoc);
          prop.setDynamicProperty(BACKPACK_UUID_PROP, uuid);
          prop.setDynamicProperty(ENTITY_OWNER_PROP, player.id);
          backpackStore.releaseOpenLock(uuid, `placing:${player.id}`);
          backpackStore.acquireOpenLock(uuid, prop.id);

          const cfg = BACKPACK_TIER_CONFIG[actualTier];
          const activePage = data?.activePage ?? 0;
          const pageItems = data?.pages[activePage] ?? [];
          const propInv = prop.getComponent(EntityComponentTypes.Inventory) as
            | EntityInventoryComponent
            | undefined;
          if (data && propInv?.container) {
            for (let i = 0; i < cfg.slotsPerPage; i++) {
              propInv.container.setItem(i, deserializeItemStack(pageItems[i] ?? null));
            }
          }
          const pInv = player.getComponent(EntityComponentTypes.Inventory) as
            | EntityInventoryComponent
            | undefined;
          pInv?.container?.setItem(slotIndex, undefined);
        });
        return;
      }
    }
    system.run(() => {
      const uuid = ensureBackpackInitialized(backpackStore, player, slotIndex, stack);
      void openBackpackQuickMenu(player, uuid, slotIndex);
    });
  });

  // Sneak + Interact on placed 3D backpack picks it up cleanly; normal Interact opens native grid
  world.beforeEvents.playerInteractWithEntity.subscribe((ev) => {
    if (!PROP_ENTITY_SET.has(ev.target.typeId)) {
      return;
    }
    if (ev.player.isSneaking) {
      ev.cancel = true;
      system.run(() => flushAndPickUpPlacedBackpack(ev.target, ev.player));
    }
  });

  // Breaking placed backpack entity saves & drops sealed UUID backpack (never spills)
  world.afterEvents.entityHitEntity.subscribe((ev) => {
    if (!PROP_ENTITY_SET.has(ev.hitEntity.typeId)) {
      return;
    }
    if (ev.damagingEntity instanceof Player) {
      flushAndPickUpPlacedBackpack(ev.hitEntity, ev.damagingEntity);
    }
  });

  // 15-tick Magnet + Void Filter + Auto-Feed loop for carried backpacks
  system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
      const inv = player.getComponent(EntityComponentTypes.Inventory) as
        | EntityInventoryComponent
        | undefined;
      const container = inv?.container;
      if (!container) {
        continue;
      }

      const nearby = player.dimension.getEntities({
        type: "minecraft:item",
        location: player.location,
        maxDistance: 5
      });

      const hunger = player.getComponent(EntityComponentTypes.Hunger) as
        | EntityHungerComponent
        | undefined;

      for (let i = 0; i < container.size; i++) {
        const s = container.getItem(i);
        const uuid = getBackpackUuidFromItem(s);
        if (!uuid) continue;
        const data = backpackStore.load(uuid);
        if (!data) continue;

        let changed = false;

        if (hasChipInstalled(data, "magnet") && nearby.length > 0) {
          for (const itemEntity of nearby) {
            if (!itemEntity.isValid) continue;
            const itemComp = itemEntity.getComponent(EntityComponentTypes.Item) as
              | EntityItemComponent
              | undefined;
            const stack = itemComp?.itemStack;
            if (!stack) continue;
            if (shouldVoidItem(data, stack.typeId)) {
              itemEntity.remove();
              continue;
            }
            if (isBlockedNbtItem(stack.typeId).blocked) continue;
            const ser = serializeItemStack(stack);
            if (!ser) continue;
            const res = tryMagnetInsert(data, ser);
            if (res.inserted > 0) {
              changed = true;
              if (res.remaining <= 0) {
                itemEntity.remove();
              } else {
                stack.amount = res.remaining;
                itemEntity.dimension.spawnItem(stack, itemEntity.location);
                itemEntity.remove();
              }
            }
          }
        }

        if (hunger && hasChipInstalled(data, "autofeed") && hunger.currentValue <= 16) {
          const feed = tryAutoFeedFromBackpack(data, hunger.currentValue);
          if (feed.fed) {
            hunger.setCurrentValue(Math.min(20, hunger.currentValue + feed.hungerRestored));
            changed = true;
          }
        }

        if (changed) {
          backpackStore.save(data);
          const held = container.getItem(i);
          if (held) {
            setBackpackItemMetadata(held, data);
            container.setItem(i, held);
          }
        }
      }
    }
  }, 15);
}

import {
  EnchantmentType,
  EntityComponentTypes,
  ItemComponentTypes,
  ItemStack,
  Player,
  system,
  world,
  type Entity,
  type EntityInventoryComponent,
  type EntityItemComponent,
  type ItemDurabilityComponent,
  type ItemEnchantableComponent
} from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import {
  BackpackStore,
  isBlockedNbtItem,
  tryMagnetInsert,
  type SerializedItem
} from "@living-realms/core";

const BACKPACK_UUID_PROP = "lr_backpack_uuid";
const ENTITY_OWNER_PROP = "lr_backpack_owner";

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
  if (!stack || stack.typeId !== "livingrealms:leather_backpack") {
    return undefined;
  }
  const val = stack.getDynamicProperty(BACKPACK_UUID_PROP);
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

function setBackpackItemMetadata(stack: ItemStack, uuid: string, usedSlots: number, chips: string[]): void {
  stack.setDynamicProperty(BACKPACK_UUID_PROP, uuid);
  stack.setLore([
    `Tier: Leather (${usedSlots}/18)`,
    `Chips: ${chips.length > 0 ? chips.join(", ") : "None"}`,
    `ID: ${uuid.slice(0, 12)}`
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
  const created = store.createBackpack("leather", player.id, existingUuid);
  const inv = player.getComponent(EntityComponentTypes.Inventory) as EntityInventoryComponent | undefined;
  setBackpackItemMetadata(stack, created.uuid, 0, created.chips);
  inv?.container?.setItem(slotIndex, stack);
  return created.uuid;
}

export function registerBackpackRuntime(deps: { backpackStore: BackpackStore }): void {
  const { backpackStore } = deps;

  function flushAndPickUpPlacedBackpack(prop: Entity, player: Player): void {
    const uuid = prop.getDynamicProperty(BACKPACK_UUID_PROP);
    if (typeof uuid !== "string") {
      prop.remove();
      return;
    }
    const inv = prop.getComponent(EntityComponentTypes.Inventory) as
      | EntityInventoryComponent
      | undefined;
    const container = inv?.container;
    if (container) {
      const items: Array<SerializedItem | null> = [];
      for (let i = 0; i < 18; i++) {
        items.push(serializeItemStack(container.getItem(i)));
      }
      const res = backpackStore.savePage(uuid, 0, items);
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
    const usedSlots = data ? data.pages[0].filter(Boolean).length : 0;
    const item = new ItemStack("livingrealms:leather_backpack", 1);
    setBackpackItemMetadata(item, uuid, usedSlots, data?.chips ?? []);
    const pInv = player.getComponent(EntityComponentTypes.Inventory) as
      | EntityInventoryComponent
      | undefined;
    pInv?.container?.addItem(item);
    prop.remove();
  }

  async function openBackpackQuickMenu(player: Player, uuid: string, slotIndex: number): Promise<void> {
    const data = backpackStore.load(uuid);
    if (!data) {
      return;
    }
    const used = data.pages[0].filter(Boolean).length;
    const form = new ActionFormData()
      .title("Leather Backpack Quick Menu")
      .body(
        `Tier: Leather (${used}/18 slots used)\n` +
        `Chips: ${data.chips.length > 0 ? data.chips.join(", ") : "None"}\n` +
        `Sneak + Use on a block to place the 3D backpack and open its native 18-slot grid.`
      )
      .button("Install Magnet Chip (from inventory)")
      .button(`Filter Mode: ${data.filterMode}`)
      .button("View Stored Item Summary");

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }
    if (res.selection === 0) {
      const pInv = player.getComponent(EntityComponentTypes.Inventory) as
        | EntityInventoryComponent
        | undefined;
      const container = pInv?.container;
      if (!container) {
        return;
      }
      let consumed = false;
      for (let i = 0; i < container.size; i++) {
        const s = container.getItem(i);
        if (s && s.typeId === "livingrealms:magnet_chip") {
          const install = backpackStore.installChip(uuid, "magnet");
          if (!install.ok) {
            player.sendMessage(install.error ?? "Cannot install Magnet Chip.");
            return;
          }
          if (s.amount <= 1) {
            container.setItem(i, undefined);
          } else {
            s.amount -= 1;
            container.setItem(i, s);
          }
          consumed = true;
          break;
        }
      }
      if (!consumed) {
        player.sendMessage("Hold or carry a Magnet Chip in your inventory to install it.");
        return;
      }
      const updated = backpackStore.load(uuid);
      const held = container.getItem(slotIndex);
      if (held && held.typeId === "livingrealms:leather_backpack" && updated) {
        setBackpackItemMetadata(held, uuid, used, updated.chips);
        container.setItem(slotIndex, held);
      }
      player.sendMessage("Installed Magnet Chip into your Leather Backpack.");
    } else if (res.selection === 1) {
      data.filterMode = data.filterMode === "blacklist" ? "whitelist" : "blacklist";
      backpackStore.save(data);
      player.sendMessage(`Backpack filter mode set to ${data.filterMode}.`);
    } else {
      const lines = data.pages[0]
        .filter((item): item is SerializedItem => item !== null)
        .map((item) => `- ${item.typeId} x${item.amount}`);
      await new ActionFormData()
        .title("Backpack Contents")
        .body(lines.length > 0 ? lines.join("\n") : "Backpack is empty.")
        .button("Close")
        .show(player);
    }
  }

  // Place 3D backpack when sneaking + using on a block; otherwise open Quick Menu
  world.beforeEvents.itemUse.subscribe((ev) => {
    const stack = ev.itemStack;
    if (stack.typeId !== "livingrealms:leather_backpack") {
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
          const spawnLoc = {
            x: hit.block.location.x + 0.5,
            y: hit.block.location.y + 1,
            z: hit.block.location.z + 0.5
          };
          const prop = player.dimension.spawnEntity("livingrealms:leather_backpack_prop", spawnLoc);
          prop.setDynamicProperty(BACKPACK_UUID_PROP, uuid);
          prop.setDynamicProperty(ENTITY_OWNER_PROP, player.id);
          backpackStore.releaseOpenLock(uuid, `placing:${player.id}`);
          backpackStore.acquireOpenLock(uuid, prop.id);

          const data = backpackStore.load(uuid);
          const propInv = prop.getComponent(EntityComponentTypes.Inventory) as
            | EntityInventoryComponent
            | undefined;
          if (data && propInv?.container) {
            for (let i = 0; i < 18; i++) {
              propInv.container.setItem(i, deserializeItemStack(data.pages[0][i] ?? null));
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

  // Sneak + Interact on placed 3D backpack picks it up cleanly; normal Interact opens native 18-slot grid
  world.beforeEvents.playerInteractWithEntity.subscribe((ev) => {
    if (ev.target.typeId !== "livingrealms:leather_backpack_prop") {
      return;
    }
    if (ev.player.isSneaking) {
      ev.cancel = true;
      system.run(() => flushAndPickUpPlacedBackpack(ev.target, ev.player));
    }
  });

  // Breaking placed backpack entity saves & drops sealed UUID backpack (never spills)
  world.afterEvents.entityHitEntity.subscribe((ev) => {
    if (ev.hitEntity.typeId !== "livingrealms:leather_backpack_prop") {
      return;
    }
    if (ev.damagingEntity instanceof Player) {
      flushAndPickUpPlacedBackpack(ev.hitEntity, ev.damagingEntity);
    }
  });

  // 10-tick Magnet chip loop for carried backpacks
  system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
      const inv = player.getComponent(EntityComponentTypes.Inventory) as
        | EntityInventoryComponent
        | undefined;
      const container = inv?.container;
      if (!container) {
        continue;
      }
      let activeUuid: string | undefined;
      let activeSlot = -1;
      for (let i = 0; i < container.size; i++) {
        const s = container.getItem(i);
        const uuid = getBackpackUuidFromItem(s);
        if (!uuid) {
          continue;
        }
        const data = backpackStore.load(uuid);
        if (data && data.chips.includes("magnet")) {
          activeUuid = uuid;
          activeSlot = i;
          break;
        }
      }
      if (!activeUuid) {
        continue;
      }
      const data = backpackStore.load(activeUuid);
      if (!data) {
        continue;
      }
      const nearby = player.dimension.getEntities({
        type: "minecraft:item",
        location: player.location,
        maxDistance: 5
      });
      let changed = false;
      for (const itemEntity of nearby) {
        const itemComp = itemEntity.getComponent(EntityComponentTypes.Item) as
          | EntityItemComponent
          | undefined;
        const stack = itemComp?.itemStack;
        if (!stack) {
          continue;
        }
        const blocked = isBlockedNbtItem(stack.typeId);
        if (blocked.blocked) {
          continue;
        }
        const ser = serializeItemStack(stack);
        if (!ser) {
          continue;
        }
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
      if (changed) {
        backpackStore.save(data);
        const held = container.getItem(activeSlot);
        if (held) {
          setBackpackItemMetadata(
            held,
            activeUuid,
            data.pages[0].filter(Boolean).length,
            data.chips
          );
          container.setItem(activeSlot, held);
        }
      }
    }
  }, 10);
}

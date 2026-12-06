import {
  EnchantmentType,
  EntityComponentTypes,
  EquipmentSlot,
  ItemComponentTypes,
  ItemStack,
  Player,
  system,
  world,
  type Block,
  type Dimension,
  type EntityEquippableComponent,
  type EntityInventoryComponent,
  type EntityItemComponent,
  type ItemDurabilityComponent,
  type ItemEnchantableComponent
} from "@minecraft/server";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import {
  ChunkClaimService,
  TeleportService,
  type SerializedItem,
  type TeamLookup
} from "@living-realms/core";
import { GravestoneService } from "../../../core/src/qol/gravestone-service.js";
import { WaystoneService, type WaystoneRecord } from "../../../core/src/qol/waystone-service.js";
import {
  isAxeItem,
  isLogBlock,
  planTreeCapitator
} from "../../../core/src/qol/tree-capitator.js";
import {
  deductReplantSeed,
  getMatureCropHarvestSpec
} from "../../../core/src/qol/crop-harvest.js";

const ARMOR_AND_OFFHAND_SLOTS: readonly EquipmentSlot[] = [
  EquipmentSlot.Head,
  EquipmentSlot.Chest,
  EquipmentSlot.Legs,
  EquipmentSlot.Feet,
  EquipmentSlot.Offhand
];

const REPLACEABLE_GRAVE_BLOCKS = new Set([
  "minecraft:air",
  "minecraft:water",
  "minecraft:flowing_water",
  "minecraft:lava",
  "minecraft:flowing_lava",
  "minecraft:tallgrass",
  "minecraft:short_grass",
  "minecraft:fern",
  "minecraft:snow_layer",
  "minecraft:vine",
  "minecraft:deadbush"
]);

const NON_BLOCKING_STANDABLE_BLOCKS = new Set([
  "minecraft:air",
  "minecraft:tallgrass",
  "minecraft:short_grass",
  "minecraft:fern",
  "minecraft:snow_layer",
  "minecraft:torch",
  "minecraft:soul_torch",
  "minecraft:carpet"
]);

function normalizeDimId(dimId: string): string {
  return dimId.replace(/^minecraft:/, "").toLowerCase();
}

function formatDimLabel(dimId: string): string {
  const norm = normalizeDimId(dimId);
  if (norm === "nether") {
    return "Nether";
  }
  if (norm === "the_end") {
    return "The End";
  }
  return "Overworld";
}

export function serializeItemStack(stack: ItemStack | undefined): SerializedItem | null {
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

  const dynamicProperties: Record<string, string | number | boolean> = {};
  try {
    for (const propId of stack.getDynamicPropertyIds()) {
      const val = stack.getDynamicProperty(propId);
      if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
        dynamicProperties[propId] = val;
      }
    }
  } catch {
    // ignore dynamic property read failures
  }

  const serialized: SerializedItem = {
    typeId: stack.typeId,
    amount: stack.amount,
    maxStackSize: stack.maxAmount,
    nameTag: stack.nameTag,
    durabilityDamage: dur?.damage,
    lore: stack.getLore(),
    enchantments: enchantments && enchantments.length > 0 ? enchantments : undefined
  };

  if (Object.keys(dynamicProperties).length > 0) {
    serialized.dynamicProperties = dynamicProperties;
  }

  return serialized;
}

export function deserializeItemStack(item: SerializedItem | null): ItemStack | undefined {
  if (!item) {
    return undefined;
  }
  let stack: ItemStack;
  try {
    stack = new ItemStack(item.typeId, item.amount);
  } catch {
    return undefined;
  }
  if (item.nameTag) {
    stack.nameTag = item.nameTag;
  }
  if (item.lore && item.lore.length > 0) {
    stack.setLore(item.lore);
  }
  if (typeof item.durabilityDamage === "number") {
    const dur = stack.getComponent("minecraft:durability") as ItemDurabilityComponent | undefined;
    if (dur) {
      dur.damage = Math.max(0, Math.min(item.durabilityDamage, dur.maxDurability));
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
  if (item.dynamicProperties) {
    for (const [propId, propVal] of Object.entries(item.dynamicProperties)) {
      try {
        stack.setDynamicProperty(propId, propVal);
      } catch {
        // ignore invalid dynamic property
      }
    }
  }
  return stack;
}

function isBlockReplaceableForGrave(
  dim: Dimension,
  dimId: string,
  gravestoneService: GravestoneService,
  pos: { x: number; y: number; z: number }
): boolean {
  try {
    if (gravestoneService.getGraveAt(dimId, pos.x, pos.y, pos.z)) {
      return false;
    }
    const block = dim.getBlock(pos);
    if (!block) {
      return false;
    }
    return block.isAir || REPLACEABLE_GRAVE_BLOCKS.has(block.typeId);
  } catch {
    return false;
  }
}

export function registerQolRuntime(deps: {
  gravestoneService: GravestoneService;
  waystoneService: WaystoneService;
  claimService: ChunkClaimService;
  teleportService: TeleportService;
  teams: TeamLookup;
}): void {
  const { gravestoneService, waystoneService, claimService, teleportService, teams } = deps;
  const treeBusy = new Set<string>();

  function restoreGrave(player: Player, block: Block): void {
    const dim = block.dimension;
    const dimId = normalizeDimId(dim.id);
    const bx = Math.floor(block.location.x);
    const by = Math.floor(block.location.y);
    const bz = Math.floor(block.location.z);

    const claim = gravestoneService.claimGrave(dimId, bx, by, bz, player.id, teams);
    if (!claim.ok || !claim.grave) {
      player.sendMessage(claim.error ?? "Cannot claim this gravestone.");
      return;
    }

    const grave = claim.grave;
    if (grave.xpPoints > 0) {
      try {
        player.addExperience(grave.xpPoints);
      } catch {
        // ignore XP errors
      }
    }

    const inv = player.getComponent(EntityComponentTypes.Inventory) as
      | EntityInventoryComponent
      | undefined;
    const container = inv?.container;
    const dropLoc = { x: bx + 0.5, y: by + 0.5, z: bz + 0.5 };
    let restoredCount = 0;
    let overflowCount = 0;

    for (const serialized of grave.items) {
      const stack = deserializeItemStack(serialized);
      if (!stack) {
        continue;
      }
      restoredCount += 1;
      if (container) {
        try {
          const remainder = container.addItem(stack);
          if (remainder) {
            overflowCount += 1;
            dim.spawnItem(remainder, dropLoc);
          }
        } catch {
          overflowCount += 1;
          dim.spawnItem(stack, dropLoc);
        }
      } else {
        overflowCount += 1;
        dim.spawnItem(stack, dropLoc);
      }
    }

    try {
      block.setType("minecraft:air");
    } catch {
      // ignore if block already cleared
    }

    const deathLoc = teleportService.getDeath(player.id);
    if (
      deathLoc &&
      normalizeDimId(deathLoc.dimensionId) === dimId &&
      Math.hypot(deathLoc.x - (bx + 0.5), deathLoc.y - (by + 1), deathLoc.z - (bz + 0.5)) <= 4
    ) {
      teleportService.clearDeath(player.id);
    }

    try {
      player.playSound("random.levelup");
    } catch {
      // ignore sound failures
    }

    const overflowNote = overflowCount > 0 ? ` (${overflowCount} overflow stacks dropped at grave)` : "";
    player.sendMessage(
      `Restored ${restoredCount} item stacks and ${grave.xpPoints} XP from gravestone.${overflowNote}`
    );
  }

  async function renameWaystoneFlow(player: Player, waystone: WaystoneRecord): Promise<void> {
    const modal = new ModalFormData()
      .title("Rename Waystone")
      .textField("Waystone Name (max 40 chars, no emojis)", waystone.name);

    const res = await modal.show(player);
    if (res.canceled || !res.formValues) {
      return;
    }

    const nextName = String(res.formValues[0] ?? "");
    const updated = waystoneService.renameWaystone(waystone.id, player.id, nextName);
    if (!updated.ok || !updated.waystone) {
      player.sendMessage(updated.error ?? "Failed to rename waystone.");
      return;
    }
    player.sendMessage(`Renamed waystone to "${updated.waystone.name}".`);
  }

  async function openWaystoneMenu(player: Player, block: Block): Promise<void> {
    const dimId = normalizeDimId(block.dimension.id);
    const bx = Math.floor(block.location.x);
    const by = Math.floor(block.location.y);
    const bz = Math.floor(block.location.z);

    let waystone = waystoneService.getWaystoneAt(dimId, bx, by, bz);
    if (!waystone) {
      const reg = waystoneService.registerWaystone({
        dimensionId: dimId,
        x: bx,
        y: by,
        z: bz,
        ownerId: "world",
        isGlobal: true
      });
      if (!reg.ok || !reg.waystone) {
        player.sendMessage(reg.error ?? "Failed to initialize waystone.");
        return;
      }
      waystone = reg.waystone;
    }

    const unlock = waystoneService.unlockWaystone(waystone.id, player.id);
    if (unlock.ok && unlock.newlyUnlocked) {
      player.sendMessage(
        `Unlocked Waystone "${waystone.name}" (${formatDimLabel(waystone.dimensionId)}) for you and your team.`
      );
    }

    const accessible = waystoneService.listAccessibleWaystones(player.id);
    const playerDim = normalizeDimId(player.dimension.id);
    const form = new ActionFormData()
      .title(`Waystone: ${waystone.name}`)
      .body(
        `Location: ${bx}, ${by}, ${bz} (${formatDimLabel(dimId)})\n` +
        `Unlocked destinations: ${accessible.length}`
      );

    const destinations: WaystoneRecord[] = [];
    for (const target of accessible) {
      destinations.push(target);
      const isCurrent = target.id === waystone.id;
      const dimTag = formatDimLabel(target.dimensionId);
      const distText =
        target.dimensionId === playerDim
          ? `${Math.round(Math.hypot(target.x - player.location.x, target.z - player.location.z))}m`
          : dimTag;
      form.button(
        isCurrent
          ? `[Current] ${target.name} (${dimTag})`
          : `${target.name} (${dimTag} - ${distText})`
      );
    }
    form.button("Rename This Waystone");

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }

    if (res.selection === destinations.length) {
      await renameWaystoneFlow(player, waystone);
      return;
    }

    const chosen = destinations[res.selection];
    if (!chosen) {
      return;
    }

    let targetDim: Dimension;
    try {
      targetDim = world.getDimension(chosen.dimensionId);
    } catch {
      player.sendMessage(`Dimension "${chosen.dimensionId}" is unavailable.`);
      return;
    }

    const dest = waystoneService.computeTeleportDestination(chosen, (pos) => {
      try {
        const feet = targetDim.getBlock(pos);
        const head = targetDim.getBlock({ x: pos.x, y: pos.y + 1, z: pos.z });
        if (!feet || !head) {
          return true;
        }
        const feetClear = feet.isAir || NON_BLOCKING_STANDABLE_BLOCKS.has(feet.typeId);
        const headClear = head.isAir || NON_BLOCKING_STANDABLE_BLOCKS.has(head.typeId);
        return feetClear && headClear;
      } catch {
        // Unloaded chunk across dimensions throws; treat as standable and let teleport load it
        return true;
      }
    });

    teleportService.recordBack(player.id, {
      dimensionId: normalizeDimId(player.dimension.id),
      x: player.location.x,
      y: player.location.y,
      z: player.location.z
    });

    try {
      player.teleport({ x: dest.x, y: dest.y, z: dest.z }, { dimension: targetDim });
      player.playSound("mob.endermen.portal");
      player.sendMessage(`Teleported to Waystone "${chosen.name}".`);
    } catch {
      player.sendMessage(`Failed to teleport to Waystone "${chosen.name}".`);
    }
  }

  // 1. Gravestone creation on player death
  world.afterEvents.entityDie.subscribe((ev) => {
    if (!(ev.deadEntity instanceof Player)) {
      return;
    }
    const player = ev.deadEntity;
    if (world.gameRules.keepInventory === true) {
      return;
    }

    const dim = player.dimension;
    const dimId = normalizeDimId(dim.id);
    const deathOrigin = {
      x: Math.floor(player.location.x),
      y: Math.floor(player.location.y),
      z: Math.floor(player.location.z)
    };

    const capturedItems: SerializedItem[] = [];
    let capturedFromInventory = false;

    const inv = player.getComponent(EntityComponentTypes.Inventory) as
      | EntityInventoryComponent
      | undefined;
    const container = inv?.container;
    if (container) {
      for (let i = 0; i < container.size; i++) {
        let stack: ItemStack | undefined;
        try {
          stack = container.getItem(i);
        } catch {
          stack = undefined;
        }
        if (!stack) {
          continue;
        }
        if (stack.keepOnDeath || gravestoneService.isExcludedItem(stack.typeId)) {
          continue;
        }
        const ser = serializeItemStack(stack);
        if (ser) {
          capturedItems.push(ser);
          capturedFromInventory = true;
        }
        try {
          container.setItem(i, undefined);
        } catch {
          // ignore if container is read-only during death cleanup
        }
      }
    }

    const equippable = player.getComponent(EntityComponentTypes.Equippable) as
      | EntityEquippableComponent
      | undefined;
    if (equippable) {
      for (const slot of ARMOR_AND_OFFHAND_SLOTS) {
        let stack: ItemStack | undefined;
        try {
          stack = equippable.getEquipment(slot);
        } catch {
          stack = undefined;
        }
        if (!stack) {
          continue;
        }
        if (stack.keepOnDeath || gravestoneService.isExcludedItem(stack.typeId)) {
          continue;
        }
        const ser = serializeItemStack(stack);
        if (ser) {
          capturedItems.push(ser);
          capturedFromInventory = true;
        }
        try {
          equippable.setEquipment(slot, undefined);
        } catch {
          // ignore if equipment slot cannot be cleared on death tick
        }
      }
    }

    let xpPoints = 0;
    try {
      const total = player.getTotalXp();
      if (Number.isFinite(total) && total > 0) {
        xpPoints = Math.floor(total);
        player.resetLevel();
      }
    } catch {
      xpPoints = 0;
    }

    // Deduplicate against already-dropped item / XP entities on the death tick
    try {
      const droppedItems = dim.getEntities({
        type: "minecraft:item",
        location: player.location,
        maxDistance: 4
      });
      for (const itemEntity of droppedItems) {
        const itemComp = itemEntity.getComponent(EntityComponentTypes.Item) as
          | EntityItemComponent
          | undefined;
        const stack = itemComp?.itemStack;
        if (!stack) {
          continue;
        }
        if (gravestoneService.isExcludedItem(stack.typeId)) {
          itemEntity.remove();
          continue;
        }
        if (!capturedFromInventory) {
          const ser = serializeItemStack(stack);
          if (ser) {
            capturedItems.push(ser);
          }
          itemEntity.remove();
        }
      }

      const xpOrbs = dim.getEntities({
        type: "minecraft:xp_orb",
        location: player.location,
        maxDistance: 4
      });
      for (const orb of xpOrbs) {
        if (!capturedFromInventory && xpPoints === 0) {
          xpPoints += 5;
        }
        orb.remove();
      }
    } catch {
      // ignore entity query failures
    }

    if (capturedItems.length === 0 && xpPoints <= 0) {
      return;
    }

    let minY = -64;
    let maxY = 320;
    try {
      minY = dim.heightRange.min;
      maxY = dim.heightRange.max;
    } catch {
      // fallback to overworld defaults
    }

    const safePos = gravestoneService.findSafeGravePos(deathOrigin, minY, maxY, (pos) =>
      isBlockReplaceableForGrave(dim, dimId, gravestoneService, pos)
    );

    try {
      const block = dim.getBlock(safePos);
      block?.setType("livingrealms:gravestone");
    } catch {
      // ignore if chunk cannot be modified
    }

    gravestoneService.createGrave({
      ownerId: player.id,
      ownerName: player.name,
      dimensionId: dimId,
      x: safePos.x,
      y: safePos.y,
      z: safePos.z,
      xpPoints,
      items: capturedItems
    });

    teleportService.recordDeath(player.id, {
      dimensionId: dimId,
      x: safePos.x + 0.5,
      y: safePos.y + 1,
      z: safePos.z + 0.5
    });

    player.sendMessage(
      `Gravestone spawned at ${safePos.x}, ${safePos.y}, ${safePos.z} (${formatDimLabel(dimId)}) holding ${capturedItems.length} item stacks and ${xpPoints} XP.`
    );
  });

  // 2. Gravestone break & explosion protection
  world.beforeEvents.playerBreakBlock.subscribe((ev) => {
    if (ev.block.typeId !== "livingrealms:gravestone") {
      return;
    }
    ev.cancel = true;
    const player = ev.player;
    const block = ev.block;
    system.run(() => restoreGrave(player, block));
  });

  world.beforeEvents.explosion.subscribe((ev) => {
    const blocks = ev.getImpactedBlocks();
    if (blocks.some((b) => b.typeId === "livingrealms:gravestone")) {
      ev.setImpactedBlocks(blocks.filter((b) => b.typeId !== "livingrealms:gravestone"));
    }
  });

  // 3. Waystone placement & break tracking
  world.afterEvents.playerPlaceBlock.subscribe((ev) => {
    if (ev.block.typeId !== "livingrealms:waystone") {
      return;
    }
    const dimId = normalizeDimId(ev.dimension.id);
    const bx = Math.floor(ev.block.location.x);
    const by = Math.floor(ev.block.location.y);
    const bz = Math.floor(ev.block.location.z);
    const reg = waystoneService.registerWaystone({
      dimensionId: dimId,
      x: bx,
      y: by,
      z: bz,
      ownerId: ev.player.id,
      isGlobal: false
    });
    if (reg.ok && reg.waystone) {
      ev.player.sendMessage(
        `Registered Waystone "${reg.waystone.name}" at ${bx}, ${by}, ${bz}. Interact to teleport or rename.`
      );
    }
  });

  // 4. Unified block interaction handler: Gravestone, Waystone, and Mature Crop Right-Click Harvest
  world.beforeEvents.playerInteractWithBlock.subscribe((ev) => {
    const typeId = ev.block.typeId;

    if (typeId === "livingrealms:gravestone") {
      if (!ev.isFirstEvent) {
        ev.cancel = true;
        return;
      }
      ev.cancel = true;
      const player = ev.player;
      const block = ev.block;
      system.run(() => restoreGrave(player, block));
      return;
    }

    if (typeId === "livingrealms:waystone") {
      if (!ev.isFirstEvent) {
        ev.cancel = true;
        return;
      }
      ev.cancel = true;
      const player = ev.player;
      const block = ev.block;
      system.run(() => void openWaystoneMenu(player, block));
      return;
    }

    const states = ev.block.permutation.getAllStates();
    const spec = getMatureCropHarvestSpec(typeId, states);
    if (!spec) {
      return;
    }
    if (!ev.isFirstEvent) {
      ev.cancel = true;
      return;
    }

    const dim = ev.block.dimension;
    const dimId = normalizeDimId(dim.id);
    if (!claimService.canPlayerModify(ev.player.id, dimId, ev.block.location.x, ev.block.location.z)) {
      return;
    }

    ev.cancel = true;
    const player = ev.player;
    const blockLoc = {
      x: Math.floor(ev.block.location.x),
      y: Math.floor(ev.block.location.y),
      z: Math.floor(ev.block.location.z)
    };

    system.run(() => {
      const liveBlock = dim.getBlock(blockLoc);
      if (!liveBlock) {
        return;
      }
      const liveSpec = getMatureCropHarvestSpec(
        liveBlock.typeId,
        liveBlock.permutation.getAllStates()
      );
      if (!liveSpec) {
        return;
      }

      const inv = player.getComponent(EntityComponentTypes.Inventory) as
        | EntityInventoryComponent
        | undefined;
      const heldTool = inv?.container?.getItem(player.selectedSlotIndex);

      let rawDrops: Array<{ itemId: string; count: number }> = [];
      try {
        const loot = world.getLootTableManager().generateLootFromBlock(liveBlock, heldTool);
        if (loot && loot.length > 0) {
          rawDrops = loot.map((stack) => ({ itemId: stack.typeId, count: stack.amount }));
        }
      } catch {
        rawDrops = [];
      }
      if (rawDrops.length === 0) {
        rawDrops = liveSpec.fallbackDrops;
      }

      const finalDrops = deductReplantSeed(rawDrops, liveSpec.seedItemId);
      liveBlock.setPermutation(liveBlock.permutation.withState(liveSpec.stateName, liveSpec.resetValue));

      const spawnLoc = { x: blockLoc.x + 0.5, y: blockLoc.y + 0.35, z: blockLoc.z + 0.5 };
      for (const drop of finalDrops) {
        try {
          dim.spawnItem(new ItemStack(drop.itemId, drop.count), spawnLoc);
        } catch {
          // ignore invalid drop item id
        }
      }

      try {
        player.playSound("item.crop.plant");
      } catch {
        // ignore sound failures
      }
    });
  });

  // 5. Waystone removal & Tree Capitator on playerBreakBlock
  world.afterEvents.playerBreakBlock.subscribe((ev) => {
    const brokenTypeId = ev.brokenBlockPermutation.type.id;
    const dim = ev.dimension;
    const dimId = normalizeDimId(dim.id);
    const bx = Math.floor(ev.block.location.x);
    const by = Math.floor(ev.block.location.y);
    const bz = Math.floor(ev.block.location.z);

    if (brokenTypeId === "livingrealms:waystone") {
      waystoneService.removeWaystoneAt(dimId, bx, by, bz);
      return;
    }

    const player = ev.player;
    if (treeBusy.has(player.id) || player.isSneaking) {
      return;
    }
    if (!isLogBlock(brokenTypeId) || !isAxeItem(ev.itemStackBeforeBreak?.typeId)) {
      return;
    }

    const inv = player.getComponent(EntityComponentTypes.Inventory) as
      | EntityInventoryComponent
      | undefined;
    const container = inv?.container;
    const heldTool = container?.getItem(player.selectedSlotIndex);
    if (!heldTool || !isAxeItem(heldTool.typeId)) {
      return;
    }
    const durComp = heldTool.getComponent(ItemComponentTypes.Durability) as
      | ItemDurabilityComponent
      | undefined;
    const durabilityRemaining = durComp ? durComp.maxDurability - durComp.damage : 64;
    if (durabilityRemaining <= 1) {
      return;
    }

    const origin = { x: bx, y: by, z: bz };
    const targets = planTreeCapitator({
      origin,
      originTypeId: brokenTypeId,
      toolDurabilityRemaining: durabilityRemaining,
      getBlockType: (pos) => {
        try {
          return dim.getBlock(pos)?.typeId;
        } catch {
          return undefined;
        }
      },
      canModify: (pos) => claimService.canPlayerModify(player.id, dimId, pos.x, pos.z)
    });

    const extraLogs = targets.filter(
      (p) => !(p.x === origin.x && p.y === origin.y && p.z === origin.z)
    );
    if (extraLogs.length === 0) {
      return;
    }

    treeBusy.add(player.id);
    try {
      const lootManager = world.getLootTableManager();
      let felledCount = 0;

      for (const pos of extraLogs) {
        let block: Block | undefined;
        try {
          block = dim.getBlock(pos);
        } catch {
          block = undefined;
        }
        if (!block || block.typeId !== brokenTypeId) {
          continue;
        }
        let drops: ItemStack[] | undefined;
        try {
          drops = lootManager.generateLootFromBlock(block, heldTool);
        } catch {
          drops = undefined;
        }
        block.setType("minecraft:air");
        const spawnLoc = { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 };
        if (drops && drops.length > 0) {
          for (const drop of drops) {
            dim.spawnItem(drop, spawnLoc);
          }
        } else {
          try {
            dim.spawnItem(new ItemStack(brokenTypeId, 1), spawnLoc);
          } catch {
            // ignore if item id cannot be spawned
          }
        }
        felledCount += 1;
      }

      if (felledCount > 0 && durComp && heldTool && container) {
        durComp.damage = Math.min(durComp.maxDurability - 1, durComp.damage + felledCount);
        container.setItem(player.selectedSlotIndex, heldTool);
      }
    } finally {
      treeBusy.delete(player.id);
    }
  });
}

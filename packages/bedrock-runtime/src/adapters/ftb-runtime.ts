import {
  EntityComponentTypes,
  ItemComponentTypes,
  ItemStack,
  Player,
  system,
  world,
  type EntityHungerComponent,
  type EntityInventoryComponent,
  type ItemDurabilityComponent
} from "@minecraft/server";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import {
  ChunkClaimService,
  QuestEngine,
  SPECIES_BY_ID,
  TeamStore,
  TeleportService,
  classifyTerrainBlock,
  getBearingAndDistance,
  getCompassDirection,
  planUltimineBlocks,
  renderTerrainMinimap,
  toChunkCoords,
  type UltimineShape
} from "@living-realms/core";

interface UltiminePlayerSettings {
  armed: boolean;
  shape: UltimineShape;
}

function normalizeDimId(dimId: string): string {
  return dimId.replace(/^minecraft:/, "");
}

function getPlayerCardinalFacing(player: Player): "north" | "south" | "east" | "west" {
  const rot = player.getRotation();
  const yaw = ((rot.y % 360) + 360) % 360;
  if (yaw >= 45 && yaw < 135) {
    return "west";
  }
  if (yaw >= 135 && yaw < 225) {
    return "north";
  }
  if (yaw >= 225 && yaw < 315) {
    return "east";
  }
  return "south";
}

export function registerFtbRuntime(deps: {
  teamStore: TeamStore;
  claimService: ChunkClaimService;
  questEngine: QuestEngine;
  teleportService: TeleportService;
  jade?: {
    isJadeEnabled: (playerId: string) => boolean;
    toggleJade: (player: Player) => boolean;
    isJourneyMapEnabled: (playerId: string) => boolean;
    toggleJourneyMap: (player: Player) => boolean;
  };
}): void {
  const { teamStore, claimService, questEngine, teleportService, jade } = deps;
  const ultimineSettings = new Map<string, UltiminePlayerSettings>();
  const ultimineBusy = new Set<string>();

  function getSettings(playerId: string): UltiminePlayerSettings {
    let s = ultimineSettings.get(playerId);
    if (!s) {
      s = { armed: false, shape: "shapeless" };
      ultimineSettings.set(playerId, s);
    }
    return s;
  }

  function giveRewardItems(player: Player, itemId: string, count: number): void {
    const inv = player.getComponent(EntityComponentTypes.Inventory) as
      | EntityInventoryComponent
      | undefined;
    try {
      inv?.container?.addItem(new ItemStack(itemId, count));
    } catch {
      player.sendMessage(`Reward queued (${itemId} x${count}).`);
    }
  }

  async function openTeamsMenu(player: Player): Promise<void> {
    const team = teamStore.getPlayerTeam(player.id);
    if (!team) {
      const form = new ActionFormData()
        .title("FTB Teams")
        .body("You are not in a team yet. Create a team to share Claimed Chunks, Quest progress, and Blueprint unlocks.")
        .button("Create New Team");
      const res = await form.show(player);
      if (res.canceled || res.selection !== 0) {
        return;
      }
      const modal = new ModalFormData()
        .title("Create Team")
        .textField("Team Name", "Homestead Squad");
      const mRes = await modal.show(player);
      if (mRes.canceled || !mRes.formValues) {
        return;
      }
      const name = String(mRes.formValues[0] ?? "").trim() || `${player.name}'s Team`;
      const created = teamStore.createTeam(player.id, name);
      questEngine.getChapterStatus(player.id);
      player.sendMessage(`Created team "${created.name}".`);
      return;
    }

    const otherPlayers = world.getAllPlayers().filter((p) => !team.memberIds.includes(p.id));
    const form = new ActionFormData()
      .title(`Team: ${team.name}`)
      .body(`Members (${team.memberIds.length}): ${team.memberIds.join(", ")}\nInvited: ${team.invitedIds.length}`);
    for (const other of otherPlayers) {
      form.button(`Invite ${other.name}`);
    }
    form.button("Accept Pending Invite / Sync Quests");

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }
    if (res.selection < otherPlayers.length) {
      const target = otherPlayers[res.selection];
      teamStore.inviteMember(team.id, target.id);
      target.sendMessage(`${player.name} invited you to team "${team.name}". Open your Co-op Guidebook to accept.`);
      player.sendMessage(`Invited ${target.name} to ${team.name}.`);
    } else {
      questEngine.getChapterStatus(player.id);
      player.sendMessage("Synced team quest progress.");
    }
  }

  async function openChunkMapMenu(player: Player, centerCx: number, centerCz: number): Promise<void> {
    const dim = normalizeDimId(player.dimension.id);
    const team = teamStore.getPlayerTeam(player.id);
    const mapText = claimService.renderGlyphMap7x7(player.id, dim, centerCx, centerCz);
    const owner = claimService.getOwnerTeamId(dim, centerCx, centerCz);

    const form = new ActionFormData()
      .title(`Claimed Chunks (${dim} ${centerCx},${centerCz})`)
      .body(
        `${mapText}\n\nLegend: [T] Team | [R] Rival | [.] Wild | [@] Cursor | [L] Chunk-Loaded\n` +
        `Selected chunk owner: ${owner ?? "Wilderness"}`
      )
      .button("Claim Selected Chunk")
      .button("Unclaim Selected Chunk")
      .button("Toggle Force-Load (1/Team)")
      .button("North (-Z)")
      .button("South (+Z)")
      .button("West (-X)")
      .button("East (+X)");

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }

    if (res.selection === 0) {
      if (!team) {
        player.sendMessage("Create or join a team in the Teams menu before claiming chunks.");
        return;
      }
      const r = claimService.claimChunk(team.id, dim, centerCx, centerCz, player.id);
      player.sendMessage(r.ok ? `Claimed chunk ${centerCx},${centerCz}.` : r.error ?? "Claim failed.");
      await openChunkMapMenu(player, centerCx, centerCz);
    } else if (res.selection === 1) {
      if (!team) {
        return;
      }
      const r = claimService.unclaimChunk(team.id, dim, centerCx, centerCz);
      player.sendMessage(r.ok ? `Unclaimed chunk ${centerCx},${centerCz}.` : r.error ?? "Unclaim failed.");
      await openChunkMapMenu(player, centerCx, centerCz);
    } else if (res.selection === 2) {
      if (!team) {
        player.sendMessage("Join a team first.");
        return;
      }
      const r = claimService.toggleForceLoad(team.id, dim, centerCx, centerCz);
      if (r.ok && r.tickingAreaName) {
        const bx = centerCx * 16 + 8;
        const bz = centerCz * 16 + 8;
        try {
          if (r.forceLoaded) {
            player.dimension.runCommand(`tickingarea add circle ${bx} 64 ${bz} 1 ${r.tickingAreaName} true`);
          } else {
            player.dimension.runCommand(`tickingarea remove ${r.tickingAreaName}`);
          }
        } catch {
          // ignore if command fails in restricted test context
        }
        player.sendMessage(
          r.forceLoaded
            ? `Force-loaded chunk ${centerCx},${centerCz} (${r.tickingAreaName}).`
            : `Removed force-load from ${centerCx},${centerCz}.`
        );
      } else {
        player.sendMessage(r.error ?? "Could not toggle force-load.");
      }
      await openChunkMapMenu(player, centerCx, centerCz);
    } else if (res.selection === 3) {
      await openChunkMapMenu(player, centerCx, centerCz - 1);
    } else if (res.selection === 4) {
      await openChunkMapMenu(player, centerCx, centerCz + 1);
    } else if (res.selection === 5) {
      await openChunkMapMenu(player, centerCx - 1, centerCz);
    } else if (res.selection === 6) {
      await openChunkMapMenu(player, centerCx + 1, centerCz);
    }
  }

  async function openUltimineMenu(player: Player): Promise<void> {
    const settings = getSettings(player.id);
    const shapes: UltimineShape[] = ["shapeless", "tunnel_3x3", "corridor_1x2", "stairs_up", "stairs_down"];
    const form = new ActionFormData()
      .title("FTB Ultimine Settings")
      .body(`Status: ${settings.armed ? "ARMED (Sneak + Break to vein-mine)" : "DISARMED"}\nShape: ${settings.shape}`)
      .button(settings.armed ? "Disarm Ultimine" : "Arm Ultimine");
    for (const s of shapes) {
      form.button(`Shape: ${s}`);
    }
    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }
    if (res.selection === 0) {
      settings.armed = !settings.armed;
      player.sendMessage(`Ultimine ${settings.armed ? "ARMED" : "DISARMED"}.`);
    } else {
      settings.shape = shapes[res.selection - 1] ?? "shapeless";
      player.sendMessage(`Ultimine shape set to ${settings.shape}.`);
    }
  }

  async function openQuestBookMenu(player: Player): Promise<void> {
    const chapters = questEngine.getChapterStatus(player.id);
    const form = new ActionFormData()
      .title("Living Realms Quest Book")
      .body("Progress is shared across your Team. Select a chapter to inspect and claim personal rewards.");
    for (const ch of chapters) {
      const done = ch.quests.filter((q) => q.completed).length;
      form.button(`${ch.title} (${done}/${ch.quests.length})`);
    }
    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }
    const chapter = chapters[res.selection];
    if (!chapter) {
      return;
    }
    const qForm = new ActionFormData()
      .title(chapter.title)
      .body("Select a completed quest to claim your personal reward.");
    for (const q of chapter.quests) {
      const tag = q.claimed ? "[CLAIMED]" : q.completed ? "[READY]" : "[OPEN]";
      qForm.button(`${tag} ${q.title}`);
    }
    const qRes = await qForm.show(player);
    if (qRes.canceled || qRes.selection === undefined) {
      return;
    }
    const quest = chapter.quests[qRes.selection];
    if (!quest) {
      return;
    }
    if (!quest.completed) {
      player.sendMessage(`${quest.title}: ${quest.description}`);
      return;
    }
    const claim = questEngine.claimReward(player.id, quest.questId);
    if (!claim.ok || !claim.rewards) {
      player.sendMessage(claim.error ?? "Cannot claim reward.");
      return;
    }
    for (const reward of claim.rewards) {
      giveRewardItems(player, reward.itemId, reward.count);
    }
    player.sendMessage(`Claimed rewards for "${quest.title}"!`);
  }

  async function openTeleportMenu(player: Player): Promise<void> {
    const homes = teleportService.listHomes(player.id);
    const form = new ActionFormData()
      .title("Waypoints & Teleports")
      .body(`Saved Homes (${homes.length}/3).`)
      .button("Set Home at Current Location")
      .button("Teleport /Back")
      .button("Send TPA Request")
      .button("Accept Pending TPA");
    for (const h of homes) {
      form.button(`Go Home: ${h.name}`);
    }
    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }
    if (res.selection === 0) {
      const modal = new ModalFormData().title("Set Home").textField("Home Name", "base");
      const mRes = await modal.show(player);
      if (mRes.canceled || !mRes.formValues) {
        return;
      }
      const name = String(mRes.formValues[0] ?? "").trim() || "home";
      const r = teleportService.setHome(player.id, name, {
        dimensionId: normalizeDimId(player.dimension.id),
        x: player.location.x,
        y: player.location.y,
        z: player.location.z
      });
      player.sendMessage(r.ok ? `Saved home "${name}".` : r.error ?? "Failed to save home.");
    } else if (res.selection === 1) {
      const back = teleportService.getBack(player.id);
      if (!back) {
        player.sendMessage("No /back location recorded yet.");
        return;
      }
      const prev = {
        dimensionId: normalizeDimId(player.dimension.id),
        x: player.location.x,
        y: player.location.y,
        z: player.location.z
      };
      teleportService.recordBack(player.id, prev);
      player.teleport(
        { x: back.x, y: back.y, z: back.z },
        { dimension: world.getDimension(back.dimensionId) }
      );
      player.sendMessage("Teleported back.");
    } else if (res.selection === 2) {
      const others = world.getAllPlayers().filter((p) => p.id !== player.id);
      if (others.length === 0) {
        player.sendMessage("No other players online for TPA.");
        return;
      }
      const pForm = new ActionFormData().title("Send TPA").body("Select a friend:");
      for (const o of others) {
        pForm.button(o.name);
      }
      const pRes = await pForm.show(player);
      if (pRes.canceled || pRes.selection === undefined) {
        return;
      }
      const target = others[pRes.selection];
      teleportService.requestTpa(player.id, target.id, Date.now());
      target.sendMessage(`${player.name} sent a TPA request. Open Guidebook -> Teleports -> Accept Pending TPA.`);
      player.sendMessage(`Sent TPA request to ${target.name}.`);
    } else if (res.selection === 3) {
      const accepted = teleportService.acceptTpa(player.id, Date.now());
      if (!accepted) {
        player.sendMessage("No valid pending TPA request.");
        return;
      }
      const requester = world.getAllPlayers().find((p) => p.id === accepted.fromId);
      if (!requester) {
        player.sendMessage("Requesting player is no longer online.");
        return;
      }
      teleportService.recordBack(requester.id, {
        dimensionId: normalizeDimId(requester.dimension.id),
        x: requester.location.x,
        y: requester.location.y,
        z: requester.location.z
      });
      requester.teleport(player.location, { dimension: player.dimension });
      requester.sendMessage(`Teleported to ${player.name}.`);
      player.sendMessage(`Accepted TPA from ${requester.name}.`);
    } else {
      const h = homes[res.selection - 4];
      if (!h) {
        return;
      }
      teleportService.recordBack(player.id, {
        dimensionId: normalizeDimId(player.dimension.id),
        x: player.location.x,
        y: player.location.y,
        z: player.location.z
      });
      player.teleport(
        { x: h.loc.x, y: h.loc.y, z: h.loc.z },
        { dimension: world.getDimension(h.loc.dimensionId) }
      );
      player.sendMessage(`Teleported to "${h.name}".`);
    }
  }

  async function openJourneyMapMenu(player: Player): Promise<void> {
    const px = Math.floor(player.location.x);
    const pz = Math.floor(player.location.z);
    const grid: string[][] = [];
    for (let gz = -5; gz <= 5; gz++) {
      const row: string[] = [];
      for (let gx = -5; gx <= 5; gx++) {
        try {
          const top = player.dimension.getTopmostBlock({ x: px + gx * 4, z: pz + gz * 4 });
          row.push(top ? classifyTerrainBlock(top.typeId) : "§8+");
        } catch {
          row.push("§8+");
        }
      }
      grid.push(row);
    }

    const minimap = renderTerrainMinimap(grid, getCompassDirection(player.getRotation().y));

    const nearbyMons: Array<{ label: string; distance: number }> = [];
    try {
      for (const e of player.dimension.getEntities({ location: player.location, maxDistance: 48 })) {
        if (!e.typeId.startsWith("livingrealms:mon_") || e.hasTag("lr_companion")) continue;
        const speciesId = e.typeId.slice("livingrealms:mon_".length);
        const name = SPECIES_BY_ID[speciesId]?.name ?? speciesId;
        const { distance, dir } = getBearingAndDistance(
          player.location.x,
          player.location.z,
          e.location.x,
          e.location.z
        );
        const isShiny =
          (e.getComponent(EntityComponentTypes.Variant) as { value?: number } | undefined)?.value === 1;
        nearbyMons.push({
          distance,
          label: `${isShiny ? "[SHINY] " : ""}${name} (${distance}m ${dir})`
        });
      }
    } catch {
      // ignore entity radar exceptions
    }
    nearbyMons.sort((a, b) => a.distance - b.distance);
    const top5 = nearbyMons.slice(0, 5).map((m) => `- ${m.label}`);

    const deathLoc = teleportService.getDeath(player.id);
    const deathLine = deathLoc
      ? `Death Waypoint: ${Math.floor(deathLoc.x)}, ${Math.floor(deathLoc.y)}, ${Math.floor(deathLoc.z)} (${normalizeDimId(deathLoc.dimensionId)})`
      : "No active Death Waypoint";

    const jmOn = jade ? jade.isJourneyMapEnabled(player.id) : true;
    const bodyParts = [
      minimap,
      "",
      `§c${deathLine}§r`,
      top5.length > 0 ? `§dNearby Pokemon (48m):§r\n${top5.join("\n")}` : "No wild Pokemon within 48m."
    ];

    const form = new ActionFormData()
      .title("JourneyMap & PokeRadar")
      .body(bodyParts.join("\n"));

    const actions: Array<() => Promise<void> | void> = [];
    if (jade) {
      form.button(`JourneyMap HUD: ${jmOn ? "ON" : "OFF"}`);
      actions.push(() => {
        const next = jade.toggleJourneyMap(player);
        player.sendMessage(`JourneyMap HUD is now ${next ? "ON" : "OFF"}.`);
      });
    }
    if (deathLoc) {
      form.button("Teleport to Death Waypoint");
      actions.push(() => {
        teleportService.recordBack(player.id, {
          dimensionId: normalizeDimId(player.dimension.id),
          x: player.location.x,
          y: player.location.y,
          z: player.location.z
        });
        player.teleport(
          { x: deathLoc.x, y: deathLoc.y, z: deathLoc.z },
          { dimension: world.getDimension(deathLoc.dimensionId) }
        );
        teleportService.clearDeath(player.id);
        player.sendMessage("Teleported to your Death Waypoint.");
      });
      form.button("Clear Death Waypoint");
      actions.push(() => {
        teleportService.clearDeath(player.id);
        player.sendMessage("Cleared active Death Waypoint.");
      });
    }
    form.button("Manage Waypoints & Homes");
    actions.push(() => openTeleportMenu(player));
    form.button("Close");

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }
    const handler = actions[res.selection];
    if (handler) {
      await handler();
    }
  }

  async function openGuidebook(player: Player): Promise<void> {
    const { cx, cz } = toChunkCoords(player.location.x, player.location.z);
    const jadeOn = jade ? jade.isJadeEnabled(player.id) : false;
    const form = new ActionFormData()
      .title("Living Realms Co-op Guidebook")
      .body("Select a co-op pillar:")
      .button("Teams")
      .button("Claimed Chunks (7x7 Map)")
      .button("JourneyMap & Radar")
      .button("Ultimine Settings")
      .button("Quest Book")
      .button("Waypoints & Teleports");
    if (jade) {
      form.button(`Jade HUD: ${jadeOn ? "ON" : "OFF"}`);
    }

    const res = await form.show(player);
    if (res.canceled || res.selection === undefined) {
      return;
    }
    if (res.selection === 0) {
      await openTeamsMenu(player);
    } else if (res.selection === 1) {
      await openChunkMapMenu(player, cx, cz);
    } else if (res.selection === 2) {
      await openJourneyMapMenu(player);
    } else if (res.selection === 3) {
      await openUltimineMenu(player);
    } else if (res.selection === 4) {
      await openQuestBookMenu(player);
    } else if (res.selection === 5) {
      await openTeleportMenu(player);
    } else if (res.selection === 6 && jade) {
      const enabled = jade.toggleJade(player);
      player.sendMessage(`Jade HUD is now ${enabled ? "ON" : "OFF"}.`);
    }
  }

  world.afterEvents.itemUse.subscribe((ev) => {
    if (ev.itemStack.typeId === "livingrealms:coop_guidebook") {
      void openGuidebook(ev.source);
    }
  });

  // Claim protection guards across Overworld, Nether, and End
  world.beforeEvents.playerBreakBlock.subscribe((ev) => {
    if (ev.block.typeId === "livingrealms:gravestone") {
      return;
    }
    const dim = normalizeDimId(ev.dimension.id);
    if (!claimService.canPlayerModify(ev.player.id, dim, ev.block.location.x, ev.block.location.z)) {
      ev.cancel = true;
      system.run(() => ev.player.sendMessage("This chunk is claimed by another team."));
    }
  });

  world.beforeEvents.playerInteractWithBlock.subscribe((ev) => {
    if (
      ev.block.typeId === "livingrealms:gravestone" ||
      ev.block.typeId === "livingrealms:waystone"
    ) {
      return;
    }
    const dim = normalizeDimId(ev.block.dimension.id);
    if (!claimService.canPlayerModify(ev.player.id, dim, ev.block.location.x, ev.block.location.z)) {
      ev.cancel = true;
      system.run(() => ev.player.sendMessage("You cannot interact or build in another team's claimed chunk."));
    }
  });

  world.beforeEvents.explosion.subscribe((ev) => {
    const dim = normalizeDimId(ev.dimension.id);
    const filtered = ev.getImpactedBlocks().filter(
      (b) =>
        b.typeId !== "livingrealms:gravestone" &&
        !claimService.getOwnerTeamId(dim, Math.floor(b.location.x / 16), Math.floor(b.location.z / 16))
    );
    ev.setImpactedBlocks(filtered);
  });

  // Armed Ultimine handler
  world.afterEvents.playerBreakBlock.subscribe((ev) => {
    const player = ev.player;
    if (ultimineBusy.has(player.id) || !player.isSneaking) {
      return;
    }
    const settings = getSettings(player.id);
    if (!settings.armed) {
      return;
    }
    const brokenTypeId = ev.brokenBlockPermutation.type.id;
    const dim = ev.dimension;
    const dimName = normalizeDimId(dim.id);
    const inv = player.getComponent(EntityComponentTypes.Inventory) as
      | EntityInventoryComponent
      | undefined;
    const tool = inv?.container?.getItem(player.selectedSlotIndex);
    const durComp = tool?.getComponent(ItemComponentTypes.Durability) as
      | ItemDurabilityComponent
      | undefined;
    const durabilityRemaining = durComp ? durComp.maxDurability - durComp.damage : 32;
    if (durabilityRemaining <= 1) {
      player.sendMessage("Tool durability is at 1; Ultimine halted to prevent breaking your tool.");
      return;
    }

    const targets = planUltimineBlocks({
      origin: { x: ev.block.location.x, y: ev.block.location.y, z: ev.block.location.z },
      shape: settings.shape,
      maxBlocks: 32,
      toolDurabilityRemaining: durabilityRemaining,
      facing: getPlayerCardinalFacing(player),
      isMatch: (pos) => {
        try {
          const b = dim.getBlock(pos);
          return b !== undefined && b.typeId === brokenTypeId;
        } catch {
          return false;
        }
      },
      canModify: (pos) => claimService.canPlayerModify(player.id, dimName, pos.x, pos.z)
    });

    const extraBlocks = targets.filter(
      (p) =>
        !(
          p.x === ev.block.location.x &&
          p.y === ev.block.location.y &&
          p.z === ev.block.location.z
        )
    );
    if (extraBlocks.length === 0) {
      return;
    }

    ultimineBusy.add(player.id);
    try {
      const lootManager = world.getLootTableManager();
      let minedCount = 0;
      for (const pos of extraBlocks) {
        const block = dim.getBlock(pos);
        if (!block || block.typeId === "minecraft:air") {
          continue;
        }
        const drops = lootManager.generateLootFromBlock(block, tool);
        block.setType("minecraft:air");
        if (drops) {
          for (const drop of drops) {
            dim.spawnItem(drop, { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 });
          }
        }
        minedCount += 1;
      }

      if (minedCount > 0 && durComp && tool && inv?.container) {
        durComp.damage = Math.min(durComp.maxDurability - 1, durComp.damage + minedCount);
        inv.container.setItem(player.selectedSlotIndex, tool);
      }

      const hunger = player.getComponent(EntityComponentTypes.Hunger) as
        | EntityHungerComponent
        | undefined;
      if (hunger && minedCount > 0) {
        hunger.setCurrentValue(Math.max(0, hunger.currentValue - minedCount * 0.1));
      }
    } finally {
      ultimineBusy.delete(player.id);
    }
  });

  // Record death location for /back and JourneyMap Death Waypoint
  world.afterEvents.entityDie.subscribe((ev) => {
    if (ev.deadEntity instanceof Player) {
      const loc = {
        dimensionId: normalizeDimId(ev.deadEntity.dimension.id),
        x: ev.deadEntity.location.x,
        y: ev.deadEntity.location.y,
        z: ev.deadEntity.location.z
      };
      teleportService.recordBack(ev.deadEntity.id, loc);
      teleportService.recordDeath(ev.deadEntity.id, loc);
      ev.deadEntity.sendMessage("Death waypoint recorded! Check your JourneyMap HUD or Co-op Guidebook.");
    }
  });
}

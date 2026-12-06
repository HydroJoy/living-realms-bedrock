import {
  EntityComponentTypes,
  EquipmentSlot,
  ItemLockMode,
  ItemStack,
  Player,
  system,
  world,
  type EntityEquippableComponent,
  type EntityHealthComponent,
  type EntityInventoryComponent,
  type EntityTameableComponent
} from "@minecraft/server";
import { ActionFormData, FormCancelationReason } from "@minecraft/server-ui";
import {
  MOVES,
  PokemonBattleEngine,
  PartyStore,
  PvpBattleEngine,
  SPECIES_BY_ID,
  createPokemonInstance,
  evolvePokemon,
  findItemEvolution,
  getBallCatchMultiplier,
  rollCatch,
  type BattleAction,
  type PokemonInstance,
  type PvpAction,
  type TurnResult
} from "@living-realms/core";
import {
  KEPT_ON_DEATH_ITEM_IDS,
  computeMissingKeptItems,
  isKeptOnDeathItem
} from "../../../core/src/qol/kept-items.js";

const STARTER_IDS = ["bulbasaur", "charmander", "squirtle", "pikachu", "eevee"] as const;
const STARTER_FLAG_PREFIX = "lr:starter_chosen:";
const GUIDEBOOK_OWNED_FLAG_PREFIX = "lr:guidebook_owned:";
const PENDING_RESPAWN_PREFIX = "lr:pending_respawn:";
const COMPANION_TAG_PREFIX = "lr_owner:";

const BALL_DEFS = [
  { itemId: "livingrealms:poke_ball", projectileId: "livingrealms:poke_ball_projectile", label: "Poke Ball" },
  { itemId: "livingrealms:great_ball", projectileId: "livingrealms:great_ball_projectile", label: "Great Ball" },
  { itemId: "livingrealms:ultra_ball", projectileId: "livingrealms:ultra_ball_projectile", label: "Ultra Ball" },
  { itemId: "livingrealms:nest_ball", projectileId: "livingrealms:nest_ball_projectile", label: "Nest Ball" },
  { itemId: "livingrealms:dusk_ball", projectileId: "livingrealms:dusk_ball_projectile", label: "Dusk Ball" }
] as const;

const BALL_BY_PROJECTILE = new Map<string, (typeof BALL_DEFS)[number]>(
  BALL_DEFS.map((b) => [b.projectileId, b])
);

const EVOLUTION_ITEMS = [
  { itemId: "livingrealms:fire_stone", label: "Fire Stone" },
  { itemId: "livingrealms:water_stone", label: "Water Stone" },
  { itemId: "livingrealms:thunder_stone", label: "Thunder Stone" },
  { itemId: "livingrealms:leaf_stone", label: "Leaf Stone" },
  { itemId: "livingrealms:moon_stone", label: "Moon Stone" },
  { itemId: "livingrealms:sun_stone", label: "Sun Stone" },
  { itemId: "livingrealms:dusk_stone", label: "Dusk Stone" },
  { itemId: "livingrealms:shiny_stone", label: "Shiny Stone" },
  { itemId: "livingrealms:dawn_stone", label: "Dawn Stone" },
  { itemId: "livingrealms:ice_stone", label: "Ice Stone" },
  { itemId: "livingrealms:link_cable", label: "Link Cable" }
] as const;

function isNightTime(): boolean {
  try {
    const tod = world.getTimeOfDay();
    return tod >= 13000 && tod <= 23000;
  } catch {
    return false;
  }
}

function isNightOrUnderground(y: number): boolean {
  return isNightTime() || y < 55;
}

function formatSpeciesName(speciesId: string): string {
  return SPECIES_BY_ID[speciesId]?.name ?? speciesId;
}

function safePlaySound(player: Player, soundId: string): void {
  try {
    player.playSound(soundId);
  } catch {
    // ignore missing sound playback on headless/mocked contexts
  }
}

function findOnlinePlayer(playerId: string): Player | undefined {
  return world.getAllPlayers().find((p) => p.id === playerId);
}

function ensureAtLeastOneDamagingMove(mon: PokemonInstance): PokemonInstance {
  const hasDamaging = mon.moves.some((m) => {
    const def = MOVES[m.moveId];
    return def && def.category !== "Status" && def.power > 0;
  });
  if (hasDamaging) {
    return mon;
  }
  const species = SPECIES_BY_ID[mon.speciesId];
  const candidate = species?.learnset.find((entry) => {
    const def = MOVES[entry.moveId];
    return def && def.category !== "Status" && def.power > 0;
  });
  const fallbackId = candidate?.moveId ?? (MOVES["tackle"] ? "tackle" : undefined);
  if (!fallbackId || !MOVES[fallbackId]) {
    return mon;
  }
  const def = MOVES[fallbackId];
  const nextMoves = [...mon.moves];
  if (nextMoves.length >= 4) {
    nextMoves[3] = { moveId: fallbackId, pp: def.pp, maxPp: def.pp };
  } else {
    nextMoves.push({ moveId: fallbackId, pp: def.pp, maxPp: def.pp });
  }
  return { ...mon, moves: nextMoves };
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

function getContainer(player: Player) {
  const inv = player.getComponent(EntityComponentTypes.Inventory) as
    | EntityInventoryComponent
    | undefined;
  return inv?.container;
}

function createKeptStack(typeId: string, amount = 1): ItemStack {
  const stack = new ItemStack(typeId, amount);
  if (isKeptOnDeathItem(typeId)) {
    stack.keepOnDeath = true;
    stack.lockMode = ItemLockMode.none;
  }
  return stack;
}

function giveItem(player: Player, typeId: string, amount: number): void {
  const container = getContainer(player);
  if (!container) {
    return;
  }
  const stack = createKeptStack(typeId, amount);
  const remainder = container.addItem(stack);
  if (remainder && remainder.amount > 0) {
    try {
      player.dimension.spawnItem(remainder, player.location);
    } catch {
      // ignore if player/dimension unavailable
    }
  }
}

function countItem(player: Player, typeId: string): number {
  const container = getContainer(player);
  if (!container) {
    return 0;
  }
  let total = 0;
  for (let i = 0; i < container.size; i++) {
    const slot = container.getItem(i);
    if (slot && slot.typeId === typeId && slot.amount > 0) {
      total += slot.amount;
    }
  }
  return total;
}

function consumeOneItem(player: Player, typeId: string): boolean {
  const container = getContainer(player);
  if (!container) {
    return false;
  }
  for (let i = 0; i < container.size; i++) {
    const slot = container.getItem(i);
    if (slot && slot.typeId === typeId && slot.amount > 0) {
      if (slot.amount <= 1) {
        container.setItem(i, undefined);
      } else {
        slot.amount -= 1;
        container.setItem(i, slot);
      }
      return true;
    }
  }
  return false;
}

function parseSpeciesId(entityTypeId: string): string | undefined {
  if (!entityTypeId.startsWith("livingrealms:mon_")) {
    return undefined;
  }
  const id = entityTypeId.slice("livingrealms:mon_".length);
  return SPECIES_BY_ID[id] ? id : undefined;
}

function getPlayerHighestPartyLevel(party: PokemonInstance[]): number {
  let highest = 5;
  for (const mon of party) {
    if (mon.level > highest) {
      highest = mon.level;
    }
  }
  return highest;
}

function getOrCreateWildMon(
  entityId: string,
  speciesId: string,
  playerMaxLevel = 5
): PokemonInstance {
  const species = SPECIES_BY_ID[speciesId];
  const spawnMin = species?.spawnLevelMin ?? 5;
  const spawnMax = species?.spawnLevelMax ?? 15;
  const minLvl = Math.max(2, spawnMin);
  const maxCap = Math.max(minLvl, Math.min(spawnMax, Math.max(8, playerMaxLevel + 4)));
  const level = minLvl + Math.floor(Math.random() * (maxCap - minLvl + 1));
  return ensureAtLeastOneDamagingMove(
    createPokemonInstance(speciesId, level, { uid: `wild_${entityId}`, shiny: false })
  );
}

function recallPlayerCompanions(player: Player): number {
  const tag = `${COMPANION_TAG_PREFIX}${player.id}`;
  let removed = 0;
  for (const dimId of ["overworld", "nether", "the_end"]) {
    try {
      const entities = world.getDimension(dimId).getEntities({ tags: [tag] });
      for (const e of entities) {
        e.remove();
        removed += 1;
      }
    } catch {
      // ignore unloaded dimension errors
    }
  }
  return removed;
}

export function registerPokemonRuntime(deps: {
  partyStore: PartyStore;
  battleEngine: PokemonBattleEngine;
  pvpEngine: PvpBattleEngine;
}): void {
  const { partyStore, battleEngine, pvpEngine } = deps;
  const activeUiPlayers = new Set<string>();
  const wildCache = new Map<string, PokemonInstance>();
  const lastHealTick = new Map<string, number>();

  function ensureStarterKitItems(player: Player): void {
    if (!isPlayerAlive(player)) {
      return;
    }
    const container = getContainer(player);
    if (!container) {
      return;
    }

    const inventoryCounts: Record<string, number> = {};
    for (const id of KEPT_ON_DEATH_ITEM_IDS) {
      inventoryCounts[id] = 0;
    }

    for (let i = 0; i < container.size; i++) {
      const slot = container.getItem(i);
      if (!slot || slot.amount <= 0) {
        continue;
      }
      if (isKeptOnDeathItem(slot.typeId)) {
        inventoryCounts[slot.typeId] = (inventoryCounts[slot.typeId] ?? 0) + slot.amount;
        if (slot.typeId === "livingrealms:coop_guidebook") {
          world.setDynamicProperty(`${GUIDEBOOK_OWNED_FLAG_PREFIX}${player.id}`, true);
        }
        if (!slot.keepOnDeath || slot.lockMode !== ItemLockMode.none) {
          slot.keepOnDeath = true;
          slot.lockMode = ItemLockMode.none;
          container.setItem(i, slot);
        }
      }
    }

    try {
      const equippable = player.getComponent(EntityComponentTypes.Equippable) as
        | EntityEquippableComponent
        | undefined;
      const offhand = equippable?.getEquipment(EquipmentSlot.Offhand);
      if (offhand && offhand.amount > 0 && isKeptOnDeathItem(offhand.typeId)) {
        inventoryCounts[offhand.typeId] = (inventoryCounts[offhand.typeId] ?? 0) + offhand.amount;
        if (offhand.typeId === "livingrealms:coop_guidebook") {
          world.setDynamicProperty(`${GUIDEBOOK_OWNED_FLAG_PREFIX}${player.id}`, true);
        }
        if (!offhand.keepOnDeath || offhand.lockMode !== ItemLockMode.none) {
          offhand.keepOnDeath = true;
          offhand.lockMode = ItemLockMode.none;
          equippable?.setEquipment(EquipmentSlot.Offhand, offhand);
        }
      }
    } catch {
      // ignore if equippable unavailable
    }

    const starterChosen = world.getDynamicProperty(`${STARTER_FLAG_PREFIX}${player.id}`) === true;
    const guidebookOwned = world.getDynamicProperty(`${GUIDEBOOK_OWNED_FLAG_PREFIX}${player.id}`) === true;
    const partyCount = partyStore.getParty(player.id).length;

    const missing = computeMissingKeptItems({
      starterChosen,
      guidebookOwned,
      partyCount,
      inventoryCounts
    });

    for (const itemId of missing) {
      const stack = createKeptStack(itemId, 1);
      const remainder = container.addItem(stack);
      if (remainder && remainder.amount > 0) {
        try {
          player.dimension.spawnItem(remainder, player.location);
        } catch {
          world.setDynamicProperty(`${PENDING_RESPAWN_PREFIX}${player.id}`, system.currentTick);
        }
      }
      if (itemId === "livingrealms:coop_guidebook") {
        world.setDynamicProperty(`${GUIDEBOOK_OWNED_FLAG_PREFIX}${player.id}`, true);
      }
    }
  }

  function syncPartyMon(playerId: string, updatedMon: PokemonInstance): void {
    const party = partyStore.getParty(playerId);
    const idx = party.findIndex((m) => m.uid === updatedMon.uid);
    if (idx >= 0) {
      party[idx] = updatedMon;
      partyStore.setParty(playerId, party);
    }
  }

  async function runWithUiLock(player: Player, fn: () => Promise<void>): Promise<void> {
    if (activeUiPlayers.has(player.id)) {
      return;
    }
    activeUiPlayers.add(player.id);
    try {
      await fn();
    } finally {
      activeUiPlayers.delete(player.id);
    }
  }

  async function showEvolvePrompt(
    player: Player,
    mon: PokemonInstance,
    targetSpeciesId: string
  ): Promise<void> {
    const oldName = formatSpeciesName(mon.speciesId);
    const newName = formatSpeciesName(targetSpeciesId);
    const form = new ActionFormData()
      .title("Evolution Ready")
      .body(`${oldName} is glowing with energy and ready to evolve into ${newName}!`)
      .button(`Evolve into ${newName}`)
      .button(`Keep as ${oldName}`);
    const res = await form.show(player);
    if (!res.canceled && res.selection === 0) {
      const evolved = evolvePokemon(mon, targetSpeciesId);
      syncPartyMon(player.id, evolved);
      safePlaySound(player, `livingrealms.cry.${evolved.speciesId}`);
      player.sendMessage(`Congratulations! Your ${oldName} evolved into ${newName}!`);
    }
  }

  async function openEvolutionItemFlow(player: Player): Promise<void> {
    const owned = EVOLUTION_ITEMS.map((item) => ({
      ...item,
      count: countItem(player, item.itemId)
    })).filter((entry) => entry.count > 0);

    if (owned.length === 0) {
      player.sendMessage(
        "You have no evolution stones or Link Cables in your inventory."
      );
      return;
    }

    const itemForm = new ActionFormData()
      .title("Use Evolution Item")
      .body("Select an evolution item from your inventory:");
    for (const entry of owned) {
      itemForm.button(`${entry.label} (x${entry.count})`);
    }
    itemForm.button("Back");

    const itemRes = await itemForm.show(player);
    if (itemRes.canceled || itemRes.selection === undefined || itemRes.selection >= owned.length) {
      return;
    }
    const chosenItem = owned[itemRes.selection];
    const party = partyStore.getParty(player.id);
    if (party.length === 0) {
      player.sendMessage("Your party is empty.");
      return;
    }

    const targetForm = new ActionFormData()
      .title(`Apply ${chosenItem.label}`)
      .body(`Choose a party Pokemon to evolve using ${chosenItem.label}:`);
    const targets: Array<{ index: number; targetSpeciesId?: string }> = [];
    for (let i = 0; i < party.length; i++) {
      const mon = party[i];
      const nextId = findItemEvolution(mon, chosenItem.itemId);
      targets.push({ index: i, targetSpeciesId: nextId });
      const label = nextId
        ? `${formatSpeciesName(mon.speciesId)} Lv.${mon.level} -> ${formatSpeciesName(nextId)}`
        : `${formatSpeciesName(mon.speciesId)} Lv.${mon.level} (Not Compatible)`;
      targetForm.button(label);
    }
    targetForm.button("Cancel");

    const monRes = await targetForm.show(player);
    if (monRes.canceled || monRes.selection === undefined || monRes.selection >= party.length) {
      return;
    }
    const pick = targets[monRes.selection];
    if (!pick.targetSpeciesId) {
      player.sendMessage(
        `${formatSpeciesName(party[pick.index].speciesId)} cannot evolve with ${chosenItem.label}.`
      );
      return;
    }
    if (!consumeOneItem(player, chosenItem.itemId)) {
      player.sendMessage(`Missing ${chosenItem.label} in inventory.`);
      return;
    }
    const beforeMon = party[pick.index];
    const evolved = evolvePokemon(beforeMon, pick.targetSpeciesId);
    party[pick.index] = evolved;
    partyStore.setParty(player.id, party);
    recallPlayerCompanions(player);
    safePlaySound(player, `livingrealms.cry.${evolved.speciesId}`);
    player.sendMessage(
      `Your ${formatSpeciesName(beforeMon.speciesId)} evolved into ${formatSpeciesName(evolved.speciesId)}!`
    );
  }

  function notifyPvpResolution(playerAId: string, playerBId: string, logs: string[], winnerId?: string): void {
    const summary = logs.slice(-4).join(" | ");
    const winLine = winnerId
      ? `Winner: ${findOnlinePlayer(winnerId)?.name ?? winnerId}`
      : undefined;
    for (const id of [playerAId, playerBId]) {
      const target = findOnlinePlayer(id);
      if (!target) {
        continue;
      }
      if (summary) {
        target.sendMessage(`[PvP] ${summary}`);
      }
      if (winLine) {
        target.sendMessage(`[PvP] ${winLine}`);
      }
    }
  }

  async function runPvpTurnFlow(player: Player): Promise<void> {
    player.addEffect("resistance", 1200, { amplifier: 255, showParticles: false });
    try {
      while (true) {
        const match = pvpEngine.getActiveMatch(player.id);
        if (!match) {
          player.sendMessage("Your PvP battle has ended.");
          break;
        }
        player.addEffect("resistance", 1200, { amplifier: 255, showParticles: false });

        const isA = match.playerAId === player.id;
        const myParty = isA ? match.partyA : match.partyB;
        const oppParty = isA ? match.partyB : match.partyA;
        const myActiveIndex = isA ? match.activeA : match.activeB;
        const oppActiveIndex = isA ? match.activeB : match.activeA;
        const oppPlayer = findOnlinePlayer(isA ? match.playerBId : match.playerAId);
        const myMon = myParty[myActiveIndex];
        const oppMon = oppParty[oppActiveIndex];
        const myPending = isA ? match.pendingA : match.pendingB;
        const recentLog = match.log.slice(-4).join("\n");

        if (myPending) {
          const waitForm = new ActionFormData()
            .title(`PvP Turn ${match.turn} - Waiting`)
            .body(
              `Waiting for ${oppPlayer?.name ?? "opponent"} to choose a move...\n\nYou: ${formatSpeciesName(myMon.speciesId)} (${myMon.hp}/${myMon.maxHp})\nOpponent: ${formatSpeciesName(oppMon.speciesId)} (${oppMon.hp}/${oppMon.maxHp})${recentLog ? `\n\n${recentLog}` : ""}`
            )
            .button("Refresh")
            .button("Forfeit")
            .button("Close Menu");
          const waitRes = await waitForm.show(player);
          if (waitRes.canceled || waitRes.selection === 2) {
            break;
          }
          if (waitRes.selection === 1) {
            const forfeitRes = pvpEngine.submitAction(player.id, { type: "forfeit" });
            notifyPvpResolution(
              forfeitRes.match.playerAId,
              forfeitRes.match.playerBId,
              forfeitRes.turnLogs,
              forfeitRes.match.winnerId
            );
            break;
          }
          continue;
        }

        const form = new ActionFormData()
          .title(`Friendly PvP - Turn ${match.turn}`)
          .body(
            [
              `You: ${formatSpeciesName(myMon.speciesId)} Lv.${myMon.level} | HP ${myMon.hp}/${myMon.maxHp}`,
              `Opponent (${oppPlayer?.name ?? "Trainer"}): ${formatSpeciesName(oppMon.speciesId)} Lv.${oppMon.level} | HP ${oppMon.hp}/${oppMon.maxHp}`,
              recentLog ? `\n${recentLog}` : ""
            ].join("\n")
          );
        for (const m of myMon.moves) {
          const def = MOVES[m.moveId];
          form.button(`${def?.name ?? m.moveId} (${m.pp}/${m.maxPp})`);
        }
        form.button("Switch Pokemon");
        form.button("Forfeit");

        const res = await form.show(player);
        if (res.canceled || res.selection === undefined) {
          break;
        }
        const moveCount = myMon.moves.length;
        let action: PvpAction;
        if (res.selection < moveCount) {
          action = { type: "move", moveIndex: res.selection };
        } else if (res.selection === moveCount) {
          const switchOptions = myParty
            .map((mon: PokemonInstance, idx: number) => ({ mon, idx }))
            .filter((entry: { mon: PokemonInstance; idx: number }) => entry.mon.hp > 0 && entry.idx !== myActiveIndex);
          if (switchOptions.length === 0) {
            player.sendMessage("No other healthy Pokemon available to switch.");
            continue;
          }
          const swForm = new ActionFormData()
            .title("PvP - Switch Pokemon")
            .body("Choose your next active Pokemon:");
          for (const opt of switchOptions) {
            swForm.button(`${formatSpeciesName(opt.mon.speciesId)} Lv.${opt.mon.level} HP ${opt.mon.hp}/${opt.mon.maxHp}`);
          }
          swForm.button("Back");
          const swRes = await swForm.show(player);
          if (swRes.canceled || swRes.selection === undefined || swRes.selection >= switchOptions.length) {
            continue;
          }
          action = { type: "switch", partyIndex: switchOptions[swRes.selection].idx };
        } else {
          action = { type: "forfeit" };
        }

        const turnRes = pvpEngine.submitAction(player.id, action);
        if (turnRes.resolved) {
          notifyPvpResolution(
            turnRes.match.playerAId,
            turnRes.match.playerBId,
            turnRes.turnLogs,
            turnRes.match.winnerId
          );
          if (turnRes.match.status === "finished") {
            break;
          }
        } else {
          player.sendMessage("Action locked in. Waiting for opponent.");
        }
      }
    } finally {
      try {
        player.removeEffect("resistance");
      } catch {
        // ignore
      }
    }
  }

  async function openPvpFlow(player: Player): Promise<void> {
    if (pvpEngine.getActiveMatch(player.id)) {
      await runPvpTurnFlow(player);
      return;
    }

    const nowMs = Date.now();
    const incoming = pvpEngine.getPendingChallenge(player.id, nowMs);
    if (incoming) {
      const challenger = findOnlinePlayer(incoming.challengerId);
      const chalForm = new ActionFormData()
        .title("Friendly PvP Challenge")
        .body(`${challenger?.name ?? "A nearby trainer"} challenged you to a Friendly PvP battle (no item or permanent HP loss).`)
        .button("Accept Challenge")
        .button("Decline");
      const chalRes = await chalForm.show(player);
      if (chalRes.canceled || chalRes.selection === undefined) {
        return;
      }
      if (chalRes.selection === 1) {
        pvpEngine.declineChallenge(player.id);
        challenger?.sendMessage(`${player.name} declined your PvP challenge.`);
        return;
      }
      const partyA = challenger ? partyStore.getParty(challenger.id) : [];
      const partyB = partyStore.getParty(player.id);
      const accepted = pvpEngine.acceptChallenge(player.id, partyA, partyB, Date.now());
      if (!accepted.ok) {
        player.sendMessage(accepted.error ?? "Unable to start PvP battle.");
        return;
      }
      challenger?.sendMessage(
        `${player.name} accepted your PvP challenge! Open Party Roster -> Friendly PvP Duels to take your turn.`
      );
      await runPvpTurnFlow(player);
      return;
    }

    const others = world.getAllPlayers().filter((p) => p.id !== player.id);
    if (others.length === 0) {
      player.sendMessage("No other online players available to challenge.");
      return;
    }
    const pickForm = new ActionFormData()
      .title("Friendly PvP Duels")
      .body("Select an online trainer to challenge:");
    for (const target of others) {
      pickForm.button(`Challenge ${target.name}`);
    }
    pickForm.button("Back");

    const res = await pickForm.show(player);
    if (res.canceled || res.selection === undefined || res.selection >= others.length) {
      return;
    }
    const target = others[res.selection];
    const created = pvpEngine.createChallenge(player.id, target.id, Date.now());
    if (!created.ok) {
      player.sendMessage(created.error ?? "Could not send challenge.");
      return;
    }
    player.sendMessage(`Sent a Friendly PvP challenge to ${target.name}.`);
    target.sendMessage(
      `${player.name} challenged you to a Friendly PvP battle! Open Party Roster -> Friendly PvP Duels to respond.`
    );
  }

  async function openPcTerminal(player: Player): Promise<void> {
    await runWithUiLock(player, async () => {
      let boxIndex = 0;
      while (true) {
        const box = partyStore.getPcBox(player.id, boxIndex);
        const occupied = box
          .map((mon, slotIndex) => ({ mon, slotIndex }))
          .filter((entry): entry is { mon: PokemonInstance; slotIndex: number } => entry.mon !== null);

        const form = new ActionFormData()
          .title(`Pokemon PC - Box ${boxIndex + 1}/6`)
          .body(`Stored in Box ${boxIndex + 1}: ${occupied.length}/30 Pokemon. Select an action or Pokemon slot:`)
          .button("Deposit from Party")
          .button("Previous Box")
          .button("Next Box");
        for (const entry of occupied) {
          form.button(
            `Slot ${entry.slotIndex + 1}: ${formatSpeciesName(entry.mon.speciesId)} Lv.${entry.mon.level} (${entry.mon.hp}/${entry.mon.maxHp})`
          );
        }
        form.button("Close");

        const res = await form.show(player);
        if (res.canceled || res.selection === undefined) {
          break;
        }
        const sel = res.selection;
        if (sel === 0) {
          const party = partyStore.getParty(player.id);
          if (party.length <= 1) {
            player.sendMessage("You must keep at least 1 Pokemon in your party.");
            continue;
          }
          const depForm = new ActionFormData()
            .title(`Deposit to Box ${boxIndex + 1}`)
            .body("Choose a party Pokemon to deposit:");
          for (const mon of party) {
            depForm.button(`${formatSpeciesName(mon.speciesId)} Lv.${mon.level} (${mon.hp}/${mon.maxHp})`);
          }
          depForm.button("Cancel");
          const depRes = await depForm.show(player);
          if (!depRes.canceled && depRes.selection !== undefined && depRes.selection < party.length) {
            const depOut = partyStore.depositToPc(player.id, depRes.selection, boxIndex);
            player.sendMessage(
              depOut.ok
                ? `Deposited to Box ${boxIndex + 1}, Slot ${(depOut.slotIndex ?? 0) + 1}.`
                : depOut.error ?? "Deposit failed."
            );
          }
          continue;
        }
        if (sel === 1) {
          boxIndex = (boxIndex + 5) % 6;
          continue;
        }
        if (sel === 2) {
          boxIndex = (boxIndex + 1) % 6;
          continue;
        }
        if (sel >= 3 + occupied.length) {
          break;
        }

        const picked = occupied[sel - 3];
        const slotForm = new ActionFormData()
          .title(`${formatSpeciesName(picked.mon.speciesId)} (Box ${boxIndex + 1})`)
          .body(`Level ${picked.mon.level} | HP ${picked.mon.hp}/${picked.mon.maxHp}`)
          .button("Withdraw to Party")
          .button("Swap with Party Pokemon")
          .button("Release Pokemon")
          .button("Back");
        const slotRes = await slotForm.show(player);
        if (slotRes.canceled || slotRes.selection === undefined || slotRes.selection === 3) {
          continue;
        }
        if (slotRes.selection === 0) {
          const out = partyStore.withdrawFromPc(player.id, boxIndex, picked.slotIndex);
          player.sendMessage(
            out.ok
              ? `Withdrew ${formatSpeciesName(picked.mon.speciesId)} to your party.`
              : out.error ?? "Withdraw failed."
          );
        } else if (slotRes.selection === 1) {
          const party = partyStore.getParty(player.id);
          const swForm = new ActionFormData()
            .title("Swap with Party")
            .body(`Select which party Pokemon to swap with ${formatSpeciesName(picked.mon.speciesId)}:`);
          for (const mon of party) {
            swForm.button(`${formatSpeciesName(mon.speciesId)} Lv.${mon.level} (${mon.hp}/${mon.maxHp})`);
          }
          swForm.button("Cancel");
          const swRes = await swForm.show(player);
          if (!swRes.canceled && swRes.selection !== undefined && swRes.selection < party.length) {
            const out = partyStore.swapPartyAndPc(player.id, swRes.selection, boxIndex, picked.slotIndex);
            player.sendMessage(out.ok ? "Swapped party and PC slots." : out.error ?? "Swap failed.");
          }
        } else if (slotRes.selection === 2) {
          const confirmForm = new ActionFormData()
            .title("Confirm Release")
            .body(`Permanently release ${formatSpeciesName(picked.mon.speciesId)} Lv.${picked.mon.level}? This cannot be undone.`)
            .button("Yes, Release")
            .button("Cancel");
          const confRes = await confirmForm.show(player);
          if (!confRes.canceled && confRes.selection === 0) {
            const out = partyStore.releaseFromPc(player.id, boxIndex, picked.slotIndex);
            player.sendMessage(
              out.ok
                ? `Goodbye, ${formatSpeciesName(picked.mon.speciesId)}!`
                : out.error ?? "Release failed."
            );
          }
        }
      }
    });
  }

  async function openStarterPicker(player: Player): Promise<void> {
    if (activeUiPlayers.has(player.id)) {
      return;
    }
    activeUiPlayers.add(player.id);
    try {
      const form = new ActionFormData()
        .title("Choose Your Starter Pokemon")
        .body("Select your first partner Pokemon. You will also receive 5 Poke Balls, a Party Roster, and your Co-op Guidebook.");
      for (const id of STARTER_IDS) {
        const sp = SPECIES_BY_ID[id];
        const types = sp.secondaryType ? `${sp.primaryType}/${sp.secondaryType}` : sp.primaryType;
        form.button(`${sp.name} (${types})`);
      }
      const res = await form.show(player);
      if (res.canceled || res.selection === undefined) {
        return;
      }
      const chosenId = STARTER_IDS[res.selection];
      const starter = ensureAtLeastOneDamagingMove(createPokemonInstance(chosenId, 5));
      partyStore.setParty(player.id, [starter]);
      world.setDynamicProperty(`${STARTER_FLAG_PREFIX}${player.id}`, true);
      world.setDynamicProperty(`${GUIDEBOOK_OWNED_FLAG_PREFIX}${player.id}`, true);
      giveItem(player, "livingrealms:poke_ball", 5);
      ensureStarterKitItems(player);
      player.sendMessage(`You chose ${SPECIES_BY_ID[chosenId].name}! Throw Poke Balls or interact with wild Pokemon to battle.`);
      try {
        player.playSound(`livingrealms.cry.${chosenId}`);
      } catch {
        // ignore missing sound playback on headless tests
      }
    } finally {
      activeUiPlayers.delete(player.id);
    }
  }

  async function openPartyRoster(player: Player): Promise<void> {
    if (!world.getDynamicProperty(`${STARTER_FLAG_PREFIX}${player.id}`) && partyStore.getParty(player.id).length === 0) {
      await openStarterPicker(player);
      return;
    }
    if (activeUiPlayers.has(player.id)) {
      return;
    }
    activeUiPlayers.add(player.id);
    try {
      const party = partyStore.getParty(player.id);
      const form = new ActionFormData()
        .title("Party Roster")
        .body(
          party.length === 0
            ? "Your party is empty."
            : "Select a Pokemon to send out as your following companion, or recall your active companion."
        );
      for (const mon of party) {
        const sp = SPECIES_BY_ID[mon.speciesId];
        const status = mon.status ? ` [${mon.status.toUpperCase()}]` : "";
        form.button(`${sp?.name ?? mon.speciesId} Lv.${mon.level} HP ${mon.hp}/${mon.maxHp}${status}`);
      }
      form.button("Recall Companion");
      form.button("Use Evolution Item");
      const pvpAlert =
        pvpEngine.getActiveMatch(player.id) || pvpEngine.getPendingChallenge(player.id, Date.now())
          ? "Friendly PvP Duels (Active/Pending)"
          : "Friendly PvP Duels";
      form.button(pvpAlert);

      const res = await form.show(player);
      if (res.canceled || res.selection === undefined) {
        return;
      }
      if (res.selection === party.length) {
        const count = recallPlayerCompanions(player);
        player.sendMessage(count > 0 ? "Recalled your companion." : "No companion currently active.");
        return;
      }
      if (res.selection === party.length + 1) {
        await openEvolutionItemFlow(player);
        return;
      }
      if (res.selection === party.length + 2) {
        await openPvpFlow(player);
        return;
      }
      const chosen = party[res.selection];
      recallPlayerCompanions(player);
      const spawnLoc = {
        x: player.location.x + 1.5,
        y: player.location.y,
        z: player.location.z + 1.5
      };
      const companion = player.dimension.spawnEntity(`livingrealms:mon_${chosen.speciesId}`, spawnLoc);
      companion.addTag(`${COMPANION_TAG_PREFIX}${player.id}`);
      companion.addTag("lr_companion");
      companion.nameTag = `${SPECIES_BY_ID[chosen.speciesId]?.name ?? chosen.speciesId} Lv.${chosen.level}`;
      if (chosen.shiny) {
        companion.triggerEvent("livingrealms:make_shiny");
      }
      companion.triggerEvent("livingrealms:become_companion");
      const tameable = companion.getComponent(EntityComponentTypes.Tameable) as
        | EntityTameableComponent
        | undefined;
      tameable?.tame(player);
      try {
        player.playSound(`livingrealms.cry.${chosen.speciesId}`);
      } catch {
        // ignore
      }
      player.sendMessage(`Go, ${SPECIES_BY_ID[chosen.speciesId]?.name ?? chosen.speciesId}!`);
    } finally {
      activeUiPlayers.delete(player.id);
    }
  }

  async function runBattleUiLoop(player: Player, wildEntityId: string): Promise<void> {
    if (activeUiPlayers.has(player.id) || !isPlayerAlive(player)) {
      return;
    }
    activeUiPlayers.add(player.id);
    const maxBusyRetries = 10;
    let busyRetries = 0;
    try {
      player.addEffect("resistance", 1200, { amplifier: 255, showParticles: false });

      while (true) {
        if (!isPlayerAlive(player)) {
          break;
        }
        const session = battleEngine.getActiveBattle(player.id);
        if (!session || session.status !== "active") {
          break;
        }
        player.addEffect("resistance", 1200, { amplifier: 255, showParticles: false });

        const pName = SPECIES_BY_ID[session.playerMon.speciesId]?.name ?? session.playerMon.speciesId;
        const wName = SPECIES_BY_ID[session.wildMon.speciesId]?.name ?? session.wildMon.speciesId;
        const recentLog = session.log.slice(-4).join("\n");
        const body = [
          `${pName} Lv.${session.playerMon.level} | HP ${session.playerMon.hp}/${session.playerMon.maxHp}`,
          `vs Wild ${wName} Lv.${session.wildMon.level} | HP ${session.wildMon.hp}/${session.wildMon.maxHp}`,
          recentLog ? `\n${recentLog}` : ""
        ].join("\n");

        const form = new ActionFormData()
          .title(`Battle - Turn ${session.turn}`)
          .body(body);
        for (const m of session.playerMon.moves) {
          const def = MOVES[m.moveId];
          form.button(`${def?.name ?? m.moveId} (${m.pp}/${m.maxPp})`);
        }
        form.button("Throw Ball");
        form.button("Switch Pokemon");
        form.button("Heal (+20 HP)");
        form.button("Run");

        const res = await form.show(player);
        if (!isPlayerAlive(player)) {
          break;
        }
        if (res.canceled) {
          if (res.cancelationReason === FormCancelationReason.UserBusy) {
            busyRetries += 1;
            if (busyRetries > maxBusyRetries) {
              battleEngine.executeTurn(player.id, { type: "flee" }, undefined, { isNight: isNightTime() });
              break;
            }
            await new Promise<void>((resolve) => system.runTimeout(resolve, 10));
            continue;
          }
          battleEngine.executeTurn(player.id, { type: "flee" }, undefined, { isNight: isNightTime() });
          break;
        }
        busyRetries = 0;
        const idx = res.selection ?? 0;
        const moveCount = session.playerMon.moves.length;
        let result: TurnResult;

        if (idx === moveCount + 1) {
          const switchOptions = partyStore
            .getParty(player.id)
            .filter((m) => m.hp > 0 && m.uid !== session.playerMon.uid);
          if (switchOptions.length === 0) {
            player.sendMessage("No other healthy Pokemon in your party.");
            continue;
          }
          const swForm = new ActionFormData()
            .title("Switch Pokemon")
            .body("Choose a party Pokemon to send out:");
          for (const opt of switchOptions) {
            swForm.button(`${formatSpeciesName(opt.speciesId)} Lv.${opt.level} HP ${opt.hp}/${opt.maxHp}`);
          }
          swForm.button("Cancel");
          const swRes = await swForm.show(player);
          if (swRes.canceled || swRes.selection === undefined || swRes.selection >= switchOptions.length) {
            continue;
          }
          syncPartyMon(player.id, session.playerMon);
          result = battleEngine.switchActiveMon(player.id, switchOptions[swRes.selection]);
        } else {
          let action: BattleAction;
          if (idx < moveCount) {
            action = { type: "move", moveIndex: idx };
          } else if (idx === moveCount) {
            const availableBalls = BALL_DEFS.map((b) => ({
              ...b,
              count: countItem(player, b.itemId)
            })).filter((b) => b.count > 0);
            if (availableBalls.length === 0) {
              player.sendMessage("You have no Poke Balls in your inventory.");
              continue;
            }
            let chosenBall = availableBalls[0];
            if (availableBalls.length > 1) {
              const ballForm = new ActionFormData()
                .title("Select Ball")
                .body("Choose which ball to throw:");
              for (const b of availableBalls) {
                ballForm.button(`${b.label} (x${b.count})`);
              }
              ballForm.button("Cancel");
              const bRes = await ballForm.show(player);
              if (bRes.canceled || bRes.selection === undefined || bRes.selection >= availableBalls.length) {
                continue;
              }
              chosenBall = availableBalls[bRes.selection];
            }
            if (!consumeOneItem(player, chosenBall.itemId)) {
              player.sendMessage(`You have no ${chosenBall.label} left.`);
              continue;
            }
            const mult = getBallCatchMultiplier(chosenBall.itemId, {
              targetLevel: session.wildMon.level,
              isNightOrUnderground: isNightOrUnderground(player.location.y)
            });
            action = { type: "catch", ballMultiplier: mult, ballId: chosenBall.itemId };
          } else if (idx === moveCount + 2) {
            action = { type: "heal", amount: 20 };
          } else {
            action = { type: "flee" };
          }
          result = battleEngine.executeTurn(player.id, action, undefined, { isNight: isNightTime() });
        }

        syncPartyMon(player.id, result.session.playerMon);

        if (result.session.status !== "active") {
          if (result.session.status === "caught") {
            const added = partyStore.addCaught(player.id, result.session.wildMon);
            safePlaySound(player, `livingrealms.cry.${result.session.wildMon.speciesId}`);
            player.sendMessage(
              `Caught ${wName}! Sent to ${added.destination === "party" ? "your party" : `PC Box ${(added.boxIndex ?? 0) + 1}`}.`
            );
            try {
              const target = world.getEntity(wildEntityId);
              target?.remove();
            } catch {
              // ignore
            }
            wildCache.delete(wildEntityId);
          } else if (result.session.status === "player_won") {
            player.sendMessage(result.logs.join(" | "));
            try {
              const target = world.getEntity(wildEntityId);
              target?.remove();
            } catch {
              // ignore
            }
            wildCache.delete(wildEntityId);
          } else {
            wildCache.set(wildEntityId, result.session.wildMon);
            player.sendMessage(result.logs.slice(-2).join(" | "));
          }
          if (result.evolutionReadyTarget) {
            await showEvolvePrompt(player, result.session.playerMon, result.evolutionReadyTarget);
          }
          battleEngine.endBattle(player.id);
          break;
        }
      }
    } finally {
      if (player.isValid) {
        try {
          player.removeEffect("resistance");
        } catch {
          // ignore if player left
        }
      }
      battleEngine.endBattle(player.id);
      activeUiPlayers.delete(player.id);
    }
  }

  // If singleplayer host already spawned before worldLoad fired, restore kept items and offer Starter Picker
  system.runTimeout(() => {
    for (const player of world.getAllPlayers()) {
      ensureStarterKitItems(player);
      if (
        !world.getDynamicProperty(`${STARTER_FLAG_PREFIX}${player.id}`) &&
        partyStore.getParty(player.id).length === 0
      ) {
        void openStarterPicker(player);
      }
    }
  }, 20);

  world.afterEvents.playerSpawn.subscribe((ev) => {
    const player = ev.player;
    if (!ev.initialSpawn) {
      system.runTimeout(() => {
        world.setDynamicProperty(`${PENDING_RESPAWN_PREFIX}${player.id}`, undefined);
        ensureStarterKitItems(player);
      }, 2);
      return;
    }
    system.runTimeout(() => {
      ensureStarterKitItems(player);
      if (
        !world.getDynamicProperty(`${STARTER_FLAG_PREFIX}${player.id}`) &&
        partyStore.getParty(player.id).length === 0
      ) {
        void openStarterPicker(player);
      }
    }, 20);
  });

  world.afterEvents.entityDie.subscribe((ev) => {
    if (ev.deadEntity instanceof Player) {
      recallPlayerCompanions(ev.deadEntity);
      world.setDynamicProperty(`${PENDING_RESPAWN_PREFIX}${ev.deadEntity.id}`, system.currentTick);
    }
  });

  world.afterEvents.itemUse.subscribe((ev) => {
    if (ev.itemStack.typeId === "livingrealms:coop_guidebook") {
      world.setDynamicProperty(`${GUIDEBOOK_OWNED_FLAG_PREFIX}${ev.source.id}`, true);
      ensureStarterKitItems(ev.source);
      return;
    }
    if (ev.itemStack.typeId === "livingrealms:party_roster") {
      ensureStarterKitItems(ev.source);
      void openPartyRoster(ev.source);
    }
  });

  world.beforeEvents.playerInteractWithEntity.subscribe((ev) => {
    const speciesId = parseSpeciesId(ev.target.typeId);
    if (!speciesId || ev.target.hasTag("lr_companion")) {
      return;
    }
    ev.cancel = true;
    const player = ev.player;
    const target = ev.target;
    system.run(() => {
      const party = partyStore.getParty(player.id);
      const lead = party.find((m) => m.hp > 0);
      if (!lead) {
        player.sendMessage("You have no healthy Pokemon in your party. Visit Nurse Joy!");
        return;
      }
      if (battleEngine.isWildLocked(target.id)) {
        player.sendMessage("That wild Pokemon is already in battle with another trainer.");
        return;
      }
      if (battleEngine.getActiveBattle(player.id)) {
        return;
      }
      const wildMon =
        wildCache.get(target.id) ??
        getOrCreateWildMon(target.id, speciesId, getPlayerHighestPartyLevel(party));
      wildCache.set(target.id, wildMon);
      battleEngine.startWildBattle(player.id, target.id, lead, wildMon);
      void runBattleUiLoop(player, target.id);
    });
  });

  world.afterEvents.projectileHitEntity.subscribe((ev) => {
    const ballDef = BALL_BY_PROJECTILE.get(ev.projectile.typeId);
    if (!ballDef) {
      return;
    }
    const hit = ev.getEntityHit()?.entity;
    const source = ev.source;
    if (!hit || !(source instanceof Player)) {
      return;
    }
    const speciesId = parseSpeciesId(hit.typeId);
    if (!speciesId || hit.hasTag("lr_companion")) {
      return;
    }
    if (battleEngine.isWildLocked(hit.id)) {
      source.sendMessage("That wild Pokemon is already in battle!");
      return;
    }
    const throwerParty = partyStore.getParty(source.id);
    const wildMon =
      wildCache.get(hit.id) ??
      getOrCreateWildMon(hit.id, speciesId, getPlayerHighestPartyLevel(throwerParty));
    wildCache.set(hit.id, wildMon);
    const species = SPECIES_BY_ID[speciesId];
    const mult = getBallCatchMultiplier(ballDef.itemId, {
      targetLevel: wildMon.level,
      isNightOrUnderground: isNightOrUnderground(hit.location.y)
    });
    const roll = rollCatch(wildMon, species.catchRate, mult);
    if (roll.caught) {
      const added = partyStore.addCaught(source.id, wildMon);
      safePlaySound(source, `livingrealms.cry.${speciesId}`);
      source.sendMessage(
        `Caught ${species.name} with ${ballDef.label}! Added to ${added.destination === "party" ? "party" : `PC Box ${(added.boxIndex ?? 0) + 1}`}.`
      );
      wildCache.delete(hit.id);
      hit.remove();
    } else {
      source.sendMessage(`${species.name} broke free from ${ballDef.label} after ${roll.shakes} shakes!`);
      const party = partyStore.getParty(source.id);
      const lead = party.find((m) => m.hp > 0);
      if (lead && !battleEngine.getActiveBattle(source.id)) {
        battleEngine.startWildBattle(source.id, hit.id, lead, wildMon);
        void runBattleUiLoop(source, hit.id);
      }
    }
  });

  world.beforeEvents.playerInteractWithBlock.subscribe((ev) => {
    const blockId = ev.block.typeId;
    if (blockId === "livingrealms:pc_terminal") {
      ev.cancel = true;
      const player = ev.player;
      system.run(() => {
        void openPcTerminal(player);
      });
      return;
    }
    if (blockId === "livingrealms:healing_machine") {
      ev.cancel = true;
      const player = ev.player;
      system.run(() => {
        const nowTick = system.currentTick;
        const prevTick = lastHealTick.get(player.id) ?? -100;
        if (nowTick - prevTick < 10) {
          return;
        }
        lastHealTick.set(player.id, nowTick);
        partyStore.healAll(player.id);
        safePlaySound(player, "random.levelup");
        player.sendMessage("Your party Pokemon were restored to full HP and PP!");
      });
    }
  });

  world.beforeEvents.playerLeave.subscribe((ev) => {
    const forfeited = pvpEngine.handleDisconnect(ev.player.id);
    if (forfeited && forfeited.winnerId) {
      const winner = findOnlinePlayer(forfeited.winnerId);
      winner?.sendMessage(`[PvP] Opponent disconnected. You win the battle!`);
    }
  });
}

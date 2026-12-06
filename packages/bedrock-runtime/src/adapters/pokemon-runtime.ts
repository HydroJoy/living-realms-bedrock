import {
  EntityComponentTypes,
  ItemStack,
  Player,
  system,
  world,
  type EntityInventoryComponent,
  type EntityTameableComponent
} from "@minecraft/server";
import { ActionFormData, FormCancelationReason } from "@minecraft/server-ui";
import {
  MOVES,
  PokemonBattleEngine,
  PartyStore,
  SPECIES_BY_ID,
  createPokemonInstance,
  rollCatch,
  type BattleAction,
  type PokemonInstance
} from "@living-realms/core";

const STARTER_IDS = ["bulbasaur", "charmander", "squirtle", "pikachu", "eevee"] as const;
const STARTER_FLAG_PREFIX = "lr:starter_chosen:";
const COMPANION_TAG_PREFIX = "lr_owner:";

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

function getContainer(player: Player) {
  const inv = player.getComponent(EntityComponentTypes.Inventory) as
    | EntityInventoryComponent
    | undefined;
  return inv?.container;
}

function giveItem(player: Player, typeId: string, amount: number): void {
  const container = getContainer(player);
  if (!container) {
    return;
  }
  const stack = new ItemStack(typeId, amount);
  container.addItem(stack);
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

function getOrCreateWildMon(entityId: string, speciesId: string): PokemonInstance {
  return ensureAtLeastOneDamagingMove(
    createPokemonInstance(speciesId, 5, { uid: `wild_${entityId}`, shiny: false })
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
}): void {
  const { partyStore, battleEngine } = deps;
  const activeUiPlayers = new Set<string>();
  const wildCache = new Map<string, PokemonInstance>();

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
      giveItem(player, "livingrealms:poke_ball", 5);
      giveItem(player, "livingrealms:party_roster", 1);
      giveItem(player, "livingrealms:coop_guidebook", 1);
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

      const res = await form.show(player);
      if (res.canceled || res.selection === undefined) {
        return;
      }
      if (res.selection === party.length) {
        const count = recallPlayerCompanions(player);
        player.sendMessage(count > 0 ? "Recalled your companion." : "No companion currently active.");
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
    if (activeUiPlayers.has(player.id)) {
      return;
    }
    activeUiPlayers.add(player.id);
    try {
      player.addEffect("resistance", 1200, { amplifier: 255, showParticles: false });

      while (true) {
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
        form.button("Throw Poke Ball");
        form.button("Heal (+20 HP)");
        form.button("Run");

        const res = await form.show(player);
        if (res.canceled) {
          if (res.cancelationReason === FormCancelationReason.UserClosed || res.cancelationReason === FormCancelationReason.UserBusy) {
            await new Promise<void>((resolve) => system.runTimeout(resolve, 5));
            continue;
          }
          battleEngine.executeTurn(player.id, { type: "flee" });
          break;
        }
        const idx = res.selection ?? 0;
        const moveCount = session.playerMon.moves.length;
        let action: BattleAction;
        if (idx < moveCount) {
          action = { type: "move", moveIndex: idx };
        } else if (idx === moveCount) {
          if (!consumeOneItem(player, "livingrealms:poke_ball")) {
            player.sendMessage("You have no Poke Balls in your inventory.");
            continue;
          }
          action = { type: "catch", ballMultiplier: 1.0, ballId: "livingrealms:poke_ball" };
        } else if (idx === moveCount + 1) {
          action = { type: "heal", amount: 20 };
        } else {
          action = { type: "flee" };
        }

        const result = battleEngine.executeTurn(player.id, action);
        if (result.session.status !== "active") {
          // Persist party HP/XP/level changes
          const party = partyStore.getParty(player.id);
          const pIdx = party.findIndex((m) => m.uid === result.session.playerMon.uid);
          if (pIdx >= 0) {
            party[pIdx] = result.session.playerMon;
            partyStore.setParty(player.id, party);
          }

          if (result.session.status === "caught") {
            const added = partyStore.addCaught(player.id, result.session.wildMon);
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
          battleEngine.endBattle(player.id);
          break;
        }
      }
    } finally {
      try {
        player.removeEffect("resistance");
      } catch {
        // ignore if player left
      }
      battleEngine.endBattle(player.id);
      activeUiPlayers.delete(player.id);
    }
  }

  // If singleplayer host already spawned before worldLoad fired, still offer Starter Picker
  system.runTimeout(() => {
    for (const player of world.getAllPlayers()) {
      if (
        !world.getDynamicProperty(`${STARTER_FLAG_PREFIX}${player.id}`) &&
        partyStore.getParty(player.id).length === 0
      ) {
        void openStarterPicker(player);
      }
    }
  }, 20);

  world.afterEvents.playerSpawn.subscribe((ev) => {
    if (!ev.initialSpawn) {
      return;
    }
    const player = ev.player;
    if (!world.getDynamicProperty(`${STARTER_FLAG_PREFIX}${player.id}`) && partyStore.getParty(player.id).length === 0) {
      system.runTimeout(() => {
        void openStarterPicker(player);
      }, 20);
    }
  });

  world.afterEvents.itemUse.subscribe((ev) => {
    if (ev.itemStack.typeId === "livingrealms:party_roster") {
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
      const wildMon = wildCache.get(target.id) ?? getOrCreateWildMon(target.id, speciesId);
      wildCache.set(target.id, wildMon);
      battleEngine.startWildBattle(player.id, target.id, lead, wildMon);
      void runBattleUiLoop(player, target.id);
    });
  });

  world.afterEvents.projectileHitEntity.subscribe((ev) => {
    if (ev.projectile.typeId !== "livingrealms:poke_ball_projectile") {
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
    const wildMon = wildCache.get(hit.id) ?? getOrCreateWildMon(hit.id, speciesId);
    const species = SPECIES_BY_ID[speciesId];
    const roll = rollCatch(wildMon, species.catchRate, 1.0);
    if (roll.caught) {
      const added = partyStore.addCaught(source.id, wildMon);
      try {
        source.playSound(`livingrealms.cry.${speciesId}`);
      } catch {
        // ignore
      }
      source.sendMessage(
        `Caught ${species.name}! Added to ${added.destination === "party" ? "party" : `PC Box ${(added.boxIndex ?? 0) + 1}`}.`
      );
      wildCache.delete(hit.id);
      hit.remove();
    } else {
      source.sendMessage(`${species.name} broke free after ${roll.shakes} shakes!`);
      const party = partyStore.getParty(source.id);
      const lead = party.find((m) => m.hp > 0);
      if (lead && !battleEngine.getActiveBattle(source.id)) {
        battleEngine.startWildBattle(source.id, hit.id, lead, wildMon);
        void runBattleUiLoop(source, hit.id);
      }
    }
  });
}

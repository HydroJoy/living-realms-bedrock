import {
  EntityComponentTypes,
  ItemStack,
  Player,
  system,
  world,
  type EntityInventoryComponent
} from "@minecraft/server";
import { ActionFormData, FormCancelationReason } from "@minecraft/server-ui";
import {
  MOVES,
  PartyStore,
  SPECIES_BY_ID,
  VillagerService,
  createPokemonInstance,
  evolvePokemon,
  type PokemonInstance
} from "@living-realms/core";
import {
  TrainerBattleEngine,
  TrainerProgressService,
  type GymLeaderDef,
  type TrainerBattleAction,
  type TrainerDef,
  type TrainerTurnResult
} from "../../../core/src/pokemon/trainer-battle-engine.js";
import trainersConfig from "../../../../config/trainers.json" with { type: "json" };
import { detectBiomeId } from "./biome-detect.js";

const EGG_UID_PROP = "lr_mystery_egg_uid";
const EGG_DATA_PREFIX = "lr:egg:";
const MAX_BUSY_RETRIES = 10;

function isPlayerAlive(player: Player): boolean {
  if (!player.isValid) {
    return false;
  }
  try {
    const hp = player.getComponent(EntityComponentTypes.Health) as
      | { currentValue?: number }
      | undefined;
    return hp ? (hp.currentValue ?? 0) > 0 : true;
  } catch {
    return false;
  }
}

function isNightTime(): boolean {
  try {
    const tod = world.getTimeOfDay();
    return tod >= 13000 && tod <= 23000;
  } catch {
    return false;
  }
}

function formatSpeciesName(speciesId: string): string {
  return SPECIES_BY_ID[speciesId]?.name ?? speciesId;
}

function safePlaySound(player: Player, soundId: string): void {
  try {
    player.playSound(soundId);
  } catch {
    // ignore missing sound playback on headless contexts
  }
}

function giveItemSafe(player: Player, stack: ItemStack): void {
  const inv = player.getComponent(EntityComponentTypes.Inventory) as
    | EntityInventoryComponent
    | undefined;
  const container = inv?.container;
  if (!container) {
    return;
  }
  const remainder = container.addItem(stack);
  if (remainder) {
    try {
      player.dimension.spawnItem(remainder, player.location);
    } catch {
      // ignore spawn failure in unloaded chunks
    }
  }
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

function formatCooldown(remainingMs: number): string {
  const totalSecs = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function resolveTrainerDef(
  typeId: string,
  variantValue: number
):
  | { role: "trainer"; def: TrainerDef }
  | { role: "gym_leader"; def: GymLeaderDef }
  | undefined {
  const clampedVariant = Math.max(0, Math.min(7, Math.floor(variantValue)));
  if (typeId === "livingrealms:npc_trainer") {
    const list = trainersConfig.trainers as TrainerDef[];
    const def = list.find((t) => t.variant === clampedVariant) ?? list[0];
    return def ? { role: "trainer", def } : undefined;
  }
  if (typeId === "livingrealms:npc_gym_leader") {
    const list = trainersConfig.gymLeaders as GymLeaderDef[];
    const def = list.find((g) => g.variant === clampedVariant) ?? list[0];
    return def ? { role: "gym_leader", def } : undefined;
  }
  return undefined;
}

export function registerTrainerRuntime(deps: {
  partyStore: PartyStore;
  trainerBattleEngine: TrainerBattleEngine;
  trainerProgressService: TrainerProgressService;
  villagerService?: VillagerService;
}): void {
  const { partyStore, trainerBattleEngine, trainerProgressService, villagerService } = deps;
  const activeUiPlayers = new Set<string>();

  function syncBattlePartyToStore(playerId: string, battleParty: PokemonInstance[]): void {
    const stored = partyStore.getParty(playerId);
    if (stored.length === 0) {
      return;
    }
    const byUid = new Map(battleParty.map((m) => [m.uid, m]));
    const updated = stored.map((m) => byUid.get(m.uid) ?? m);
    partyStore.setParty(playerId, updated);
  }

  async function showEvolvePrompt(
    player: Player,
    mon: PokemonInstance,
    targetSpeciesId: string,
    battleParty: PokemonInstance[],
    monIndex: number
  ): Promise<void> {
    if (!isPlayerAlive(player)) {
      return;
    }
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
      battleParty[monIndex] = evolved;
      syncBattlePartyToStore(player.id, battleParty);
      safePlaySound(player, `livingrealms.cry.${evolved.speciesId}`);
      player.sendMessage(`Congratulations! Your ${oldName} evolved into ${newName}!`);
    }
  }

  async function showBadgeCase(player: Player): Promise<void> {
    const earned = new Set(trainerProgressService.getBadges(player.id));
    const leaders = trainersConfig.gymLeaders as GymLeaderDef[];
    const lines = leaders.map((leader) => {
      const status = earned.has(leader.badgeId) ? "[EARNED]" : "[Locked]";
      return `${status} ${leader.badgeName} - ${leader.displayName} (${leader.specialty})`;
    });
    const form = new ActionFormData()
      .title(`Gym Badges (${earned.size}/${leaders.length})`)
      .body(lines.join("\n"))
      .button("Close");
    await form.show(player);
  }

  function awardVictoryRewards(
    player: Player,
    role: "trainer" | "gym_leader",
    def: TrainerDef | GymLeaderDef
  ): void {
    const rewards = trainerProgressService.rollTrainerRewards(def);
    if (rewards.emeralds > 0) {
      giveItemSafe(player, new ItemStack("minecraft:emerald", rewards.emeralds));
    }

    const rewardSummary: string[] = [];
    if (rewards.emeralds > 0) {
      rewardSummary.push(`${rewards.emeralds}x Emerald`);
    }

    for (const item of rewards.items) {
      if (item.itemId === "livingrealms:mystery_egg" && villagerService) {
        const biomeId = detectBiomeId(player) ?? "default";
        const egg = villagerService.rollMysteryEgg(biomeId);
        const eggStack = new ItemStack("livingrealms:mystery_egg", 1);
        eggStack.setDynamicProperty(EGG_UID_PROP, egg.eggUid);
        eggStack.setLore([
          "Mystery Pokemon Egg",
          `Steps: 0/${egg.requiredSteps}`,
          "Species: Unknown until hatched"
        ]);
        world.setDynamicProperty(`${EGG_DATA_PREFIX}${egg.eggUid}`, JSON.stringify(egg));
        giveItemSafe(player, eggStack);
        rewardSummary.push("1x Mystery Egg");
      } else {
        giveItemSafe(player, new ItemStack(item.itemId, item.count));
        rewardSummary.push(`${item.count}x ${item.itemId.replace("livingrealms:", "")}`);
      }
    }

    let badgeNotice = "";
    if (role === "gym_leader") {
      const leaderDef = def as GymLeaderDef;
      const newlyAwarded = trainerProgressService.awardBadge(player.id, leaderDef.badgeId);
      badgeNotice = newlyAwarded
        ? ` Earned the ${leaderDef.badgeName}!`
        : ` (${leaderDef.badgeName} already earned)`;
    }

    safePlaySound(player, "random.levelup");
    player.sendMessage(`${def.displayName}: "${def.defeatLine}"`);
    player.sendMessage(
      `Victory! Rewards: ${rewardSummary.length > 0 ? rewardSummary.join(", ") : "None"}.${badgeNotice}`
    );
  }

  async function runTrainerBattleUiLoop(
    player: Player,
    role: "trainer" | "gym_leader",
    def: TrainerDef | GymLeaderDef
  ): Promise<void> {
    const trainerKey = `${role}:${def.id}`;
    let busyRetries = 0;

    try {
      player.addEffect("resistance", 1200, { amplifier: 255, showParticles: false });

      while (true) {
        if (!isPlayerAlive(player)) {
          trainerBattleEngine.endBattle(player.id);
          break;
        }
        const session = trainerBattleEngine.getActiveBattle(player.id);
        if (!session) {
          break;
        }

        player.addEffect("resistance", 1200, { amplifier: 255, showParticles: false });

        if (session.status === "awaiting_switch") {
          const healthyIndices: number[] = [];
          for (let i = 0; i < session.playerParty.length; i++) {
            if (session.playerParty[i]!.hp > 0) {
              healthyIndices.push(i);
            }
          }
          if (healthyIndices.length === 0) {
            trainerBattleEngine.executeTurn(player.id, { type: "flee" });
            break;
          }

          const switchForm = new ActionFormData()
            .title("Choose Next Pokemon")
            .body(`${formatSpeciesName(session.playerParty[session.playerActiveIndex]!.speciesId)} fainted! Select your next Pokemon:`);
          for (const idx of healthyIndices) {
            const mon = session.playerParty[idx]!;
            switchForm.button(`${formatSpeciesName(mon.speciesId)} Lv.${mon.level} HP ${mon.hp}/${mon.maxHp}`);
          }

          const swRes = await switchForm.show(player);
          if (swRes.canceled) {
            if (swRes.cancelationReason === FormCancelationReason.UserBusy) {
              busyRetries += 1;
              if (busyRetries > MAX_BUSY_RETRIES) {
                trainerBattleEngine.executeTurn(player.id, { type: "flee" });
                break;
              }
              await new Promise<void>((resolve) => system.runTimeout(resolve, 10));
              continue;
            }
            trainerBattleEngine.executeTurn(player.id, { type: "flee" });
            player.sendMessage("Forfeited the trainer battle.");
            break;
          }

          busyRetries = 0;
          const chosenPartyIdx = healthyIndices[swRes.selection ?? 0];
          if (chosenPartyIdx === undefined) {
            continue;
          }
          const swResult = trainerBattleEngine.switchFaintedMon(player.id, chosenPartyIdx);
          syncBattlePartyToStore(player.id, swResult.session.playerParty);
          continue;
        }

        const activePlayerMon = session.playerParty[session.playerActiveIndex]!;
        const activeTrainerMon = session.trainerParty[session.trainerActiveIndex]!;
        const trainerAlive = session.trainerParty.filter((m) => m.hp > 0).length;
        const pName = formatSpeciesName(activePlayerMon.speciesId);
        const tName = formatSpeciesName(activeTrainerMon.speciesId);
        const pStatus = activePlayerMon.status ? ` [${activePlayerMon.status.toUpperCase()}]` : "";
        const tStatus = activeTrainerMon.status ? ` [${activeTrainerMon.status.toUpperCase()}]` : "";
        const recentLog = session.log.slice(-4).join("\n");

        const body = [
          `Your ${pName} Lv.${activePlayerMon.level} | HP ${activePlayerMon.hp}/${activePlayerMon.maxHp}${pStatus}`,
          `${def.displayName}'s ${tName} Lv.${activeTrainerMon.level} | HP ${activeTrainerMon.hp}/${activeTrainerMon.maxHp}${tStatus}`,
          `Opponent Team Remaining: ${trainerAlive}/${session.trainerParty.length}`,
          recentLog ? `\n${recentLog}` : ""
        ].join("\n");

        const form = new ActionFormData()
          .title(`${def.displayName} - Turn ${session.turn}`)
          .body(body);
        for (const m of activePlayerMon.moves) {
          const moveDef = MOVES[m.moveId];
          form.button(`${moveDef?.name ?? m.moveId} (${m.pp}/${m.maxPp})`);
        }
        form.button("Switch Pokemon");
        form.button("Heal (+20 HP)");
        form.button("Forfeit");

        const res = await form.show(player);
        if (res.canceled) {
          if (res.cancelationReason === FormCancelationReason.UserBusy) {
            busyRetries += 1;
            if (busyRetries > MAX_BUSY_RETRIES) {
              trainerBattleEngine.executeTurn(player.id, { type: "flee" });
              break;
            }
            await new Promise<void>((resolve) => system.runTimeout(resolve, 10));
            continue;
          }
          trainerBattleEngine.executeTurn(player.id, { type: "flee" });
          player.sendMessage("Forfeited the trainer battle.");
          break;
        }

        busyRetries = 0;
        const sel = res.selection ?? 0;
        const moveCount = activePlayerMon.moves.length;
        let action: TrainerBattleAction;

        if (sel < moveCount) {
          const slot = activePlayerMon.moves[sel];
          if (!slot || slot.pp <= 0) {
            player.sendMessage("That move has no PP remaining!");
            continue;
          }
          action = { type: "move", moveIndex: sel };
        } else if (sel === moveCount) {
          const switchIndices: number[] = [];
          for (let i = 0; i < session.playerParty.length; i++) {
            if (i !== session.playerActiveIndex && session.playerParty[i]!.hp > 0) {
              switchIndices.push(i);
            }
          }
          if (switchIndices.length === 0) {
            player.sendMessage("No other healthy Pokemon in your party.");
            continue;
          }
          const swForm = new ActionFormData()
            .title("Switch Pokemon")
            .body("Choose a party Pokemon to send out:");
          for (const idx of switchIndices) {
            const mon = session.playerParty[idx]!;
            swForm.button(`${formatSpeciesName(mon.speciesId)} Lv.${mon.level} HP ${mon.hp}/${mon.maxHp}`);
          }
          swForm.button("Cancel");
          const swRes = await swForm.show(player);
          if (
            swRes.canceled ||
            swRes.selection === undefined ||
            swRes.selection >= switchIndices.length
          ) {
            continue;
          }
          action = { type: "switch", partyIndex: switchIndices[swRes.selection]! };
        } else if (sel === moveCount + 1) {
          action = { type: "heal", amount: 20 };
        } else {
          action = { type: "flee" };
        }

        const result: TrainerTurnResult = trainerBattleEngine.executeTurn(
          player.id,
          action,
          undefined,
          { isNight: isNightTime() }
        );
        syncBattlePartyToStore(player.id, result.session.playerParty);

        if (result.evolutionReadyTarget) {
          const idx = result.session.playerActiveIndex;
          const evolvedCandidate = result.session.playerParty[idx];
          if (evolvedCandidate && evolvedCandidate.hp > 0) {
            await showEvolvePrompt(
              player,
              evolvedCandidate,
              result.evolutionReadyTarget,
              result.session.playerParty,
              idx
            );
          }
        }

        if (result.session.status === "player_won") {
          trainerProgressService.recordChallengeDefeat(player.id, trainerKey, Date.now());
          awardVictoryRewards(player, role, def);
          break;
        }
        if (
          result.session.status === "player_lost" ||
          result.session.status === "player_fled"
        ) {
          player.sendMessage(result.logs.slice(-2).join(" | "));
          break;
        }
      }
    } finally {
      try {
        player.removeEffect("resistance");
      } catch {
        // ignore if player disconnected
      }
      trainerBattleEngine.endBattle(player.id);
    }
  }

  async function openTrainerDialog(
    player: Player,
    trainerEntityId: string,
    role: "trainer" | "gym_leader",
    def: TrainerDef | GymLeaderDef
  ): Promise<void> {
    if (!isPlayerAlive(player) || activeUiPlayers.has(player.id)) {
      return;
    }
    activeUiPlayers.add(player.id);
    try {
      const levels = def.party.map((p) => p.level);
      const minLvl = Math.min(...levels);
      const maxLvl = Math.max(...levels);
      const trainerKey = `${role}:${def.id}`;
      const cooldownMs = Math.max(1, def.cooldownMinutes) * 60_000;
      const nowMs = Date.now();
      const remainingMs = trainerProgressService.getRemainingCooldownMs(
        player.id,
        trainerKey,
        nowMs,
        cooldownMs
      );

      const lines = [
        `${def.title} | Specialty: ${def.specialty}`,
        `Team: ${def.party.length} Pokemon (Lv. ${minLvl}-${maxLvl})`,
        `"${def.introLine}"`
      ];
      if (role === "gym_leader") {
        const leaderDef = def as GymLeaderDef;
        const hasBadge = trainerProgressService.hasBadge(player.id, leaderDef.badgeId);
        lines.push(`Badge: ${leaderDef.badgeName} (${hasBadge ? "Earned" : "Not Earned"})`);
      }
      if (remainingMs > 0) {
        lines.push(`Rematch cooldown: ${formatCooldown(remainingMs)} remaining.`);
      }

      const title =
        role === "gym_leader"
          ? `${def.title}: ${def.displayName}`
          : `${def.title} ${def.displayName}`;
      const form = new ActionFormData()
        .title(title)
        .body(lines.join("\n"))
        .button(role === "gym_leader" ? "Challenge Gym Leader" : "Challenge Trainer")
        .button("View Badges")
        .button("Leave");

      const res = await form.show(player);
      if (res.canceled || res.selection === undefined || res.selection === 2) {
        return;
      }
      if (res.selection === 1) {
        await showBadgeCase(player);
        return;
      }

      if (!isPlayerAlive(player)) {
        return;
      }
      const latestRem = trainerProgressService.getRemainingCooldownMs(
        player.id,
        trainerKey,
        Date.now(),
        cooldownMs
      );
      if (latestRem > 0) {
        player.sendMessage(
          `${def.displayName} needs time to rest. Try again in ${formatCooldown(latestRem)}.`
        );
        return;
      }
      if (trainerBattleEngine.isTrainerLocked(trainerEntityId)) {
        player.sendMessage(`${def.displayName} is already in battle with another player.`);
        return;
      }
      if (trainerBattleEngine.getActiveBattle(player.id)) {
        player.sendMessage("You are already in an active trainer battle.");
        return;
      }

      const playerParty = partyStore.getParty(player.id);
      if (!playerParty.some((m) => m.hp > 0)) {
        player.sendMessage("You have no healthy Pokemon in your party. Visit Nurse Joy or a Healing Machine!");
        return;
      }

      const trainerParty = def.party.map((spec, idx) =>
        ensureAtLeastOneDamagingMove(
          createPokemonInstance(spec.speciesId, spec.level, {
            uid: `trainer_${trainerEntityId}_${idx}`
          })
        )
      );

      trainerBattleEngine.startTrainerBattle({
        playerId: player.id,
        trainerEntityId,
        trainerDefId: def.id,
        trainerName: def.displayName,
        role,
        badgeId: role === "gym_leader" ? (def as GymLeaderDef).badgeId : undefined,
        badgeName: role === "gym_leader" ? (def as GymLeaderDef).badgeName : undefined,
        playerParty,
        trainerParty
      });

      await runTrainerBattleUiLoop(player, role, def);
    } finally {
      activeUiPlayers.delete(player.id);
    }
  }

  world.beforeEvents.playerInteractWithEntity.subscribe((ev) => {
    const typeId = ev.target.typeId;
    if (
      typeId !== "livingrealms:npc_trainer" &&
      typeId !== "livingrealms:npc_gym_leader"
    ) {
      return;
    }
    ev.cancel = true;
    const player = ev.player;
    const target = ev.target;
    const variantComp = target.getComponent(EntityComponentTypes.Variant) as
      | { value?: number }
      | undefined;
    const variant = variantComp?.value ?? 0;
    const resolved = resolveTrainerDef(typeId, variant);
    if (!resolved) {
      return;
    }
    system.run(() => {
      void openTrainerDialog(player, target.id, resolved.role, resolved.def);
    });
  });

  world.afterEvents.playerLeave.subscribe((ev) => {
    trainerBattleEngine.endBattle(ev.playerId);
    activeUiPlayers.delete(ev.playerId);
  });
}

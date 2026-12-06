import { describe, expect, it } from "vitest";
import {
  formatEvolutionHint,
  formatJadeBlockTooltip,
  formatJadeEntityTooltip,
  humanizeIdentifier,
  SPECIES_BY_ID
} from "../src/index.js";

describe("jade-formatter", () => {
  it("humanizes vanilla and Living Realms identifiers cleanly", () => {
    expect(humanizeIdentifier("minecraft:oak_log")).toEqual({
      displayName: "Oak Log",
      sourcePack: "Minecraft"
    });
    expect(humanizeIdentifier("livingrealms:pc_terminal")).toEqual({
      displayName: "Pc Terminal",
      sourcePack: "Living Realms"
    });
    expect(humanizeIdentifier("livingrealms:mon_pikachu")).toEqual({
      displayName: "Pikachu",
      sourcePack: "Living Realms"
    });
  });

  it("formats wild and companion Pokemon tooltips with types, catch rate, and evolution hint", () => {
    const pikachuHint = formatEvolutionHint(SPECIES_BY_ID.pikachu);
    expect(pikachuHint).toContain("Raichu (Thunder Stone)");

    const wildTip = formatJadeEntityTooltip({
      typeId: "livingrealms:mon_pikachu",
      hp: 35,
      maxHp: 35,
      level: 12,
      isShiny: true,
      isCompanion: false
    });
    expect(wildTip).toContain("Pikachu");
    expect(wildTip).toContain("Lv.12");
    expect(wildTip).toContain("[Shiny]");
    expect(wildTip).toContain("[Wild]");
    expect(wildTip).toContain("Electric");
    expect(wildTip).toContain("HP 35/35");
    expect(wildTip).toContain("Catch 190");
    expect(wildTip).toContain("Evolves: Raichu (Thunder Stone)");
    expect(wildTip).toContain("Living Realms");

    const compTip = formatJadeEntityTooltip({
      typeId: "livingrealms:mon_charizard",
      hp: 78,
      maxHp: 78,
      level: 36,
      isCompanion: true
    });
    expect(compTip).toContain("Fire / Flying");
    expect(compTip).toContain("[Companion]");
  });

  it("formats Nurse Joy, Safari Scout, Living Villager, Trainers, Gym Leaders, and vanilla entities", () => {
    const nurse = formatJadeEntityTooltip({ typeId: "livingrealms:npc_nurse" });
    expect(nurse).toContain("Nurse Joy");
    expect(nurse).toContain("heal party");

    const nurseJoy = formatJadeEntityTooltip({ typeId: "livingrealms:npc_nurse_joy" });
    expect(nurseJoy).toContain("Nurse Joy");
    expect(nurseJoy).toContain("heal party");

    const trainer = formatJadeEntityTooltip({
      typeId: "livingrealms:npc_trainer",
      nameTag: "Youngster Joey",
      trainerTitle: "Youngster",
      trainerSpecialty: "Normal / Flying"
    });
    expect(trainer).toContain("Youngster Joey");
    expect(trainer).toContain("Youngster | Normal / Flying");
    expect(trainer).toContain("Right-click to battle");

    const leader = formatJadeEntityTooltip({
      typeId: "livingrealms:npc_gym_leader",
      nameTag: "Brock",
      trainerTitle: "Pewter Gym Leader",
      trainerSpecialty: "Rock"
    });
    expect(leader).toContain("Brock");
    expect(leader).toContain("Pewter Gym Leader | Rock");
    expect(leader).toContain("Right-click to challenge");

    const scout = formatJadeEntityTooltip({ typeId: "livingrealms:npc_traveler" });
    expect(scout).toContain("Safari Scout");

    const cartographer = formatJadeEntityTooltip({
      typeId: "livingrealms:npc_traveler",
      nameTag: "Arcane Cartographer",
      trainerSpecialty: "Blueprints, Waystones & Chisels"
    });
    expect(cartographer).toContain("Arcane Cartographer");
    expect(cartographer).toContain("Blueprints, Waystones & Chisels");

    const villager = formatJadeEntityTooltip({
      typeId: "livingrealms:npc_villager",
      hp: 20,
      maxHp: 20,
      villagerTier: "Trusted",
      villagerPoints: 55
    });
    expect(villager).toContain("Living Villager");
    expect(villager).toContain("Friendship: Trusted (55 pts)");

    const zombie = formatJadeEntityTooltip({
      typeId: "minecraft:zombie",
      hp: 14.2,
      maxHp: 20
    });
    expect(zombie).toContain("Zombie");
    expect(zombie).toContain("HP 15/20");
    expect(zombie).toContain("Minecraft");
  });

  it("formats crop growth, utility blocks, redstone power, and chunk claims", () => {
    const wheatGrowing = formatJadeBlockTooltip({
      typeId: "minecraft:wheat",
      states: { growth: 4 }
    });
    expect(wheatGrowing).toContain("Wheat");
    expect(wheatGrowing).toContain("Growth: 57%");
    expect(wheatGrowing).toContain("Minecraft");

    const wheatMature = formatJadeBlockTooltip({
      typeId: "minecraft:wheat",
      states: { growth: 7 },
      claimedByTeam: "Homestead"
    });
    expect(wheatMature).toContain("Mature (100%)");
    expect(wheatMature).toContain("Claimed: Homestead");

    const pc = formatJadeBlockTooltip({
      typeId: "livingrealms:pc_terminal",
      claimedByTeam: "Alpha"
    });
    expect(pc).toContain("6x30 Pokemon PC Storage");
    expect(pc).toContain("Claimed: Alpha");
    expect(pc).toContain("Living Realms");

    const dust = formatJadeBlockTooltip({
      typeId: "minecraft:redstone_wire",
      states: { redstone_signal: 11 }
    });
    expect(dust).toContain("Power: 11");

    const beetrootHalf = formatJadeBlockTooltip({
      typeId: "minecraft:beetroot",
      states: { growth: 3 }
    });
    expect(beetrootHalf).toContain("Growth: 43%");

    const beetrootMature = formatJadeBlockTooltip({
      typeId: "minecraft:beetroot",
      states: { growth: 7 }
    });
    expect(beetrootMature).toContain("Mature (100%)");

    const sweetBerryMature = formatJadeBlockTooltip({
      typeId: "minecraft:sweet_berry_bush",
      states: { growth: 3 }
    });
    expect(sweetBerryMature).toContain("Mature (100%)");

    const graveTip = formatJadeBlockTooltip({
      typeId: "livingrealms:gravestone",
      graveOwner: "Steve",
      graveItemCount: 12,
      graveXp: 150,
      claimedByTeam: "Rivals"
    });
    expect(graveTip).toContain("Gravestone");
    expect(graveTip).toContain("Owner: Steve");
    expect(graveTip).toContain("12 stacks | 150 XP");
    expect(graveTip).toContain("Right-click or break to claim");

    const waystoneTip = formatJadeBlockTooltip({
      typeId: "livingrealms:waystone",
      waystoneName: "Sakura Shrine"
    });
    expect(waystoneTip).toContain("Waystone");
    expect(waystoneTip).toContain("Sakura Shrine");
    expect(waystoneTip).toContain("Right-click to fast travel");
  });
});

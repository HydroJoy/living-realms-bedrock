import { describe, expect, it } from "vitest";
import {
  KEPT_ON_DEATH_ITEM_IDS,
  computeMissingKeptItems,
  isKeptOnDeathItem
} from "../src/qol/kept-items.js";

describe("kept-items", () => {
  it("lists party_roster and coop_guidebook as kept-on-death item IDs", () => {
    expect(KEPT_ON_DEATH_ITEM_IDS).toEqual([
      "livingrealms:party_roster",
      "livingrealms:coop_guidebook"
    ]);
    expect(isKeptOnDeathItem("livingrealms:party_roster")).toBe(true);
    expect(isKeptOnDeathItem("livingrealms:coop_guidebook")).toBe(true);
    expect(isKeptOnDeathItem("livingrealms:poke_ball")).toBe(false);
    expect(isKeptOnDeathItem("minecraft:diamond_sword")).toBe(false);
  });

  it("returns empty when starter is unchosen, party is empty, and guidebook is not owned", () => {
    expect(
      computeMissingKeptItems({
        starterChosen: false,
        guidebookOwned: false,
        partyCount: 0,
        inventoryCounts: {}
      })
    ).toEqual([]);
  });

  it("restores only coop_guidebook when guidebookOwned is true before choosing a starter", () => {
    expect(
      computeMissingKeptItems({
        starterChosen: false,
        guidebookOwned: true,
        partyCount: 0,
        inventoryCounts: {}
      })
    ).toEqual(["livingrealms:coop_guidebook"]);
  });

  it("restores both items when starterChosen is true and both are missing", () => {
    expect(
      computeMissingKeptItems({
        starterChosen: true,
        guidebookOwned: false,
        partyCount: 0,
        inventoryCounts: {}
      })
    ).toEqual(["livingrealms:party_roster", "livingrealms:coop_guidebook"]);
  });

  it("restores both items when partyCount > 0 even if starter flag is unset", () => {
    expect(
      computeMissingKeptItems({
        starterChosen: false,
        guidebookOwned: false,
        partyCount: 2,
        inventoryCounts: {}
      })
    ).toEqual(["livingrealms:party_roster", "livingrealms:coop_guidebook"]);
  });

  it("does not duplicate items already present in inventory or offhand", () => {
    expect(
      computeMissingKeptItems({
        starterChosen: true,
        guidebookOwned: true,
        partyCount: 3,
        inventoryCounts: {
          "livingrealms:party_roster": 1,
          "livingrealms:coop_guidebook": 1
        }
      })
    ).toEqual([]);

    expect(
      computeMissingKeptItems({
        starterChosen: true,
        guidebookOwned: true,
        partyCount: 3,
        inventoryCounts: {
          "livingrealms:party_roster": 2,
          "livingrealms:coop_guidebook": 3
        }
      })
    ).toEqual([]);
  });

  it("restores only the missing item when the other is already owned", () => {
    expect(
      computeMissingKeptItems({
        starterChosen: true,
        guidebookOwned: true,
        partyCount: 1,
        inventoryCounts: {
          "livingrealms:party_roster": 1,
          "livingrealms:coop_guidebook": 0
        }
      })
    ).toEqual(["livingrealms:coop_guidebook"]);

    expect(
      computeMissingKeptItems({
        starterChosen: true,
        guidebookOwned: true,
        partyCount: 1,
        inventoryCounts: {
          "livingrealms:coop_guidebook": 1
        }
      })
    ).toEqual(["livingrealms:party_roster"]);
  });
});

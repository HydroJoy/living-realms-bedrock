export const KEPT_ON_DEATH_ITEM_IDS: readonly string[] = [
  "livingrealms:party_roster",
  "livingrealms:coop_guidebook"
];

const KEPT_ON_DEATH_ITEM_SET = new Set<string>(KEPT_ON_DEATH_ITEM_IDS);

export function isKeptOnDeathItem(typeId: string): boolean {
  return KEPT_ON_DEATH_ITEM_SET.has(typeId);
}

export interface MissingKeptItemsInput {
  starterChosen: boolean;
  guidebookOwned: boolean;
  partyCount: number;
  inventoryCounts: Record<string, number>;
}

export function computeMissingKeptItems(opts: MissingKeptItemsInput): string[] {
  const missing: string[] = [];
  const hasRosterOwnership = opts.starterChosen || opts.partyCount > 0;
  const hasGuidebookOwnership = opts.starterChosen || opts.guidebookOwned || opts.partyCount > 0;

  if (hasRosterOwnership && (opts.inventoryCounts["livingrealms:party_roster"] ?? 0) <= 0) {
    missing.push("livingrealms:party_roster");
  }
  if (hasGuidebookOwnership && (opts.inventoryCounts["livingrealms:coop_guidebook"] ?? 0) <= 0) {
    missing.push("livingrealms:coop_guidebook");
  }

  return missing;
}

import type { EventBus, LivingRealmsEventMap } from "../events/event-bus.js";
import type { ChunkedPropertyStore } from "../storage/chunked-property-store.js";
import type { TeamStore } from "./team-store.js";

export interface QuestReward {
  itemId: string;
  count: number;
  displayName?: string;
}

export interface QuestTrigger {
  event: keyof LivingRealmsEventMap;
  match?: Record<string, string | boolean>;
}

export interface QuestDef {
  id: string;
  chapterId: string;
  chapterTitle?: string;
  title: string;
  description: string;
  trigger: QuestTrigger;
  rewards: QuestReward[];
}

export interface QuestProgress {
  questId: string;
  title: string;
  description: string;
  completed: boolean;
  claimed: boolean;
  rewards: QuestReward[];
}

export interface ChapterProgress {
  chapterId: string;
  title: string;
  completedCount: number;
  totalCount: number;
  quests: QuestProgress[];
}

interface QuestCompletionRecord {
  completed: boolean;
  claimedByPlayerIds: string[];
}

interface PersistedQuestState {
  progressByOwner: Record<string, Record<string, QuestCompletionRecord>>;
}

const QUESTS_STORAGE_KEY = "lr:ftb:quests";

function matchesTriggerPayload(
  match: Record<string, string | boolean> | undefined,
  payload: Record<string, unknown>
): boolean {
  if (!match) {
    return true;
  }
  for (const [key, expected] of Object.entries(match)) {
    if (payload[key] !== expected) {
      return false;
    }
  }
  return true;
}

export class QuestEngine {
  private readonly store: ChunkedPropertyStore;
  private readonly teams: TeamStore;
  private readonly defs: QuestDef[];
  private readonly defsById: Map<string, QuestDef>;
  private progressByOwner: Record<string, Record<string, QuestCompletionRecord>>;

  constructor(
    store: ChunkedPropertyStore,
    bus: EventBus,
    teams: TeamStore,
    defs: QuestDef[]
  ) {
    this.store = store;
    this.teams = teams;
    this.defs = defs;
    this.defsById = new Map(defs.map((d) => [d.id, d]));

    const loaded = store.readJson<PersistedQuestState>(QUESTS_STORAGE_KEY);
    this.progressByOwner = loaded?.progressByOwner ? { ...loaded.progressByOwner } : {};

    const distinctEvents = new Set(defs.map((d) => d.trigger.event));
    for (const eventName of distinctEvents) {
      bus.on(eventName, (payload) => {
        this.handleEvent(eventName, payload as unknown as Record<string, unknown>);
      });
    }
  }

  getChapterStatus(playerId: string): ChapterProgress[] {
    const normalizedPlayerId = playerId.trim();
    const ownerKey = this.resolveOwnerKeyForPlayer(normalizedPlayerId);
    const ownerMap = this.progressByOwner[ownerKey] ?? {};

    const chapters = new Map<string, ChapterProgress>();
    for (const def of this.defs) {
      let chapter = chapters.get(def.chapterId);
      if (!chapter) {
        chapter = {
          chapterId: def.chapterId,
          title: def.chapterTitle ?? def.chapterId,
          completedCount: 0,
          totalCount: 0,
          quests: []
        };
        chapters.set(def.chapterId, chapter);
      }

      const record = ownerMap[def.id];
      const completed = record?.completed === true;
      const claimed = record?.claimedByPlayerIds.includes(normalizedPlayerId) === true;

      chapter.totalCount += 1;
      if (completed) {
        chapter.completedCount += 1;
      }
      chapter.quests.push({
        questId: def.id,
        title: def.title,
        description: def.description,
        completed,
        claimed,
        rewards: def.rewards.map((r) => ({ ...r }))
      });
    }

    return [...chapters.values()];
  }

  completeQuestForTeam(teamOrPlayerId: string, questId: string): void {
    const trimmedActor = teamOrPlayerId.trim();
    if (!trimmedActor) {
      throw new Error("teamOrPlayerId must be non-empty");
    }
    if (!this.defsById.has(questId)) {
      throw new Error(`Unknown quest "${questId}"`);
    }

    const ownerKey = this.resolveOwnerKeyForTeamOrPlayer(trimmedActor);
    let ownerMap = this.progressByOwner[ownerKey];
    if (!ownerMap) {
      ownerMap = {};
      this.progressByOwner[ownerKey] = ownerMap;
    }

    const existing = ownerMap[questId];
    if (existing?.completed) {
      return;
    }

    ownerMap[questId] = {
      completed: true,
      claimedByPlayerIds: existing ? [...existing.claimedByPlayerIds] : []
    };
    this.persist();
  }

  claimReward(
    playerId: string,
    questId: string
  ): { ok: boolean; rewards?: QuestReward[]; error?: string } {
    const normalizedPlayerId = playerId.trim();
    if (!normalizedPlayerId) {
      return { ok: false, error: "playerId must be non-empty" };
    }
    const def = this.defsById.get(questId);
    if (!def) {
      return { ok: false, error: `Unknown quest "${questId}"` };
    }

    const ownerKey = this.resolveOwnerKeyForPlayer(normalizedPlayerId);
    const record = this.progressByOwner[ownerKey]?.[questId];
    if (!record || !record.completed) {
      return { ok: false, error: "Quest is not completed yet" };
    }

    if (record.claimedByPlayerIds.includes(normalizedPlayerId)) {
      return { ok: false, error: "Reward already claimed" };
    }

    record.claimedByPlayerIds.push(normalizedPlayerId);
    this.persist();

    return {
      ok: true,
      rewards: def.rewards.map((r) => ({ ...r }))
    };
  }

  private handleEvent(
    eventName: keyof LivingRealmsEventMap,
    payload: Record<string, unknown>
  ): void {
    const rawTeamId = typeof payload.teamId === "string" ? payload.teamId.trim() : "";
    const rawPlayerId = typeof payload.playerId === "string" ? payload.playerId.trim() : "";
    const actor =
      rawTeamId && (this.teams.getTeam(rawTeamId) || !rawPlayerId) ? rawTeamId : rawPlayerId;
    if (!actor) {
      return;
    }

    for (const def of this.defs) {
      if (def.trigger.event !== eventName) {
        continue;
      }
      if (!matchesTriggerPayload(def.trigger.match, payload)) {
        continue;
      }
      this.completeQuestForTeam(actor, def.id);
    }
  }

  private resolveOwnerKeyForPlayer(playerId: string): string {
    const trimmed = playerId.trim();
    const team = this.teams.getPlayerTeam(trimmed);
    return team ? this.syncTeamProgress(team) : `player:${trimmed}`;
  }

  private resolveOwnerKeyForTeamOrPlayer(teamOrPlayerId: string): string {
    const trimmed = teamOrPlayerId.trim();
    const directTeam = this.teams.getTeam(trimmed);
    if (directTeam) {
      return this.syncTeamProgress(directTeam);
    }
    const playerTeam = this.teams.getPlayerTeam(trimmed);
    if (playerTeam) {
      return this.syncTeamProgress(playerTeam);
    }
    return `player:${trimmed}`;
  }

  private syncTeamProgress(team: { id: string; memberIds: string[] }): string {
    const teamKey = `team:${team.id}`;
    let changed = false;

    for (const memberId of team.memberIds) {
      const personalKey = `player:${memberId}`;
      const personalMap = this.progressByOwner[personalKey];
      if (!personalMap) {
        continue;
      }

      let teamMap = this.progressByOwner[teamKey];
      if (!teamMap) {
        teamMap = {};
        this.progressByOwner[teamKey] = teamMap;
      }

      for (const [questId, personalRecord] of Object.entries(personalMap)) {
        const existing = teamMap[questId];
        if (!existing) {
          teamMap[questId] = {
            completed: personalRecord.completed,
            claimedByPlayerIds: [...personalRecord.claimedByPlayerIds]
          };
        } else {
          if (personalRecord.completed && !existing.completed) {
            existing.completed = true;
          }
          for (const claimer of personalRecord.claimedByPlayerIds) {
            if (!existing.claimedByPlayerIds.includes(claimer)) {
              existing.claimedByPlayerIds.push(claimer);
            }
          }
        }
      }

      delete this.progressByOwner[personalKey];
      changed = true;
    }

    if (changed) {
      this.persist();
    }
    return teamKey;
  }

  private persist(): void {
    const payload: PersistedQuestState = { progressByOwner: this.progressByOwner };
    this.store.writeJson(QUESTS_STORAGE_KEY, payload);
  }
}

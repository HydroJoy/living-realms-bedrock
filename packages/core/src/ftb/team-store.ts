import type { ChunkedPropertyStore } from "../storage/chunked-property-store.js";

export interface TeamRecord {
  id: string;
  name: string;
  leaderId: string;
  memberIds: string[];
  invitedIds: string[];
}

interface PersistedTeamState {
  nextSeq: number;
  teams: Record<string, TeamRecord>;
}

const TEAMS_STORAGE_KEY = "lr:ftb:teams";

function cloneTeam(team: TeamRecord): TeamRecord {
  return {
    id: team.id,
    name: team.name,
    leaderId: team.leaderId,
    memberIds: [...team.memberIds],
    invitedIds: [...team.invitedIds]
  };
}

export class TeamStore {
  private readonly store: ChunkedPropertyStore;
  private state: PersistedTeamState;

  constructor(store: ChunkedPropertyStore) {
    this.store = store;
    const loaded = store.readJson<PersistedTeamState>(TEAMS_STORAGE_KEY);
    if (loaded && typeof loaded.nextSeq === "number" && loaded.teams) {
      this.state = {
        nextSeq: loaded.nextSeq,
        teams: { ...loaded.teams }
      };
    } else {
      this.state = { nextSeq: 1, teams: {} };
    }
  }

  createTeam(leaderId: string, name: string): TeamRecord {
    const trimmedLeader = leaderId.trim();
    const trimmedName = name.trim();
    if (!trimmedLeader) {
      throw new Error("leaderId must be non-empty");
    }
    if (!trimmedName) {
      throw new Error("Team name must be non-empty");
    }
    const existing = this.getPlayerTeam(trimmedLeader);
    if (existing) {
      throw new Error(`Player "${trimmedLeader}" already belongs to team "${existing.id}"`);
    }

    const id = `team_${this.state.nextSeq}`;
    this.state.nextSeq += 1;

    const record: TeamRecord = {
      id,
      name: trimmedName,
      leaderId: trimmedLeader,
      memberIds: [trimmedLeader],
      invitedIds: []
    };

    this.state.teams[id] = record;
    this.persist();
    return cloneTeam(record);
  }

  inviteMember(teamId: string, playerId: string): void {
    const team = this.requireTeam(teamId);
    const trimmedPlayer = playerId.trim();
    if (!trimmedPlayer) {
      throw new Error("playerId must be non-empty");
    }
    if (team.memberIds.includes(trimmedPlayer)) {
      return;
    }
    if (!team.invitedIds.includes(trimmedPlayer)) {
      team.invitedIds.push(trimmedPlayer);
      this.persist();
    }
  }

  acceptInvite(teamId: string, playerId: string): void {
    const team = this.requireTeam(teamId);
    const trimmedPlayer = playerId.trim();
    if (!team.invitedIds.includes(trimmedPlayer)) {
      throw new Error(`Player "${trimmedPlayer}" has no pending invite for team "${teamId}"`);
    }

    const currentTeam = this.getPlayerTeam(trimmedPlayer);
    if (currentTeam && currentTeam.id !== teamId) {
      throw new Error(`Player "${trimmedPlayer}" already belongs to team "${currentTeam.id}"`);
    }

    team.invitedIds = team.invitedIds.filter((id) => id !== trimmedPlayer);
    if (!team.memberIds.includes(trimmedPlayer)) {
      team.memberIds.push(trimmedPlayer);
    }
    this.persist();
  }

  addMemberDirect(teamId: string, playerId: string): void {
    const team = this.requireTeam(teamId);
    const trimmedPlayer = playerId.trim();
    if (!trimmedPlayer) {
      throw new Error("playerId must be non-empty");
    }

    const currentTeam = this.getPlayerTeam(trimmedPlayer);
    if (currentTeam && currentTeam.id !== teamId) {
      throw new Error(`Player "${trimmedPlayer}" already belongs to team "${currentTeam.id}"`);
    }

    team.invitedIds = team.invitedIds.filter((id) => id !== trimmedPlayer);
    if (!team.memberIds.includes(trimmedPlayer)) {
      team.memberIds.push(trimmedPlayer);
    }
    this.persist();
  }

  getTeam(teamId: string): TeamRecord | undefined {
    const team = this.state.teams[teamId];
    return team ? cloneTeam(team) : undefined;
  }

  getPlayerTeam(playerId: string): TeamRecord | undefined {
    const trimmedPlayer = playerId.trim();
    if (!trimmedPlayer) {
      return undefined;
    }
    for (const team of Object.values(this.state.teams)) {
      if (team.memberIds.includes(trimmedPlayer)) {
        return cloneTeam(team);
      }
    }
    return undefined;
  }

  private requireTeam(teamId: string): TeamRecord {
    const team = this.state.teams[teamId];
    if (!team) {
      throw new Error(`Unknown team "${teamId}"`);
    }
    return team;
  }

  private persist(): void {
    this.store.writeJson(TEAMS_STORAGE_KEY, this.state);
  }
}

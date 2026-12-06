export interface BallCatchContext {
  targetLevel: number;
  isNightOrUnderground: boolean;
}

export function getBallCatchMultiplier(
  ballId: string,
  ctx: BallCatchContext
): number {
  const cleanId = ballId.trim().toLowerCase();
  switch (cleanId) {
    case "livingrealms:great_ball":
    case "great_ball":
      return 1.5;
    case "livingrealms:ultra_ball":
    case "ultra_ball":
      return 2.0;
    case "livingrealms:nest_ball":
    case "nest_ball": {
      const lvl = Number.isFinite(ctx.targetLevel) ? Math.max(1, ctx.targetLevel) : 1;
      return Math.max(1.0, Math.min(3.5, (41 - lvl) / 10));
    }
    case "livingrealms:dusk_ball":
    case "dusk_ball":
      return ctx.isNightOrUnderground ? 3.0 : 1.0;
    case "livingrealms:poke_ball":
    case "poke_ball":
    default:
      return 1.0;
  }
}

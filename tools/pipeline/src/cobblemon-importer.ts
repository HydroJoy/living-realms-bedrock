import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import JSZip from "jszip";
import { PNG } from "pngjs";

export interface RosterEntry {
  id: string;
  dex: number;
  generation: number;
  biomes?: string[];
  starter?: boolean;
  weight?: number;
}

export interface MoveDef {
  id: string;
  name: string;
  type: string;
  category: "Physical" | "Special" | "Status";
  power: number;
  accuracy: number;
  pp: number;
  priority: number;
  status?: "brn" | "par" | "slp" | "psn" | "frz";
  statusChance?: number;
  statBoosts?: Record<string, number>;
}

export interface SpeciesDef {
  id: string;
  dex: number;
  name: string;
  primaryType: string;
  secondaryType?: string;
  baseStats: {
    hp: number;
    atk: number;
    def: number;
    spa: number;
    spd: number;
    spe: number;
  };
  catchRate: number;
  baseExp: number;
  baseScale: number;
  hitbox: { width: number; height: number };
  spawnLevelMin?: number;
  spawnLevelMax?: number;
  learnset: Array<{ level: number; moveId: string }>;
  evolutions: Array<{
    targetId: string;
    level?: number;
    item?: string;
    friendship?: number;
    timeOfDay?: "day" | "night";
  }>;
}

interface RawShowdownMove {
  name?: string;
  type?: string;
  category?: string;
  basePower?: number;
  accuracy?: number | boolean;
  pp?: number;
  priority?: number;
  status?: string;
  boosts?: Record<string, number>;
  self?: { boosts?: Record<string, number> };
  secondary?: {
    chance?: number;
    status?: string;
    boosts?: Record<string, number>;
    self?: { boosts?: Record<string, number> };
  } | null;
  secondaries?: Array<{
    chance?: number;
    status?: string;
    boosts?: Record<string, number>;
    self?: { boosts?: Record<string, number> };
  }>;
}

interface RawCobblemonSpecies {
  name: string;
  nationalPokedexNumber: number;
  primaryType: string;
  secondaryType?: string;
  baseStats: {
    hp: number;
    attack: number;
    defence: number;
    special_attack: number;
    special_defence: number;
    speed: number;
  };
  catchRate?: number;
  baseExperienceYield?: number;
  baseScale?: number;
  hitbox?: { width?: number; height?: number };
  moves?: string[];
  evolutions?: Array<{
    result?: string;
    variant?: string;
    requiredContext?: string;
    requirements?: Array<{
      variant?: string;
      minLevel?: number;
      amount?: number;
      range?: string;
      itemCondition?: string;
      move?: string;
    }>;
  }>;
}

interface ResolverLayer {
  emissive?: boolean;
  name?: string;
  texture?: string | { frames?: string[] };
}

interface ResolverVariation {
  aspects?: string[];
  model?: string;
  poser?: string;
  texture?: string | { frames?: string[] };
  layers?: ResolverLayer[];
}

interface RawResolver {
  variations?: ResolverVariation[];
}

interface RawPoser {
  animations?: Record<string, string>;
  poses?: Record<
    string,
    {
      poseTypes?: string[];
      isBattle?: boolean;
      animations?: string[];
    }
  >;
}

const VALID_STATUS_SET = new Set(["brn", "par", "slp", "psn", "frz"]);
const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

const TYPE_EGG_COLORS: Record<string, { base: string; overlay: string }> = {
  grass: { base: "#4fa853", overlay: "#2d6e32" },
  fire: { base: "#e36434", overlay: "#f5b841" },
  water: { base: "#4d91e3", overlay: "#9cd3f5" },
  electric: { base: "#f2ca38", overlay: "#d95138" },
  normal: { base: "#b89b72", overlay: "#f2eadb" },
  poison: { base: "#9a4ec7", overlay: "#5b2a7d" },
  bug: { base: "#88a82e", overlay: "#4e6318" },
  flying: { base: "#88a2e8", overlay: "#d8e4ff" },
  fighting: { base: "#b84436", overlay: "#6e2219" },
  ground: { base: "#c9a35b", overlay: "#7a5b2b" },
  rock: { base: "#9e8e66", overlay: "#5c5138" },
  psychic: { base: "#e65c8a", overlay: "#8a2b4d" },
  ghost: { base: "#66528c", overlay: "#362852" },
  ice: { base: "#7ad4e6", overlay: "#d4f6fc" },
  dragon: { base: "#5e48d9", overlay: "#e05c48" },
  dark: { base: "#4c433e", overlay: "#8c4a3e" },
  steel: { base: "#98a4b3", overlay: "#545e6b" },
  fairy: { base: "#eb94c5", overlay: "#fff0f8" }
};

function assertNoEmoji(text: string, context: string): void {
  if (EMOJI_PATTERN.test(text)) {
    throw new Error(`Unicode emoji detected in ${context}; emojis are strictly forbidden.`);
  }
}

function stripHasEntityBlocks(input: string): string {
  const regex = /\b(?:q|query)\.has_entity\s*\?\s*\{/g;
  let out = "";
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    const startIdx = match.index;
    const openBraceIdx = startIdx + match[0].length - 1;
    let depth = 1;
    let i = openBraceIdx + 1;
    let inQuote: "'" | '"' | null = null;

    while (i < input.length && depth > 0) {
      const ch = input[i];
      if (inQuote) {
        if (ch === "\\" && i + 1 < input.length) {
          i += 2;
          continue;
        }
        if (ch === inQuote) {
          inQuote = null;
        }
      } else {
        if (ch === "'" || ch === '"') {
          inQuote = ch;
        } else if (ch === "{") {
          depth++;
        } else if (ch === "}") {
          depth--;
        }
      }
      i++;
    }

    if (depth === 0) {
      while (i < input.length && (input[i] === ";" || input[i] === " " || input[i] === "\t")) {
        i++;
      }
      out += input.slice(cursor, startIdx);
      cursor = i;
      regex.lastIndex = i;
    } else {
      out += input.slice(cursor, openBraceIdx + 1);
      cursor = openBraceIdx + 1;
      regex.lastIndex = cursor;
    }
  }

  out += input.slice(cursor);
  return out;
}

function replaceBalancedCall(input: string, callStartPattern: RegExp, replacement: string): string {
  let out = "";
  let cursor = 0;
  const regex = new RegExp(callStartPattern.source, callStartPattern.flags.includes("g") ? callStartPattern.flags : `${callStartPattern.flags}g`);
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    const startIdx = match.index;
    const openParenIdx = startIdx + match[0].length - 1;
    let depth = 1;
    let i = openParenIdx + 1;
    let inQuote: "'" | '"' | null = null;

    while (i < input.length && depth > 0) {
      const ch = input[i];
      if (inQuote) {
        if (ch === "\\" && i + 1 < input.length) {
          i += 2;
          continue;
        }
        if (ch === inQuote) {
          inQuote = null;
        }
      } else {
        if (ch === "'" || ch === '"') {
          inQuote = ch;
        } else if (ch === "(") {
          depth++;
        } else if (ch === ")") {
          depth--;
        }
      }
      i++;
    }

    if (depth === 0) {
      out += input.slice(cursor, startIdx) + replacement;
      cursor = i;
      regex.lastIndex = i;
    } else {
      out += input.slice(cursor, openParenIdx + 1);
      cursor = openParenIdx + 1;
      regex.lastIndex = cursor;
    }
  }

  out += input.slice(cursor);
  return out;
}

function balanceParentheses(expr: string): string {
  let out = "";
  let depth = 0;
  let inSingleQuote = false;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "'" && expr[i - 1] !== "\\") {
      inSingleQuote = !inSingleQuote;
      out += ch;
      continue;
    }
    if (!inSingleQuote) {
      if (ch === "(") {
        depth += 1;
        out += ch;
        continue;
      }
      if (ch === ")") {
        if (depth === 0) {
          continue;
        }
        depth -= 1;
        out += ch;
        continue;
      }
    }
    out += ch;
  }
  if (depth > 0) {
    out += ")".repeat(depth);
  }
  return out;
}

export function sanitizeCobblemonMolang(expr: string): string {
  let s = expr;

  // Strip Cobblemon q.has_entity ? { ... } side-effect blocks (supporting nested braces)
  s = stripHasEntityBlocks(s);

  // Strip q.sound(...) / query.sound(...) calls
  s = replaceBalancedCall(s, /\b(?:q|query)\.sound\(/g, "__LR_STRIP_SOUND__");
  s = s.replace(/__LR_STRIP_SOUND__\s*;\s*/g, "");
  s = s.replace(/__LR_STRIP_SOUND__/g, "0");

  // Rewrite Cobblemon riding/input calls (e.g. q.r.yaw_change(...), q.riding_yaw_change(...), q.input_up(...)) to 0
  s = replaceBalancedCall(
    s,
    /\b(?:q|query)\.(?:r\.[a-zA-Z0-9_]+|riding_[a-zA-Z0-9_]+|input_[a-zA-Z0-9_]+)\(/g,
    "0"
  );
  // Also rewrite unparenthesized Cobblemon riding/input queries (e.g. q.r.yaw_change) to 0
  s = s.replace(
    /\b(?:q|query)\.(?:r\.[a-zA-Z0-9_]+|riding_[a-zA-Z0-9_]+|input_[a-zA-Z0-9_]+)\b/g,
    "0"
  );

  // Rewrite Cobblemon limb swing queries to Bedrock movement queries
  s = s.replace(/\b(?:q|query)\.limb_swing_amount\b/g, "q.modified_move_speed");
  s = s.replace(/\b(?:q|query)\.limb_swing\b/g, "q.modified_distance_moved");

  // Rewrite any leftover q.has_entity
  s = s.replace(/\b(?:q|query)\.has_entity\b/g, "1");

  // Normalize uppercase Math.<Fn> to Bedrock lowercase math.<fn>
  s = s.replace(/\bMath\.([A-Za-z_][A-Za-z0-9_]*)/g, (_m, fn: string) => `math.${fn.toLowerCase()}`);

  // Replace non-finite JS/Cobblemon artifacts (NaN / Infinity) with 0
  s = s.replace(/\b(?:NaN|Infinity)\b/gi, "0");

  // Fix double-decimal typos (e.g. -0.0.5 -> -0.05)
  s = s.replace(/\b(\d+\.\d+)\.(\d+)\b/g, "$1$2");

  // Strip unary '+' operators unsupported in Bedrock Molang (leading or after operators/delimiters)
  for (let pass = 0; pass < 4; pass++) {
    const next = s
      .replace(/^\s*\+/, "")
      .replace(/([(*\/,?:=+\-]\s*)\+/g, "$1");
    if (next === s) {
      break;
    }
    s = next;
  }

  s = s.replace(/^\s*;\s*/, "").trim();
  if (s === "" || s === ";") {
    return "0";
  }
  return balanceParentheses(s);
}

function normalizeSoundEffectEntry(effectObj: unknown, speciesId: string): unknown {
  if (effectObj === null || typeof effectObj !== "object" || Array.isArray(effectObj)) {
    return effectObj;
  }
  const effRecord = { ...(effectObj as Record<string, unknown>) };
  if (typeof effRecord.effect === "string") {
    if (/^pokemon\.[^.]+\.cry$/i.test(effRecord.effect)) {
      effRecord.effect = "cry";
    } else {
      effRecord.effect = effRecord.effect.replace(`pokemon.${speciesId}.`, "");
    }
  }
  if (typeof effRecord.pre_effect_script === "string") {
    effRecord.pre_effect_script = sanitizeCobblemonMolang(effRecord.pre_effect_script);
  }
  return effRecord;
}

function sanitizeJsonStrings(node: unknown, speciesId: string): unknown {
  if (typeof node === "string") {
    return sanitizeCobblemonMolang(node);
  }
  if (Array.isArray(node)) {
    return node.map((item) => sanitizeJsonStrings(item, speciesId));
  }
  if (node !== null && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === "sound_effects" && v !== null && typeof v === "object" && !Array.isArray(v)) {
        const normalizedEffects: Record<string, unknown> = {};
        for (const [ts, effectVal] of Object.entries(v as Record<string, unknown>)) {
          if (!/^\d+(?:\.\d+)?$/.test(ts)) {
            continue;
          }
          if (Array.isArray(effectVal)) {
            normalizedEffects[ts] = effectVal.map((entry) =>
              normalizeSoundEffectEntry(entry, speciesId)
            );
          } else {
            normalizedEffects[ts] = normalizeSoundEffectEntry(effectVal, speciesId);
          }
        }
        out[k] = normalizedEffects;
      } else {
        out[k] = sanitizeJsonStrings(v, speciesId);
      }
    }
    return out;
  }
  return node;
}

function containsStringValue(node: unknown): boolean {
  if (typeof node === "string") {
    return true;
  }
  if (Array.isArray(node)) {
    return node.some((item) => containsStringValue(item));
  }
  if (node !== null && typeof node === "object") {
    return Object.values(node as Record<string, unknown>).some((v) => containsStringValue(v));
  }
  return false;
}

function fixCatmullromMolangChannels(animJson: {
  format_version?: string;
  animations?: Record<string, unknown>;
}): void {
  const animations = animJson.animations;
  if (!animations || typeof animations !== "object") {
    return;
  }
  for (const anim of Object.values(animations)) {
    if (!anim || typeof anim !== "object") {
      continue;
    }
    const bones = (anim as { bones?: Record<string, Record<string, unknown>> }).bones;
    if (!bones || typeof bones !== "object") {
      continue;
    }
    for (const boneVal of Object.values(bones)) {
      if (!boneVal || typeof boneVal !== "object") {
        continue;
      }
      for (const channel of ["rotation", "position", "scale"]) {
        const kfMap = boneVal[channel];
        if (!kfMap || typeof kfMap !== "object" || Array.isArray(kfMap)) {
          continue;
        }
        const entries = Object.values(kfMap as Record<string, unknown>);
        const hasCatmullrom = entries.some(
          (entry) =>
            entry !== null &&
            typeof entry === "object" &&
            !Array.isArray(entry) &&
            (entry as Record<string, unknown>).lerp_mode === "catmullrom"
        );
        if (!hasCatmullrom) {
          continue;
        }
        // Bedrock requires precomputed cubic (catmullrom) keyframes to hold constant numeric data
        if (containsStringValue(kfMap)) {
          for (const entry of entries) {
            if (
              entry !== null &&
              typeof entry === "object" &&
              !Array.isArray(entry) &&
              (entry as Record<string, unknown>).lerp_mode === "catmullrom"
            ) {
              (entry as Record<string, unknown>).lerp_mode = "linear";
            }
          }
        }
      }
    }
  }
}

function padDex4(dex: number): string {
  return String(dex).padStart(4, "0");
}

function cobblemonRefToJarPath(ref: string): string {
  const clean = ref.startsWith("cobblemon:") ? ref.slice("cobblemon:".length) : ref;
  return `assets/cobblemon/${clean}`;
}

function normalizeStatus(rawStatus: string | undefined): MoveDef["status"] | undefined {
  if (!rawStatus) return undefined;
  const lower = rawStatus.toLowerCase();
  if (lower === "tox") return "psn";
  if (VALID_STATUS_SET.has(lower)) {
    return lower as MoveDef["status"];
  }
  return undefined;
}

function extractShowdownMoves(
  movesMap: Record<string, RawShowdownMove>,
  moveIds: Set<string>
): Record<string, MoveDef> {
  const result: Record<string, MoveDef> = {};
  for (const id of [...moveIds].sort()) {
    const raw = movesMap[id];
    if (!raw) {
      throw new Error(`Move "${id}" referenced by species learnset was not found in showdown data/moves.js`);
    }
    const categoryRaw = raw.category ?? "Physical";
    const category: MoveDef["category"] =
      categoryRaw === "Special" || categoryRaw === "Status" ? categoryRaw : "Physical";

    const accuracy =
      raw.accuracy === true
        ? 100
        : typeof raw.accuracy === "number"
          ? raw.accuracy
          : 100;

    let status = normalizeStatus(raw.status);
    let statusChance: number | undefined = status ? 100 : undefined;

    if (!status && raw.secondary) {
      const secStatus = normalizeStatus(raw.secondary.status);
      if (secStatus) {
        status = secStatus;
        statusChance = raw.secondary.chance ?? 100;
      }
    }

    if (!status && Array.isArray(raw.secondaries)) {
      for (const sec of raw.secondaries) {
        const secStatus = normalizeStatus(sec.status);
        if (secStatus) {
          status = secStatus;
          statusChance = sec.chance ?? 100;
          break;
        }
      }
    }

    let boostSource =
      raw.boosts ?? raw.self?.boosts ?? raw.secondary?.boosts ?? raw.secondary?.self?.boosts;
    if (!boostSource && Array.isArray(raw.secondaries)) {
      for (const sec of raw.secondaries) {
        const cand = sec.boosts ?? sec.self?.boosts;
        if (cand && Object.keys(cand).length > 0) {
          boostSource = cand;
          break;
        }
      }
    }
    let statBoosts: Record<string, number> | undefined;
    if (boostSource && Object.keys(boostSource).length > 0) {
      statBoosts = {};
      for (const [statKey, val] of Object.entries(boostSource)) {
        if (typeof val === "number" && val !== 0) {
          statBoosts[statKey] = val;
        }
      }
      if (Object.keys(statBoosts).length === 0) {
        statBoosts = undefined;
      }
    }

    const def: MoveDef = {
      id,
      name: raw.name ?? id,
      type: raw.type ?? "Normal",
      category,
      power: raw.basePower ?? 0,
      accuracy,
      pp: raw.pp ?? 20,
      priority: raw.priority ?? 0
    };
    if (status) {
      def.status = status;
      def.statusChance = statusChance;
    }
    if (statBoosts) {
      def.statBoosts = statBoosts;
    }
    result[id] = def;
  }
  return result;
}

function capitalizeType(t: string): string {
  if (!t) return "Normal";
  return t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();
}

function extractPoserAnimNames(poser: RawPoser, availableKeys: Set<string>, speciesId: string): {
  groundIdle: string;
  groundWalk: string;
  battleIdle?: string;
  cry?: string;
  faint?: string;
  sleep?: string;
} {
  const hasAnim = (shortName: string): boolean => availableKeys.has(`animation.${speciesId}.${shortName}`);
  const extractBedrockRef = (exprs: string[] | undefined): string | undefined => {
    if (!exprs) return undefined;
    for (const expr of exprs) {
      const m = /q\.bedrock(?:_stateful|_primary)?\(\s*'[^']+'\s*,\s*'([^']+)'/.exec(expr);
      if (m && hasAnim(m[1])) {
        return m[1];
      }
    }
    return undefined;
  };

  const allPoses = Object.values(poser.poses ?? {});
  const standingPose =
    poser.poses?.standing ??
    allPoses.find((p) => !p.isBattle && p.poseTypes?.includes("STAND"));
  const walkingPose =
    poser.poses?.walking ??
    allPoses.find((p) => !p.isBattle && p.poseTypes?.includes("WALK"));
  const battlePose =
    poser.poses?.["battle-standing"] ??
    poser.poses?.battle_standing ??
    allPoses.find((p) => p.isBattle && p.poseTypes?.includes("STAND"));
  const sleepPose =
    poser.poses?.sleep ??
    allPoses.find((p) => p.poseTypes?.includes("SLEEP"));

  const groundIdle =
    extractBedrockRef(standingPose?.animations) ??
    (hasAnim("ground_idle") ? "ground_idle" : [...availableKeys][0]?.replace(`animation.${speciesId}.`, "") ?? "ground_idle");
  const groundWalk =
    extractBedrockRef(walkingPose?.animations) ??
    (hasAnim("ground_walk") ? "ground_walk" : groundIdle);
  const battleIdle =
    extractBedrockRef(battlePose?.animations) ??
    (hasAnim("battle_idle") ? "battle_idle" : undefined);
  const sleep =
    extractBedrockRef(sleepPose?.animations) ??
    (hasAnim("sleep") ? "sleep" : undefined);

  const cryExpr = poser.animations?.cry ? [poser.animations.cry] : undefined;
  const faintExpr = poser.animations?.faint ? [poser.animations.faint] : undefined;
  const cry = extractBedrockRef(cryExpr) ?? (hasAnim("cry") ? "cry" : undefined);
  const faint = extractBedrockRef(faintExpr) ?? (hasAnim("faint") ? "faint" : undefined);

  return { groundIdle, groundWalk, battleIdle, cry, faint, sleep };
}

function extractFallbackAnimNames(availableKeys: Set<string>, speciesId: string): {
  groundIdle: string;
  groundWalk: string;
  battleIdle?: string;
  cry?: string;
  faint?: string;
  sleep?: string;
} {
  const hasAnim = (shortName: string): boolean => availableKeys.has(`animation.${speciesId}.${shortName}`);
  const groundIdle = hasAnim("ground_idle")
    ? "ground_idle"
    : [...availableKeys][0]?.replace(`animation.${speciesId}.`, "") ?? "ground_idle";
  const groundWalk = hasAnim("ground_walk") ? "ground_walk" : groundIdle;
  const battleIdle = hasAnim("battle_idle") ? "battle_idle" : undefined;
  const cry = hasAnim("cry") ? "cry" : undefined;
  const faint = hasAnim("faint") ? "faint" : undefined;
  const sleep = hasAnim("sleep") ? "sleep" : undefined;
  return { groundIdle, groundWalk, battleIdle, cry, faint, sleep };
}

function buildAnimationController(
  speciesId: string,
  animMap: {
    groundIdle: string;
    groundWalk: string;
    battleIdle?: string;
    cry?: string;
    faint?: string;
    sleep?: string;
  }
): Record<string, unknown> {
  const idleTransitions: Array<Record<string, string>> = [
    { walk: sanitizeCobblemonMolang("q.modified_move_speed > 0.05") }
  ];
  if (animMap.faint) {
    idleTransitions.push({ faint: sanitizeCobblemonMolang("!q.is_alive") });
  }
  if (animMap.sleep) {
    idleTransitions.push({ sleep: sanitizeCobblemonMolang("q.is_sleeping") });
  }
  if (animMap.battleIdle) {
    idleTransitions.push({ battle_idle: sanitizeCobblemonMolang("q.is_angry") });
  }

  const walkTransitions: Array<Record<string, string>> = [
    { idle: sanitizeCobblemonMolang("q.modified_move_speed <= 0.05") }
  ];
  if (animMap.faint) {
    walkTransitions.push({ faint: sanitizeCobblemonMolang("!q.is_alive") });
  }

  const states: Record<string, unknown> = {
    idle: {
      animations: [animMap.groundIdle],
      transitions: idleTransitions
    },
    walk: {
      animations: [animMap.groundWalk],
      transitions: walkTransitions
    }
  };

  if (animMap.battleIdle) {
    states.battle_idle = {
      animations: [animMap.battleIdle],
      transitions: [
        { walk: sanitizeCobblemonMolang("q.modified_move_speed > 0.05") },
        { idle: sanitizeCobblemonMolang("!q.is_angry") }
      ]
    };
  }
  if (animMap.sleep) {
    states.sleep = {
      animations: [animMap.sleep],
      transitions: [{ idle: sanitizeCobblemonMolang("!q.is_sleeping") }]
    };
  }
  if (animMap.faint) {
    states.faint = {
      animations: [animMap.faint],
      transitions: [{ idle: sanitizeCobblemonMolang("q.is_alive") }]
    };
  }

  return {
    format_version: "1.10.0",
    animation_controllers: {
      [`controller.animation.livingrealms.${speciesId}`]: {
        initial_state: "idle",
        states
      }
    }
  };
}

function buildBpEntity(entry: RosterEntry, species: SpeciesDef): Record<string, unknown> {
  const identifier = `livingrealms:mon_${entry.id}`;
  return {
    format_version: "1.21.110",
    "minecraft:entity": {
      description: {
        identifier,
        is_spawnable: true,
        is_summonable: true,
        is_experimental: false
      },
      component_groups: {
        "livingrealms:normal_variant": {
          "minecraft:variant": {
            value: 0
          }
        },
        "livingrealms:shiny_variant": {
          "minecraft:variant": {
            value: 1
          }
        },
        "livingrealms:wild": {
          "minecraft:damage_sensor": {
            triggers: [
              {
                on_damage: {
                  filters: {
                    any_of: [
                      { test: "is_family", subject: "other", value: "player" },
                      { test: "has_damage", value: "attack" },
                      { test: "has_damage", value: "projectile" }
                    ]
                  }
                },
                deals_damage: "no"
              }
            ]
          },
          "minecraft:behavior.random_stroll": {
            priority: 6,
            speed_multiplier: 0.8
          },
          "minecraft:behavior.look_at_player": {
            priority: 7,
            look_distance: 8.0
          },
          "minecraft:behavior.random_look_around": {
            priority: 8
          }
        },
        "livingrealms:companion": {
          "minecraft:is_tamed": {},
          "minecraft:tameable": {
            probability: 1.0
          },
          "minecraft:damage_sensor": {
            triggers: [
              {
                on_damage: {
                  filters: {
                    test: "is_family",
                    subject: "other",
                    value: "player"
                  }
                },
                deals_damage: "no"
              }
            ]
          },
          "minecraft:behavior.follow_owner": {
            priority: 4,
            speed_multiplier: 1.15,
            start_distance: 6,
            stop_distance: 2.5
          },
          "minecraft:behavior.look_at_player": {
            priority: 7,
            look_distance: 8.0
          }
        }
      },
      components: {
        "minecraft:type_family": {
          family: ["livingrealms_mon", "pokemon", "mob"]
        },
        "minecraft:collision_box": {
          width: species.hitbox.width,
          height: species.hitbox.height
        },
        "minecraft:scale": {
          value: species.baseScale
        },
        "minecraft:health": {
          value: species.baseStats.hp,
          max: species.baseStats.hp
        },
        "minecraft:movement": {
          value: 0.25
        },
        "minecraft:breathable": {
          total_supply: 15,
          suffocate_time: 0,
          breathes_air: true,
          breathes_water: true
        },
        "minecraft:navigation.walk": {
          can_path_over_water: true,
          avoid_damage_blocks: true
        },
        "minecraft:movement.basic": {},
        "minecraft:jump.static": {},
        "minecraft:can_climb": {},
        "minecraft:physics": {},
        "minecraft:pushable": {
          is_pushable: true,
          is_pushable_by_piston: true
        },
        "minecraft:nameable": {
          allow_name_tag_renaming: false,
          always_show: false
        },
        "minecraft:behavior.float": {
          priority: 0
        },
        "minecraft:variant": {
          value: 0
        }
      },
      events: {
        "minecraft:entity_spawned": {
          sequence: [
            {
              add: {
                component_groups: ["livingrealms:wild"]
              }
            },
            {
              randomize: [
                {
                  weight: 4095,
                  add: {
                    component_groups: ["livingrealms:normal_variant"]
                  }
                },
                {
                  weight: 1,
                  add: {
                    component_groups: ["livingrealms:shiny_variant"]
                  }
                }
              ]
            }
          ]
        },
        "livingrealms:make_shiny": {
          remove: {
            component_groups: ["livingrealms:normal_variant"]
          },
          add: {
            component_groups: ["livingrealms:shiny_variant"]
          }
        },
        "livingrealms:become_companion": {
          remove: {
            component_groups: ["livingrealms:wild"]
          },
          add: {
            component_groups: ["livingrealms:companion"]
          }
        },
        "livingrealms:become_wild": {
          remove: {
            component_groups: ["livingrealms:companion"]
          },
          add: {
            component_groups: ["livingrealms:wild"]
          }
        }
      }
    }
  };
}

interface SpawnProfile {
  biomes: string[];
  weight: number;
  spawnPosition: "surface" | "underwater" | "underground";
  spawnLevelMin: number;
  spawnLevelMax: number;
}

const COBBLEMON_BIOME_TAG_MAP: Record<string, string[]> = {
  is_forest: ["forest", "livingrealms:autumn_maple_grove", "livingrealms:sakura_blossom_meadow"],
  is_floral: ["forest", "livingrealms:autumn_maple_grove", "livingrealms:sakura_blossom_meadow"],
  is_temperate: ["forest", "plains"],
  is_magical: ["forest", "livingrealms:autumn_maple_grove", "livingrealms:sakura_blossom_meadow"],
  is_jungle: ["jungle"],
  is_lush: ["jungle"],
  is_plains: ["plains", "livingrealms:lavender_highlands", "livingrealms:sakura_blossom_meadow"],
  is_grassland: ["plains", "livingrealms:lavender_highlands", "livingrealms:sakura_blossom_meadow"],
  is_savanna: ["savanna"],
  is_desert: ["desert", "livingrealms:sunstone_canyon"],
  is_arid: ["desert", "livingrealms:sunstone_canyon"],
  is_badlands: ["mesa", "livingrealms:sunstone_canyon"],
  is_swamp: ["swamp", "livingrealms:cypress_bayou"],
  is_taiga: ["taiga", "livingrealms:frostpine_taiga"],
  is_snowy: ["cold", "livingrealms:frostpine_taiga"],
  is_snowy_forest: ["cold", "livingrealms:frostpine_taiga"],
  is_freezing: ["cold", "livingrealms:frostpine_taiga"],
  is_glacial: ["cold", "livingrealms:frostpine_taiga"],
  is_mountain: ["mountains", "livingrealms:lavender_highlands"],
  is_highlands: ["mountains", "livingrealms:lavender_highlands"],
  is_peak: ["mountains"],
  is_hills: ["hills", "livingrealms:lavender_highlands"],
  is_coast: ["beach"],
  is_beach: ["beach"],
  is_tropical_island: ["beach"],
  is_freshwater: ["river"],
  is_river: ["river"],
  is_ocean: ["ocean"],
  is_deep_ocean: ["ocean"],
  is_warm_ocean: ["ocean"],
  is_lukewarm_ocean: ["ocean"],
  is_frozen_ocean: ["frozen_ocean"],
  is_mushroom: ["mushroom_island"],
  is_spooky: ["swamp", "monster", "livingrealms:cypress_bayou"],
  is_nether: ["nether"],
  is_nether_wastes: ["nether"],
  is_crimson: ["nether"],
  is_warped: ["nether"],
  is_basalt: ["nether"],
  is_soul_sand: ["nether"],
  is_end: ["the_end"],
  is_overworld: ["plains", "forest"],
  is_sky: ["plains", "forest"]
};

const BUCKET_WEIGHT_MAP: Record<string, number> = {
  common: 10,
  uncommon: 5,
  rare: 2,
  "ultra-rare": 1
};

function defaultBiomesForType(primaryType: string): string[] {
  switch (primaryType.toLowerCase()) {
    case "water":
      return ["river", "ocean"];
    case "fire":
      return ["savanna", "hills"];
    case "grass":
    case "bug":
      return ["forest", "plains"];
    case "ice":
      return ["cold", "taiga"];
    case "rock":
    case "ground":
    case "steel":
      return ["mountains", "hills"];
    case "ghost":
    case "dark":
      return ["swamp", "monster"];
    default:
      return ["plains", "forest"];
  }
}

interface RawCobblemonSpawnPool {
  enabled?: boolean;
  spawns?: Array<{
    type?: string;
    bucket?: string;
    pokemon?: string;
    weight?: number;
    level?: string;
    presets?: string[];
    spawnablePositionType?: string;
    condition?: {
      biomes?: string[];
      maxSkyLight?: number;
      isPokeSnack?: boolean;
    };
  }>;
}

function clampInt(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(n)));
}

async function extractSpawnProfile(
  jarZip: JSZip,
  spawnPoolPaths: string[],
  speciesId: string,
  primaryType: string
): Promise<SpawnProfile> {
  const mappedBiomes = new Set<string>();
  const positions: Array<"surface" | "underwater" | "underground"> = [];
  let maxBucketWeight = 0;
  let minLvl = Number.POSITIVE_INFINITY;
  let maxLvl = 0;

  for (const poolPath of spawnPoolPaths) {
    const file = jarZip.file(poolPath);
    if (!file) continue;
    let pool: RawCobblemonSpawnPool;
    try {
      pool = JSON.parse(await file.async("string")) as RawCobblemonSpawnPool;
    } catch {
      continue;
    }
    if (pool.enabled === false) continue;
    for (const sp of pool.spawns ?? []) {
      if (sp.type !== "pokemon" || sp.bucket === "boss") continue;
      const monName = (sp.pokemon ?? "").trim().toLowerCase().split(/\s+/)[0];
      if (monName && monName !== speciesId) continue;

      const bWeight = BUCKET_WEIGHT_MAP[sp.bucket ?? ""] ?? 4;
      if (bWeight > maxBucketWeight) maxBucketWeight = bWeight;

      for (const rawBiome of sp.condition?.biomes ?? []) {
        const stripped = rawBiome.replace(/^#/, "");
        const colonIdx = stripped.indexOf(":");
        const tagName = colonIdx >= 0 ? stripped.slice(colonIdx + 1) : stripped;
        const targets = COBBLEMON_BIOME_TAG_MAP[tagName];
        if (targets) {
          for (const t of targets) {
            mappedBiomes.add(t);
          }
        }
      }

      if (sp.spawnablePositionType !== "fishing") {
        if (
          sp.spawnablePositionType === "water" ||
          sp.spawnablePositionType === "submerged" ||
          sp.presets?.includes("water")
        ) {
          positions.push("underwater");
        } else if (
          sp.spawnablePositionType === "underground" ||
          sp.condition?.maxSkyLight === 0
        ) {
          positions.push("underground");
        } else {
          positions.push("surface");
        }
      }

      if (typeof sp.level === "string") {
        const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(sp.level.trim());
        if (rangeMatch) {
          const lo = Number.parseInt(rangeMatch[1], 10);
          const hi = Number.parseInt(rangeMatch[2], 10);
          if (lo < minLvl) minLvl = lo;
          if (hi > maxLvl) maxLvl = hi;
        }
      }
    }
  }

  let spawnPosition: SpawnProfile["spawnPosition"] = "surface";
  if (positions.length > 0 && positions.every((p) => p === "underwater")) {
    spawnPosition = "underwater";
  } else if (positions.length > 0 && positions.every((p) => p === "underground")) {
    spawnPosition = "underground";
  }

  const biomes =
    mappedBiomes.size > 0 ? [...mappedBiomes] : defaultBiomesForType(primaryType);

  const spawnLevelMin = Number.isFinite(minLvl) ? clampInt(minLvl, 2, 50) : 5;
  const spawnLevelMax = maxLvl > 0 ? clampInt(Math.max(spawnLevelMin, maxLvl), 2, 50) : 18;

  return {
    biomes,
    weight: maxBucketWeight > 0 ? maxBucketWeight : 4,
    spawnPosition,
    spawnLevelMin,
    spawnLevelMax
  };
}

function buildSpawnRule(entry: RosterEntry, profile: SpawnProfile): Record<string, unknown> {
  const effectiveBiomes =
    entry.biomes && entry.biomes.length > 0 ? entry.biomes : profile.biomes;
  const effectiveWeight =
    typeof entry.weight === "number" && entry.weight > 0 ? entry.weight : profile.weight;

  const biomeFilters = effectiveBiomes.map((biome) => ({
    test: "has_biome_tag",
    operator: "==",
    value: biome
  }));

  const condition: Record<string, unknown> = {};
  let populationControl = "animal";

  if (profile.spawnPosition === "underwater") {
    populationControl = "water_animal";
    condition["minecraft:spawns_underwater"] = {};
  } else if (profile.spawnPosition === "underground") {
    condition["minecraft:spawns_underground"] = {};
  } else {
    condition["minecraft:spawns_on_surface"] = {};
    const skipDaylightFilter = effectiveBiomes.some(
      (b) => b === "nether" || b === "the_end" || b === "monster"
    );
    if (!skipDaylightFilter) {
      condition["minecraft:brightness_filter"] = {
        min: 7,
        max: 15,
        adjust_for_weather: true
      };
    }
  }

  condition["minecraft:weight"] = { default: effectiveWeight };
  condition["minecraft:herd"] = { min_size: 1, max_size: 3 };
  condition["minecraft:biome_filter"] =
    biomeFilters.length === 1 ? biomeFilters[0] : { any_of: biomeFilters };

  return {
    format_version: "1.8.0",
    "minecraft:spawn_rules": {
      description: {
        identifier: `livingrealms:mon_${entry.id}`,
        population_control: populationControl
      },
      conditions: [condition]
    }
  };
}

function buildRpEntityAndRenderController(opts: {
  entry: RosterEntry;
  species: SpeciesDef;
  hasEmissive: boolean;
  hasEmissiveShiny: boolean;
  animMap: {
    groundIdle: string;
    groundWalk: string;
    battleIdle?: string;
    cry?: string;
    faint?: string;
    sleep?: string;
  };
}): {
  rpEntity: Record<string, unknown>;
  renderController: Record<string, unknown>;
} {
  const { entry, species, hasEmissive, hasEmissiveShiny, animMap } = opts;
  const id = entry.id;

  const materials: Record<string, string> = {
    default: "entity_alphatest"
  };
  const textures: Record<string, string> = {
    default: `textures/entity/mon_${id}/${id}`,
    shiny: `textures/entity/mon_${id}/${id}_shiny`
  };
  const renderControllersList: string[] = [`controller.render.livingrealms.${id}`];

  const renderControllers: Record<string, unknown> = {
    [`controller.render.livingrealms.${id}`]: {
      geometry: "Geometry.default",
      materials: [{ "*": "Material.default" }],
      textures: ["query.variant == 1 ? Texture.shiny : Texture.default"]
    }
  };

  if (hasEmissive) {
    materials.emissive = "entity_emissive_alpha";
    textures.emissive = `textures/entity/mon_${id}/${id}_emissive`;
    if (hasEmissiveShiny) {
      textures.emissive_shiny = `textures/entity/mon_${id}/${id}_emissive_shiny`;
    }
    renderControllersList.push(`controller.render.livingrealms.${id}_emissive`);
    renderControllers[`controller.render.livingrealms.${id}_emissive`] = {
      geometry: "Geometry.default",
      materials: [{ "*": "Material.emissive" }],
      textures: [
        hasEmissiveShiny
          ? "query.variant == 1 ? Texture.emissive_shiny : Texture.emissive"
          : "Texture.emissive"
      ]
    };
  }

  const animations: Record<string, string> = {
    controller: `controller.animation.livingrealms.${id}`,
    [animMap.groundIdle]: `animation.${id}.${animMap.groundIdle}`
  };
  for (const animName of [
    animMap.groundWalk,
    animMap.battleIdle,
    animMap.cry,
    animMap.faint,
    animMap.sleep
  ]) {
    if (animName && !animations[animName]) {
      animations[animName] = `animation.${id}.${animName}`;
    }
  }

  const eggColors =
    TYPE_EGG_COLORS[species.primaryType.toLowerCase()] ?? TYPE_EGG_COLORS.normal;

  const rpEntity = {
    format_version: "1.10.0",
    "minecraft:client_entity": {
      description: {
        identifier: `livingrealms:mon_${id}`,
        materials,
        textures,
        geometry: {
          default: `geometry.livingrealms.${id}`
        },
        animations,
        scripts: {
          animate: ["controller"]
        },
        sound_effects: {
          cry: `livingrealms.cry.${id}`
        },
        render_controllers: renderControllersList,
        spawn_egg: {
          base_color: eggColors.base,
          overlay_color: eggColors.overlay
        }
      }
    }
  };

  return {
    rpEntity,
    renderController: {
      format_version: "1.10.0",
      render_controllers: renderControllers
    }
  };
}

function writeJsonFile(filePath: string, data: unknown): void {
  const serialized = JSON.stringify(data, null, 2) + "\n";
  assertNoEmoji(serialized, filePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, serialized, "utf8");
}

function writeMinifiedJsonFile(filePath: string, data: unknown): void {
  const serialized = JSON.stringify(data);
  assertNoEmoji(serialized, filePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, serialized, "utf8");
}

function writeBufferFile(filePath: string, buf: Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buf);
}

function bakeEntityTexture(baseBuf: Buffer, emissiveBuf?: Buffer): Buffer {
  const base = PNG.sync.read(baseBuf);
  if (emissiveBuf) {
    const em = PNG.sync.read(emissiveBuf);
    if (em.width === base.width && em.height === base.height) {
      for (let i = 0; i < base.data.length; i += 4) {
        const ea = em.data[i + 3];
        if (ea === 0) continue;
        if (ea === 255 || base.data[i + 3] === 0) {
          base.data[i] = em.data[i];
          base.data[i + 1] = em.data[i + 1];
          base.data[i + 2] = em.data[i + 2];
          base.data[i + 3] = 255;
        } else {
          const alpha = ea / 255;
          const inv = 1 - alpha;
          base.data[i] = Math.round(em.data[i] * alpha + base.data[i] * inv);
          base.data[i + 1] = Math.round(em.data[i + 1] * alpha + base.data[i + 1] * inv);
          base.data[i + 2] = Math.round(em.data[i + 2] * alpha + base.data[i + 2] * inv);
          base.data[i + 3] = 255;
        }
      }
    }
  }
  // Zero out hidden RGB values on alpha=0 cutout pixels so mipmaps/shaders never bleed sage green
  for (let i = 0; i < base.data.length; i += 4) {
    if (base.data[i + 3] === 0) {
      base.data[i] = 0;
      base.data[i + 1] = 0;
      base.data[i + 2] = 0;
    }
  }
  return PNG.sync.write(base);
}

function resolveTextureRef(tex: string | { frames?: string[] } | undefined): string | undefined {
  if (!tex) return undefined;
  if (typeof tex === "string") return cobblemonRefToJarPath(tex);
  if (Array.isArray(tex.frames) && tex.frames.length > 0 && typeof tex.frames[0] === "string") {
    return cobblemonRefToJarPath(tex.frames[0]);
  }
  return undefined;
}

function resolveEmissiveFromVariation(variation: ResolverVariation | undefined): string | undefined {
  if (!variation?.layers) return undefined;
  for (const layer of variation.layers) {
    if (!layer.emissive) continue;
    const resolved = resolveTextureRef(layer.texture);
    if (resolved) return resolved;
  }
  return undefined;
}

const KNOWN_EVO_STONES = new Set([
  "fire_stone",
  "water_stone",
  "thunder_stone",
  "leaf_stone",
  "moon_stone",
  "sun_stone",
  "dusk_stone",
  "shiny_stone",
  "dawn_stone",
  "ice_stone",
  "link_cable"
]);

const LINK_CABLE_ITEM_ALIASES = new Set([
  "metal_coat",
  "kings_rock",
  "dragon_scale",
  "up_grade",
  "dubious_disc",
  "protector",
  "electirizer",
  "magmarizer",
  "reaper_cloth",
  "prism_scale",
  "sachet",
  "whipped_dream",
  "oval_stone",
  "razor_claw",
  "razor_fang",
  "deep_sea_scale",
  "deep_sea_tooth",
  "black_augurite",
  "peat_block",
  "auspicious_armor",
  "malicious_armor",
  "sweet_apple",
  "tart_apple",
  "syrupy_apple",
  "cracked_pot",
  "chipped_pot",
  "unremarkable_teacup",
  "masterpiece_teacup",
  "galarica_cuff",
  "galarica_wreath",
  "scroll_of_darkness",
  "scroll_of_waters"
]);

function normalizeEvoItem(rawItem: string | undefined, evoVariant?: string): string | undefined {
  if (!rawItem) {
    return evoVariant === "trade" ? "livingrealms:link_cable" : undefined;
  }
  const slug = rawItem.replace(/^cobblemon:/, "").replace(/^livingrealms:/, "").trim().toLowerCase();
  if (KNOWN_EVO_STONES.has(slug)) {
    return `livingrealms:${slug}`;
  }
  if (LINK_CABLE_ITEM_ALIASES.has(slug) || evoVariant === "trade") {
    return "livingrealms:link_cable";
  }
  return undefined;
}

function indexByDex4(paths: string[], dirPrefix: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const p of paths) {
    if (!p.startsWith(dirPrefix)) continue;
    const rel = p.slice(dirPrefix.length);
    const slash = rel.indexOf("/");
    const folder = slash >= 0 ? rel.slice(0, slash) : rel;
    const dexMatch = /^(\d{4})/.exec(folder);
    if (!dexMatch) continue;
    const dex4 = dexMatch[1];
    let arr = map.get(dex4);
    if (!arr) {
      arr = [];
      map.set(dex4, arr);
    }
    arr.push(p);
  }
  return map;
}

export async function importCobblemonRoster(opts: {
  jarPath: string;
  rosterPath: string;
  bpOutDir: string;
  rpOutDir: string;
  coreGeneratedDir: string;
}): Promise<{
  speciesCount: number;
  moveCount: number;
  maxBoneCount: number;
  fallbackPoserSpecies: string[];
}> {
  if (!fs.existsSync(opts.jarPath)) {
    throw new Error(`Cobblemon JAR not found: ${opts.jarPath}`);
  }
  if (!fs.existsSync(opts.rosterPath)) {
    throw new Error(`Roster file not found: ${opts.rosterPath}`);
  }

  const rosterText = fs.readFileSync(opts.rosterPath, "utf8");
  assertNoEmoji(rosterText, opts.rosterPath);
  const rosterRaw = JSON.parse(rosterText) as
    | RosterEntry[]
    | { mode?: string; species?: RosterEntry[] };

  const jarBuf = fs.readFileSync(opts.jarPath);
  const jarZip = await JSZip.loadAsync(jarBuf);
  const allJarPaths = Object.keys(jarZip.files).sort();

  const speciesPathById = new Map<string, string>();
  for (const p of allJarPaths) {
    if (p.startsWith("data/cobblemon/species/") && p.endsWith(".json")) {
      const sid = path.basename(p, ".json").toLowerCase();
      speciesPathById.set(sid, p);
    }
  }

  let roster: RosterEntry[];
  if (!Array.isArray(rosterRaw) && rosterRaw.mode === "all_implemented") {
    const discovered: RosterEntry[] = [];
    for (const [sid, p] of speciesPathById.entries()) {
      const f = jarZip.file(p);
      if (!f) continue;
      const raw = JSON.parse(await f.async("string")) as RawCobblemonSpecies & { implemented?: boolean };
      if (!raw.implemented) continue;
      const genMatch = /generation(\d+)/.exec(p);
      const generation = genMatch ? Number.parseInt(genMatch[1], 10) : 1;
      discovered.push({
        id: sid,
        dex: raw.nationalPokedexNumber ?? 0,
        generation,
        starter: ["bulbasaur", "charmander", "squirtle", "pikachu", "eevee"].includes(sid)
      });
    }
    discovered.sort((a, b) => a.dex - b.dex || a.id.localeCompare(b.id));
    roster = discovered;
  } else {
    roster = Array.isArray(rosterRaw) ? rosterRaw : rosterRaw.species ?? [];
  }

  if (!Array.isArray(roster) || roster.length === 0) {
    throw new Error(`Roster file is empty or invalid: ${opts.rosterPath}`);
  }

  const resolversByDex4 = indexByDex4(
    allJarPaths.filter((p) => p.endsWith(".json")),
    "assets/cobblemon/bedrock/pokemon/resolvers/"
  );
  const modelsByDex4 = indexByDex4(
    allJarPaths.filter((p) => p.endsWith(".geo.json")),
    "assets/cobblemon/bedrock/pokemon/models/"
  );
  const animsByDex4 = indexByDex4(
    allJarPaths.filter((p) => p.endsWith(".animation.json")),
    "assets/cobblemon/bedrock/pokemon/animations/"
  );
  const posersByDex4 = indexByDex4(
    allJarPaths.filter((p) => p.endsWith(".json")),
    "assets/cobblemon/bedrock/pokemon/posers/"
  );
  const spawnPoolsByDex4 = indexByDex4(
    allJarPaths.filter((p) => p.endsWith(".json")),
    "data/cobblemon/spawn_pool_world/"
  );
  const cryPathsByFolder = new Map<string, string[]>();
  for (const p of allJarPaths) {
    if (!p.startsWith("assets/cobblemon/sounds/pokemon/") || !p.endsWith(".ogg")) continue;
    const rel = p.slice("assets/cobblemon/sounds/pokemon/".length);
    const folder = rel.split("/")[0] ?? "";
    let arr = cryPathsByFolder.get(folder);
    if (!arr) {
      arr = [];
      cryPathsByFolder.set(folder, arr);
    }
    arr.push(p);
  }

  // Load Showdown moves
  const showdownZipEntry = jarZip.file("data/cobblemon/showdown.zip");
  if (!showdownZipEntry) {
    throw new Error("Missing data/cobblemon/showdown.zip in Cobblemon JAR");
  }
  const showdownBuf = await showdownZipEntry.async("nodebuffer");
  const showdownZip = await JSZip.loadAsync(showdownBuf);
  const movesJsEntry = showdownZip.file("data/moves.js");
  if (!movesJsEntry) {
    throw new Error("Missing data/moves.js in showdown.zip");
  }
  const movesJsSource = await movesJsEntry.async("string");
  const sandbox: {
    exports: Record<string, unknown>;
    module: { exports: Record<string, unknown> };
  } = {
    exports: {},
    module: { exports: {} }
  };
  vm.runInNewContext(movesJsSource, sandbox);
  const rawMoves =
    (sandbox.module.exports.Moves as Record<string, RawShowdownMove> | undefined) ??
    (sandbox.exports.Moves as Record<string, RawShowdownMove> | undefined);
  if (!rawMoves) {
    throw new Error("Failed to evaluate Moves from showdown data/moves.js");
  }

  const neededMoveIds = new Set<string>(["tackle"]);
  const rosterIds = new Set(roster.map((r) => r.id));
  const speciesList: SpeciesDef[] = [];
  const fallbackPoserSpecies: string[] = [];
  let maxBoneCount = 0;

  // Load existing sound_definitions.json if present
  const soundDefsPath = path.join(opts.rpOutDir, "sounds/sound_definitions.json");
  let soundDefinitions: Record<string, unknown> = {};
  if (fs.existsSync(soundDefsPath)) {
    const existing = JSON.parse(fs.readFileSync(soundDefsPath, "utf8")) as {
      sound_definitions?: Record<string, unknown>;
    };
    if (existing.sound_definitions && typeof existing.sound_definitions === "object") {
      soundDefinitions = { ...existing.sound_definitions };
    }
  }

  for (const entry of roster) {
    const id = entry.id;
    const dex4 = padDex4(entry.dex);
    const defaultSpeciesPath = `data/cobblemon/species/generation${entry.generation}/${id}.json`;
    const speciesJsonPath = jarZip.file(defaultSpeciesPath)
      ? defaultSpeciesPath
      : speciesPathById.get(id) ?? defaultSpeciesPath;
    const speciesEntry = jarZip.file(speciesJsonPath);
    if (!speciesEntry) {
      throw new Error(`Missing species JSON in Cobblemon JAR: ${speciesJsonPath}`);
    }
    const rawSpecies = JSON.parse(await speciesEntry.async("string")) as RawCobblemonSpecies;

    const learnset: Array<{ level: number; moveId: string }> = [];
    for (const moveStr of rawSpecies.moves ?? []) {
      const m = /^(\d+):([a-z0-9_]+)$/i.exec(moveStr.trim());
      if (m) {
        const level = Number.parseInt(m[1], 10);
        const moveId = m[2].toLowerCase();
        learnset.push({ level, moveId });
        neededMoveIds.add(moveId);
      }
    }
    learnset.sort((a, b) => a.level - b.level);

    const evolutions: SpeciesDef["evolutions"] = [];
    for (const evo of rawSpecies.evolutions ?? []) {
      if (!evo.result) continue;
      const targetId = evo.result.trim().toLowerCase().replace(/\s+/g, "_");
      if (!rosterIds.has(targetId)) continue;
      const evoDef: SpeciesDef["evolutions"][number] = { targetId };
      let hasSpecialReq = false;
      for (const req of evo.requirements ?? []) {
        if (req.variant === "level" && typeof req.minLevel === "number") {
          evoDef.level = req.minLevel;
        } else if (req.variant === "friendship" && typeof req.amount === "number") {
          evoDef.friendship = req.amount;
        } else if (req.variant === "time_range" && (req.range === "day" || req.range === "night")) {
          evoDef.timeOfDay = req.range;
        } else if (req.variant === "item" || req.variant === "held_item") {
          const norm = normalizeEvoItem(req.itemCondition, evo.variant);
          if (norm) evoDef.item = norm;
        } else {
          hasSpecialReq = true;
        }
      }
      if (evo.requiredContext) {
        const norm = normalizeEvoItem(evo.requiredContext, evo.variant);
        if (norm) evoDef.item = norm;
      } else if (evo.variant === "trade" && !evoDef.item) {
        evoDef.item = "livingrealms:link_cable";
      }
      if (
        hasSpecialReq &&
        evoDef.level === undefined &&
        evoDef.item === undefined &&
        evoDef.friendship === undefined
      ) {
        evoDef.level = 36;
      }
      if (
        evoDef.level !== undefined ||
        evoDef.item !== undefined ||
        evoDef.friendship !== undefined
      ) {
        evolutions.push(evoDef);
      }
    }

    const primaryTypeCap = capitalizeType(rawSpecies.primaryType);
    const spawnProfile = await extractSpawnProfile(
      jarZip,
      spawnPoolsByDex4.get(dex4) ?? [],
      id,
      primaryTypeCap
    );

    const speciesDef: SpeciesDef = {
      id,
      dex: rawSpecies.nationalPokedexNumber ?? entry.dex,
      name: rawSpecies.name ?? id,
      primaryType: primaryTypeCap,
      ...(rawSpecies.secondaryType
        ? { secondaryType: capitalizeType(rawSpecies.secondaryType) }
        : {}),
      baseStats: {
        hp: rawSpecies.baseStats.hp,
        atk: rawSpecies.baseStats.attack,
        def: rawSpecies.baseStats.defence,
        spa: rawSpecies.baseStats.special_attack,
        spd: rawSpecies.baseStats.special_defence,
        spe: rawSpecies.baseStats.speed
      },
      catchRate: rawSpecies.catchRate ?? 45,
      baseExp: rawSpecies.baseExperienceYield ?? 64,
      baseScale: rawSpecies.baseScale ?? 1.0,
      hitbox: {
        width: rawSpecies.hitbox?.width ?? 0.8,
        height: rawSpecies.hitbox?.height ?? 1.0
      },
      spawnLevelMin: spawnProfile.spawnLevelMin,
      spawnLevelMax: spawnProfile.spawnLevelMax,
      learnset,
      evolutions
    };
    speciesList.push(speciesDef);

    // Resolver (dex4 index fallback handles slug/folder diffs like mr_mime / ho_oh)
    const resolverCandidates = resolversByDex4.get(dex4) ?? [];
    const preferredResolverPath = `assets/cobblemon/bedrock/pokemon/resolvers/${dex4}_${id}/0_${id}_base.json`;
    const resolverPath = jarZip.file(preferredResolverPath)
      ? preferredResolverPath
      : resolverCandidates.find((k) => k.endsWith("_base.json")) ?? resolverCandidates[0];
    const resolverEntry = resolverPath ? jarZip.file(resolverPath) : null;
    if (!resolverEntry) {
      throw new Error(`Missing resolver JSON for ${id} (dex ${dex4})`);
    }
    const rawResolver = JSON.parse(await resolverEntry.async("string")) as RawResolver;
    const variations = rawResolver.variations ?? [];
    const baseVariation =
      variations.find(
        (v) =>
          Array.isArray(v.aspects) &&
          v.aspects.length === 0 &&
          Boolean(v.model) &&
          Boolean(resolveTextureRef(v.texture))
      ) ?? variations.find((v) => Boolean(v.model) && Boolean(resolveTextureRef(v.texture)));
    const shinyVariation = variations.find(
      (v) =>
        Array.isArray(v.aspects) &&
        v.aspects.includes("shiny") &&
        v.aspects.length === 1 &&
        Boolean(resolveTextureRef(v.texture))
    );

    if (!baseVariation?.model || !resolveTextureRef(baseVariation.texture)) {
      throw new Error(`Incomplete base variation in resolver for ${id}`);
    }

    // Geometry (minified)
    const modelName = baseVariation.model.replace(/^cobblemon:/, "");
    const geoFileName = modelName.endsWith(".geo") ? `${modelName}.json` : `${modelName}.geo.json`;
    const geoCandidates = modelsByDex4.get(dex4) ?? [];
    const exactGeoPath = `assets/cobblemon/bedrock/pokemon/models/${dex4}_${id}/${geoFileName}`;
    const geoJarPath = jarZip.file(exactGeoPath)
      ? exactGeoPath
      : geoCandidates.find((k) => k.endsWith(`/${geoFileName}`)) ?? geoCandidates[0];
    const geoZipEntry = geoJarPath ? jarZip.file(geoJarPath) : null;
    if (!geoZipEntry) {
      throw new Error(`Missing geometry JSON in JAR for ${id} (${exactGeoPath})`);
    }
    const geoJson = JSON.parse(await geoZipEntry.async("string")) as {
      "minecraft:geometry"?: Array<{
        description: { identifier: string };
        bones?: unknown[];
      }>;
    };
    const geomArr = geoJson["minecraft:geometry"];
    if (!Array.isArray(geomArr) || geomArr.length === 0) {
      throw new Error(`Invalid geometry format in ${geoJarPath}`);
    }
    geomArr[0].description.identifier = `geometry.livingrealms.${id}`;
    for (const geo of geomArr) {
      const seenLocators = new Set<string>();
      for (const bone of (geo.bones ?? []) as Array<{ locators?: Record<string, unknown> }>) {
        if (!bone?.locators || typeof bone.locators !== "object") continue;
        for (const locName of Object.keys(bone.locators)) {
          if (seenLocators.has(locName)) {
            delete bone.locators[locName];
          } else {
            seenLocators.add(locName);
          }
        }
        if (Object.keys(bone.locators).length === 0) {
          delete bone.locators;
        }
      }
    }
    const boneCount = Array.isArray(geomArr[0].bones) ? geomArr[0].bones.length : 0;
    if (boneCount > maxBoneCount) {
      maxBoneCount = boneCount;
    }
    writeMinifiedJsonFile(path.join(opts.rpOutDir, `models/entity/mon_${id}.geo.json`), geoJson);

    // Textures (normal, shiny; composite emissive layers & clear transparent RGB to avoid cutout bleed)
    const normalTexPath = resolveTextureRef(baseVariation.texture);
    const normalTexEntry = normalTexPath ? jarZip.file(normalTexPath) : null;
    if (!normalTexEntry || !normalTexPath) {
      throw new Error(`Missing normal texture in JAR: ${normalTexPath ?? "undefined"}`);
    }
    const normalTexBuf = await normalTexEntry.async("nodebuffer");

    const shinyTexPath = resolveTextureRef(shinyVariation?.texture) ?? normalTexPath;
    const shinyTexEntry = jarZip.file(shinyTexPath) ?? normalTexEntry;
    const shinyTexBuf = await shinyTexEntry.async("nodebuffer");

    const emissiveJarPath = resolveEmissiveFromVariation(baseVariation);
    const emissiveShinyJarPath = resolveEmissiveFromVariation(shinyVariation);
    const emissiveEntry = emissiveJarPath ? jarZip.file(emissiveJarPath) : null;
    const emissiveBuf = emissiveEntry ? await emissiveEntry.async("nodebuffer") : undefined;
    const emissiveShinyEntry = emissiveShinyJarPath ? jarZip.file(emissiveShinyJarPath) : null;
    const emissiveShinyBuf = emissiveShinyEntry
      ? await emissiveShinyEntry.async("nodebuffer")
      : emissiveBuf;

    writeBufferFile(
      path.join(opts.rpOutDir, `textures/entity/mon_${id}/${id}.png`),
      bakeEntityTexture(normalTexBuf, emissiveBuf)
    );
    writeBufferFile(
      path.join(opts.rpOutDir, `textures/entity/mon_${id}/${id}_shiny.png`),
      bakeEntityTexture(shinyTexBuf, emissiveShinyBuf)
    );

    const hasEmissive = false;
    const hasEmissiveShiny = false;

    // Animations (filter valid animation.* keys, strip geckolib/timeline/particles, sanitize Molang, resolve poser, prune unused clips, minify)
    const animCandidates = animsByDex4.get(dex4) ?? [];
    const exactAnimPath = `assets/cobblemon/bedrock/pokemon/animations/${dex4}_${id}/${id}.animation.json`;
    const animJarPath = jarZip.file(exactAnimPath)
      ? exactAnimPath
      : animCandidates.find((k) => k.endsWith(`/${id}.animation.json`)) ??
        animCandidates.find((k) => k.endsWith("_male.animation.json")) ??
        animCandidates.find(
          (k) => !/(galarian|alolan|hisuian|paldean|mega|gmax)/i.test(k)
        ) ??
        animCandidates[0];
    const animZipEntry = animJarPath ? jarZip.file(animJarPath) : null;
    const filteredRawAnimations: Record<string, Record<string, unknown>> = {};
    if (animZipEntry) {
      const rawAnimJson = JSON.parse(await animZipEntry.async("string")) as {
        animations?: Record<string, unknown>;
      };
      for (const [animKey, animBody] of Object.entries(rawAnimJson.animations ?? {})) {
        if (!animKey.startsWith("animation.")) continue;
        if (!animBody || typeof animBody !== "object" || Array.isArray(animBody)) continue;
        const normalizedKey = animKey.replace(/^animation\.[^.]+\./, `animation.${id}.`);
        const cleanClip: Record<string, unknown> = { ...(animBody as Record<string, unknown>) };
        delete cleanClip.timeline;
        delete cleanClip.particle_effects;
        if (!filteredRawAnimations[normalizedKey] || animKey.startsWith(`animation.${id}.`)) {
          filteredRawAnimations[normalizedKey] = cleanClip;
        }
      }
    }
    if (Object.keys(filteredRawAnimations).length === 0) {
      filteredRawAnimations[`animation.${id}.ground_idle`] = { loop: true };
    }

    const sanitizedAnimContainer = sanitizeJsonStrings(
      {
        format_version: "1.8.0",
        animations: filteredRawAnimations
      },
      id
    ) as {
      format_version: string;
      animations: Record<string, unknown>;
    };
    fixCatmullromMolangChannels(sanitizedAnimContainer);
    const availableAnimKeys = new Set(Object.keys(sanitizedAnimContainer.animations));

    // Poser / fallback animation controller
    const poserCandidates = posersByDex4.get(dex4) ?? [];
    const exactPoserPath = `assets/cobblemon/bedrock/pokemon/posers/${dex4}_${id}/${id}.json`;
    const poserJarPath = jarZip.file(exactPoserPath)
      ? exactPoserPath
      : poserCandidates[0];
    const poserZipEntry = poserJarPath ? jarZip.file(poserJarPath) : null;
    let animMap: {
      groundIdle: string;
      groundWalk: string;
      battleIdle?: string;
      cry?: string;
      faint?: string;
      sleep?: string;
    };
    if (poserZipEntry) {
      const rawPoser = JSON.parse(await poserZipEntry.async("string")) as RawPoser;
      animMap = extractPoserAnimNames(rawPoser, availableAnimKeys, id);
    } else {
      fallbackPoserSpecies.push(id);
      animMap = extractFallbackAnimNames(availableAnimKeys, id);
    }

    // Prune unused animation clips to keep RP fast & well under mobile/console budgets
    const keepAnimKeys = new Set<string>();
    for (const shortName of [
      animMap.groundIdle,
      animMap.groundWalk,
      animMap.battleIdle,
      animMap.cry,
      animMap.faint,
      animMap.sleep
    ]) {
      if (shortName) {
        const fullKey = `animation.${id}.${shortName}`;
        if (sanitizedAnimContainer.animations[fullKey]) {
          keepAnimKeys.add(fullKey);
        }
      }
    }
    if (keepAnimKeys.size === 0) {
      const firstKey = Object.keys(sanitizedAnimContainer.animations)[0];
      if (firstKey) keepAnimKeys.add(firstKey);
    }
    const prunedAnimations: Record<string, unknown> = {};
    for (const k of keepAnimKeys) {
      prunedAnimations[k] = sanitizedAnimContainer.animations[k];
    }
    writeMinifiedJsonFile(path.join(opts.rpOutDir, `animations/mon_${id}.animation.json`), {
      format_version: "1.8.0",
      animations: prunedAnimations
    });

    const animController = buildAnimationController(id, animMap);
    writeJsonFile(
      path.join(opts.rpOutDir, `animation_controllers/mon_${id}.animation_controllers.json`),
      animController
    );

    // Cry sound (cry -> ambient -> first available form sound)
    const exactCryPath = `assets/cobblemon/sounds/pokemon/${id}/${id}_cry.ogg`;
    let cryCandidates = cryPathsByFolder.get(id) ?? [];
    if (cryCandidates.length === 0) {
      for (const [folder, paths] of cryPathsByFolder.entries()) {
        if (folder.startsWith(id)) {
          cryCandidates = paths;
          break;
        }
      }
    }
    const cryJarPath = jarZip.file(exactCryPath)
      ? exactCryPath
      : cryCandidates.find((p) => p.endsWith("_cry.ogg")) ??
        cryCandidates.find((p) => p.endsWith("_ambient.ogg")) ??
        cryCandidates[0];
    const cryZipEntry = cryJarPath ? jarZip.file(cryJarPath) : null;
    if (!cryZipEntry) {
      throw new Error(`Missing cry sound in JAR for ${id} (${exactCryPath})`);
    }
    writeBufferFile(
      path.join(opts.rpOutDir, `sounds/pokemon/${id}_cry.ogg`),
      await cryZipEntry.async("nodebuffer")
    );
    soundDefinitions[`livingrealms.cry.${id}`] = {
      category: "neutral",
      sounds: [
        {
          name: `sounds/pokemon/${id}_cry`,
          volume: 0.9
        }
      ]
    };

    // BP entity & spawn rule
    writeJsonFile(path.join(opts.bpOutDir, `entities/mon_${id}.json`), buildBpEntity(entry, speciesDef));
    writeJsonFile(
      path.join(opts.bpOutDir, `spawn_rules/mon_${id}.json`),
      buildSpawnRule(entry, spawnProfile)
    );

    // RP client entity & render controller
    const { rpEntity, renderController } = buildRpEntityAndRenderController({
      entry,
      species: speciesDef,
      hasEmissive,
      hasEmissiveShiny,
      animMap
    });
    writeJsonFile(path.join(opts.rpOutDir, `entity/mon_${id}.entity.json`), rpEntity);
    writeJsonFile(
      path.join(opts.rpOutDir, `render_controllers/mon_${id}.render_controllers.json`),
      renderController
    );
  }

  writeJsonFile(soundDefsPath, {
    format_version: "1.14.0",
    sound_definitions: soundDefinitions
  });

  // Merge Pokemon entity display names into RP/texts/en_US.lang
  const langPath = path.join(opts.rpOutDir, "texts/en_US.lang");
  let existingLangLines: string[] = [];
  if (fs.existsSync(langPath)) {
    existingLangLines = fs
      .readFileSync(langPath, "utf8")
      .split(/\r?\n/)
      .filter((line) => line.length > 0 && !line.startsWith("entity.livingrealms:mon_"));
  }
  const monLangLines = speciesList.map(
    (sp) => `entity.livingrealms:mon_${sp.id}.name=${sp.name}`
  );
  const langContent = `${[...existingLangLines, ...monLangLines].join("\n")}\n`;
  assertNoEmoji(langContent, langPath);
  fs.mkdirSync(path.dirname(langPath), { recursive: true });
  fs.writeFileSync(langPath, langContent, "utf8");

  // Generate moves.generated.ts and species.generated.ts
  const extractedMoves = extractShowdownMoves(rawMoves, neededMoveIds);
  fs.mkdirSync(opts.coreGeneratedDir, { recursive: true });

  const movesTs = `// Generated by tools/pipeline/src/cobblemon-importer.ts. Do not edit manually.
export interface MoveDef {
  id: string;
  name: string;
  type: string;
  category: "Physical" | "Special" | "Status";
  power: number;
  accuracy: number;
  pp: number;
  priority: number;
  status?: "brn" | "par" | "slp" | "psn" | "frz";
  statusChance?: number;
  statBoosts?: Record<string, number>;
}

export const MOVES: Record<string, MoveDef> = ${JSON.stringify(extractedMoves, null, 2)};
`;
  const movesTsPath = path.join(opts.coreGeneratedDir, "moves.generated.ts");
  assertNoEmoji(movesTs, movesTsPath);
  fs.writeFileSync(movesTsPath, movesTs, "utf8");

  const speciesById: Record<string, SpeciesDef> = {};
  for (const sp of speciesList) {
    speciesById[sp.id] = sp;
  }

  const speciesTs = `// Generated by tools/pipeline/src/cobblemon-importer.ts. Do not edit manually.
export interface SpeciesDef {
  id: string;
  dex: number;
  name: string;
  primaryType: string;
  secondaryType?: string;
  baseStats: {
    hp: number;
    atk: number;
    def: number;
    spa: number;
    spd: number;
    spe: number;
  };
  catchRate: number;
  baseExp: number;
  baseScale: number;
  hitbox: { width: number; height: number };
  spawnLevelMin?: number;
  spawnLevelMax?: number;
  learnset: Array<{ level: number; moveId: string }>;
  evolutions: Array<{
    targetId: string;
    level?: number;
    item?: string;
    friendship?: number;
    timeOfDay?: "day" | "night";
  }>;
}

export const SPECIES: SpeciesDef[] = ${JSON.stringify(speciesList, null, 2)};

export const SPECIES_BY_ID: Record<string, SpeciesDef> = ${JSON.stringify(speciesById, null, 2)};
`;
  const speciesTsPath = path.join(opts.coreGeneratedDir, "species.generated.ts");
  assertNoEmoji(speciesTs, speciesTsPath);
  fs.writeFileSync(speciesTsPath, speciesTs, "utf8");

  return {
    speciesCount: speciesList.length,
    moveCount: Object.keys(extractedMoves).length,
    maxBoneCount,
    fallbackPoserSpecies
  };
}

import fs from "node:fs/promises";
import path from "node:path";

export interface ValidationReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  rpBytes: number;
  permutationCount: number;
  maxBoneCount: number;
}

const DEFAULT_MAX_RP_BYTES = 80 * 1024 * 1024;
const DEFAULT_MAX_PERMUTATIONS = 65536;
const EMOJI_REGEX = /\p{Extended_Pictographic}/u;
const TEXT_EXTS = new Set([".json", ".lang", ".js", ".ts", ".mcfunction"]);

async function walkFiles(rootDir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  }
  await walk(rootDir);
  return out;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function resolveTexturePath(rpDir: string, ref: string): Promise<boolean> {
  const clean = ref.replace(/^\/+/, "");
  if (path.extname(clean)) {
    return fileExists(path.join(rpDir, clean));
  }
  return (
    (await fileExists(path.join(rpDir, `${clean}.png`))) ||
    (await fileExists(path.join(rpDir, `${clean}.tga`)))
  );
}

async function resolveSoundPath(rpDir: string, ref: string): Promise<boolean> {
  const clean = ref.replace(/^\/+/, "");
  if (path.extname(clean)) {
    return fileExists(path.join(rpDir, clean));
  }
  return (
    (await fileExists(path.join(rpDir, `${clean}.ogg`))) ||
    (await fileExists(path.join(rpDir, `${clean}.wav`)))
  );
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, out);
    }
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) {
      collectStrings(v, out);
    }
  }
}

function hasBalancedParentheses(expr: string): boolean {
  let depth = 0;
  let inSingleQuote = false;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "'" && expr[i - 1] !== "\\") {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (!inSingleQuote) {
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
        if (depth < 0) return false;
      }
    }
  }
  return depth === 0;
}

function computeBlockPermutations(blockJson: Record<string, unknown>): number {
  const blockDef = blockJson["minecraft:block"] as Record<string, unknown> | undefined;
  if (!blockDef) {
    return 0;
  }
  const desc = blockDef["description"] as Record<string, unknown> | undefined;
  const states = desc?.["states"] as Record<string, unknown> | undefined;
  if (!states) {
    return 1;
  }
  let count = 1;
  for (const stateVals of Object.values(states)) {
    if (Array.isArray(stateVals) && stateVals.length > 0) {
      count *= stateVals.length;
    } else if (stateVals && typeof stateVals === "object" && "values" in stateVals) {
      const vals = (stateVals as { values?: { min?: number; max?: number } }).values;
      if (vals && typeof vals.min === "number" && typeof vals.max === "number") {
        count *= Math.max(1, vals.max - vals.min + 1);
      }
    }
  }
  return count;
}

export async function validatePacks(opts: {
  bpDir: string;
  rpDir: string;
  maxRpBytes?: number;
  maxPermutations?: number;
}): Promise<ValidationReport> {
  const maxRpBytes = opts.maxRpBytes ?? DEFAULT_MAX_RP_BYTES;
  const maxPermutations = opts.maxPermutations ?? DEFAULT_MAX_PERMUTATIONS;

  const errors: string[] = [];
  const warnings: string[] = [];
  let rpBytes = 0;
  let permutationCount = 0;
  let maxBoneCount = 0;

  const bpFiles = await walkFiles(opts.bpDir);
  const rpFiles = await walkFiles(opts.rpDir);

  if (bpFiles.length === 0) {
    errors.push(`Behavior pack directory is empty or missing: ${opts.bpDir}`);
  }
  if (rpFiles.length === 0) {
    errors.push(`Resource pack directory is empty or missing: ${opts.rpDir}`);
  }

  for (const file of rpFiles) {
    const stat = await fs.stat(file);
    rpBytes += stat.size;
  }

  if (rpBytes > maxRpBytes) {
    errors.push(
      `Resource pack size budget exceeded: ${rpBytes} bytes > maxRpBytes ${maxRpBytes}`
    );
  }

  const parsedJson = new Map<string, Record<string, unknown>>();

  for (const file of [...bpFiles, ...rpFiles]) {
    const ext = path.extname(file).toLowerCase();
    if (!TEXT_EXTS.has(ext)) {
      continue;
    }
    const content = await fs.readFile(file, "utf8");
    if (EMOJI_REGEX.test(content)) {
      errors.push(`Unicode emoji detected in ${file}`);
    }
    if (ext === ".json") {
      try {
        parsedJson.set(file, JSON.parse(content) as Record<string, unknown>);
      } catch (err) {
        errors.push(`Invalid JSON in ${file}: ${String(err)}`);
      }
    }
  }

  // Manifest validation
  const bpManifestPath = path.join(opts.bpDir, "manifest.json");
  const rpManifestPath = path.join(opts.rpDir, "manifest.json");
  const bpManifest = parsedJson.get(bpManifestPath);
  const rpManifest = parsedJson.get(rpManifestPath);

  if (!bpManifest) {
    errors.push(`Missing or invalid BP manifest: ${bpManifestPath}`);
  }
  if (!rpManifest) {
    errors.push(`Missing or invalid RP manifest: ${rpManifestPath}`);
  }

  if (bpManifest && rpManifest) {
    const rpHeader = rpManifest["header"] as Record<string, unknown> | undefined;
    const rpUuid = typeof rpHeader?.["uuid"] === "string" ? rpHeader["uuid"] : undefined;
    const deps = (bpManifest["dependencies"] as Array<Record<string, unknown>> | undefined) ?? [];

    const hasRpDep = rpUuid && deps.some((d) => d["uuid"] === rpUuid);
    if (!hasRpDep) {
      errors.push("BP manifest does not declare dependency on RP header UUID");
    }

    const serverDep = deps.find((d) => d["module_name"] === "@minecraft/server");
    const uiDep = deps.find((d) => d["module_name"] === "@minecraft/server-ui");
    if (!serverDep || !uiDep) {
      errors.push("BP manifest must declare @minecraft/server and @minecraft/server-ui dependencies");
    } else {
      for (const dep of [serverDep, uiDep]) {
        const ver = String(dep["version"] ?? "");
        if (/beta|alpha|internal|preview/i.test(ver)) {
          errors.push(`Experimental/non-stable Script API version prohibited: ${ver}`);
        }
      }
    }

    const modules = (bpManifest["modules"] as Array<Record<string, unknown>> | undefined) ?? [];
    const scriptModule = modules.find((m) => m["type"] === "script");
    if (!scriptModule || typeof scriptModule["entry"] !== "string") {
      errors.push("BP manifest missing script module entry");
    } else {
      const scriptFile = path.join(opts.bpDir, scriptModule["entry"]);
      if (!(await fileExists(scriptFile))) {
        errors.push(`BP script entry missing on disk: ${scriptFile}`);
      }
    }
  }

  // Block permutations
  for (const file of bpFiles) {
    const rel = path.relative(opts.bpDir, file).replace(/\\/g, "/");
    if (rel.startsWith("blocks/") && rel.endsWith(".json")) {
      const json = parsedJson.get(file);
      if (json) {
        permutationCount += computeBlockPermutations(json);
      }
    }
  }
  if (permutationCount >= maxPermutations) {
    errors.push(
      `Custom block permutations exceeded cap: ${permutationCount} >= ${maxPermutations}`
    );
  }

  // RP texture atlas & entity/sound references
  for (const atlasRel of ["textures/terrain_texture.json", "textures/item_texture.json"]) {
    const atlasPath = path.join(opts.rpDir, atlasRel);
    const atlas = parsedJson.get(atlasPath);
    if (!atlas) {
      continue;
    }
    const textureData = atlas["texture_data"] as Record<string, { textures?: unknown }> | undefined;
    if (!textureData) {
      continue;
    }
    for (const [key, entry] of Object.entries(textureData)) {
      const refs: string[] = [];
      collectStrings(entry?.textures, refs);
      for (const ref of refs) {
        if (!(await resolveTexturePath(opts.rpDir, ref))) {
          errors.push(`Missing texture "${ref}" referenced by ${atlasRel} (${key})`);
        }
      }
    }
  }

  for (const file of rpFiles) {
    const rel = path.relative(opts.rpDir, file).replace(/\\/g, "/");
    const json = parsedJson.get(file);
    if (!json) {
      continue;
    }
    if (rel.startsWith("entity/") && rel.endsWith(".entity.json")) {
      const clientEntity = json["minecraft:client_entity"] as Record<string, unknown> | undefined;
      const desc = clientEntity?.["description"] as Record<string, unknown> | undefined;
      const textures = desc?.["textures"] as Record<string, string> | undefined;
      if (textures) {
        for (const [texKey, texRef] of Object.entries(textures)) {
          if (!(await resolveTexturePath(opts.rpDir, texRef))) {
            errors.push(`Missing entity texture "${texRef}" in ${rel} (${texKey})`);
          }
        }
      }
    }
    if (rel.startsWith("models/") && rel.endsWith(".geo.json")) {
      const geos = json["minecraft:geometry"] as
        | Array<{ bones?: Array<{ locators?: Record<string, unknown> }> }>
        | undefined;
      if (Array.isArray(geos)) {
        for (const geo of geos) {
          const boneCount = Array.isArray(geo.bones) ? geo.bones.length : 0;
          if (boneCount > maxBoneCount) {
            maxBoneCount = boneCount;
          }
          if (boneCount > 128) {
            warnings.push(`High bone count (${boneCount}) in ${rel}; monitor console GPU budget`);
          }
          const seenLocators = new Set<string>();
          for (const bone of geo.bones ?? []) {
            if (!bone?.locators || typeof bone.locators !== "object") continue;
            for (const locName of Object.keys(bone.locators)) {
              if (seenLocators.has(locName)) {
                errors.push(`Duplicate locator '${locName}' in ${rel}`);
              } else {
                seenLocators.add(locName);
              }
            }
          }
        }
      }
    }
    if (rel.startsWith("animations/") && rel.endsWith(".animation.json")) {
      if ("geckolib_format_version" in json) {
        errors.push(`Invalid root key 'geckolib_format_version' in ${rel}`);
      }
      const anims = json["animations"] as Record<string, unknown> | undefined;
      if (anims && typeof anims === "object") {
        for (const [animKey, animBody] of Object.entries(anims)) {
          if (!animKey.startsWith("animation.")) {
            errors.push(`Invalid animation key '${animKey}' (must start with 'animation.') in ${rel}`);
          }
          if (animBody && typeof animBody === "object" && !Array.isArray(animBody)) {
            const animRecord = animBody as Record<string, unknown>;
            const soundEffects = animRecord["sound_effects"];
            if (soundEffects && typeof soundEffects === "object" && !Array.isArray(soundEffects)) {
              for (const ts of Object.keys(soundEffects)) {
                if (!/^\d+(?:\.\d+)?$/.test(ts)) {
                  errors.push(`Invalid non-numeric sound_effects key '${ts}' in ${rel} (${animKey})`);
                }
              }
            }
            const bones = animRecord["bones"];
            const molangVals: string[] = [];
            collectStrings(bones, molangVals);
            for (const expr of molangVals) {
              if (/\b(?:NaN|Infinity)\b/i.test(expr)) {
                errors.push(`Non-finite Molang literal in ${rel} (${animKey}): ${expr}`);
              }
              if (/\b\d+\.\d+\.\d+\b/.test(expr)) {
                errors.push(`Double-decimal numeric typo in Molang in ${rel} (${animKey}): ${expr}`);
              }
              if (!hasBalancedParentheses(expr)) {
                errors.push(`Unbalanced parentheses in Molang in ${rel} (${animKey}): ${expr}`);
              }
              if (/^\s*\+/.test(expr) || /[(*\/,?:=+\-]\s*\+/.test(expr)) {
                errors.push(`Illegal unary '+' in Molang in ${rel} (${animKey}): ${expr}`);
              }
            }
          }
        }
      }
    }
  }

  const soundDefs = parsedJson.get(path.join(opts.rpDir, "sounds/sound_definitions.json"));
  if (soundDefs) {
    const defs = soundDefs["sound_definitions"] as
      | Record<string, { sounds?: Array<string | { name?: string }> }>
      | undefined;
    if (defs) {
      for (const [soundId, def] of Object.entries(defs)) {
        for (const snd of def.sounds ?? []) {
          const ref = typeof snd === "string" ? snd : snd?.name;
          if (ref && !(await resolveSoundPath(opts.rpDir, ref))) {
            errors.push(`Missing sound "${ref}" referenced by sound_definitions.json (${soundId})`);
          }
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    rpBytes,
    permutationCount,
    maxBoneCount
  };
}

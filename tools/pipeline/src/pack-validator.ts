import fs from "node:fs/promises";
import path from "node:path";
import { MinecraftBlockTypes } from "@minecraft/vanilla-data";

const VALID_VANILLA_BLOCK_IDS = new Set<string>(Object.values(MinecraftBlockTypes));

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
  const traits = desc?.["traits"] as Record<string, unknown> | undefined;
  let count = 1;

  if (states) {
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
  }

  if (traits && typeof traits === "object") {
    const placementDir = traits["minecraft:placement_direction"] as
      | { enabled_states?: unknown }
      | undefined;
    if (placementDir && Array.isArray(placementDir.enabled_states)) {
      for (const stateName of placementDir.enabled_states) {
        if (stateName === "minecraft:cardinal_direction") {
          count *= 4;
        } else if (stateName === "minecraft:facing_direction") {
          count *= 6;
        }
      }
    }
    const placementPos = traits["minecraft:placement_position"] as
      | { enabled_states?: unknown }
      | undefined;
    if (placementPos && Array.isArray(placementPos.enabled_states)) {
      for (const stateName of placementPos.enabled_states) {
        if (stateName === "minecraft:block_face") {
          count *= 6;
        } else if (stateName === "minecraft:vertical_half") {
          count *= 2;
        }
      }
    }
  }

  return count;
}

function extractBlockIds(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      extractBlockIds(item, out);
    }
  } else if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (typeof rec["name"] === "string") {
      out.push(rec["name"]);
    }
  }
}

function validateVanillaBlockRefs(
  value: unknown,
  context: string,
  errors: string[]
): void {
  const ids: string[] = [];
  extractBlockIds(value, ids);
  for (const rawId of ids) {
    const id = rawId.trim();
    if (id.startsWith("minecraft:") && !VALID_VANILLA_BLOCK_IDS.has(id)) {
      errors.push(`Invalid vanilla Bedrock block ID '${id}' in ${context}`);
    }
  }
}

function inspectHudInputLocks(node: unknown, errors: string[]): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      inspectHudInputLocks(item, errors);
    }
    return;
  }
  if (!node || typeof node !== "object") {
    return;
  }
  const rec = node as Record<string, unknown>;
  if (rec["type"] === "edit_box") {
    errors.push('Input-locking control type "edit_box" prohibited in ui/hud_screen.json');
  }
  if (rec["absorbs_input"] === true) {
    errors.push('"absorbs_input": true prohibited in ui/hud_screen.json');
  }
  if (rec["always_accepts_input"] === true) {
    errors.push('"always_accepts_input": true prohibited in ui/hud_screen.json');
  }
  if (rec["focus_enabled"] === true) {
    errors.push('"focus_enabled": true prohibited on custom controls in ui/hud_screen.json');
  }
  for (const val of Object.values(rec)) {
    inspectHudInputLocks(val, errors);
  }
}

function normalizeMinecraftItemId(item: unknown): string {
  let raw: string | undefined;
  if (typeof item === "string") {
    raw = item;
  } else if (item && typeof item === "object" && typeof (item as { item?: unknown }).item === "string") {
    raw = (item as { item: string }).item;
  }
  if (!raw) return "";
  const clean = raw.trim().toLowerCase();
  return clean.includes(":") ? clean : `minecraft:${clean}`;
}

function isVanillaClockPattern(shaped: Record<string, unknown>): boolean {
  const pattern = shaped["pattern"];
  const key = shaped["key"] as Record<string, unknown> | undefined;
  if (
    !Array.isArray(pattern) ||
    pattern.length !== 3 ||
    !pattern.every((row) => typeof row === "string" && row.length === 3) ||
    !key ||
    typeof key !== "object"
  ) {
    return false;
  }
  const grid = pattern.map((row: string) =>
    [...row].map((ch) => (ch === " " ? "" : normalizeMinecraftItemId(key[ch])))
  );
  return (
    grid[0][0] === "" &&
    grid[0][1] === "minecraft:gold_ingot" &&
    grid[0][2] === "" &&
    grid[1][0] === "minecraft:gold_ingot" &&
    grid[1][1] === "minecraft:redstone" &&
    grid[1][2] === "minecraft:gold_ingot" &&
    grid[2][0] === "" &&
    grid[2][1] === "minecraft:gold_ingot" &&
    grid[2][2] === ""
  );
}

function validateMcstructureNbt(buf: Buffer, rel: string): string | null {
  if (buf.length < 5 || buf[0] !== 0x0a || buf[1] !== 0x00 || buf[2] !== 0x00) {
    return `Invalid .mcstructure Little-Endian NBT root header in ${rel} (expected 0x0a 0x00 0x00)`;
  }

  let offset = 3;
  const ensure = (n: number): void => {
    if (offset + n > buf.length) {
      throw new Error(`Unexpected EOF at offset ${offset}`);
    }
  };
  const readU8 = (): number => {
    ensure(1);
    const v = buf.readUInt8(offset);
    offset += 1;
    return v;
  };
  const readU16 = (): number => {
    ensure(2);
    const v = buf.readUInt16LE(offset);
    offset += 2;
    return v;
  };
  const readI32 = (): number => {
    ensure(4);
    const v = buf.readInt32LE(offset);
    offset += 4;
    return v;
  };
  const readString = (): string => {
    const len = readU16();
    ensure(len);
    const str = buf.toString("utf8", offset, offset + len);
    offset += len;
    return str;
  };

  const readPayload = (tagType: number): unknown => {
    switch (tagType) {
      case 1:
        ensure(1);
        offset += 1;
        return buf.readInt8(offset - 1);
      case 2:
        ensure(2);
        offset += 2;
        return buf.readInt16LE(offset - 2);
      case 3:
        return readI32();
      case 4:
        ensure(8);
        offset += 8;
        return Number(buf.readBigInt64LE(offset - 8));
      case 5:
        ensure(4);
        offset += 4;
        return buf.readFloatLE(offset - 4);
      case 6:
        ensure(8);
        offset += 8;
        return buf.readDoubleLE(offset - 8);
      case 7: {
        const len = readI32();
        if (len < 0) throw new Error(`Negative byte array length ${len}`);
        ensure(len);
        offset += len;
        return len;
      }
      case 8:
        return readString();
      case 9: {
        const elemType = readU8();
        const count = readI32();
        if (count < 0) throw new Error(`Negative list length ${count}`);
        const arr: unknown[] = [];
        for (let i = 0; i < count; i++) {
          arr.push(readPayload(elemType));
        }
        return arr;
      }
      case 10: {
        const obj: Record<string, unknown> = {};
        while (true) {
          const childType = readU8();
          if (childType === 0) break;
          const name = readString();
          obj[name] = readPayload(childType);
        }
        return obj;
      }
      case 11: {
        const len = readI32();
        if (len < 0) throw new Error(`Negative int array length ${len}`);
        ensure(len * 4);
        offset += len * 4;
        return len;
      }
      case 12: {
        const len = readI32();
        if (len < 0) throw new Error(`Negative long array length ${len}`);
        ensure(len * 8);
        offset += len * 8;
        return len;
      }
      default:
        throw new Error(`Unknown NBT tag type ${tagType}`);
    }
  };

  try {
    const root = readPayload(10) as Record<string, unknown>;
    if (typeof root["format_version"] !== "number") {
      return `Missing or non-numeric format_version tag in ${rel}`;
    }
    const size = root["size"];
    if (
      !Array.isArray(size) ||
      size.length !== 3 ||
      !size.every((dim) => typeof dim === "number" && Number.isInteger(dim) && dim > 0)
    ) {
      return `Missing or invalid size tag in ${rel} (expected 3 positive integers)`;
    }
    return null;
  } catch (err) {
    return `Malformed .mcstructure NBT in ${rel}: ${err instanceof Error ? err.message : String(err)}`;
  }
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

  // Block permutations, entities, biomes, features, feature_rules, recipes, spawn_rules, structures
  const bpEntityIds = new Set<string>();
  const definedFeatureIds = new Set<string>();

  for (const file of bpFiles) {
    const rel = path.relative(opts.bpDir, file).replace(/\\/g, "/");
    if (rel.startsWith("structures/") && rel.endsWith(".mcstructure")) {
      const buf = await fs.readFile(file);
      const nbtErr = validateMcstructureNbt(buf, rel);
      if (nbtErr) {
        errors.push(nbtErr);
      }
      continue;
    }

    const json = parsedJson.get(file);
    if (!json) {
      continue;
    }

    if (rel.startsWith("blocks/") && rel.endsWith(".json")) {
      permutationCount += computeBlockPermutations(json);
    }

    if (rel.startsWith("entities/") && rel.endsWith(".json")) {
      const ent = json["minecraft:entity"] as Record<string, unknown> | undefined;
      const desc = ent?.["description"] as Record<string, unknown> | undefined;
      if (typeof desc?.["identifier"] === "string" && desc["identifier"].length > 0) {
        bpEntityIds.add(desc["identifier"]);
      }
    }

    if (rel.startsWith("biomes/") && rel.endsWith(".biome.json")) {
      const biomeDef = json["minecraft:biome"] as Record<string, unknown> | undefined;
      const comps = biomeDef?.["components"] as Record<string, unknown> | undefined;
      const surfaceBuilder = comps?.["minecraft:surface_builder"] as
        | Record<string, unknown>
        | undefined;
      const builder = surfaceBuilder?.["builder"] as Record<string, unknown> | undefined;
      if (builder && typeof builder === "object") {
        for (const matKey of [
          "sea_floor_material",
          "foundation_material",
          "mid_material",
          "top_material",
          "sea_material"
        ]) {
          if (builder[matKey] !== undefined) {
            validateVanillaBlockRefs(
              builder[matKey],
              `${rel} (surface_builder.${matKey})`,
              errors
            );
          }
        }
      }
      const replaceBiomes = comps?.["minecraft:replace_biomes"] as
        | Record<string, unknown>
        | undefined;
      const replacements = replaceBiomes?.["replacements"];
      if (Array.isArray(replacements)) {
        for (const rep of replacements) {
          if (!rep || typeof rep !== "object") continue;
          const targets = (rep as Record<string, unknown>)["targets"];
          if (Array.isArray(targets)) {
            for (const target of targets) {
              if (typeof target === "string" && !target.includes(":")) {
                errors.push(
                  `Biome replace_biomes target '${target}' missing namespace prefix ':' in ${rel}`
                );
              }
            }
          }
        }
      }
    }

    if (rel.startsWith("features/") && rel.endsWith(".json")) {
      for (const [topKey, topVal] of Object.entries(json)) {
        if (topKey === "format_version" || !topVal || typeof topVal !== "object") {
          continue;
        }
        const desc = (topVal as Record<string, unknown>)["description"] as
          | Record<string, unknown>
          | undefined;
        if (typeof desc?.["identifier"] === "string" && desc["identifier"].length > 0) {
          definedFeatureIds.add(desc["identifier"]);
        }
      }

      const singleBlock = json["minecraft:single_block_feature"] as
        | Record<string, unknown>
        | undefined;
      if (singleBlock) {
        if (singleBlock["places_block"] !== undefined) {
          validateVanillaBlockRefs(
            singleBlock["places_block"],
            `${rel} (single_block_feature.places_block)`,
            errors
          );
        }
        if (singleBlock["may_replace"] !== undefined) {
          validateVanillaBlockRefs(
            singleBlock["may_replace"],
            `${rel} (single_block_feature.may_replace)`,
            errors
          );
        }
      }

      const treeFeature = json["minecraft:tree_feature"] as Record<string, unknown> | undefined;
      if (treeFeature) {
        const trunk = treeFeature["trunk"] as Record<string, unknown> | undefined;
        const trunkHeight = trunk?.["trunk_height"];
        const isValidRange =
          trunkHeight !== null &&
          typeof trunkHeight === "object" &&
          !Array.isArray(trunkHeight) &&
          typeof (trunkHeight as Record<string, unknown>)["range_min"] === "number" &&
          Number.isFinite((trunkHeight as Record<string, unknown>)["range_min"]) &&
          typeof (trunkHeight as Record<string, unknown>)["range_max"] === "number" &&
          Number.isFinite((trunkHeight as Record<string, unknown>)["range_max"]);
        if (!isValidRange) {
          errors.push(
            `Invalid tree_feature trunk.trunk_height in ${rel}; expected { range_min, range_max }`
          );
        }
        if (trunk?.["trunk_block"] !== undefined) {
          validateVanillaBlockRefs(
            trunk["trunk_block"],
            `${rel} (tree_feature.trunk.trunk_block)`,
            errors
          );
        }
        const canopy = treeFeature["canopy"] as Record<string, unknown> | undefined;
        if (canopy?.["leaf_block"] !== undefined) {
          validateVanillaBlockRefs(
            canopy["leaf_block"],
            `${rel} (tree_feature.canopy.leaf_block)`,
            errors
          );
        }
        for (const treeArrayKey of [
          "base_block",
          "may_grow_on",
          "may_replace",
          "may_grow_through"
        ]) {
          if (treeFeature[treeArrayKey] !== undefined) {
            validateVanillaBlockRefs(
              treeFeature[treeArrayKey],
              `${rel} (tree_feature.${treeArrayKey})`,
              errors
            );
          }
        }
      }

      const stf = json["minecraft:structure_template_feature"] as
        | Record<string, unknown>
        | undefined;
      if (stf) {
        const structName = stf["structure_name"];
        if (typeof structName !== "string" || structName.trim().length === 0) {
          errors.push(`Missing structure_name in structure_template_feature ${rel}`);
        } else {
          const clean = structName.trim();
          const candidates: string[] = [];
          if (clean.includes(":")) {
            const [ns, name] = clean.split(":", 2);
            candidates.push(
              path.join(opts.bpDir, `structures/${ns}/${name}.mcstructure`),
              path.join(opts.bpDir, `structures/${name}.mcstructure`)
            );
          } else {
            candidates.push(path.join(opts.bpDir, `structures/${clean}.mcstructure`));
          }
          let found = false;
          for (const cand of candidates) {
            if (await fileExists(cand)) {
              found = true;
              break;
            }
          }
          if (!found) {
            errors.push(`Missing structure "${structName}" referenced by ${rel}`);
          }
        }
      }
    }

    if (rel.startsWith("recipes/") && rel.endsWith(".json")) {
      const shaped = json["minecraft:recipe_shaped"] as Record<string, unknown> | undefined;
      if (shaped && isVanillaClockPattern(shaped)) {
        errors.push(`Shaped recipe in ${rel} collides with vanilla minecraft:clock pattern`);
      }
    }
  }

  for (const file of bpFiles) {
    const rel = path.relative(opts.bpDir, file).replace(/\\/g, "/");
    const json = parsedJson.get(file);
    if (!json) {
      continue;
    }

    if (rel.startsWith("feature_rules/") && rel.endsWith(".json")) {
      const fr = json["minecraft:feature_rules"] as Record<string, unknown> | undefined;
      const desc = fr?.["description"] as Record<string, unknown> | undefined;
      const placesFeature = desc?.["places_feature"];
      if (typeof placesFeature !== "string" || placesFeature.length === 0) {
        errors.push(`Missing places_feature in feature_rules ${rel}`);
      } else if (!definedFeatureIds.has(placesFeature)) {
        errors.push(
          `Feature rule ${rel} references unknown places_feature '${placesFeature}'`
        );
      }
    }

    if (rel.startsWith("spawn_rules/") && rel.endsWith(".json")) {
      const sr = json["minecraft:spawn_rules"] as Record<string, unknown> | undefined;
      const desc = sr?.["description"] as Record<string, unknown> | undefined;
      const id = desc?.["identifier"];
      const conditions = sr?.["conditions"];
      if (typeof id !== "string" || id.length === 0) {
        errors.push(`Spawn rule ${rel} missing description.identifier`);
      } else if (!bpEntityIds.has(id)) {
        errors.push(`Orphan spawn_rule ${rel}: identifier '${id}' does not match any BP entity`);
      }
      if (!Array.isArray(conditions) || conditions.length === 0) {
        errors.push(`Spawn rule ${rel} must have non-empty conditions`);
      }
    }
  }

  if (permutationCount >= maxPermutations) {
    errors.push(
      `Custom block permutations exceeded cap: ${permutationCount} >= ${maxPermutations}`
    );
  }

  // RP HUD input-lock check
  const hudScreenPath = path.join(opts.rpDir, "ui/hud_screen.json");
  const hudScreenJson = parsedJson.get(hudScreenPath);
  if (hudScreenJson) {
    inspectHudInputLocks(hudScreenJson, errors);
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

import fs from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";

export interface BiomeConfig {
  id: string;
  slug: string;
  displayName: string;
  dimension: string;
  replaces: string[];
  replaceAmount: number;
  noiseFrequencyScale: number;
  climate: {
    temperature: number;
    downfall: number;
    snowAccumulation: [number, number];
  };
  surface: {
    seaFloorDepth: number;
    seaFloorMaterial: string;
    foundationMaterial: string;
    midMaterial: string;
    topMaterial: string;
    seaMaterial: string;
  };
  tags: string[];
  colors: {
    fog: string;
    sky: string;
    water: string;
    waterOpacity: number;
    grassTint: string;
    foliageTint: string;
  };
  mapleTreeFeature: {
    trunkBlock: string;
    canopyBlock: string;
    trunkBaseHeight: number;
    trunkIntervals: number[];
    canopyHeight: number;
    scatterIterations: number;
  };
}

export interface BiomesFile {
  biomes: BiomeConfig[];
}

export interface BlockConfig {
  id: string;
  slug: string;
  displayName: string;
  theme: string;
  category: "nature" | "construction" | "items" | "equipment";
  destructSeconds: number;
  explosionResistance: number;
  lightEmission: number;
  lightDampening: number;
  sound: string;
  renderMethod: "opaque" | "alpha_test" | "blend";
  mapColor: string;
  rotatable: boolean;
  textureStyle:
    | "bark"
    | "foliage"
    | "planks"
    | "plaster"
    | "beam"
    | "shingles"
    | "lantern"
    | "workbench";
  palette: {
    primary: string;
    secondary: string;
    accent: string;
  };
}

export interface ThemesFile {
  namespace: string;
  themes: Record<string, { displayName: string; description: string }>;
  blocks: BlockConfig[];
}

interface ItemDefinition {
  id: string;
  slug: string;
  displayName: string;
  category: "equipment" | "items";
  maxStackSize: number;
  handEquipped: boolean;
  throwable?: {
    projectileEntity: string;
  };
}

const NAMESPACE = "livingrealms";
const FORMAT_VERSION = "1.21.110";
const FEATURE_FORMAT_VERSION = "1.13.0";
const TREE_FEATURE_FORMAT_VERSION = "1.20.30";
const MAX_PERMUTATIONS = 500;
const SLUG_PATTERN = /^[a-z0-9_]+$/;
const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

const M1_ITEMS: ItemDefinition[] = [
  {
    id: `${NAMESPACE}:poke_ball`,
    slug: "poke_ball",
    displayName: "Poke Ball",
    category: "equipment",
    maxStackSize: 16,
    handEquipped: false,
    throwable: {
      projectileEntity: `${NAMESPACE}:poke_ball_projectile`
    }
  },
  {
    id: `${NAMESPACE}:party_roster`,
    slug: "party_roster",
    displayName: "Party Roster",
    category: "equipment",
    maxStackSize: 1,
    handEquipped: true
  },
  {
    id: `${NAMESPACE}:coop_guidebook`,
    slug: "coop_guidebook",
    displayName: "Co-op Guidebook",
    category: "equipment",
    maxStackSize: 1,
    handEquipped: true
  },
  {
    id: `${NAMESPACE}:leather_backpack`,
    slug: "leather_backpack",
    displayName: "Leather Backpack",
    category: "equipment",
    maxStackSize: 1,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:magnet_chip`,
    slug: "magnet_chip",
    displayName: "Magnet Chip",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:mystery_egg`,
    slug: "mystery_egg",
    displayName: "Mystery Egg",
    category: "items",
    maxStackSize: 1,
    handEquipped: false
  }
];

function assertNoEmoji(text: string, context: string): void {
  if (EMOJI_PATTERN.test(text)) {
    throw new Error(`Unicode emoji detected in ${context}; emojis are strictly forbidden.`);
  }
}

function assertNamespacedId(id: string, context: string): void {
  if (!id.startsWith(`${NAMESPACE}:`)) {
    throw new Error(`${context} must use '${NAMESPACE}:' namespace, got '${id}'.`);
  }
}

function assertValidSlug(slug: string, id: string, context: string): void {
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error(
      `${context} slug '${slug}' must match ${SLUG_PATTERN.source} (lowercase alphanumeric/underscore).`
    );
  }
  if (id !== `${NAMESPACE}:${slug}`) {
    throw new Error(`${context} id '${id}' must match slug '${NAMESPACE}:${slug}'.`);
  }
}

async function writeJson(filePath: string, data: unknown): Promise<void> {
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  assertNoEmoji(serialized, filePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, serialized, "utf8");
}

async function writeText(filePath: string, text: string): Promise<void> {
  assertNoEmoji(text, filePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, text, "utf8");
}

function parseHexColor(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Invalid hex color '${hex}'`);
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ];
}

function hash2D(x: number, y: number, seed: number): number {
  let n = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  n = (n ^ (n >>> 13)) * 1274126177;
  n = n ^ (n >>> 16);
  return (n >>> 0) / 4294967295;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function shadeColor(rgb: [number, number, number], delta: number): [number, number, number] {
  return [clampByte(rgb[0] + delta), clampByte(rgb[1] + delta), clampByte(rgb[2] + delta)];
}

function setPixel(
  png: PNG,
  x: number,
  y: number,
  rgba: [number, number, number, number]
): void {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return;
  const idx = (png.width * y + x) << 2;
  png.data[idx] = rgba[0];
  png.data[idx + 1] = rgba[1];
  png.data[idx + 2] = rgba[2];
  png.data[idx + 3] = rgba[3];
}

function buildBlockPng(block: BlockConfig, seed: number): Buffer {
  const png = new PNG({ width: 16, height: 16 });
  const primary = parseHexColor(block.palette.primary);
  const secondary = parseHexColor(block.palette.secondary);
  const accent = parseHexColor(block.palette.accent);

  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const noise = (hash2D(x, y, seed) - 0.5) * 18;
      let rgb: [number, number, number] = primary;
      let alpha = 255;

      switch (block.textureStyle) {
        case "bark": {
          const ridge = (x + Math.floor(hash2D(0, y, seed) * 2)) % 4 === 0;
          const highlight = x % 4 === 2 && y % 5 === 1;
          rgb = ridge ? secondary : highlight ? accent : primary;
          break;
        }
        case "foliage": {
          const r = hash2D(x, y, seed + 7);
          if (r < 0.16 && (x === 0 || x === 15 || y === 0 || y === 15 || r < 0.08)) {
            alpha = 0;
          } else if (r > 0.78) {
            rgb = accent;
          } else if (r < 0.38) {
            rgb = secondary;
          } else {
            rgb = primary;
          }
          break;
        }
        case "planks": {
          const seam = y === 0 || y === 4 || y === 8 || y === 12;
          const vertSeam =
            (y < 4 && x === 7) ||
            (y >= 4 && y < 8 && x === 13) ||
            (y >= 8 && y < 12 && x === 4) ||
            (y >= 12 && x === 10);
          rgb = seam || vertSeam ? secondary : hash2D(x, y, seed) > 0.72 ? accent : primary;
          break;
        }
        case "plaster": {
          const edge = x === 0 || y === 0 || x === 15 || y === 15;
          const speck = hash2D(x, y, seed + 19);
          rgb = edge ? secondary : speck > 0.8 ? accent : speck < 0.15 ? secondary : primary;
          break;
        }
        case "beam": {
          const outer = x < 3 || x > 12 || y < 3 || y > 12;
          const diag = Math.abs(x - y) <= 1 && x >= 3 && x <= 12;
          if (outer || diag) {
            rgb = (x + y) % 5 === 0 ? secondary : primary;
          } else {
            rgb = accent;
          }
          break;
        }
        case "shingles": {
          const row = Math.floor(y / 4);
          const offset = (row % 2) * 4;
          const hSeam = y % 4 === 3;
          const vSeam = (x + offset) % 8 === 0;
          const edgeTop = y % 4 === 0;
          rgb = hSeam || vSeam ? secondary : edgeTop ? accent : primary;
          break;
        }
        case "lantern": {
          const frame =
            x <= 2 || x >= 13 || y <= 2 || y >= 13 || x === 7 || x === 8;
          const core = x >= 5 && x <= 10 && y >= 5 && y <= 10;
          rgb = frame ? primary : core ? accent : secondary;
          break;
        }
        case "workbench": {
          const border = x === 0 || x === 15 || y === 0 || y === 15;
          const blueprint = x >= 4 && x <= 11 && y >= 4 && y <= 11;
          const blueprintLine =
            blueprint && (x === 6 || y === 7 || (x === 9 && y >= 5 && y <= 9));
          rgb = border
            ? secondary
            : blueprintLine
              ? secondary
              : blueprint
                ? accent
                : primary;
          break;
        }
        default: {
          const exhaustive: never = block.textureStyle;
          throw new Error(`Unsupported textureStyle '${String(exhaustive)}' for block '${block.id}'.`);
        }
      }

      const shaded = shadeColor(rgb, alpha === 0 ? 0 : noise);
      setPixel(png, x, y, [shaded[0], shaded[1], shaded[2], alpha]);
    }
  }

  return PNG.sync.write(png);
}

function buildItemPng(slug: string): Buffer {
  const png = new PNG({ width: 16, height: 16 });

  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      let rgba: [number, number, number, number] = [0, 0, 0, 0];

      if (slug === "poke_ball") {
        const dx = x - 7.5;
        const dy = y - 7.5;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= 6.2) {
          if (dist >= 5.1) {
            rgba = [28, 28, 34, 255];
          } else if (Math.abs(dy) <= 1.2) {
            rgba = Math.abs(dx) <= 1.8 ? [242, 244, 248, 255] : [28, 28, 34, 255];
          } else if (dy < 0) {
            rgba = dx < -1 && dy < -1 ? [242, 92, 92, 255] : [206, 42, 42, 255];
          } else {
            rgba = dy > 2 ? [216, 220, 226, 255] : [245, 246, 248, 255];
          }
        }
      } else if (slug === "party_roster") {
        if (x >= 3 && x <= 12 && y >= 2 && y <= 13) {
          const border = x === 3 || x === 12 || y === 2 || y === 13;
          const spine = x === 4;
          const pip =
            (x === 7 || x === 10) && (y === 5 || y === 8 || y === 11);
          rgba = border
            ? [62, 40, 24, 255]
            : spine
              ? [112, 72, 42, 255]
              : pip
                ? [222, 68, 58, 255]
                : [232, 218, 188, 255];
        }
      } else if (slug === "coop_guidebook") {
        if (x >= 3 && x <= 13 && y >= 2 && y <= 13) {
          const border = x === 3 || x === 13 || y === 2 || y === 13;
          const spine = x === 4;
          const emblem =
            x >= 7 && x <= 10 && y >= 6 && y <= 9 && (x === 8 || y === 7);
          rgba = border
            ? [86, 26, 22, 255]
            : spine
              ? [218, 168, 62, 255]
              : emblem
                ? [245, 206, 92, 255]
                : [158, 46, 38, 255];
        }
      } else if (slug === "leather_backpack") {
        if (x >= 3 && x <= 12 && y >= 3 && y <= 13) {
          const border = x === 3 || x === 12 || y === 3 || y === 13;
          const flap = y === 7;
          const buckle = x >= 7 && x <= 8 && y >= 7 && y <= 8;
          const pocket = x >= 5 && x <= 10 && y >= 9 && y <= 12;
          rgba = border
            ? [78, 44, 24, 255]
            : buckle
              ? [226, 184, 72, 255]
              : flap
                ? [92, 54, 30, 255]
                : pocket
                  ? [164, 102, 56, 255]
                  : [138, 82, 42, 255];
        }
      } else if (slug === "magnet_chip") {
        if (x >= 2 && x <= 13 && y >= 2 && y <= 13) {
          const border = x === 2 || x === 13 || y === 2 || y === 13;
          const uTop = y >= 4 && y <= 6 && (x <= 6 || x >= 9);
          const uMid = y >= 7 && y <= 10 && (x === 5 || x === 6 || x === 9 || x === 10);
          const uBase = y === 11 && x >= 5 && x <= 10;
          if (border) {
            rgba = [184, 134, 48, 255];
          } else if (uTop && x <= 6) {
            rgba = [214, 54, 54, 255];
          } else if (uTop && x >= 9) {
            rgba = [54, 110, 214, 255];
          } else if (uMid || uBase) {
            rgba = [196, 204, 214, 255];
          } else {
            rgba = [42, 92, 68, 255];
          }
        }
      } else if (slug === "mystery_egg") {
        const dx = (x - 7.5) / 4.5;
        const dy = (y - 8.2) / 5.8;
        const r = dx * dx + dy * dy;
        if (r <= 1.0) {
          const spot =
            (x === 6 && y === 6) ||
            (x === 9 && y === 7) ||
            (x === 7 && y === 10) ||
            (x === 10 && y === 11);
          rgba =
            r >= 0.78
              ? [178, 152, 114, 255]
              : spot
                ? [218, 158, 54, 255]
                : [246, 236, 210, 255];
        }
      }

      setPixel(png, x, y, rgba);
    }
  }

  return PNG.sync.write(png);
}

function buildBackpackEntityPng(): Buffer {
  // Exact 32x32 box-UV atlas matching leather_backpack_prop.geo.json cubes:
  // - body [8,8,5] at uv [0,0] -> x=[0..25], y=[0..12]
  // - flap [8,2,5] at uv [0,13] -> x=[0..25], y=[13..19]
  // - pocket [6,5,1] at uv [0,20] -> x=[0..13], y=[20..25]
  // - buckle [2,2,1] at uv [14,20] -> x=[14..19], y=[20..22]
  const png = new PNG({ width: 32, height: 32 });
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const noise = (hash2D(x, y, 101) - 0.5) * 12;
      let rgb: [number, number, number] = [138, 82, 42];
      const inBuckle = x >= 14 && x <= 19 && y >= 20 && y <= 22;
      const inPocket = x <= 13 && y >= 20 && y <= 25;
      const inFlap = x <= 25 && y >= 13 && y <= 19;
      if (inBuckle) {
        rgb = [222, 180, 68];
      } else if (inPocket) {
        const edge = x === 0 || x === 13 || y === 20 || y === 25;
        rgb = edge ? [94, 54, 28] : [164, 102, 56];
      } else if (inFlap) {
        const stitch = y === 18 || y === 19;
        rgb = stitch ? [84, 48, 24] : [112, 66, 34];
      } else {
        const seam = x % 8 === 0 || y % 8 === 0;
        rgb = seam ? [88, 50, 26] : [138, 82, 42];
      }
      const shaded = shadeColor(rgb, noise);
      setPixel(png, x, y, [shaded[0], shaded[1], shaded[2], 255]);
    }
  }
  return PNG.sync.write(png);
}

function buildPokeBallEntityPng(): Buffer {
  // Exact 16x16 box-UV layout for [4,4,4] cube at uv [0,0]:
  // - Top (+Y): x=[4..7], y=[0..3] -> red
  // - Bottom (-Y): x=[8..11], y=[0..3] -> white
  // - Sides (R=[0..3], F=[4..7], L=[8..11], B=[12..15]), y=[4..7]:
  //   y=4 -> red, y=5 -> black band (front x=[5..6] white button), y=6..7 -> white
  const png = new PNG({ width: 16, height: 16 });
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      let rgb: [number, number, number] = [242, 242, 245];
      if (y <= 3) {
        rgb = x >= 4 && x <= 7 ? [208, 44, 44] : [242, 242, 245];
      } else if (y === 4) {
        rgb = [208, 44, 44];
      } else if (y === 5) {
        rgb = x >= 5 && x <= 6 ? [246, 248, 250] : [30, 30, 36];
      } else if (y <= 7) {
        rgb = x >= 5 && x <= 6 && y === 6 ? [220, 224, 230] : [242, 242, 245];
      }
      setPixel(png, x, y, [rgb[0], rgb[1], rgb[2], 255]);
    }
  }
  return PNG.sync.write(png);
}

export async function compilePalettes(opts: {
  biomesPath: string;
  themesPath: string;
  bpOutDir: string;
  rpOutDir: string;
}): Promise<{ biomeCount: number; blockCount: number; permutationCount: number }> {
  const biomesRaw = await fs.readFile(opts.biomesPath, "utf8");
  const themesRaw = await fs.readFile(opts.themesPath, "utf8");
  assertNoEmoji(biomesRaw, opts.biomesPath);
  assertNoEmoji(themesRaw, opts.themesPath);

  const biomesData = JSON.parse(biomesRaw) as BiomesFile;
  const themesData = JSON.parse(themesRaw) as ThemesFile;

  if (!Array.isArray(biomesData.biomes) || biomesData.biomes.length === 0) {
    throw new Error("config/biomes.json must contain at least one biome.");
  }
  if (themesData.namespace !== NAMESPACE) {
    throw new Error(
      `config/themes.json namespace must be '${NAMESPACE}', got '${String(themesData.namespace)}'.`
    );
  }
  if (!Array.isArray(themesData.blocks) || themesData.blocks.length === 0) {
    throw new Error("config/themes.json must contain at least one block.");
  }

  // Pre-flight validation before emitting any files so invalid configs never leave partial output
  const seenBiomeIds = new Set<string>();
  const seenBiomeSlugs = new Set<string>();
  for (const biome of biomesData.biomes) {
    assertNamespacedId(biome.id, "Biome id");
    assertValidSlug(biome.slug, biome.id, "Biome");
    if (seenBiomeIds.has(biome.id) || seenBiomeSlugs.has(biome.slug)) {
      throw new Error(`Duplicate biome definition '${biome.id}'.`);
    }
    seenBiomeIds.add(biome.id);
    seenBiomeSlugs.add(biome.slug);

    if (!Array.isArray(biome.replaces) || biome.replaces.length === 0) {
      throw new Error(`Biome '${biome.id}' must specify at least one replace_biomes target.`);
    }
    for (const target of biome.replaces) {
      if (!/^(?:[a-z0-9_]+:)?[a-z0-9_]+$/.test(target)) {
        throw new Error(
          `replace_biomes target '${target}' must be a valid biome identifier.`
        );
      }
    }
    if (!Array.isArray(biome.tags) || biome.tags.length === 0) {
      throw new Error(`Biome '${biome.id}' must define at least one tag.`);
    }
    parseHexColor(biome.colors.fog);
    parseHexColor(biome.colors.sky);
    parseHexColor(biome.colors.water);
    parseHexColor(biome.colors.grassTint);
    parseHexColor(biome.colors.foliageTint);
  }

  const seenBlockIds = new Set<string>();
  const seenBlockSlugs = new Set<string>();
  let plannedPermutations = 0;
  for (const block of themesData.blocks) {
    assertNamespacedId(block.id, "Block id");
    assertValidSlug(block.slug, block.id, "Block");
    if (seenBlockIds.has(block.id) || seenBlockSlugs.has(block.slug)) {
      throw new Error(`Duplicate block definition '${block.id}'.`);
    }
    seenBlockIds.add(block.id);
    seenBlockSlugs.add(block.slug);

    if (!Number.isInteger(block.lightEmission) || block.lightEmission < 0 || block.lightEmission > 15) {
      throw new Error(`Block '${block.id}' lightEmission must be an integer in 0..15.`);
    }
    if (!Number.isInteger(block.lightDampening) || block.lightDampening < 0 || block.lightDampening > 15) {
      throw new Error(`Block '${block.id}' lightDampening must be an integer in 0..15.`);
    }
    parseHexColor(block.mapColor);
    parseHexColor(block.palette.primary);
    parseHexColor(block.palette.secondary);
    parseHexColor(block.palette.accent);
    plannedPermutations += block.rotatable ? 4 : 1;
  }

  if (plannedPermutations >= MAX_PERMUTATIONS) {
    throw new Error(
      `Block permutation count ${plannedPermutations} exceeds safe budget (< ${MAX_PERMUTATIONS}).`
    );
  }

  let permutationCount = 0;
  const langLines: string[] = [];

  // 1. Compile Biomes (BP + RP Client Biome + Fog + Features + Feature Rules)
  for (const biome of biomesData.biomes) {

    const bpBiome = {
      format_version: FORMAT_VERSION,
      "minecraft:biome": {
        description: {
          identifier: biome.id
        },
        components: {
          "minecraft:climate": {
            downfall: biome.climate.downfall,
            snow_accumulation: biome.climate.snowAccumulation,
            temperature: biome.climate.temperature
          },
          "minecraft:surface_builder": {
            builder: {
              type: "minecraft:overworld",
              sea_floor_depth: biome.surface.seaFloorDepth,
              sea_floor_material: biome.surface.seaFloorMaterial,
              foundation_material: biome.surface.foundationMaterial,
              mid_material: biome.surface.midMaterial,
              top_material: biome.surface.topMaterial,
              sea_material: biome.surface.seaMaterial
            }
          },
          "minecraft:replace_biomes": {
            replacements: [
              {
                dimension: biome.dimension,
                targets: biome.replaces.map((t) => (t.includes(":") ? t : `minecraft:${t}`)),
                amount: biome.replaceAmount,
                noise_frequency_scale: biome.noiseFrequencyScale
              }
            ]
          },
          "minecraft:tags": {
            tags: biome.tags
          }
        }
      }
    };
    await writeJson(path.join(opts.bpOutDir, `biomes/${biome.slug}.biome.json`), bpBiome);

    const fogId = `${NAMESPACE}:fog_${biome.slug}`;
    const rpFog = {
      format_version: "1.16.100",
      "minecraft:fog_settings": {
        description: {
          identifier: fogId
        },
        distance: {
          air: {
            fog_start: 0.65,
            fog_end: 1.0,
            fog_color: biome.colors.fog,
            render_distance_type: "render"
          }
        }
      }
    };
    await writeJson(path.join(opts.rpOutDir, `fogs/${biome.slug}.json`), rpFog);

    const rpClientBiome = {
      format_version: FORMAT_VERSION,
      "minecraft:client_biome": {
        description: {
          identifier: biome.id
        },
        components: {
          "minecraft:fog_appearance": {
            fog_identifier: fogId
          },
          "minecraft:sky_color": {
            sky_color: biome.colors.sky
          },
          "minecraft:water_appearance": {
            surface_color: biome.colors.water,
            surface_opacity: biome.colors.waterOpacity
          },
          "minecraft:grass_appearance": {
            color: biome.colors.grassTint
          },
          "minecraft:foliage_appearance": {
            color: biome.colors.foliageTint
          }
        }
      }
    };
    await writeJson(
      path.join(opts.rpOutDir, `biomes/${biome.slug}.client_biome.json`),
      rpClientBiome
    );

    // Features for Maple Trees
    const trunkFeature = {
      format_version: FEATURE_FORMAT_VERSION,
      "minecraft:single_block_feature": {
        description: {
          identifier: `${NAMESPACE}:maple_tree_trunk_feature`
        },
        places_block: biome.mapleTreeFeature.trunkBlock,
        enforce_survivability_rules: false,
        enforce_placement_rules: false,
        may_replace: ["minecraft:air"]
      }
    };
    await writeJson(
      path.join(opts.bpOutDir, "features/maple_tree_trunk_feature.json"),
      trunkFeature
    );

    const canopyFeature = {
      format_version: FEATURE_FORMAT_VERSION,
      "minecraft:single_block_feature": {
        description: {
          identifier: `${NAMESPACE}:maple_tree_canopy_feature`
        },
        places_block: biome.mapleTreeFeature.canopyBlock,
        enforce_survivability_rules: false,
        enforce_placement_rules: false,
        may_replace: ["minecraft:air"]
      }
    };
    await writeJson(
      path.join(opts.bpOutDir, "features/maple_tree_canopy_feature.json"),
      canopyFeature
    );

    const treeFeatureId = `${NAMESPACE}:${biome.slug}_tree_feature`;
    const treeFeature = {
      format_version: TREE_FEATURE_FORMAT_VERSION,
      "minecraft:tree_feature": {
        description: {
          identifier: treeFeatureId
        },
        trunk: {
          trunk_height: {
            range_min: Math.max(1, biome.mapleTreeFeature.trunkBaseHeight),
            range_max: Math.max(
              Math.max(1, biome.mapleTreeFeature.trunkBaseHeight),
              biome.mapleTreeFeature.trunkBaseHeight +
                biome.mapleTreeFeature.trunkIntervals.reduce((a, b) => a + b, 0)
            )
          },
          trunk_block: {
            name: biome.mapleTreeFeature.trunkBlock
          }
        },
        canopy: {
          canopy_offset: {
            min: -3,
            max: 0
          },
          min_width: 1,
          canopy_slope: {
            rise: 1,
            run: 2
          },
          leaf_block: biome.mapleTreeFeature.canopyBlock,
          variation_chance: [
            { numerator: 1, denominator: 2 },
            { numerator: 1, denominator: 2 },
            { numerator: 1, denominator: 3 },
            { numerator: 1, denominator: 4 }
          ]
        },
        base_block: ["minecraft:dirt", "minecraft:grass_block"],
        may_grow_on: ["minecraft:dirt", "minecraft:grass_block", "minecraft:podzol"],
        may_replace: ["minecraft:air", biome.mapleTreeFeature.canopyBlock],
        may_grow_through: ["minecraft:dirt", "minecraft:grass_block"]
      }
    };
    await writeJson(
      path.join(opts.bpOutDir, `features/${biome.slug}_tree_feature.json`),
      treeFeature
    );

    const treeRule = {
      format_version: FEATURE_FORMAT_VERSION,
      "minecraft:feature_rules": {
        description: {
          identifier: `${NAMESPACE}:${biome.slug}_trees_rule`,
          places_feature: treeFeatureId
        },
        conditions: {
          placement_pass: "surface_pass",
          "minecraft:biome_filter": [
            {
              test: "has_biome_tag",
              operator: "==",
              value: biome.id
            }
          ]
        },
        distribution: {
          iterations: biome.mapleTreeFeature.scatterIterations,
          x: {
            distribution: "uniform",
            extent: [0, 16]
          },
          y: "query.heightmap(variable.worldx, variable.worldz)",
          z: {
            distribution: "uniform",
            extent: [0, 16]
          }
        }
      }
    };
    await writeJson(
      path.join(opts.bpOutDir, `feature_rules/${biome.slug}_trees_rule.json`),
      treeRule
    );

    langLines.push(`biome.${biome.id}.name=${biome.displayName}`);
  }

  // 2. Compile Blocks (BP blocks + RP terrain textures + blocks.json)
  const terrainTextureData: Record<string, { textures: string }> = {};
  const rpBlocksJson: Record<string, unknown> = {
    format_version: "1.21.40"
  };

  for (let i = 0; i < themesData.blocks.length; i++) {
    const block = themesData.blocks[i];
    assertNamespacedId(block.id, "Block id");
    const textureKey = `${NAMESPACE}_${block.slug}`;

    const blockComponents: Record<string, unknown> = {
      "minecraft:geometry": "minecraft:geometry.full_block",
      "minecraft:destructible_by_mining": {
        seconds_to_destroy: block.destructSeconds
      },
      "minecraft:destructible_by_explosion": {
        explosion_resistance: block.explosionResistance
      },
      "minecraft:light_dampening": block.lightDampening,
      "minecraft:map_color": block.mapColor,
      "minecraft:material_instances": {
        "*": {
          texture: textureKey,
          render_method: block.renderMethod
        }
      }
    };

    if (block.lightEmission > 0) {
      blockComponents["minecraft:light_emission"] = block.lightEmission;
    }

    const blockDescription: Record<string, unknown> = {
      identifier: block.id,
      menu_category: {
        category: block.category
      }
    };

    const blockRoot: Record<string, unknown> = {
      description: blockDescription,
      components: blockComponents
    };

    if (block.rotatable) {
      blockDescription.traits = {
        "minecraft:placement_direction": {
          enabled_states: ["minecraft:cardinal_direction"]
        }
      };
      blockRoot.permutations = [
        {
          condition: "q.block_state('minecraft:cardinal_direction') == 'north'",
          components: { "minecraft:transformation": { rotation: [0, 0, 0] } }
        },
        {
          condition: "q.block_state('minecraft:cardinal_direction') == 'south'",
          components: { "minecraft:transformation": { rotation: [0, 180, 0] } }
        },
        {
          condition: "q.block_state('minecraft:cardinal_direction') == 'west'",
          components: { "minecraft:transformation": { rotation: [0, 90, 0] } }
        },
        {
          condition: "q.block_state('minecraft:cardinal_direction') == 'east'",
          components: { "minecraft:transformation": { rotation: [0, 270, 0] } }
        }
      ];
      permutationCount += 4;
    } else {
      permutationCount += 1;
    }

    await writeJson(path.join(opts.bpOutDir, `blocks/${block.slug}.json`), {
      format_version: FORMAT_VERSION,
      "minecraft:block": blockRoot
    });

    const pngBuf = buildBlockPng(block, i + 1);
    const texRelPath = `textures/blocks/${block.slug}`;
    const texAbsPath = path.join(opts.rpOutDir, `${texRelPath}.png`);
    await fs.mkdir(path.dirname(texAbsPath), { recursive: true });
    await fs.writeFile(texAbsPath, pngBuf);

    terrainTextureData[textureKey] = { textures: texRelPath };
    rpBlocksJson[block.id] = {
      textures: textureKey,
      sound: block.sound
    };

    langLines.push(`tile.${block.id}.name=${block.displayName}`);
  }

  if (permutationCount >= MAX_PERMUTATIONS) {
    throw new Error(
      `Block permutation count ${permutationCount} exceeds safe budget (< ${MAX_PERMUTATIONS}).`
    );
  }

  await writeJson(path.join(opts.rpOutDir, "textures/terrain_texture.json"), {
    resource_pack_name: "living_realms_rp",
    texture_name: "atlas.terrain",
    padding: 8,
    num_mip_levels: 4,
    texture_data: terrainTextureData
  });
  await writeJson(path.join(opts.rpOutDir, "blocks.json"), rpBlocksJson);

  // 3. Compile Core M1 Items & RP Item Textures
  const itemTextureData: Record<string, { textures: string }> = {};
  for (const item of M1_ITEMS) {
    const textureKey = `${NAMESPACE}_${item.slug}`;
    const itemComponents: Record<string, unknown> = {
      "minecraft:icon": {
        textures: {
          default: textureKey
        }
      },
      "minecraft:max_stack_size": item.maxStackSize,
      "minecraft:hand_equipped": item.handEquipped
    };

    if (item.throwable) {
      itemComponents["minecraft:throwable"] = {
        do_swing_animation: true,
        launch_power_scale: 1.0,
        max_draw_duration: 0.0,
        min_draw_duration: 0.0,
        scale_power_by_draw_duration: false
      };
      itemComponents["minecraft:projectile"] = {
        projectile_entity: item.throwable.projectileEntity,
        minimum_critical_power: 1.25
      };
    }

    await writeJson(path.join(opts.bpOutDir, `items/${item.slug}.json`), {
      format_version: FORMAT_VERSION,
      "minecraft:item": {
        description: {
          identifier: item.id,
          menu_category: {
            category: item.category
          }
        },
        components: itemComponents
      }
    });

    const itemPng = buildItemPng(item.slug);
    const itemTexRel = `textures/items/${item.slug}`;
    const itemTexAbs = path.join(opts.rpOutDir, `${itemTexRel}.png`);
    await fs.mkdir(path.dirname(itemTexAbs), { recursive: true });
    await fs.writeFile(itemTexAbs, itemPng);
    itemTextureData[textureKey] = { textures: itemTexRel };

    langLines.push(`item.${item.id}.name=${item.displayName}`);
  }

  await writeJson(path.join(opts.rpOutDir, "textures/item_texture.json"), {
    resource_pack_name: "living_realms_rp",
    texture_name: "atlas.items",
    texture_data: itemTextureData
  });

  // 4. Compile Entities (BP + RP Models, Client Entities, Textures, Render Controllers)
  await writeJson(path.join(opts.bpOutDir, "entities/poke_ball_projectile.json"), {
    format_version: FORMAT_VERSION,
    "minecraft:entity": {
      description: {
        identifier: `${NAMESPACE}:poke_ball_projectile`,
        is_spawnable: false,
        is_summonable: true,
        is_experimental: false
      },
      components: {
        "minecraft:collision_box": {
          width: 0.25,
          height: 0.25
        },
        "minecraft:projectile": {
          on_hit: {
            impact_damage: {
              damage: 0,
              knockback: false
            },
            remove_on_hit: {}
          },
          power: 1.5,
          gravity: 0.05,
          inertia: 0.99,
          uncertainty_base: 1.0,
          uncertainty_multiplier: 0.0
        },
        "minecraft:physics": {
          has_gravity: true,
          has_collision: true
        },
        "minecraft:pushable": {
          is_pushable: false,
          is_pushable_by_piston: true
        }
      }
    }
  });

  await writeJson(path.join(opts.bpOutDir, "entities/leather_backpack_prop.json"), {
    format_version: FORMAT_VERSION,
    "minecraft:entity": {
      description: {
        identifier: `${NAMESPACE}:leather_backpack_prop`,
        is_spawnable: false,
        is_summonable: true,
        is_experimental: false
      },
      components: {
        "minecraft:collision_box": {
          width: 0.6,
          height: 0.6
        },
        "minecraft:health": {
          value: 10,
          max: 10
        },
        "minecraft:inventory": {
          inventory_size: 18,
          container_type: "container",
          can_be_siphoned_from: false,
          private: false
        },
        "minecraft:knockback_resistance": {
          value: 1.0
        },
        "minecraft:nameable": {
          allow_name_tag_renaming: true,
          always_show: false
        },
        "minecraft:physics": {
          has_gravity: true,
          has_collision: true
        },
        "minecraft:pushable": {
          is_pushable: false,
          is_pushable_by_piston: false
        }
      }
    }
  });

  langLines.push(`entity.${NAMESPACE}:leather_backpack_prop.name=Leather Backpack`);
  langLines.push(`entity.${NAMESPACE}:poke_ball_projectile.name=Poke Ball`);

  // Entity textures
  const bpPropTexAbs = path.join(
    opts.rpOutDir,
    "textures/entity/leather_backpack_prop.png"
  );
  await fs.mkdir(path.dirname(bpPropTexAbs), { recursive: true });
  await fs.writeFile(bpPropTexAbs, buildBackpackEntityPng());

  const pbProjTexAbs = path.join(
    opts.rpOutDir,
    "textures/entity/poke_ball_projectile.png"
  );
  await fs.mkdir(path.dirname(pbProjTexAbs), { recursive: true });
  await fs.writeFile(pbProjTexAbs, buildPokeBallEntityPng());

  // Entity geometries
  await writeJson(
    path.join(opts.rpOutDir, "models/entity/leather_backpack_prop.geo.json"),
    {
      format_version: "1.12.0",
      "minecraft:geometry": [
        {
          description: {
            identifier: `geometry.${NAMESPACE}.leather_backpack_prop`,
            texture_width: 32,
            texture_height: 32,
            visible_bounds_width: 1.5,
            visible_bounds_height: 1.5,
            visible_bounds_offset: [0, 0.5, 0]
          },
          bones: [
            {
              name: "body",
              pivot: [0, 0, 0],
              cubes: [
                { origin: [-4, 0, -3], size: [8, 8, 5], uv: [0, 0] },
                { origin: [-4, 8, -3], size: [8, 2, 5], uv: [0, 13] },
                { origin: [-3, 1, -4], size: [6, 5, 1], uv: [0, 20] },
                { origin: [-1, 7, -4], size: [2, 2, 1], uv: [14, 20] }
              ]
            }
          ]
        }
      ]
    }
  );

  await writeJson(
    path.join(opts.rpOutDir, "models/entity/poke_ball_projectile.geo.json"),
    {
      format_version: "1.12.0",
      "minecraft:geometry": [
        {
          description: {
            identifier: `geometry.${NAMESPACE}.poke_ball_projectile`,
            texture_width: 16,
            texture_height: 16,
            visible_bounds_width: 1.0,
            visible_bounds_height: 1.0,
            visible_bounds_offset: [0, 0.25, 0]
          },
          bones: [
            {
              name: "ball",
              pivot: [0, 2, 0],
              cubes: [{ origin: [-2, 0, -2], size: [4, 4, 4], uv: [0, 0] }]
            }
          ]
        }
      ]
    }
  );

  // Client entities & render controllers
  for (const entitySlug of ["leather_backpack_prop", "poke_ball_projectile"]) {
    await writeJson(path.join(opts.rpOutDir, `entity/${entitySlug}.entity.json`), {
      format_version: "1.10.0",
      "minecraft:client_entity": {
        description: {
          identifier: `${NAMESPACE}:${entitySlug}`,
          materials: {
            default: "entity_alphatest"
          },
          textures: {
            default: `textures/entity/${entitySlug}`
          },
          geometry: {
            default: `geometry.${NAMESPACE}.${entitySlug}`
          },
          render_controllers: [`controller.render.${NAMESPACE}.${entitySlug}`]
        }
      }
    });

    await writeJson(
      path.join(opts.rpOutDir, `render_controllers/${entitySlug}.render_controllers.json`),
      {
        format_version: "1.8.0",
        render_controllers: {
          [`controller.render.${NAMESPACE}.${entitySlug}`]: {
            geometry: "Geometry.default",
            materials: [{ "*": "Material.default" }],
            textures: ["Texture.default"]
          }
        }
      }
    );
  }

  // 5. Compile M1 Recipes
  await writeJson(path.join(opts.bpOutDir, "recipes/architect_workbench.json"), {
    format_version: "1.20.10",
    "minecraft:recipe_shaped": {
      description: {
        identifier: `${NAMESPACE}:recipe_architect_workbench`
      },
      tags: ["crafting_table"],
      pattern: ["III", "PCP", "PPP"],
      key: {
        I: { item: "minecraft:iron_ingot" },
        C: { item: "minecraft:crafting_table" },
        P: { item: `${NAMESPACE}:maple_planks` }
      },
      unlock: [{ item: "minecraft:crafting_table" }],
      result: {
        item: `${NAMESPACE}:architect_workbench`,
        count: 1
      }
    }
  });

  await writeJson(path.join(opts.bpOutDir, "recipes/leather_backpack.json"), {
    format_version: "1.20.10",
    "minecraft:recipe_shaped": {
      description: {
        identifier: `${NAMESPACE}:recipe_leather_backpack`
      },
      tags: ["crafting_table"],
      pattern: ["LSL", "LCL", "LLL"],
      key: {
        L: { item: "minecraft:leather" },
        S: { item: "minecraft:string" },
        C: { item: "minecraft:chest" }
      },
      unlock: [{ item: "minecraft:leather" }],
      result: {
        item: `${NAMESPACE}:leather_backpack`,
        count: 1
      }
    }
  });

  await writeJson(path.join(opts.bpOutDir, "recipes/coop_guidebook.json"), {
    format_version: "1.20.10",
    "minecraft:recipe_shapeless": {
      description: {
        identifier: `${NAMESPACE}:recipe_coop_guidebook`
      },
      tags: ["crafting_table"],
      ingredients: [
        { item: "minecraft:book" },
        { item: "minecraft:compass" }
      ],
      unlock: [{ item: "minecraft:book" }],
      result: {
        item: `${NAMESPACE}:coop_guidebook`,
        count: 1
      }
    }
  });

  await writeJson(path.join(opts.bpOutDir, "recipes/poke_ball.json"), {
    format_version: "1.20.10",
    "minecraft:recipe_shaped": {
      description: {
        identifier: `${NAMESPACE}:recipe_poke_ball`
      },
      tags: ["crafting_table"],
      pattern: [" R ", "IBI", " C "],
      key: {
        R: { item: "minecraft:red_dye" },
        I: { item: "minecraft:iron_ingot" },
        B: { item: "minecraft:stone_button" },
        C: { item: "minecraft:copper_ingot" }
      },
      unlock: [{ item: "minecraft:iron_ingot" }],
      result: {
        item: `${NAMESPACE}:poke_ball`,
        count: 4
      }
    }
  });

  await writeJson(path.join(opts.bpOutDir, "recipes/magnet_chip.json"), {
    format_version: "1.20.10",
    "minecraft:recipe_shaped": {
      description: {
        identifier: `${NAMESPACE}:recipe_magnet_chip`
      },
      tags: ["crafting_table"],
      pattern: ["R L", "I I", "III"],
      key: {
        R: { item: "minecraft:redstone" },
        L: { item: "minecraft:lapis_lazuli" },
        I: { item: "minecraft:iron_ingot" }
      },
      unlock: [{ item: "minecraft:redstone" }],
      result: {
        item: `${NAMESPACE}:magnet_chip`,
        count: 1
      }
    }
  });

  // 6. Write en_US.lang
  await writeText(
    path.join(opts.rpOutDir, "texts/en_US.lang"),
    `${langLines.join("\n")}\n`
  );

  return {
    biomeCount: biomesData.biomes.length,
    blockCount: themesData.blocks.length,
    permutationCount
  };
}

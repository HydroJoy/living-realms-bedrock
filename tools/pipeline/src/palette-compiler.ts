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
  mapleTreeFeature?: {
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
    | "workbench"
    | "pc_terminal"
    | "healing_machine"
    | "gravestone"
    | "waystone"
    | "shoji"
    | "stone_brick"
    | "glass"
    | "furniture";
  model3d?: string;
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

interface BallTierPalette {
  slug: string;
  displayName: string;
  top: [number, number, number];
  highlight: [number, number, number];
  band: [number, number, number];
  bottom: [number, number, number];
}

const BALL_TIERS: BallTierPalette[] = [
  {
    slug: "poke_ball",
    displayName: "Poke Ball",
    top: [206, 42, 42],
    highlight: [242, 92, 92],
    band: [28, 28, 34],
    bottom: [242, 242, 245]
  },
  {
    slug: "great_ball",
    displayName: "Great Ball",
    top: [44, 102, 208],
    highlight: [218, 56, 56],
    band: [28, 28, 34],
    bottom: [242, 242, 245]
  },
  {
    slug: "ultra_ball",
    displayName: "Ultra Ball",
    top: [34, 36, 42],
    highlight: [232, 188, 52],
    band: [28, 28, 34],
    bottom: [242, 242, 245]
  },
  {
    slug: "nest_ball",
    displayName: "Nest Ball",
    top: [66, 152, 74],
    highlight: [212, 186, 112],
    band: [42, 64, 40],
    bottom: [232, 224, 194]
  },
  {
    slug: "dusk_ball",
    displayName: "Dusk Ball",
    top: [34, 96, 54],
    highlight: [198, 48, 62],
    band: [22, 24, 28],
    bottom: [48, 52, 58]
  }
];

const BALL_PALETTES_BY_SLUG: Record<string, BallTierPalette> = Object.fromEntries(
  BALL_TIERS.map((b) => [b.slug, b])
);

const EVO_STONE_PALETTES: Record<
  string,
  { core: [number, number, number]; rim: [number, number, number]; glow: [number, number, number] }
> = {
  fire_stone: { core: [232, 92, 42], rim: [148, 42, 18], glow: [252, 198, 76] },
  water_stone: { core: [56, 146, 228], rim: [26, 74, 142], glow: [162, 224, 252] },
  thunder_stone: { core: [240, 206, 48], rim: [146, 114, 18], glow: [255, 248, 168] },
  leaf_stone: { core: [72, 178, 78], rim: [34, 102, 44], glow: [168, 232, 134] },
  moon_stone: { core: [142, 156, 212], rim: [68, 74, 122], glow: [226, 234, 255] },
  sun_stone: { core: [244, 138, 42], rim: [166, 62, 18], glow: [255, 226, 118] },
  dusk_stone: { core: [118, 56, 168], rim: [48, 22, 78], glow: [204, 138, 246] },
  shiny_stone: { core: [242, 234, 202], rim: [176, 164, 122], glow: [255, 252, 238] },
  dawn_stone: { core: [64, 204, 212], rim: [28, 108, 124], glow: [208, 252, 255] },
  ice_stone: { core: [122, 216, 244], rim: [52, 128, 176], glow: [226, 248, 255] }
};

interface BackpackTierStyle {
  slug: string;
  tier: string;
  displayName: string;
  slots: number;
  base: [number, number, number];
  pocket: [number, number, number];
  border: [number, number, number];
  flap: [number, number, number];
  buckle: [number, number, number];
}

const BACKPACK_TIER_STYLES: BackpackTierStyle[] = [
  {
    slug: "leather_backpack",
    tier: "leather",
    displayName: "Leather Backpack",
    slots: 18,
    base: [138, 82, 42],
    pocket: [164, 102, 56],
    border: [78, 44, 24],
    flap: [112, 66, 34],
    buckle: [226, 184, 72]
  },
  {
    slug: "iron_backpack",
    tier: "iron",
    displayName: "Iron Backpack",
    slots: 27,
    base: [166, 174, 182],
    pocket: [198, 206, 214],
    border: [86, 92, 102],
    flap: [134, 142, 152],
    buckle: [232, 198, 82]
  },
  {
    slug: "gold_backpack",
    tier: "gold",
    displayName: "Gold Backpack",
    slots: 27,
    base: [218, 174, 46],
    pocket: [244, 206, 82],
    border: [134, 96, 18],
    flap: [188, 144, 32],
    buckle: [252, 246, 212]
  },
  {
    slug: "diamond_backpack",
    tier: "diamond",
    displayName: "Diamond Backpack",
    slots: 27,
    base: [68, 196, 212],
    pocket: [118, 234, 242],
    border: [28, 114, 134],
    flap: [46, 158, 178],
    buckle: [236, 248, 255]
  },
  {
    slug: "netherite_backpack",
    tier: "netherite",
    displayName: "Netherite Backpack",
    slots: 27,
    base: [66, 58, 64],
    pocket: [96, 86, 94],
    border: [34, 28, 34],
    flap: [52, 44, 52],
    buckle: [218, 168, 72]
  }
];

const BACKPACK_STYLE_BY_SLUG: Record<string, BackpackTierStyle> = Object.fromEntries(
  BACKPACK_TIER_STYLES.map((b) => [b.slug, b])
);

const CHIP_PALETTES: Record<
  string,
  { accent: [number, number, number]; trim: [number, number, number] }
> = {
  autofeed_chip: { accent: [232, 112, 56], trim: [248, 212, 92] },
  crafting_chip: { accent: [176, 116, 62], trim: [232, 214, 176] },
  void_filter_chip: { accent: [148, 66, 212], trim: [224, 166, 252] },
  pokecare_chip: { accent: [234, 72, 98], trim: [252, 244, 248] }
};

const M1_ITEMS: ItemDefinition[] = [
  ...BALL_TIERS.map((b) => ({
    id: `${NAMESPACE}:${b.slug}`,
    slug: b.slug,
    displayName: b.displayName,
    category: "equipment" as const,
    maxStackSize: 16,
    handEquipped: false,
    throwable: {
      projectileEntity: `${NAMESPACE}:${b.slug}_projectile`
    }
  })),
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
  ...BACKPACK_TIER_STYLES.map((b) => ({
    id: `${NAMESPACE}:${b.slug}`,
    slug: b.slug,
    displayName: b.displayName,
    category: "equipment" as const,
    maxStackSize: 1,
    handEquipped: false
  })),
  {
    id: `${NAMESPACE}:architect_chisel`,
    slug: "architect_chisel",
    displayName: "Architect's Chisel",
    category: "equipment",
    maxStackSize: 1,
    handEquipped: true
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
    id: `${NAMESPACE}:autofeed_chip`,
    slug: "autofeed_chip",
    displayName: "Auto-Feed Chip",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:crafting_chip`,
    slug: "crafting_chip",
    displayName: "Portable Crafting Chip",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:void_filter_chip`,
    slug: "void_filter_chip",
    displayName: "Void Filter Chip",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:pokecare_chip`,
    slug: "pokecare_chip",
    displayName: "Field Poke-Care Chip",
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
  },
  {
    id: `${NAMESPACE}:fire_stone`,
    slug: "fire_stone",
    displayName: "Fire Stone",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:water_stone`,
    slug: "water_stone",
    displayName: "Water Stone",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:thunder_stone`,
    slug: "thunder_stone",
    displayName: "Thunder Stone",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:leaf_stone`,
    slug: "leaf_stone",
    displayName: "Leaf Stone",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:moon_stone`,
    slug: "moon_stone",
    displayName: "Moon Stone",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:sun_stone`,
    slug: "sun_stone",
    displayName: "Sun Stone",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:dusk_stone`,
    slug: "dusk_stone",
    displayName: "Dusk Stone",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:shiny_stone`,
    slug: "shiny_stone",
    displayName: "Shiny Stone",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:dawn_stone`,
    slug: "dawn_stone",
    displayName: "Dawn Stone",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:ice_stone`,
    slug: "ice_stone",
    displayName: "Ice Stone",
    category: "items",
    maxStackSize: 16,
    handEquipped: false
  },
  {
    id: `${NAMESPACE}:link_cable`,
    slug: "link_cable",
    displayName: "Link Cable",
    category: "items",
    maxStackSize: 16,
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
        case "pc_terminal": {
          const border = x === 0 || x === 15 || y === 0 || y === 15;
          const screen = x >= 3 && x <= 12 && y >= 2 && y <= 9;
          const cursor = (x === 5 && y === 4) || (x >= 7 && x <= 10 && y === 5);
          rgb = border
            ? secondary
            : cursor
              ? primary
              : screen
                ? accent
                : y >= 11
                  ? secondary
                  : primary;
          break;
        }
        case "healing_machine": {
          const border = x === 0 || x === 15 || y === 0 || y === 15;
          const cross =
            (x >= 6 && x <= 9 && y >= 3 && y <= 12) ||
            (y >= 6 && y <= 9 && x >= 3 && x <= 12);
          rgb = border ? secondary : cross ? accent : primary;
          break;
        }
        case "gravestone": {
          const border = x === 0 || x === 15 || y === 0 || y === 15;
          const arch =
            (y === 2 && x >= 5 && x <= 10) ||
            (y === 3 && (x === 4 || x === 11)) ||
            (y >= 4 && y <= 13 && (x === 3 || x === 12));
          const slab = x >= 4 && x <= 11 && y >= 4 && y <= 13;
          const rune =
            (y === 6 && x >= 6 && x <= 9) ||
            (x === 7 && y >= 5 && y <= 10) ||
            (y === 12 && x >= 5 && x <= 10);
          rgb = border
            ? secondary
            : rune
              ? accent
              : arch
                ? secondary
                : slab
                  ? primary
                  : secondary;
          break;
        }
        case "waystone": {
          const border = x === 0 || x === 15 || y === 0 || y === 15;
          const pillar = x >= 3 && x <= 12 && y >= 1 && y <= 14;
          const rune =
            ((x === 7 || x === 8) && y >= 3 && y <= 12) ||
            ((y === 5 || y === 9) && x >= 5 && x <= 10);
          rgb = border
            ? secondary
            : rune
              ? accent
              : pillar
                ? primary
                : secondary;
          break;
        }
        case "shoji": {
          const outerFrame = x === 0 || x === 15 || y === 0 || y === 15;
          const lattice = x === 5 || x === 10 || y === 5 || y === 10;
          const paperGrain = hash2D(x, y, seed + 31) > 0.72;
          rgb = outerFrame || lattice ? secondary : paperGrain ? accent : primary;
          break;
        }
        case "stone_brick": {
          const row = Math.floor(y / 4);
          const offset = (row % 2) * 4;
          const hMortar = y % 4 === 3;
          const vMortar = (x + offset) % 8 === 0;
          const bevelTop = y % 4 === 0 && !vMortar;
          rgb = hMortar || vMortar ? secondary : bevelTop ? accent : primary;
          break;
        }
        case "glass": {
          const frame = x === 0 || x === 15 || y === 0 || y === 15;
          const glint =
            (x + y === 6 && x >= 2 && x <= 5) ||
            (x + y === 7 && x >= 3 && x <= 5) ||
            (x + y === 21 && x >= 10 && x <= 13);
          if (frame) {
            rgb = secondary;
          } else if (glint) {
            rgb = accent;
          } else if (block.renderMethod === "alpha_test") {
            alpha = 0;
          } else {
            rgb = primary;
          }
          break;
        }
        case "furniture": {
          const border = x === 0 || x === 15 || y === 0 || y === 15;
          const trim = x === 3 || x === 12 || y === 4 || y === 11;
          const emblem = x >= 6 && x <= 9 && y >= 6 && y <= 9;
          rgb = border ? secondary : emblem ? accent : trim ? secondary : primary;
          break;
        }
        default: {
          const exhaustive: never = block.textureStyle;
          throw new Error(`Unsupported textureStyle '${String(exhaustive)}' for block '${block.id}'.`);
        }
      }

      if (alpha === 0) {
        setPixel(png, x, y, [0, 0, 0, 0]);
      } else {
        const shaded = shadeColor(rgb, noise);
        setPixel(png, x, y, [shaded[0], shaded[1], shaded[2], alpha]);
      }
    }
  }

  return PNG.sync.write(png);
}

function buildItemPng(slug: string): Buffer {
  const png = new PNG({ width: 16, height: 16 });

  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      let rgba: [number, number, number, number] = [0, 0, 0, 0];

      const ballPal = BALL_PALETTES_BY_SLUG[slug];
      if (ballPal) {
        const dx = x - 7.5;
        const dy = y - 7.5;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= 6.2) {
          if (dist >= 5.1) {
            rgba = [ballPal.band[0], ballPal.band[1], ballPal.band[2], 255];
          } else if (Math.abs(dy) <= 1.2) {
            rgba =
              Math.abs(dx) <= 1.8
                ? [242, 244, 248, 255]
                : [ballPal.band[0], ballPal.band[1], ballPal.band[2], 255];
          } else if (dy < 0) {
            const c = dx < -1 && dy < -1 ? ballPal.highlight : ballPal.top;
            rgba = [c[0], c[1], c[2], 255];
          } else {
            const c = ballPal.bottom;
            rgba = dy > 2
              ? [Math.max(0, c[0] - 24), Math.max(0, c[1] - 24), Math.max(0, c[2] - 24), 255]
              : [c[0], c[1], c[2], 255];
          }
        }
      } else if (EVO_STONE_PALETTES[slug]) {
        const pal = EVO_STONE_PALETTES[slug]!;
        const dx = Math.abs(x - 7.5);
        const dy = Math.abs(y - 7.5);
        const diamond = dx * 0.9 + dy * 0.75;
        if (diamond <= 5.4) {
          const isRim = diamond >= 4.2;
          const isGlow = dx <= 1.8 && dy <= 2.2;
          const c = isRim ? pal.rim : isGlow ? pal.glow : pal.core;
          rgba = [c[0], c[1], c[2], 255];
        }
      } else if (slug === "link_cable") {
        const isPlugLeft = x >= 2 && x <= 4 && y >= 5 && y <= 10;
        const isPlugRight = x >= 11 && x <= 13 && y >= 5 && y <= 10;
        const isCord = x >= 5 && x <= 10 && (y === 7 || y === 8);
        if (isPlugLeft || isPlugRight) {
          rgba = x === 2 || x === 13 ? [216, 178, 66, 255] : [62, 68, 78, 255];
        } else if (isCord) {
          rgba = [88, 178, 226, 255];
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
      } else if (BACKPACK_STYLE_BY_SLUG[slug]) {
        const bpStyle = BACKPACK_STYLE_BY_SLUG[slug]!;
        if (x >= 3 && x <= 12 && y >= 3 && y <= 13) {
          const border = x === 3 || x === 12 || y === 3 || y === 13;
          const flap = y === 7;
          const buckle = x >= 7 && x <= 8 && y >= 7 && y <= 8;
          const pocket = x >= 5 && x <= 10 && y >= 9 && y <= 12;
          rgba = border
            ? [bpStyle.border[0], bpStyle.border[1], bpStyle.border[2], 255]
            : buckle
              ? [bpStyle.buckle[0], bpStyle.buckle[1], bpStyle.buckle[2], 255]
              : flap
                ? [bpStyle.flap[0], bpStyle.flap[1], bpStyle.flap[2], 255]
                : pocket
                  ? [bpStyle.pocket[0], bpStyle.pocket[1], bpStyle.pocket[2], 255]
                  : [bpStyle.base[0], bpStyle.base[1], bpStyle.base[2], 255];
        }
      } else if (slug === "architect_chisel") {
        if (x + y >= 14 && x + y <= 16 && x >= 3 && x <= 12 && y >= 3 && y <= 12) {
          const blade = x >= 9 && y <= 6;
          rgba = blade ? [196, 206, 218, 255] : x >= 7 ? [146, 98, 204, 255] : [118, 72, 38, 255];
        }
      } else if (CHIP_PALETTES[slug]) {
        const chip = CHIP_PALETTES[slug]!;
        if (x >= 2 && x <= 13 && y >= 2 && y <= 13) {
          const border = x === 2 || x === 13 || y === 2 || y === 13;
          const core = x >= 5 && x <= 10 && y >= 5 && y <= 10;
          const pin = (x === 7 || x === 8) && (y === 4 || y === 11);
          rgba = border
            ? [184, 134, 48, 255]
            : core
              ? [chip.accent[0], chip.accent[1], chip.accent[2], 255]
              : pin
                ? [chip.trim[0], chip.trim[1], chip.trim[2], 255]
                : [38, 88, 66, 255];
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

function buildBackpackEntityPng(style: BackpackTierStyle = BACKPACK_TIER_STYLES[0]!): Buffer {
  // Exact 32x32 box-UV atlas matching *_backpack_prop.geo.json cubes:
  // - body [8,8,5] at uv [0,0] -> x=[0..25], y=[0..12]
  // - flap [8,2,5] at uv [0,13] -> x=[0..25], y=[13..19]
  // - pocket [6,5,1] at uv [0,20] -> x=[0..13], y=[20..25]
  // - buckle [2,2,1] at uv [14,20] -> x=[14..19], y=[20..22]
  const png = new PNG({ width: 32, height: 32 });
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const noise = (hash2D(x, y, 101) - 0.5) * 12;
      let rgb: [number, number, number] = [...style.base];
      const inBuckle = x >= 14 && x <= 19 && y >= 20 && y <= 22;
      const inPocket = x <= 13 && y >= 20 && y <= 25;
      const inFlap = x <= 25 && y >= 13 && y <= 19;
      if (inBuckle) {
        rgb = [...style.buckle];
      } else if (inPocket) {
        const edge = x === 0 || x === 13 || y === 20 || y === 25;
        rgb = edge ? [...style.border] : [...style.pocket];
      } else if (inFlap) {
        const stitch = y === 18 || y === 19;
        rgb = stitch ? [...style.border] : [...style.flap];
      } else {
        const seam = x % 8 === 0 || y % 8 === 0;
        rgb = seam ? [...style.border] : [...style.base];
      }
      const shaded = shadeColor(rgb, noise);
      setPixel(png, x, y, [shaded[0], shaded[1], shaded[2], 255]);
    }
  }
  return PNG.sync.write(png);
}

function buildBallEntityPng(ballPal: BallTierPalette): Buffer {
  // Exact 16x16 box-UV layout for [4,4,4] cube at uv [0,0]
  const png = new PNG({ width: 16, height: 16 });
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      let rgb: [number, number, number] = ballPal.bottom;
      if (y <= 3) {
        rgb = x >= 4 && x <= 7 ? ballPal.top : ballPal.bottom;
      } else if (y === 4) {
        rgb = ballPal.top;
      } else if (y === 5) {
        rgb = x >= 5 && x <= 6 ? [246, 248, 250] : ballPal.band;
      } else if (y <= 7) {
        rgb =
          x >= 5 && x <= 6 && y === 6
            ? [220, 224, 230]
            : ballPal.bottom;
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

    // Features for Biome Trees (when configured)
    if (biome.mapleTreeFeature) {
      const treeCfg = biome.mapleTreeFeature;
      const trunkFeatureId = `${NAMESPACE}:${biome.slug}_tree_trunk_feature`;
      const canopyFeatureId = `${NAMESPACE}:${biome.slug}_tree_canopy_feature`;

      const buildSingleBlockFeature = (identifier: string, placesBlock: string) => ({
        format_version: FEATURE_FORMAT_VERSION,
        "minecraft:single_block_feature": {
          description: {
            identifier
          },
          places_block: placesBlock,
          enforce_survivability_rules: false,
          enforce_placement_rules: false,
          may_replace: ["minecraft:air"]
        }
      });

      await writeJson(
        path.join(opts.bpOutDir, `features/${biome.slug}_tree_trunk_feature.json`),
        buildSingleBlockFeature(trunkFeatureId, treeCfg.trunkBlock)
      );
      await writeJson(
        path.join(opts.bpOutDir, `features/${biome.slug}_tree_canopy_feature.json`),
        buildSingleBlockFeature(canopyFeatureId, treeCfg.canopyBlock)
      );

      if (biome.slug === "autumn_maple_grove") {
        await writeJson(
          path.join(opts.bpOutDir, "features/maple_tree_trunk_feature.json"),
          buildSingleBlockFeature(`${NAMESPACE}:maple_tree_trunk_feature`, treeCfg.trunkBlock)
        );
        await writeJson(
          path.join(opts.bpOutDir, "features/maple_tree_canopy_feature.json"),
          buildSingleBlockFeature(`${NAMESPACE}:maple_tree_canopy_feature`, treeCfg.canopyBlock)
        );
      }

      const treeFeatureId = `${NAMESPACE}:${biome.slug}_tree_feature`;
      const rangeMin = Math.max(1, treeCfg.trunkBaseHeight);
      const rangeMax = Math.max(
        rangeMin,
        treeCfg.trunkBaseHeight + treeCfg.trunkIntervals.reduce((a, b) => a + b, 0)
      );
      const treeFeature = {
        format_version: TREE_FEATURE_FORMAT_VERSION,
        "minecraft:tree_feature": {
          description: {
            identifier: treeFeatureId
          },
          trunk: {
            trunk_height: {
              range_min: rangeMin,
              range_max: rangeMax
            },
            trunk_block: {
              name: treeCfg.trunkBlock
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
            leaf_block: treeCfg.canopyBlock,
            variation_chance: [
              { numerator: 1, denominator: 2 },
              { numerator: 1, denominator: 2 },
              { numerator: 1, denominator: 3 },
              { numerator: 1, denominator: 4 }
            ]
          },
          base_block: ["minecraft:dirt", "minecraft:grass_block"],
          may_grow_on: ["minecraft:dirt", "minecraft:grass_block", "minecraft:podzol"],
          may_replace: ["minecraft:air", treeCfg.canopyBlock],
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
            iterations: treeCfg.scatterIterations,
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
    }

    langLines.push(`biome.${biome.id}.name=${biome.displayName}`);
  }

  // 1b. Underground Amethyst Grotto Geode Feature & Rule
  await writeJson(path.join(opts.bpOutDir, "features/amethyst_grotto_feature.json"), {
    format_version: TREE_FEATURE_FORMAT_VERSION,
    "minecraft:geode_feature": {
      description: {
        identifier: `${NAMESPACE}:amethyst_grotto_feature`
      },
      filler: "minecraft:air",
      inner_layer: "minecraft:amethyst_block",
      alternate_inner_layer: "minecraft:budding_amethyst",
      middle_layer: "minecraft:calcite",
      outer_layer: "minecraft:smooth_basalt",
      inner_placements: ["minecraft:amethyst_cluster", "minecraft:moss_block"],
      min_outer_wall_distance: 4,
      max_outer_wall_distance: 6,
      min_distribution_points: 3,
      max_distribution_points: 4,
      min_point_offset: 1,
      max_point_offset: 3,
      max_radius: 14,
      crack_point_offset: 2,
      generate_crack_chance: 0.9,
      base_crack_size: 2.0,
      noise_multiplier: 0.025,
      use_potential_placements_chance: 0.35,
      use_alternate_layer0_chance: 0.08,
      placements_require_layer0_alternate: true,
      invalid_blocks_threshold: 1
    }
  });

  await writeJson(path.join(opts.bpOutDir, "feature_rules/overworld_amethyst_grotto_rule.json"), {
    format_version: FEATURE_FORMAT_VERSION,
    "minecraft:feature_rules": {
      description: {
        identifier: `${NAMESPACE}:overworld_amethyst_grotto_rule`,
        places_feature: `${NAMESPACE}:amethyst_grotto_feature`
      },
      conditions: {
        placement_pass: "underground_pass",
        "minecraft:biome_filter": [
          {
            test: "has_biome_tag",
            operator: "==",
            value: "overworld"
          }
        ]
      },
      distribution: {
        iterations: 1,
        scatter_chance: {
          numerator: 1,
          denominator: 24
        },
        x: {
          distribution: "uniform",
          extent: [0, 16]
        },
        y: {
          distribution: "uniform",
          extent: [-32, 32]
        },
        z: {
          distribution: "uniform",
          extent: [0, 16]
        }
      }
    }
  });

  // 2. Compile Blocks (BP blocks + RP terrain textures + blocks.json)
  const terrainTextureData: Record<string, { textures: string }> = {};
  const rpBlocksJson: Record<string, unknown> = {
    format_version: "1.21.40"
  };

  for (let i = 0; i < themesData.blocks.length; i++) {
    const block = themesData.blocks[i];
    assertNamespacedId(block.id, "Block id");
    const textureKey = `${NAMESPACE}_${block.slug}`;

    const isFurniture = block.textureStyle === "furniture";
    const blockGeoRef = isFurniture
      ? `geometry.${NAMESPACE}.${block.slug}`
      : "minecraft:geometry.full_block";
    const blockComponents: Record<string, unknown> = {
      "minecraft:geometry": blockGeoRef,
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

    if (isFurniture) {
      const perFaceUv = {
        north: { uv: [0, 0], uv_size: [16, 16] },
        south: { uv: [0, 0], uv_size: [16, 16] },
        east: { uv: [0, 0], uv_size: [16, 16] },
        west: { uv: [0, 0], uv_size: [16, 16] },
        up: { uv: [0, 0], uv_size: [16, 16] },
        down: { uv: [0, 0], uv_size: [16, 16] }
      };
      const makeCube = (
        origin: [number, number, number],
        size: [number, number, number]
      ) => ({ origin, size, uv: perFaceUv });
      const furnitureGeoCubes =
        block.slug === "pokeball_display_case"
          ? [makeCube([-7, 0, -7], [14, 4, 14]), makeCube([-6, 4, -6], [12, 10, 12])]
          : block.slug === "trainer_plush_shelf"
            ? [
                makeCube([-8, 0, -4], [16, 14, 12]),
                makeCube([-5, 14, -2], [4, 2, 4]),
                makeCube([1, 14, -2], [4, 2, 4])
              ]
            : block.slug === "cozy_lantern_table"
              ? [
                  makeCube([-7, 9, -7], [14, 3, 14]),
                  makeCube([-6, 0, -6], [2, 9, 2]),
                  makeCube([4, 0, -6], [2, 9, 2]),
                  makeCube([-6, 0, 4], [2, 9, 2]),
                  makeCube([4, 0, 4], [2, 9, 2]),
                  makeCube([-2, 12, -2], [4, 4, 4])
                ]
              : block.slug === "camp_hearth"
                ? [makeCube([-7, 0, -7], [14, 3, 14]), makeCube([-4, 3, -4], [8, 7, 8])]
                : [
                    makeCube([-6, 0, -6], [12, 4, 12]),
                    makeCube([-3, 4, -3], [6, 8, 6]),
                    makeCube([-5, 12, -5], [10, 3, 10])
                  ];
      await writeJson(path.join(opts.rpOutDir, `models/blocks/${block.slug}.geo.json`), {
        format_version: "1.12.0",
        "minecraft:geometry": [
          {
            description: {
              identifier: blockGeoRef,
              texture_width: 16,
              texture_height: 16,
              visible_bounds_width: 2,
              visible_bounds_height: 2,
              visible_bounds_offset: [0, 0.5, 0]
            },
            bones: [
              {
                name: "base",
                pivot: [0, 0, 0],
                cubes: furnitureGeoCubes
              }
            ]
          }
        ]
      });
    }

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
  const ballEntitySlugs: string[] = [];
  for (const ballPal of BALL_TIERS) {
    const projSlug = `${ballPal.slug}_projectile`;
    ballEntitySlugs.push(projSlug);

    await writeJson(path.join(opts.bpOutDir, `entities/${projSlug}.json`), {
      format_version: FORMAT_VERSION,
      "minecraft:entity": {
        description: {
          identifier: `${NAMESPACE}:${projSlug}`,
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

    langLines.push(`entity.${NAMESPACE}:${projSlug}.name=${ballPal.displayName}`);

    const projTexAbs = path.join(opts.rpOutDir, `textures/entity/${projSlug}.png`);
    await fs.mkdir(path.dirname(projTexAbs), { recursive: true });
    await fs.writeFile(projTexAbs, buildBallEntityPng(ballPal));

    await writeJson(path.join(opts.rpOutDir, `models/entity/${projSlug}.geo.json`), {
      format_version: "1.12.0",
      "minecraft:geometry": [
        {
          description: {
            identifier: `geometry.${NAMESPACE}.${projSlug}`,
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
    });
  }

  const backpackPropSlugs: string[] = [];
  for (const bpStyle of BACKPACK_TIER_STYLES) {
    const propSlug = `${bpStyle.slug}_prop`;
    backpackPropSlugs.push(propSlug);
    await writeJson(path.join(opts.bpOutDir, `entities/${propSlug}.json`), {
      format_version: FORMAT_VERSION,
      "minecraft:entity": {
        description: {
          identifier: `${NAMESPACE}:${propSlug}`,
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
            inventory_size: bpStyle.slots,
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

    langLines.push(`entity.${NAMESPACE}:${propSlug}.name=${bpStyle.displayName}`);

    const bpPropTexAbs = path.join(opts.rpOutDir, `textures/entity/${propSlug}.png`);
    await fs.mkdir(path.dirname(bpPropTexAbs), { recursive: true });
    await fs.writeFile(bpPropTexAbs, buildBackpackEntityPng(bpStyle));

    await writeJson(path.join(opts.rpOutDir, `models/entity/${propSlug}.geo.json`), {
      format_version: "1.12.0",
      "minecraft:geometry": [
        {
          description: {
            identifier: `geometry.${NAMESPACE}.${propSlug}`,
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
    });
  }

  // Client entities & render controllers
  for (const entitySlug of [...backpackPropSlugs, ...ballEntitySlugs]) {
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

  await writeJson(path.join(opts.bpOutDir, "recipes/party_roster.json"), {
    format_version: "1.20.10",
    "minecraft:recipe_shapeless": {
      description: {
        identifier: `${NAMESPACE}:recipe_party_roster`
      },
      tags: ["crafting_table"],
      ingredients: [
        { item: "minecraft:book" },
        { item: "minecraft:red_dye" }
      ],
      unlock: [{ item: "minecraft:book" }],
      result: {
        item: `${NAMESPACE}:party_roster`,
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

  const m2Recipes: Array<{
    file: string;
    pattern: string[];
    key: Record<string, { item: string }>;
    unlock: string;
    result: string;
    count: number;
  }> = [
    {
      file: "great_ball",
      pattern: [" L ", "IBI", " C "],
      key: {
        L: { item: "minecraft:lapis_lazuli" },
        I: { item: "minecraft:iron_ingot" },
        B: { item: `${NAMESPACE}:poke_ball` },
        C: { item: "minecraft:copper_ingot" }
      },
      unlock: `${NAMESPACE}:poke_ball`,
      result: `${NAMESPACE}:great_ball`,
      count: 4
    },
    {
      file: "ultra_ball",
      pattern: [" G ", "DBD", " I "],
      key: {
        G: { item: "minecraft:gold_ingot" },
        D: { item: "minecraft:diamond" },
        B: { item: `${NAMESPACE}:great_ball` },
        I: { item: "minecraft:iron_ingot" }
      },
      unlock: `${NAMESPACE}:great_ball`,
      result: `${NAMESPACE}:ultra_ball`,
      count: 2
    },
    {
      file: "nest_ball",
      pattern: [" M ", "IBI", " S "],
      key: {
        M: { item: "minecraft:green_dye" },
        I: { item: "minecraft:iron_ingot" },
        B: { item: `${NAMESPACE}:poke_ball` },
        S: { item: "minecraft:wheat_seeds" }
      },
      unlock: `${NAMESPACE}:poke_ball`,
      result: `${NAMESPACE}:nest_ball`,
      count: 4
    },
    {
      file: "dusk_ball",
      pattern: [" C ", "EBE", " O "],
      key: {
        C: { item: "minecraft:coal" },
        E: { item: "minecraft:ender_pearl" },
        B: { item: `${NAMESPACE}:poke_ball` },
        O: { item: "minecraft:obsidian" }
      },
      unlock: `${NAMESPACE}:poke_ball`,
      result: `${NAMESPACE}:dusk_ball`,
      count: 4
    },
    {
      file: "pc_terminal",
      pattern: ["III", "IGI", "IRI"],
      key: {
        I: { item: "minecraft:iron_ingot" },
        G: { item: "minecraft:glass_pane" },
        R: { item: "minecraft:redstone" }
      },
      unlock: "minecraft:redstone",
      result: `${NAMESPACE}:pc_terminal`,
      count: 1
    },
    {
      file: "healing_machine",
      pattern: ["IRI", "RGR", "III"],
      key: {
        I: { item: "minecraft:iron_ingot" },
        R: { item: "minecraft:redstone" },
        G: { item: "minecraft:golden_apple" }
      },
      unlock: "minecraft:golden_apple",
      result: `${NAMESPACE}:healing_machine`,
      count: 1
    },
    {
      file: "fire_stone",
      pattern: [" B ", "BQB", " B "],
      key: {
        B: { item: "minecraft:blaze_powder" },
        Q: { item: "minecraft:quartz" }
      },
      unlock: "minecraft:blaze_powder",
      result: `${NAMESPACE}:fire_stone`,
      count: 1
    },
    {
      file: "water_stone",
      pattern: [" L ", "LQL", " L "],
      key: {
        L: { item: "minecraft:lapis_lazuli" },
        Q: { item: "minecraft:prismarine_shard" }
      },
      unlock: "minecraft:lapis_lazuli",
      result: `${NAMESPACE}:water_stone`,
      count: 1
    },
    {
      file: "thunder_stone",
      pattern: [" G ", "GCG", " R "],
      key: {
        G: { item: "minecraft:gold_ingot" },
        C: { item: "minecraft:copper_ingot" },
        R: { item: "minecraft:redstone" }
      },
      unlock: "minecraft:copper_ingot",
      result: `${NAMESPACE}:thunder_stone`,
      count: 1
    },
    {
      file: "leaf_stone",
      pattern: [" V ", "VEV", " V "],
      key: {
        V: { item: "minecraft:vine" },
        E: { item: "minecraft:emerald" }
      },
      unlock: "minecraft:emerald",
      result: `${NAMESPACE}:leaf_stone`,
      count: 1
    },
    {
      file: "moon_stone",
      pattern: [" A ", "ADA", " A "],
      key: {
        A: { item: "minecraft:amethyst_shard" },
        D: { item: "minecraft:glowstone_dust" }
      },
      unlock: "minecraft:amethyst_shard",
      result: `${NAMESPACE}:moon_stone`,
      count: 1
    },
    {
      file: "sun_stone",
      pattern: [" G ", "GSG", " B "],
      key: {
        G: { item: "minecraft:glowstone_dust" },
        S: { item: "minecraft:sunflower" },
        B: { item: "minecraft:gold_ingot" }
      },
      unlock: "minecraft:sunflower",
      result: `${NAMESPACE}:sun_stone`,
      count: 1
    },
    {
      file: "dusk_stone",
      pattern: [" O ", "OAO", " P "],
      key: {
        O: { item: "minecraft:obsidian" },
        A: { item: "minecraft:amethyst_shard" },
        P: { item: "minecraft:ender_pearl" }
      },
      unlock: "minecraft:ender_pearl",
      result: `${NAMESPACE}:dusk_stone`,
      count: 1
    },
    {
      file: "shiny_stone",
      pattern: [" Q ", "QDQ", " G "],
      key: {
        Q: { item: "minecraft:quartz" },
        D: { item: "minecraft:diamond" },
        G: { item: "minecraft:glowstone_dust" }
      },
      unlock: "minecraft:diamond",
      result: `${NAMESPACE}:shiny_stone`,
      count: 1
    },
    {
      file: "dawn_stone",
      pattern: [" A ", "ALA", " Q "],
      key: {
        A: { item: "minecraft:amethyst_shard" },
        L: { item: "minecraft:lapis_lazuli" },
        Q: { item: "minecraft:quartz" }
      },
      unlock: "minecraft:amethyst_shard",
      result: `${NAMESPACE}:dawn_stone`,
      count: 1
    },
    {
      file: "ice_stone",
      pattern: [" I ", "ILI", " I "],
      key: {
        I: { item: "minecraft:packed_ice" },
        L: { item: "minecraft:lapis_lazuli" }
      },
      unlock: "minecraft:packed_ice",
      result: `${NAMESPACE}:ice_stone`,
      count: 1
    },
    {
      file: "link_cable",
      pattern: ["CRC", "I I", "CRC"],
      key: {
        C: { item: "minecraft:copper_ingot" },
        R: { item: "minecraft:redstone" },
        I: { item: "minecraft:iron_ingot" }
      },
      unlock: "minecraft:redstone",
      result: `${NAMESPACE}:link_cable`,
      count: 1
    },
    {
      file: "waystone",
      pattern: [" S ", "SES", "OOO"],
      key: {
        S: { item: "minecraft:stone_bricks" },
        E: { item: "minecraft:ender_pearl" },
        O: { item: "minecraft:obsidian" }
      },
      unlock: "minecraft:ender_pearl",
      result: `${NAMESPACE}:waystone`,
      count: 1
    },
    {
      file: "iron_backpack",
      pattern: ["III", "IBI", "III"],
      key: {
        I: { item: "minecraft:iron_ingot" },
        B: { item: `${NAMESPACE}:leather_backpack` }
      },
      unlock: `${NAMESPACE}:leather_backpack`,
      result: `${NAMESPACE}:iron_backpack`,
      count: 1
    },
    {
      file: "gold_backpack",
      pattern: ["GGG", "GBG", "GGG"],
      key: {
        G: { item: "minecraft:gold_ingot" },
        B: { item: `${NAMESPACE}:iron_backpack` }
      },
      unlock: `${NAMESPACE}:iron_backpack`,
      result: `${NAMESPACE}:gold_backpack`,
      count: 1
    },
    {
      file: "diamond_backpack",
      pattern: ["DDD", "DBD", "DDD"],
      key: {
        D: { item: "minecraft:diamond" },
        B: { item: `${NAMESPACE}:gold_backpack` }
      },
      unlock: `${NAMESPACE}:gold_backpack`,
      result: `${NAMESPACE}:diamond_backpack`,
      count: 1
    },
    {
      file: "netherite_backpack",
      pattern: [" N ", "IBI", " I "],
      key: {
        N: { item: "minecraft:netherite_ingot" },
        I: { item: "minecraft:iron_ingot" },
        B: { item: `${NAMESPACE}:diamond_backpack` }
      },
      unlock: `${NAMESPACE}:diamond_backpack`,
      result: `${NAMESPACE}:netherite_backpack`,
      count: 1
    },
    {
      file: "autofeed_chip",
      pattern: [" A ", "RBR", "III"],
      key: {
        A: { item: "minecraft:golden_carrot" },
        R: { item: "minecraft:redstone" },
        B: { item: "minecraft:bread" },
        I: { item: "minecraft:iron_ingot" }
      },
      unlock: "minecraft:golden_carrot",
      result: `${NAMESPACE}:autofeed_chip`,
      count: 1
    },
    {
      file: "crafting_chip",
      pattern: [" C ", "RTR", "III"],
      key: {
        C: { item: "minecraft:crafting_table" },
        R: { item: "minecraft:redstone" },
        T: { item: "minecraft:chest" },
        I: { item: "minecraft:iron_ingot" }
      },
      unlock: "minecraft:crafting_table",
      result: `${NAMESPACE}:crafting_chip`,
      count: 1
    },
    {
      file: "void_filter_chip",
      pattern: [" O ", "RER", "III"],
      key: {
        O: { item: "minecraft:obsidian" },
        R: { item: "minecraft:redstone" },
        E: { item: "minecraft:ender_pearl" },
        I: { item: "minecraft:iron_ingot" }
      },
      unlock: "minecraft:obsidian",
      result: `${NAMESPACE}:void_filter_chip`,
      count: 1
    },
    {
      file: "pokecare_chip",
      pattern: [" P ", "RGR", "III"],
      key: {
        P: { item: `${NAMESPACE}:poke_ball` },
        R: { item: "minecraft:redstone" },
        G: { item: "minecraft:glistering_melon_slice" },
        I: { item: "minecraft:iron_ingot" }
      },
      unlock: `${NAMESPACE}:poke_ball`,
      result: `${NAMESPACE}:pokecare_chip`,
      count: 1
    },
    {
      file: "architect_chisel",
      pattern: ["  I", " A ", "S  "],
      key: {
        I: { item: "minecraft:iron_ingot" },
        A: { item: "minecraft:amethyst_shard" },
        S: { item: "minecraft:stick" }
      },
      unlock: "minecraft:amethyst_shard",
      result: `${NAMESPACE}:architect_chisel`,
      count: 1
    }
  ];

  for (const r of m2Recipes) {
    await writeJson(path.join(opts.bpOutDir, `recipes/${r.file}.json`), {
      format_version: "1.20.10",
      "minecraft:recipe_shaped": {
        description: {
          identifier: `${NAMESPACE}:recipe_${r.file}`
        },
        tags: ["crafting_table"],
        pattern: r.pattern,
        key: r.key,
        unlock: [{ item: r.unlock }],
        result: {
          item: r.result,
          count: r.count
        }
      }
    });
  }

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

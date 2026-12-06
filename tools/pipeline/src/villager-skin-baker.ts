import fs from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";

export const SKIN_WIDTH = 64;
export const SKIN_HEIGHT = 64;

const SKIN_BASE = [
  0xfffadbc8, 0xfff2c6aa, 0xffe2ae8b, 0xffc68a62, 0xff9e6443, 0xff71432a
] as const;

const HAIR_BASE = [
  0xff2b2220, 0xff533322, 0xff8c512d, 0xffc78f42,
  0xffe4be6e, 0xffb04330, 0xff6b7384, 0xffd9dfe8
] as const;

const EYE_COLORS = [
  0xff2868b8, 0xff2a8a5c, 0xff684228, 0xff4a6b88, 0xff7948a6, 0xff9a6628
] as const;

const TROUSER_COLORS = [
  0xff2b384f, 0xff3e352d, 0xff36453a, 0xff242934, 0xff4c3c31
] as const;

const DEFAULT_TUNICS: readonly (readonly [number, number])[] = [
  [0xff3a7265, 0xff295148],
  [0xffb04a3d, 0xff83332a],
  [0xff3c6498, 0xff2a476e],
  [0xffc08e3b, 0xff8f6727],
  [0xff725486, 0xff523b62],
  [0xff537b45, 0xff3b5a31]
] as const;

const VILLAGER_PROFESSIONS = [
  "none",
  "farmer",
  "librarian",
  "cleric",
  "armorer",
  "butcher",
  "fisherman",
  "mason",
  "none",
  "cartographer",
  "fletcher",
  "shepherd",
  "toolsmith",
  "weaponsmith",
  "leatherworker"
] as const;

export interface BakedSkinEntry {
  id: string;
  role: "villager" | "nurse_joy" | "traveler";
  archetype?: string;
  slimArms: boolean;
  alphaBlend: boolean;
  texturePath: string;
}

export interface BakedTrainerSkinEntry {
  id: string;
  role: "trainer" | "gym_leader";
  variant: number;
  slimArms: boolean;
  alphaBlend: boolean;
  texturePath: string;
  displayName: string;
}

interface TrainerRoleConfig {
  id: string;
  displayName: string;
  variant: number;
  slimArms: boolean;
}

interface TrainersConfigFile {
  trainers: TrainerRoleConfig[];
  gymLeaders: TrainerRoleConfig[];
}

interface SkinSpec {
  skinIdx: number;
  hairIdx: number;
  hairStyle: number;
  eyeIdx: number;
  trouserIdx: number;
  outfitVariant: number;
  slimArms: boolean;
  facialDetail: boolean;
  profession: string;
}

interface OutfitPalette {
  shirt: number;
  shirtShade: number;
  trim: number;
  apron: number;
  belt: number;
  buckle: number;
  sleevesRolled: boolean;
}

interface GeneratedSkin {
  argbPixels: Uint32Array;
  slimArms: boolean;
}

function floorMod(n: number, mod: number): number {
  return ((n % mod) + mod) % mod;
}

function setPixel(px: Uint32Array, x: number, y: number, col: number): void {
  if (x >= 0 && x < SKIN_WIDTH && y >= 0 && y < SKIN_HEIGHT) {
    px[y * SKIN_WIDTH + x] = col >>> 0;
  }
}

function fillRect(
  px: Uint32Array,
  x0: number,
  y0: number,
  w: number,
  h: number,
  col: number
): void {
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      setPixel(px, x0 + dx, y0 + dy, col);
    }
  }
}

function shade(argb: number, factor: number): number {
  const a = (argb >>> 24) & 0xff;
  const r = Math.min(255, Math.max(0, Math.round(((argb >>> 16) & 0xff) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(((argb >>> 8) & 0xff) * factor)));
  const b = Math.min(255, Math.max(0, Math.round((argb & 0xff) * factor)));
  return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
}

function blend(a: number, b: number, ratio: number): number {
  const aa = (a >>> 24) & 0xff;
  const ar = (a >>> 16) & 0xff;
  const ag = (a >>> 8) & 0xff;
  const ab = a & 0xff;
  const br = (b >>> 16) & 0xff;
  const bg = (b >>> 8) & 0xff;
  const bb = b & 0xff;
  const r = Math.round(ar * (1 - ratio) + br * ratio);
  const g = Math.round(ag * (1 - ratio) + bg * ratio);
  const bl = Math.round(ab * (1 - ratio) + bb * ratio);
  return ((aa << 24) | (r << 16) | (g << 8) | bl) >>> 0;
}

function paintBoxBase(
  px: Uint32Array,
  u: number,
  v: number,
  w: number,
  h: number,
  d: number,
  mainCol: number,
  edgeCol: number
): void {
  fillRect(px, u + d, v, w, d, mainCol);
  fillRect(px, u + d + w, v, w, d, edgeCol);
  const stripW = d * 2 + w * 2;
  const soft = shade(mainCol, 0.94);
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < stripW; col++) {
      const border = col === 0 || col === stripW - 1 || row === h - 1;
      const crease = !border && (col === d || col === d + w - 1 || row === h - 2);
      setPixel(px, u + col, v + d + row, border ? edgeCol : crease ? soft : mainCol);
    }
  }
}

function paintLimbBase(
  px: Uint32Array,
  u: number,
  v: number,
  frontW: number,
  lowerCol: number,
  lowerShade: number,
  upperCol: number,
  upperShade: number,
  upperRows: number
): void {
  fillRect(px, u + 4, v, frontW, 4, upperCol);
  fillRect(px, u + 4 + frontW, v, frontW, 4, lowerShade);
  const stripW = 8 + frontW * 2;
  for (let row = 0; row < 12; row++) {
    const upper = row < upperRows;
    const main = upper ? upperCol : lowerCol;
    const edge = upper ? upperShade : lowerShade;
    const hi = shade(main, 1.1);
    for (let col = 0; col < stripW; col++) {
      const isSide = col < 4 || (col >= 4 + frontW && col < 8 + frontW) || row === 11;
      const isHighlight =
        !isSide && col === 4 + Math.floor(frontW / 2) && row % 2 === 0;
      setPixel(px, u + col, v + 4 + row, isSide ? edge : isHighlight ? hi : main);
    }
  }
}

function paintAnimeFaceBase(
  px: Uint32Array,
  skin: number,
  skinShade: number,
  eye: number,
  lash: number,
  blush: boolean
): void {
  paintBoxBase(px, 0, 0, 8, 8, 8, skin, skinShade);
  const skinSoft = shade(skin, 0.94);
  fillRect(px, 8, 15, 8, 1, skinShade);
  setPixel(px, 8, 14, skinSoft);
  setPixel(px, 15, 14, skinSoft);

  if (blush) {
    const cheek = blend(skin, 0xfff0788c, 0.35);
    setPixel(px, 9, 14, cheek);
    setPixel(px, 14, 14, cheek);
  }

  setPixel(px, 11, 14, skinShade);
  setPixel(px, 12, 14, skinShade);

  const eyeDark = shade(eye, 0.55);
  const eyeBright = shade(eye, 1.3);
  setPixel(px, 9, 12, 0xfff8fafc);
  setPixel(px, 10, 12, eyeDark);
  setPixel(px, 9, 13, 0xffffffff);
  setPixel(px, 10, 13, eyeBright);

  setPixel(px, 13, 12, eyeDark);
  setPixel(px, 14, 12, 0xfff8fafc);
  setPixel(px, 13, 13, eyeBright);
  setPixel(px, 14, 13, 0xffffffff);

  setPixel(px, 9, 11, lash);
  setPixel(px, 10, 11, lash);
  setPixel(px, 13, 11, lash);
  setPixel(px, 14, 11, lash);
}

function paintHair(
  px: Uint32Array,
  style: number,
  hair: number,
  hairShade: number,
  hairHighlight: number,
  beard: boolean,
  skin: number
): void {
  for (let dy = 0; dy < 8; dy++) {
    for (let dx = 0; dx < 8; dx++) {
      const col =
        (dx + dy) % 3 === 0
          ? hairHighlight
          : dy === 0 || dy === 7 || dx === 0 || dx === 7
            ? hairShade
            : hair;
      setPixel(px, 8 + dx, dy, col);
    }
  }

  const backDepth = style === 3 ? 8 : style === 2 ? 7 : 5;
  for (let dy = 0; dy < backDepth; dy++) {
    for (let dx = 0; dx < 8; dx++) {
      const col =
        dy >= backDepth - 1 || (dx + dy) % 4 === 0 ? hairShade : hair;
      setPixel(px, 24 + dx, 8 + dy, col);
    }
  }
  fillRect(px, 0, 8, 8, 3, hair);
  fillRect(px, 16, 8, 8, 3, hair);
  const sideDepth = style === 3 ? 6 : 4;
  fillRect(px, 0, 11, 3, sideDepth - 2, hairShade);
  fillRect(px, 21, 11, 3, sideDepth - 2, hairShade);

  fillRect(px, 8, 8, 8, 2, hair);
  setPixel(px, 9, 9, hairHighlight);
  setPixel(px, 13, 9, hairHighlight);
  if (style === 1) {
    fillRect(px, 8, 10, 3, 1, hairHighlight);
    setPixel(px, 15, 10, hair);
  } else if (style === 2) {
    setPixel(px, 8, 10, hair);
    setPixel(px, 15, 10, hair);
  } else if (style === 3) {
    fillRect(px, 8, 10, 2, 2, hair);
    fillRect(px, 14, 10, 2, 2, hair);
  }

  fillRect(px, 40, 8, 8, 1, hairHighlight);
  if (style === 1 || style === 3) {
    setPixel(px, 40, 9, hair);
    setPixel(px, 41, 9, hairHighlight);
    setPixel(px, 46, 9, hairHighlight);
    setPixel(px, 47, 9, hair);
  }
  fillRect(px, 32, 8, 4, 2, hair);
  fillRect(px, 52, 8, 4, 2, hair);
  fillRect(px, 56, 8, 8, 2, hairShade);

  if (beard) {
    fillRect(px, 9, 14, 6, 2, hairShade);
    setPixel(px, 11, 14, shade(skin, 0.8));
    setPixel(px, 12, 14, shade(skin, 0.8));
  }
}

function paintProfessionHeadgear(
  px: Uint32Array,
  prof: string,
  outfit: OutfitPalette,
  glasses: boolean
): void {
  if (prof === "librarian" || prof === "cartographer") {
    const frame = 0xffe3bd5e;
    fillRect(px, 41, 12, 2, 1, frame);
    fillRect(px, 45, 12, 2, 1, frame);
    setPixel(px, 43, 12, frame);
    setPixel(px, 44, 12, frame);
  } else if (prof === "farmer") {
    const straw = 0xffe0c05e;
    const strawShade = 0xffb8963c;
    fillRect(px, 40, 0, 8, 8, straw);
    fillRect(px, 32, 8, 32, 2, strawShade);
    fillRect(px, 40, 9, 8, 1, outfit.trim);
  } else if (prof === "fisherman") {
    const cap = 0xff2d6e6e;
    fillRect(px, 40, 0, 8, 8, cap);
    fillRect(px, 32, 8, 32, 2, shade(cap, 0.8));
    fillRect(px, 41, 9, 6, 1, outfit.buckle);
  } else if (prof === "armorer" && glasses) {
    fillRect(px, 41, 9, 2, 2, 0xff5ac8fa);
    fillRect(px, 45, 9, 2, 2, 0xff5ac8fa);
    setPixel(px, 43, 9, 0xff3b3f46);
    setPixel(px, 44, 9, 0xff3b3f46);
  }
}

function paintShadedTorso(
  px: Uint32Array,
  skin: number,
  outfit: OutfitPalette
): void {
  paintBoxBase(px, 16, 16, 8, 12, 4, outfit.shirt, outfit.shirtShade);
  const shirtBright = shade(outfit.shirt, 1.12);
  fillRect(px, 23, 21, 2, 9, shirtBright);
  fillRect(px, 21, 22, 1, 7, outfit.shirtShade);
  fillRect(px, 26, 22, 1, 7, outfit.shirtShade);
  setPixel(px, 23, 20, skin);
  setPixel(px, 24, 20, skin);
  setPixel(px, 22, 20, outfit.trim);
  setPixel(px, 25, 20, outfit.trim);
  fillRect(px, 16, 30, 24, 2, outfit.belt);
  setPixel(px, 23, 30, outfit.buckle);
  setPixel(px, 24, 30, outfit.buckle);
}

function paintShadedDressTorso(
  px: Uint32Array,
  white: number,
  whiteShade: number,
  pink: number,
  pinkDark: number
): void {
  paintBoxBase(px, 16, 16, 8, 12, 4, white, whiteShade);
  fillRect(px, 16, 28, 24, 2, pink);
  setPixel(px, 23, 28, pinkDark);
  setPixel(px, 24, 28, pinkDark);
  fillRect(px, 21, 36, 6, 2, pink);
  setPixel(px, 23, 36, white);
  setPixel(px, 24, 36, white);
  setPixel(px, 23, 37, pinkDark);
  setPixel(px, 24, 37, pinkDark);
  fillRect(px, 21, 44, 6, 4, whiteShade);
  fillRect(px, 22, 44, 4, 3, white);
  fillRect(px, 32, 46, 8, 2, pink);
}

function paintProfessionTorsoOverlay(
  px: Uint32Array,
  prof: string,
  outfit: OutfitPalette
): void {
  switch (prof) {
    case "armorer":
    case "weaponsmith":
    case "toolsmith":
    case "butcher": {
      fillRect(px, 21, 36, 6, 11, outfit.apron);
      setPixel(px, 21, 36, outfit.shirt);
      setPixel(px, 26, 36, outfit.shirt);
      fillRect(px, 22, 41, 4, 1, outfit.belt);
      fillRect(px, 33, 42, 6, 1, outfit.belt);
      break;
    }
    case "farmer": {
      fillRect(px, 21, 36, 1, 6, outfit.trim);
      fillRect(px, 26, 36, 1, 6, outfit.trim);
      fillRect(px, 20, 42, 8, 6, outfit.trim);
      fillRect(px, 22, 43, 4, 2, shade(outfit.trim, 1.15));
      break;
    }
    case "librarian":
    case "cleric": {
      fillRect(px, 20, 36, 2, 12, outfit.shirtShade);
      fillRect(px, 26, 36, 2, 12, outfit.shirtShade);
      fillRect(px, 22, 36, 1, 11, outfit.trim);
      fillRect(px, 25, 36, 1, 11, outfit.trim);
      fillRect(px, 32, 45, 8, 2, outfit.trim);
      break;
    }
    case "fisherman":
    case "fletcher":
    case "mason":
    case "leatherworker": {
      for (let i = 0; i < 8; i++) {
        setPixel(px, 20 + i, 37 + Math.min(9, i), outfit.belt);
        setPixel(px, 39 - i, 37 + Math.min(9, i), outfit.belt);
      }
      fillRect(px, 21, 44, 2, 2, outfit.trim);
      break;
    }
    default: {
      fillRect(px, 20, 36, 2, 11, outfit.shirtShade);
      fillRect(px, 26, 36, 2, 11, outfit.shirtShade);
      fillRect(px, 22, 36, 4, 2, outfit.trim);
      fillRect(px, 20, 46, 8, 2, outfit.trim);
      fillRect(px, 32, 46, 8, 2, outfit.trim);
      break;
    }
  }
}

function paintArm(
  px: Uint32Array,
  baseU: number,
  baseV: number,
  overlayU: number,
  overlayV: number,
  frontW: number,
  skin: number,
  skinShade: number,
  outfit: OutfitPalette
): void {
  const sleeveRows = outfit.sleevesRolled ? 5 : 8;
  paintLimbBase(
    px,
    baseU,
    baseV,
    frontW,
    skin,
    skinShade,
    outfit.shirt,
    outfit.shirtShade,
    sleeveRows
  );
  const cuffY = overlayV + 4 + sleeveRows - 1;
  const totalStripW = 4 + frontW + 4 + frontW;
  fillRect(px, overlayU, cuffY, totalStripW, 1, outfit.trim);
}

function paintLeg(
  px: Uint32Array,
  baseU: number,
  baseV: number,
  overlayU: number,
  overlayV: number,
  pants: number,
  pantsShade: number,
  shoeTop: number,
  shoeSole: number,
  outfit: OutfitPalette
): void {
  paintLimbBase(px, baseU, baseV, 4, shoeTop, shoeSole, pants, pantsShade, 9);
  fillRect(px, baseU, baseV + 15, 16, 1, shoeSole);
  fillRect(px, overlayU, overlayV + 13, 16, 1, shade(shoeTop, 1.25));
  fillRect(px, overlayU, overlayV + 4, 16, 1, outfit.belt);
}

function outfitForProfession(prof: string, variant: number): OutfitPalette {
  switch (prof) {
    case "armorer":
    case "weaponsmith":
    case "toolsmith":
      return {
        shirt: 0xff545256,
        shirtShade: 0xff39363b,
        trim: 0xffd98236,
        apron: 0xff2f2520,
        belt: 0xff422a1b,
        buckle: 0xffc5ccd6,
        sleevesRolled: true
      };
    case "farmer":
      return {
        shirt: 0xffc99d5b,
        shirtShade: 0xff9f773e,
        trim: 0xff4a7840,
        apron: 0xff3c6334,
        belt: 0xff5d3a21,
        buckle: 0xffe4b44b,
        sleevesRolled: true
      };
    case "librarian":
    case "cartographer":
      return {
        shirt: 0xff7b2c3d,
        shirtShade: 0xff571e2b,
        trim: 0xffe3bd5e,
        apron: 0xfff4efe4,
        belt: 0xff40251a,
        buckle: 0xffeec968,
        sleevesRolled: false
      };
    case "cleric":
      return {
        shirt: 0xff5b357a,
        shirtShade: 0xff3f2357,
        trim: 0xffedc965,
        apron: 0xfff5f1e8,
        belt: 0xff4b2b60,
        buckle: 0xffffd66b,
        sleevesRolled: false
      };
    case "butcher":
    case "shepherd":
      return {
        shirt: 0xff834e3c,
        shirtShade: 0xff5e3628,
        trim: 0xffc84444,
        apron: 0xfff0ede7,
        belt: 0xff452d21,
        buckle: 0xffc7cdd6,
        sleevesRolled: true
      };
    case "fisherman":
    case "fletcher":
      return {
        shirt: 0xff2d6e6e,
        shirtShade: 0xff1f4e4e,
        trim: 0xffa87846,
        apron: 0xff416843,
        belt: 0xff523724,
        buckle: 0xffd2ae66,
        sleevesRolled: false
      };
    case "mason":
    case "leatherworker":
      return {
        shirt: 0xff8e603f,
        shirtShade: 0xff66432b,
        trim: 0xff747d8a,
        apron: 0xff573b28,
        belt: 0xff3e281a,
        buckle: 0xffb8c0ca,
        sleevesRolled: true
      };
    default: {
      const pair = DEFAULT_TUNICS[floorMod(variant, DEFAULT_TUNICS.length)]!;
      return {
        shirt: pair[0],
        shirtShade: pair[1],
        trim: shade(pair[0], 1.24),
        apron: shade(pair[1], 0.9),
        belt: 0xff4d3422,
        buckle: 0xffe0b856,
        sleevesRolled: (variant & 1) === 1
      };
    }
  }
}

function generateNurseJoy(): GeneratedSkin {
  const px = new Uint32Array(SKIN_WIDTH * SKIN_HEIGHT);
  const skin = 0xfffadbc8;
  const skinShade = 0xffe6b69c;
  const pinkHair = 0xfff48fb1;
  const pinkHairShade = 0xffd86891;
  const pinkHairBright = 0xffffb2cc;
  const dressWhite = 0xfff7f9fc;
  const dressShade = 0xffd9e1ed;
  const accentPink = 0xffe94e89;
  const accentPinkDark = 0xffb83265;
  const eyeBlue = 0xff3982d6;

  paintAnimeFaceBase(px, skin, skinShade, eyeBlue, pinkHairShade, true);

  fillRect(px, 8, 0, 8, 8, pinkHair);
  fillRect(px, 24, 8, 8, 7, pinkHairShade);
  fillRect(px, 0, 8, 8, 3, pinkHair);
  fillRect(px, 16, 8, 8, 3, pinkHair);
  fillRect(px, 0, 11, 4, 4, pinkHairShade);
  fillRect(px, 20, 11, 4, 4, pinkHairShade);
  fillRect(px, 8, 8, 8, 2, pinkHair);
  setPixel(px, 8, 10, pinkHair);
  setPixel(px, 15, 10, pinkHair);
  setPixel(px, 11, 10, pinkHairBright);
  setPixel(px, 12, 10, pinkHairBright);

  fillRect(px, 32, 8, 5, 4, pinkHairBright);
  fillRect(px, 51, 8, 5, 4, pinkHairBright);
  fillRect(px, 40, 8, 8, 2, pinkHairBright);
  fillRect(px, 41, 0, 6, 7, dressWhite);
  fillRect(px, 41, 6, 6, 3, dressWhite);
  fillRect(px, 41, 8, 6, 1, dressShade);
  setPixel(px, 43, 6, accentPink);
  setPixel(px, 44, 6, accentPink);
  fillRect(px, 42, 7, 4, 1, accentPink);
  setPixel(px, 43, 8, accentPink);
  setPixel(px, 44, 8, accentPink);

  paintShadedDressTorso(px, dressWhite, dressShade, accentPink, accentPinkDark);

  const nurseOutfit: OutfitPalette = {
    shirt: dressWhite,
    shirtShade: dressShade,
    trim: accentPink,
    apron: dressWhite,
    belt: accentPink,
    buckle: 0xffffe082,
    sleevesRolled: true
  };
  paintArm(px, 40, 16, 40, 32, 3, skin, skinShade, nurseOutfit);
  paintArm(px, 32, 48, 48, 48, 3, skin, skinShade, nurseOutfit);

  paintLeg(px, 0, 16, 0, 32, 0xfff2f5fa, 0xffd5dce8, accentPink, accentPinkDark, nurseOutfit);
  paintLeg(px, 16, 48, 0, 48, 0xfff2f5fa, 0xffd5dce8, accentPink, accentPinkDark, nurseOutfit);

  return { argbPixels: px, slimArms: true };
}

function generateSafariScout(): GeneratedSkin {
  const px = new Uint32Array(SKIN_WIDTH * SKIN_HEIGHT);
  const skin = 0xffe2ae8b;
  const skinShade = shade(skin, 0.87);
  const hair = 0xff533322;
  const hairShade = shade(hair, 0.78);
  const hairHi = shade(hair, 1.15);
  const khaki = 0xffc8b078;
  const khakiShade = 0xff9e8755;
  const emerald = 0xff28965a;
  const hatTan = 0xffb89458;
  const leather = 0xff543924;

  paintAnimeFaceBase(px, skin, skinShade, 0xff2a8a5c, hairShade, false);
  paintHair(px, 1, hair, hairShade, hairHi, false, skin);

  fillRect(px, 40, 0, 8, 8, hatTan);
  fillRect(px, 32, 8, 32, 2, shade(hatTan, 0.85));
  fillRect(px, 32, 9, 32, 1, leather);
  setPixel(px, 43, 9, 0xffe4b44b);
  setPixel(px, 44, 9, 0xffe4b44b);

  const outfit: OutfitPalette = {
    shirt: khaki,
    shirtShade: khakiShade,
    trim: emerald,
    apron: leather,
    belt: leather,
    buckle: 0xffe4b44b,
    sleevesRolled: true
  };
  paintShadedTorso(px, skin, outfit);
  fillRect(px, 21, 36, 6, 2, emerald);
  fillRect(px, 23, 38, 2, 3, shade(emerald, 1.15));
  fillRect(px, 20, 40, 3, 4, khakiShade);
  fillRect(px, 25, 40, 3, 4, khakiShade);
  fillRect(px, 32, 40, 8, 4, khakiShade);

  paintArm(px, 40, 16, 40, 32, 4, skin, skinShade, outfit);
  paintArm(px, 32, 48, 48, 48, 4, skin, skinShade, outfit);
  paintLeg(px, 0, 16, 0, 32, 0xff4a5a3e, 0xff34402b, 0xff4c3320, 0xff332114, outfit);
  paintLeg(px, 16, 48, 0, 48, 0xff4a5a3e, 0xff34402b, 0xff4c3320, 0xff332114, outfit);

  return { argbPixels: px, slimArms: false };
}

function generateArcaneCartographer(): GeneratedSkin {
  const px = new Uint32Array(SKIN_WIDTH * SKIN_HEIGHT);
  const skin = 0xfff2c6aa;
  const skinShade = shade(skin, 0.87);
  const hair = 0xff6b7384;
  const hairShade = shade(hair, 0.78);
  const hairHi = shade(hair, 1.15);
  const indigo = 0xff34427a;
  const indigoShade = 0xff222b54;
  const gold = 0xffe3bd5e;
  const leather = 0xff4a2f1d;

  paintAnimeFaceBase(px, skin, skinShade, 0xff2868b8, hairShade, false);
  paintHair(px, 2, hair, hairShade, hairHi, false, skin);

  const outfit: OutfitPalette = {
    shirt: indigo,
    shirtShade: indigoShade,
    trim: gold,
    apron: 0xfff4efe4,
    belt: leather,
    buckle: gold,
    sleevesRolled: false
  };
  paintProfessionHeadgear(px, "cartographer", outfit, true);
  paintShadedTorso(px, skin, outfit);
  paintProfessionTorsoOverlay(px, "cartographer", outfit);

  paintArm(px, 40, 16, 40, 32, 3, skin, skinShade, outfit);
  paintArm(px, 32, 48, 48, 48, 3, skin, skinShade, outfit);
  paintLeg(px, 0, 16, 0, 32, 0xff2b384f, 0xff1e2738, leather, 0xff2e1b10, outfit);
  paintLeg(px, 16, 48, 0, 48, 0xff2b384f, 0xff1e2738, leather, 0xff2e1b10, outfit);

  return { argbPixels: px, slimArms: true };
}

function generateMasterTinkerer(): GeneratedSkin {
  const px = new Uint32Array(SKIN_WIDTH * SKIN_HEIGHT);
  const skin = 0xffc68a62;
  const skinShade = shade(skin, 0.87);
  const hair = 0xff2b2220;
  const hairShade = shade(hair, 0.78);
  const hairHi = shade(hair, 1.15);
  const coat = 0xff5a555e;
  const coatShade = 0xff3b373e;
  const amber = 0xffd98236;
  const apron = 0xff6e4326;
  const leather = 0xff3d2515;

  paintAnimeFaceBase(px, skin, skinShade, 0xff9a6628, hairShade, false);
  paintHair(px, 0, hair, hairShade, hairHi, true, skin);

  const outfit: OutfitPalette = {
    shirt: coat,
    shirtShade: coatShade,
    trim: amber,
    apron,
    belt: leather,
    buckle: 0xffc5ccd6,
    sleevesRolled: true
  };
  paintProfessionHeadgear(px, "armorer", outfit, true);
  paintShadedTorso(px, skin, outfit);
  paintProfessionTorsoOverlay(px, "armorer", outfit);
  // Brass gadget pouch on chest
  fillRect(px, 22, 24, 4, 2, 0xff38b2ac);

  paintArm(px, 40, 16, 40, 32, 4, skin, skinShade, outfit);
  paintArm(px, 32, 48, 48, 48, 4, skin, skinShade, outfit);
  paintLeg(px, 0, 16, 0, 32, 0xff3e352d, 0xff2b251f, 0xff242934, 0xff191c24, outfit);
  paintLeg(px, 16, 48, 0, 48, 0xff3e352d, 0xff2b251f, 0xff242934, 0xff191c24, outfit);

  return { argbPixels: px, slimArms: false };
}

function generateBotanistHerbalist(): GeneratedSkin {
  const px = new Uint32Array(SKIN_WIDTH * SKIN_HEIGHT);
  const skin = 0xfffadbc8;
  const skinShade = shade(skin, 0.87);
  const hair = 0xff8c512d;
  const hairShade = shade(hair, 0.78);
  const hairHi = shade(hair, 1.15);
  const moss = 0xff4e7d47;
  const mossShade = 0xff365831;
  const lavender = 0xffb784d8;
  const leather = 0xff5a3a22;

  paintAnimeFaceBase(px, skin, skinShade, 0xff2a8a5c, hairShade, true);
  paintHair(px, 3, hair, hairShade, hairHi, false, skin);

  const outfit: OutfitPalette = {
    shirt: moss,
    shirtShade: mossShade,
    trim: lavender,
    apron: 0xffd8cdb8,
    belt: leather,
    buckle: 0xffe4b44b,
    sleevesRolled: false
  };
  paintProfessionHeadgear(px, "farmer", outfit, false);
  paintShadedTorso(px, skin, outfit);
  fillRect(px, 21, 36, 6, 9, 0xfff0eadc);
  fillRect(px, 22, 38, 4, 1, lavender);

  paintArm(px, 40, 16, 40, 32, 3, skin, skinShade, outfit);
  paintArm(px, 32, 48, 48, 48, 3, skin, skinShade, outfit);
  paintLeg(px, 0, 16, 0, 32, 0xff36453a, 0xff263129, leather, 0xff3a2414, outfit);
  paintLeg(px, 16, 48, 0, 48, 0xff36453a, 0xff263129, leather, 0xff3a2414, outfit);

  return { argbPixels: px, slimArms: true };
}

function generateBattleVeteran(): GeneratedSkin {
  const px = new Uint32Array(SKIN_WIDTH * SKIN_HEIGHT);
  const skin = 0xff9e6443;
  const skinShade = shade(skin, 0.87);
  const hair = 0xffd9dfe8;
  const hairShade = shade(hair, 0.78);
  const hairHi = shade(hair, 1.15);
  const crimson = 0xff9e2f38;
  const crimsonShade = 0xff6e1f26;
  const silver = 0xffd4dce6;
  const leather = 0xff2c2628;

  paintAnimeFaceBase(px, skin, skinShade, 0xff7948a6, hairShade, false);
  paintHair(px, 1, hair, hairShade, hairHi, true, skin);
  // Crimson battle headband across hat layer
  fillRect(px, 32, 9, 32, 2, crimson);
  fillRect(px, 43, 9, 2, 1, silver);

  const outfit: OutfitPalette = {
    shirt: crimson,
    shirtShade: crimsonShade,
    trim: silver,
    apron: 0xff2b303a,
    belt: leather,
    buckle: 0xffffd66b,
    sleevesRolled: true
  };
  paintShadedTorso(px, skin, outfit);
  fillRect(px, 20, 36, 8, 2, crimsonShade);
  fillRect(px, 23, 36, 2, 7, silver);

  paintArm(px, 40, 16, 40, 32, 4, skin, skinShade, outfit);
  paintArm(px, 32, 48, 48, 48, 4, skin, skinShade, outfit);
  paintLeg(px, 0, 16, 0, 32, 0xff242934, 0xff181b22, leather, 0xff443c3f, outfit);
  paintLeg(px, 16, 48, 0, 48, 0xff242934, 0xff181b22, leather, 0xff443c3f, outfit);

  return { argbPixels: px, slimArms: false };
}

function generateVillagerFromSpec(spec: SkinSpec): GeneratedSkin {
  const px = new Uint32Array(SKIN_WIDTH * SKIN_HEIGHT);
  const skin = SKIN_BASE[floorMod(spec.skinIdx, SKIN_BASE.length)]!;
  const skinShade = shade(skin, 0.87);
  const hair = HAIR_BASE[floorMod(spec.hairIdx, HAIR_BASE.length)]!;
  const hairShade = shade(hair, 0.78);
  const hairHighlight = shade(hair, 1.15);
  const eye = EYE_COLORS[floorMod(spec.eyeIdx, EYE_COLORS.length)]!;
  const pants = TROUSER_COLORS[floorMod(spec.trouserIdx, TROUSER_COLORS.length)]!;
  const pantsShade = shade(pants, 0.8);
  const sneaker = 0xff2c303a;
  const sneakerSole = 0xffeaeff7;

  const outfit = outfitForProfession(spec.profession, spec.outfitVariant);

  paintAnimeFaceBase(px, skin, skinShade, eye, hairShade, spec.slimArms);
  paintHair(
    px,
    spec.hairStyle,
    hair,
    hairShade,
    hairHighlight,
    spec.facialDetail && !spec.slimArms,
    skin
  );
  paintProfessionHeadgear(px, spec.profession, outfit, spec.facialDetail);

  paintShadedTorso(px, skin, outfit);
  paintProfessionTorsoOverlay(px, spec.profession, outfit);

  const armW = spec.slimArms ? 3 : 4;
  paintArm(px, 40, 16, 40, 32, armW, skin, skinShade, outfit);
  paintArm(px, 32, 48, 48, 48, armW, skin, skinShade, outfit);

  paintLeg(px, 0, 16, 0, 32, pants, pantsShade, sneaker, sneakerSole, outfit);
  paintLeg(px, 16, 48, 0, 48, pants, pantsShade, sneaker, sneakerSole, outfit);

  return { argbPixels: px, slimArms: spec.slimArms };
}

function buildVillagerSpec(index: number): SkinSpec {
  const profession = VILLAGER_PROFESSIONS[index % VILLAGER_PROFESSIONS.length]!;
  return {
    skinIdx: index % SKIN_BASE.length,
    hairIdx: (index * 3 + 1) % HAIR_BASE.length,
    hairStyle: index % 4,
    eyeIdx: (index * 5 + 2) % EYE_COLORS.length,
    trouserIdx: (index * 2 + 1) % TROUSER_COLORS.length,
    outfitVariant: index % DEFAULT_TUNICS.length,
    slimArms: index % 2 === 1,
    facialDetail: index % 3 === 0,
    profession
  };
}

function detectAlphaBlend(px: Uint32Array): boolean {
  for (let i = 0; i < px.length; i++) {
    const a = (px[i]! >>> 24) & 0xff;
    if (a > 0 && a < 255) {
      return true;
    }
  }
  return false;
}

function encodePng64x64(argbPixels: Uint32Array): Buffer {
  const png = new PNG({
    width: SKIN_WIDTH,
    height: SKIN_HEIGHT,
    colorType: 6,
    inputColorType: 6,
    inputHasAlpha: true,
    fill: true
  });

  for (let i = 0; i < argbPixels.length; i++) {
    const argb = argbPixels[i]!;
    const offset = i * 4;
    png.data[offset] = (argb >>> 16) & 0xff;
    png.data[offset + 1] = (argb >>> 8) & 0xff;
    png.data[offset + 2] = argb & 0xff;
    png.data[offset + 3] = (argb >>> 24) & 0xff;
  }

  return PNG.sync.write(png, { colorType: 6 });
}

const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

async function writeJson(filePath: string, data: unknown): Promise<void> {
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  if (EMOJI_PATTERN.test(serialized)) {
    throw new Error(`Unicode emoji detected in ${filePath}; emojis are strictly forbidden.`);
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, serialized, "utf8");
}

async function mergeLangEntries(
  rpOutDir: string,
  entries: Array<[string, string]>
): Promise<void> {
  const langPath = path.join(rpOutDir, "texts", "en_US.lang");
  let existingLines: string[] = [];
  try {
    const raw = await fs.readFile(langPath, "utf8");
    existingLines = raw.split(/\r?\n/).filter((line) => line.length > 0);
  } catch {
    existingLines = [];
  }
  const keyPrefixes = entries.map(([k]) => `${k}=`);
  const kept = existingLines.filter(
    (line) => !keyPrefixes.some((prefix) => line.startsWith(prefix))
  );
  const merged = [...kept, ...entries.map(([k, v]) => `${k}=${v}`)];
  const serialized = `${merged.join("\n")}\n`;
  if (EMOJI_PATTERN.test(serialized)) {
    throw new Error(`Unicode emoji detected in ${langPath}; emojis are strictly forbidden.`);
  }
  await fs.mkdir(path.dirname(langPath), { recursive: true });
  await fs.writeFile(langPath, serialized, "utf8");
}

function createBaseNpcComponents(family: string[]): Record<string, unknown> {
  return {
    "minecraft:type_family": {
      family
    },
    "minecraft:collision_box": {
      width: 0.6,
      height: 1.9
    },
    "minecraft:health": {
      value: 20,
      max: 20
    },
    "minecraft:damage_sensor": {
      triggers: [
        {
          cause: "all",
          deals_damage: "no"
        }
      ]
    },
    "minecraft:movement": {
      value: 0.4
    },
    "minecraft:navigation.walk": {
      can_path_over_water: true,
      avoid_water: true,
      avoid_damage_blocks: true,
      can_open_doors: true
    },
    "minecraft:movement.basic": {},
    "minecraft:jump.static": {},
    "minecraft:can_climb": {},
    "minecraft:physics": {},
    "minecraft:pushable": {
      is_pushable: true,
      is_pushable_by_piston: true
    },
    "minecraft:nameable": {},
    "minecraft:persistent": {},
    "minecraft:behavior.float": {
      priority: 0
    },
    "minecraft:behavior.random_stroll": {
      priority: 6,
      speed_multiplier: 0.6
    },
    "minecraft:behavior.look_at_player": {
      priority: 7,
      look_distance: 6.0,
      probability: 0.02
    },
    "minecraft:behavior.random_look_around": {
      priority: 8
    }
  };
}

function buildBpVariantNpcEntity(
  identifier: string,
  families: string[],
  entries: BakedSkinEntry[]
): Record<string, unknown> {
  const componentGroups: Record<string, unknown> = {};
  const randomize: Array<{ weight: number; add: { component_groups: string[] } }> = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const groupId = `livingrealms:variant_${String(i).padStart(2, "0")}`;
    componentGroups[groupId] = {
      "minecraft:variant": { value: i },
      "minecraft:mark_variant": { value: entry.slimArms ? 1 : 0 }
    };
    randomize.push({
      weight: 1,
      add: {
        component_groups: [groupId]
      }
    });
  }

  return {
    format_version: "1.21.50",
    "minecraft:entity": {
      description: {
        identifier,
        is_spawnable: true,
        is_summonable: true,
        is_experimental: false
      },
      component_groups: componentGroups,
      components: {
        ...createBaseNpcComponents(families),
        "minecraft:variant": { value: 0 },
        "minecraft:mark_variant": { value: entries[0]?.slimArms ? 1 : 0 }
      },
      events: {
        "minecraft:entity_spawned": {
          randomize
        }
      }
    }
  };
}

function buildBpSingleNpcEntity(opts: {
  identifier: string;
  families: string[];
  variant: number;
  markVariant: number;
}): Record<string, unknown> {
  return {
    format_version: "1.21.50",
    "minecraft:entity": {
      description: {
        identifier: opts.identifier,
        is_spawnable: true,
        is_summonable: true,
        is_experimental: false
      },
      components: {
        ...createBaseNpcComponents(opts.families),
        "minecraft:variant": { value: opts.variant },
        "minecraft:mark_variant": { value: opts.markVariant }
      }
    }
  };
}

function buildHumanoidGeometryModel(identifier: string, slimArms: boolean): Record<string, unknown> {
  const armWidth = slimArms ? 3 : 4;
  const rightArmOriginX = slimArms ? -7 : -8;
  return {
    description: {
      identifier,
      texture_width: 64,
      texture_height: 64,
      visible_bounds_width: 2,
      visible_bounds_height: 2.5,
      visible_bounds_offset: [0, 1, 0]
    },
    bones: [
      { name: "root", pivot: [0, 0, 0] },
      { name: "waist", parent: "root", pivot: [0, 12, 0] },
      {
        name: "body",
        parent: "waist",
        pivot: [0, 24, 0],
        cubes: [
          { origin: [-4, 12, -2], size: [8, 12, 4], uv: [16, 16] },
          { origin: [-4, 12, -2], size: [8, 12, 4], uv: [16, 32], inflate: 0.25 }
        ]
      },
      {
        name: "head",
        parent: "body",
        pivot: [0, 24, 0],
        cubes: [
          { origin: [-4, 24, -4], size: [8, 8, 8], uv: [0, 0] }
        ]
      },
      {
        name: "hat",
        parent: "head",
        pivot: [0, 24, 0],
        cubes: [
          { origin: [-4, 24, -4], size: [8, 8, 8], uv: [32, 0], inflate: 0.5 }
        ]
      },
      {
        name: "rightArm",
        parent: "body",
        pivot: [-5, 22, 0],
        cubes: [
          { origin: [rightArmOriginX, 12, -2], size: [armWidth, 12, 4], uv: [40, 16] },
          { origin: [rightArmOriginX, 12, -2], size: [armWidth, 12, 4], uv: [40, 32], inflate: 0.25 }
        ]
      },
      {
        name: "leftArm",
        parent: "body",
        pivot: [5, 22, 0],
        cubes: [
          { origin: [4, 12, -2], size: [armWidth, 12, 4], uv: [32, 48] },
          { origin: [4, 12, -2], size: [armWidth, 12, 4], uv: [48, 48], inflate: 0.25 }
        ]
      },
      {
        name: "rightLeg",
        parent: "root",
        pivot: [-1.9, 12, 0],
        cubes: [
          { origin: [-3.9, 0, -2], size: [4, 12, 4], uv: [0, 16] },
          { origin: [-3.9, 0, -2], size: [4, 12, 4], uv: [0, 32], inflate: 0.25 }
        ]
      },
      {
        name: "leftLeg",
        parent: "root",
        pivot: [1.9, 12, 0],
        cubes: [
          { origin: [-0.1, 0, -2], size: [4, 12, 4], uv: [16, 48] },
          { origin: [-0.1, 0, -2], size: [4, 12, 4], uv: [0, 48], inflate: 0.25 }
        ]
      }
    ]
  };
}

function buildRpClientEntity(opts: {
  identifier: string;
  textures: Record<string, string>;
  geometry: Record<string, string>;
  renderControllerId: string;
  alphaBlend: boolean;
  spawnEgg: { base_color: string; overlay_color: string };
}): Record<string, unknown> {
  return {
    format_version: "1.10.0",
    "minecraft:client_entity": {
      description: {
        identifier: opts.identifier,
        materials: {
          default: opts.alphaBlend ? "entity_alphablend" : "entity_alphatest"
        },
        textures: opts.textures,
        geometry: opts.geometry,
        animations: {
          look_at_target: "animation.common.look_at_target",
          move: "animation.humanoid.move",
          bob: "animation.humanoid.bob"
        },
        scripts: {
          pre_animation: [
            "variable.tcos0 = (math.cos(query.modified_distance_moved * 38.17) * query.modified_move_speed) * 57.3;"
          ],
          animate: [
            "look_at_target",
            { move: "query.modified_move_speed" },
            "bob"
          ]
        },
        render_controllers: [opts.renderControllerId],
        spawn_egg: opts.spawnEgg
      }
    }
  };
}

export async function bakeVillagerSkins(opts: {
  bpOutDir: string;
  rpOutDir: string;
  villagerCount: number;
}): Promise<BakedSkinEntry[]> {
  if (!Number.isInteger(opts.villagerCount) || opts.villagerCount < 0) {
    throw new Error(
      `villagerCount must be a non-negative integer, received: ${opts.villagerCount}`
    );
  }

  const textureDir = path.join(opts.rpOutDir, "textures", "entity", "npc");
  await fs.mkdir(textureDir, { recursive: true });

  const entries: BakedSkinEntry[] = [];

  async function writeSkin(
    meta: Omit<BakedSkinEntry, "alphaBlend" | "texturePath">,
    skin: GeneratedSkin
  ): Promise<BakedSkinEntry> {
    const texturePath = `textures/entity/npc/${meta.id}`;
    const pngBuffer = encodePng64x64(skin.argbPixels);
    await fs.writeFile(path.join(opts.rpOutDir, `${texturePath}.png`), pngBuffer);
    const entry: BakedSkinEntry = {
      ...meta,
      slimArms: skin.slimArms,
      alphaBlend: detectAlphaBlend(skin.argbPixels),
      texturePath
    };
    entries.push(entry);
    return entry;
  }

  const nurseEntry = await writeSkin(
    { id: "nurse_joy", role: "nurse_joy", slimArms: true },
    generateNurseJoy()
  );

  const travelerArchetypes: Array<{
    id: string;
    archetype: string;
    generator: () => GeneratedSkin;
  }> = [
    { id: "traveler_0", archetype: "safari_scout", generator: generateSafariScout },
    { id: "traveler_1", archetype: "arcane_cartographer", generator: generateArcaneCartographer },
    { id: "traveler_2", archetype: "master_tinkerer", generator: generateMasterTinkerer },
    { id: "traveler_3", archetype: "botanist_herbalist", generator: generateBotanistHerbalist },
    { id: "traveler_4", archetype: "battle_veteran", generator: generateBattleVeteran }
  ];

  const travelerEntries: BakedSkinEntry[] = [];
  for (const spec of travelerArchetypes) {
    const skin = spec.generator();
    const entry = await writeSkin(
      {
        id: spec.id,
        role: "traveler",
        archetype: spec.archetype,
        slimArms: skin.slimArms
      },
      skin
    );
    travelerEntries.push(entry);
  }

  const villagerEntries: BakedSkinEntry[] = [];
  for (let i = 0; i < opts.villagerCount; i++) {
    const padded = String(i).padStart(2, "0");
    const spec = buildVillagerSpec(i);
    const skin = generateVillagerFromSpec(spec);
    const entry = await writeSkin(
      {
        id: `villager_${padded}`,
        role: "villager",
        slimArms: skin.slimArms
      },
      skin
    );
    villagerEntries.push(entry);
  }

  // Emit custom dual-arm humanoid geometry without conflicting vanilla lead_hold locators
  await writeJson(path.join(opts.rpOutDir, "models", "entity", "npc_humanoid.geo.json"), {
    format_version: "1.12.0",
    "minecraft:geometry": [
      buildHumanoidGeometryModel("geometry.livingrealms.humanoid_wide", false),
      buildHumanoidGeometryModel("geometry.livingrealms.humanoid_slim", true)
    ]
  });

  // Emit BP & RP files for Nurse Joy
  await writeJson(
    path.join(opts.bpOutDir, "entities", "npc_nurse_joy.json"),
    buildBpSingleNpcEntity({
      identifier: "livingrealms:npc_nurse_joy",
      families: ["livingrealms_npc", "nurse_joy", "mob"],
      variant: 0,
      markVariant: nurseEntry.slimArms ? 1 : 0
    })
  );
  await writeJson(
    path.join(opts.rpOutDir, "entity", "npc_nurse_joy.entity.json"),
    buildRpClientEntity({
      identifier: "livingrealms:npc_nurse_joy",
      textures: { default: nurseEntry.texturePath },
      geometry: { slim: "geometry.livingrealms.humanoid_slim" },
      renderControllerId: "controller.render.livingrealms.npc_nurse_joy",
      alphaBlend: nurseEntry.alphaBlend,
      spawnEgg: { base_color: "#F7F9FC", overlay_color: "#E94E89" }
    })
  );
  await writeJson(
    path.join(
      opts.rpOutDir,
      "render_controllers",
      "npc_nurse_joy.render_controllers.json"
    ),
    {
      format_version: "1.8.0",
      render_controllers: {
        "controller.render.livingrealms.npc_nurse_joy": {
          geometry: "Geometry.slim",
          materials: [{ "*": "Material.default" }],
          textures: ["Texture.default"]
        }
      }
    }
  );

  // Emit BP & RP files for Traveling Merchants (variants 0..4)
  await writeJson(
    path.join(opts.bpOutDir, "entities", "npc_traveler.json"),
    buildBpVariantNpcEntity(
      "livingrealms:npc_traveler",
      ["livingrealms_npc", "traveler", "mob"],
      travelerEntries
    )
  );
  const travelerTextures: Record<string, string> = {};
  const travelerSkinArrayRefs: string[] = [];
  for (const t of travelerEntries) {
    travelerTextures[t.id] = t.texturePath;
    travelerSkinArrayRefs.push(`Texture.${t.id}`);
  }
  await writeJson(
    path.join(opts.rpOutDir, "entity", "npc_traveler.entity.json"),
    buildRpClientEntity({
      identifier: "livingrealms:npc_traveler",
      textures: travelerTextures,
      geometry: {
        wide: "geometry.livingrealms.humanoid_wide",
        slim: "geometry.livingrealms.humanoid_slim"
      },
      renderControllerId: "controller.render.livingrealms.npc_traveler",
      alphaBlend: travelerEntries.some((t) => t.alphaBlend),
      spawnEgg: { base_color: "#C8B078", overlay_color: "#28965A" }
    })
  );
  await writeJson(
    path.join(
      opts.rpOutDir,
      "render_controllers",
      "npc_traveler.render_controllers.json"
    ),
    {
      format_version: "1.8.0",
      render_controllers: {
        "controller.render.livingrealms.npc_traveler": {
          arrays: {
            geometries: {
              "Array.geos": ["Geometry.wide", "Geometry.slim"]
            },
            textures: {
              "Array.skins": travelerSkinArrayRefs
            }
          },
          geometry: "Array.geos[query.mark_variant]",
          materials: [{ "*": "Material.default" }],
          textures: ["Array.skins[query.variant]"]
        }
      }
    }
  );

  // Emit BP & RP files for diverse Villagers when villagerCount > 0
  if (villagerEntries.length > 0) {
    await writeJson(
      path.join(opts.bpOutDir, "entities", "npc_villager.json"),
      buildBpVariantNpcEntity(
        "livingrealms:npc_villager",
        ["livingrealms_npc", "villager", "mob"],
        villagerEntries
      )
    );

    const villagerTextures: Record<string, string> = {};
    const skinArrayRefs: string[] = [];
    for (const v of villagerEntries) {
      villagerTextures[v.id] = v.texturePath;
      skinArrayRefs.push(`Texture.${v.id}`);
    }

    await writeJson(
      path.join(opts.rpOutDir, "entity", "npc_villager.entity.json"),
      buildRpClientEntity({
        identifier: "livingrealms:npc_villager",
        textures: villagerTextures,
        geometry: {
          wide: "geometry.livingrealms.humanoid_wide",
          slim: "geometry.livingrealms.humanoid_slim"
        },
        renderControllerId: "controller.render.livingrealms.npc_villager",
        alphaBlend: villagerEntries.some((v) => v.alphaBlend),
        spawnEgg: { base_color: "#3A7265", overlay_color: "#E0B856" }
      })
    );
    await writeJson(
      path.join(
        opts.rpOutDir,
        "render_controllers",
        "npc_villager.render_controllers.json"
      ),
      {
        format_version: "1.8.0",
        render_controllers: {
          "controller.render.livingrealms.npc_villager": {
            arrays: {
              geometries: {
                "Array.geos": ["Geometry.wide", "Geometry.slim"]
              },
              textures: {
                "Array.skins": skinArrayRefs
              }
            },
            geometry: "Array.geos[query.mark_variant]",
            materials: [{ "*": "Material.default" }],
            textures: ["Array.skins[query.variant]"]
          }
        }
      }
    );
  }

  const langEntries: Array<[string, string]> = [
    ["entity.livingrealms:npc_nurse_joy.name", "Nurse Joy"],
    ["entity.livingrealms:npc_traveler.name", "Traveling Merchant"]
  ];
  if (villagerEntries.length > 0) {
    langEntries.push(["entity.livingrealms:npc_villager.name", "Villager"]);
  }
  await mergeLangEntries(opts.rpOutDir, langEntries);

  return entries;
}

const DEFAULT_TRAINERS_FALLBACK: TrainerRoleConfig[] = [
  { id: "youngster", displayName: "Youngster Joey", variant: 0, slimArms: false },
  { id: "lass", displayName: "Lass Clara", variant: 1, slimArms: true },
  { id: "bug_catcher", displayName: "Bug Catcher Sammy", variant: 2, slimArms: false },
  { id: "hiker", displayName: "Hiker Nob", variant: 3, slimArms: false },
  { id: "swimmer", displayName: "Swimmer Maya", variant: 4, slimArms: true },
  { id: "ace_trainer", displayName: "Ace Trainer Vance", variant: 5, slimArms: false },
  { id: "hex_maniac", displayName: "Hex Maniac Valerie", variant: 6, slimArms: true },
  { id: "dragon_tamer", displayName: "Dragon Tamer Lance", variant: 7, slimArms: false }
];

const DEFAULT_GYM_LEADERS_FALLBACK: TrainerRoleConfig[] = [
  { id: "brock_boulder", displayName: "Brock", variant: 0, slimArms: false },
  { id: "misty_cascade", displayName: "Misty", variant: 1, slimArms: true },
  { id: "surge_thunder", displayName: "Lt. Surge", variant: 2, slimArms: false },
  { id: "erika_rainbow", displayName: "Erika", variant: 3, slimArms: true },
  { id: "koga_soul", displayName: "Koga", variant: 4, slimArms: false },
  { id: "sabrina_marsh", displayName: "Sabrina", variant: 5, slimArms: true },
  { id: "blaine_volcano", displayName: "Blaine", variant: 6, slimArms: false },
  { id: "giovanni_earth", displayName: "Giovanni", variant: 7, slimArms: false }
];

async function loadTrainersConfig(trainersConfigPath?: string): Promise<TrainersConfigFile> {
  const candidates: string[] = [];
  if (trainersConfigPath) {
    candidates.push(trainersConfigPath);
  } else {
    candidates.push(path.resolve(process.cwd(), "config/trainers.json"));
  }

  for (const cand of candidates) {
    try {
      const raw = await fs.readFile(cand, "utf8");
      if (EMOJI_PATTERN.test(raw)) {
        throw new Error(`Unicode emoji detected in ${cand}; emojis are strictly forbidden.`);
      }
      const parsed = JSON.parse(raw) as TrainersConfigFile;
      if (
        Array.isArray(parsed.trainers) &&
        parsed.trainers.length === 8 &&
        Array.isArray(parsed.gymLeaders) &&
        parsed.gymLeaders.length === 8
      ) {
        return {
          trainers: [...parsed.trainers].sort((a, b) => a.variant - b.variant),
          gymLeaders: [...parsed.gymLeaders].sort((a, b) => a.variant - b.variant)
        };
      }
    } catch (err) {
      if (trainersConfigPath) {
        throw err;
      }
    }
  }

  return {
    trainers: DEFAULT_TRAINERS_FALLBACK,
    gymLeaders: DEFAULT_GYM_LEADERS_FALLBACK
  };
}

interface TrainerVisualPreset {
  skin: number;
  hair: number;
  hairStyle: number;
  eye: number;
  shirt: number;
  trim: number;
  pants: number;
  shoes: number;
  hatColor?: number;
  capeOrTieColor?: number;
  glasses?: boolean;
  blush?: boolean;
  sleevesRolled?: boolean;
}

const TRAINER_PRESETS: readonly TrainerVisualPreset[] = [
  // 0: Youngster Joey (red cap, blue t-shirt, khaki shorts)
  {
    skin: 0xfff2c6aa,
    hair: 0xff3d2b22,
    hairStyle: 1,
    eye: 0xff2868b8,
    shirt: 0xff2d66b8,
    trim: 0xffe4be3e,
    pants: 0xffb89b6a,
    shoes: 0xffc83e3b,
    hatColor: 0xffd13b3b,
    sleevesRolled: true
  },
  // 1: Lass Clara (pastel pink bow/hairband, sky blue cardigan, navy skirt/pants)
  {
    skin: 0xfffadbc8,
    hair: 0xff9b5a34,
    hairStyle: 3,
    eye: 0xff2a8a5c,
    shirt: 0xff5a9ee0,
    trim: 0xfff288b0,
    pants: 0xff2b384f,
    shoes: 0xff8c4a32,
    hatColor: 0xfff288b0,
    blush: true,
    sleevesRolled: false
  },
  // 2: Bug Catcher Sammy (straw sun hat, olive vest, brown shorts)
  {
    skin: 0xffe2ae8b,
    hair: 0xff533322,
    hairStyle: 0,
    eye: 0xff684228,
    shirt: 0xff5d873e,
    trim: 0xffd6b254,
    pants: 0xff6b5238,
    shoes: 0xff4c3320,
    hatColor: 0xffe0c05e,
    sleevesRolled: true
  },
  // 3: Hiker Nob (orange flannel, rugged beard, dark brown vest/trousers)
  {
    skin: 0xffc68a62,
    hair: 0xff3d251b,
    hairStyle: 0,
    eye: 0xff4a6b88,
    shirt: 0xffc45a2d,
    trim: 0xff6e482b,
    pants: 0xff3e352d,
    shoes: 0xff2c241d,
    hatColor: 0xff4a5d3e,
    sleevesRolled: true
  },
  // 4: Swimmer Maya (aqua swim rashguard, goggles on forehead)
  {
    skin: 0xffe2ae8b,
    hair: 0xff2b5fa8,
    hairStyle: 2,
    eye: 0xff2868b8,
    shirt: 0xff2ca8c8,
    trim: 0xfff5d442,
    pants: 0xff1e4e7a,
    shoes: 0xff226688,
    glasses: true,
    blush: true,
    sleevesRolled: true
  },
  // 5: Ace Trainer Vance (crimson & black tactical jacket, silver hair)
  {
    skin: 0xfff2c6aa,
    hair: 0xffb8c2d0,
    hairStyle: 2,
    eye: 0xffb03a48,
    shirt: 0xff2a2d36,
    trim: 0xffd93848,
    pants: 0xff1e222b,
    shoes: 0xffd93848,
    capeOrTieColor: 0xffd93848,
    sleevesRolled: false
  },
  // 6: Hex Maniac Valerie (violet hair, dark gothic dress, mystical eye)
  {
    skin: 0xfffadbc8,
    hair: 0xff5a3d82,
    hairStyle: 3,
    eye: 0xff9b52d6,
    shirt: 0xff35244d,
    trim: 0xff9b6be0,
    pants: 0xff231836,
    shoes: 0xff1b1328,
    blush: true,
    sleevesRolled: false
  },
  // 7: Dragon Tamer Lance (navy armor tunic, crimson cape collar, spiky red hair)
  {
    skin: 0xfff2c6aa,
    hair: 0xffb8322a,
    hairStyle: 1,
    eye: 0xff9a6628,
    shirt: 0xff233452,
    trim: 0xffe3b84a,
    pants: 0xff1a2236,
    shoes: 0xff2c303a,
    capeOrTieColor: 0xffb8242c,
    sleevesRolled: false
  }
];

const GYM_LEADER_PRESETS: readonly TrainerVisualPreset[] = [
  // 0: Brock (spiky dark hair, olive vest over orange shirt, stone-gray trousers)
  {
    skin: 0xffc68a62,
    hair: 0xff2b2220,
    hairStyle: 0,
    eye: 0xff3a2a20,
    shirt: 0xff536b3e,
    trim: 0xffd47a2e,
    pants: 0xff5a5c63,
    shoes: 0xff38332e,
    sleevesRolled: true
  },
  // 1: Misty (orange side ponytail, yellow tank, denim blue)
  {
    skin: 0xfffadbc8,
    hair: 0xffd96b27,
    hairStyle: 2,
    eye: 0xff288a8a,
    shirt: 0xfff2cc46,
    trim: 0xffe04848,
    pants: 0xff3a6cb8,
    shoes: 0xffd94646,
    blush: true,
    sleevesRolled: true
  },
  // 2: Lt. Surge (blonde flat-top, olive army jacket, gold dogtags/belt, shades)
  {
    skin: 0xffe2ae8b,
    hair: 0xffe8c65a,
    hairStyle: 0,
    eye: 0xff2868b8,
    shirt: 0xff465938,
    trim: 0xffe8bd48,
    pants: 0xff34402b,
    shoes: 0xff26211c,
    glasses: true,
    sleevesRolled: false
  },
  // 3: Erika (dark navy kimono hair, emerald-gold floral kimono)
  {
    skin: 0xfffadbc8,
    hair: 0xff1f2438,
    hairStyle: 3,
    eye: 0xff425278,
    shirt: 0xff2d8258,
    trim: 0xffe8b44c,
    pants: 0xff9e384e,
    shoes: 0xff70482c,
    hatColor: 0xfff2a2c0,
    blush: true,
    sleevesRolled: false
  },
  // 4: Koga (purple ninja shinobi outfit, crimson scarf, dark headband)
  {
    skin: 0xffd9a07c,
    hair: 0xff4c5468,
    hairStyle: 1,
    eye: 0xff684228,
    shirt: 0xff482d63,
    trim: 0xffc83b46,
    pants: 0xff291c3a,
    shoes: 0xff211e26,
    capeOrTieColor: 0xffc83b46,
    sleevesRolled: false
  },
  // 5: Sabrina (long dark-teal hair, crimson & gold psychic top, dark leggings)
  {
    skin: 0xfffadbc8,
    hair: 0xff233c48,
    hairStyle: 3,
    eye: 0xffb8324e,
    shirt: 0xffb83244,
    trim: 0xffe8c05a,
    pants: 0xff262833,
    shoes: 0xff8a2232,
    blush: true,
    sleevesRolled: false
  },
  // 6: Blaine (white mustache/lab coat, crimson volcanic tie, dark sunglasses)
  {
    skin: 0xfff2c6aa,
    hair: 0xffe4e8f0,
    hairStyle: 0,
    eye: 0xff4a6b88,
    shirt: 0xfff0f2f7,
    trim: 0xffd94828,
    pants: 0xff4c2b34,
    shoes: 0xff2a2024,
    glasses: true,
    capeOrTieColor: 0xffd94828,
    sleevesRolled: false
  },
  // 7: Giovanni (slick dark hair, charcoal boss suit, crimson tie, gold pin)
  {
    skin: 0xffe2ae8b,
    hair: 0xff241f22,
    hairStyle: 1,
    eye: 0xff3b322c,
    shirt: 0xff2c303a,
    trim: 0xffe4b846,
    pants: 0xff20232b,
    shoes: 0xff17191f,
    capeOrTieColor: 0xffb82834,
    sleevesRolled: false
  }
];

function generateTrainerStyleSkin(
  preset: TrainerVisualPreset,
  slimArms: boolean,
  isGymLeader: boolean
): GeneratedSkin {
  const px = new Uint32Array(SKIN_WIDTH * SKIN_HEIGHT);
  const skinShade = shade(preset.skin, 0.87);
  const hairShade = shade(preset.hair, 0.78);
  const hairHi = shade(preset.hair, 1.15);
  const shirtShade = shade(preset.shirt, 0.8);
  const pantsShade = shade(preset.pants, 0.8);
  const shoeSole = shade(preset.shoes, 0.75);

  const outfit: OutfitPalette = {
    shirt: preset.shirt,
    shirtShade,
    trim: preset.trim,
    apron: preset.trim,
    belt: isGymLeader ? 0xff282b33 : 0xff4d3422,
    buckle: isGymLeader ? 0xffffd54f : 0xffe0b856,
    sleevesRolled: preset.sleevesRolled ?? false
  };

  paintAnimeFaceBase(
    px,
    preset.skin,
    skinShade,
    preset.eye,
    hairShade,
    Boolean(preset.blush)
  );
  paintHair(
    px,
    preset.hairStyle,
    preset.hair,
    hairShade,
    hairHi,
    false,
    preset.skin
  );

  // Optional headgear / glasses / gym headband
  if (preset.hatColor) {
    fillRect(px, 40, 0, 8, 8, preset.hatColor);
    fillRect(px, 32, 8, 32, 2, shade(preset.hatColor, 0.85));
    fillRect(px, 41, 9, 6, 1, 0xfff8fafc);
  }
  if (preset.glasses) {
    fillRect(px, 41, 12, 2, 2, 0xff222630);
    fillRect(px, 45, 12, 2, 2, 0xff222630);
    setPixel(px, 43, 12, preset.trim);
    setPixel(px, 44, 12, preset.trim);
  }

  paintShadedTorso(px, preset.skin, outfit);

  // Torso badge/lapel/tie overlay
  if (preset.capeOrTieColor) {
    fillRect(px, 23, 36, 2, 9, preset.capeOrTieColor);
    fillRect(px, 32, 36, 8, 11, preset.capeOrTieColor);
  } else {
    fillRect(px, 21, 36, 2, 10, preset.trim);
    fillRect(px, 25, 36, 2, 10, preset.trim);
  }
  if (isGymLeader) {
    setPixel(px, 22, 38, 0xffffe066);
    setPixel(px, 25, 38, 0xffffe066);
  }

  const armW = slimArms ? 3 : 4;
  paintArm(px, 40, 16, 40, 32, armW, preset.skin, skinShade, outfit);
  paintArm(px, 32, 48, 48, 48, armW, preset.skin, skinShade, outfit);

  paintLeg(
    px,
    0,
    16,
    0,
    32,
    preset.pants,
    pantsShade,
    preset.shoes,
    shoeSole,
    outfit
  );
  paintLeg(
    px,
    16,
    48,
    0,
    48,
    preset.pants,
    pantsShade,
    preset.shoes,
    shoeSole,
    outfit
  );

  return { argbPixels: px, slimArms };
}

function buildBpVariantEntity(opts: {
  identifier: string;
  families: string[];
  entries: BakedTrainerSkinEntry[];
}): Record<string, unknown> {
  const componentGroups: Record<string, unknown> = {};
  const randomize: Array<{ weight: number; add: { component_groups: string[] } }> = [];
  const events: Record<string, unknown> = {};

  for (const entry of opts.entries) {
    const groupId = `livingrealms:variant_${String(entry.variant).padStart(2, "0")}`;
    componentGroups[groupId] = {
      "minecraft:variant": { value: entry.variant },
      "minecraft:mark_variant": { value: entry.slimArms ? 1 : 0 }
    };
    randomize.push({
      weight: 1,
      add: {
        component_groups: [groupId]
      }
    });
    events[`livingrealms:set_variant_${String(entry.variant).padStart(2, "0")}`] = {
      add: {
        component_groups: [groupId]
      }
    };
  }

  events["minecraft:entity_spawned"] = { randomize };

  return {
    format_version: "1.21.50",
    "minecraft:entity": {
      description: {
        identifier: opts.identifier,
        is_spawnable: true,
        is_summonable: true,
        is_experimental: false
      },
      component_groups: componentGroups,
      components: {
        ...createBaseNpcComponents(opts.families),
        "minecraft:variant": { value: opts.entries[0]?.variant ?? 0 },
        "minecraft:mark_variant": { value: opts.entries[0]?.slimArms ? 1 : 0 }
      },
      events
    }
  };
}

export async function bakeTrainerSkins(opts: {
  bpOutDir: string;
  rpOutDir: string;
  trainersConfigPath?: string;
}): Promise<BakedTrainerSkinEntry[]> {
  const cfg = await loadTrainersConfig(opts.trainersConfigPath);
  const textureDir = path.join(opts.rpOutDir, "textures", "entity", "npc");
  await fs.mkdir(textureDir, { recursive: true });

  // Ensure humanoid geometry exists even when called standalone without bakeVillagerSkins
  await writeJson(path.join(opts.rpOutDir, "models", "entity", "npc_humanoid.geo.json"), {
    format_version: "1.12.0",
    "minecraft:geometry": [
      buildHumanoidGeometryModel("geometry.livingrealms.humanoid_wide", false),
      buildHumanoidGeometryModel("geometry.livingrealms.humanoid_slim", true)
    ]
  });

  const allEntries: BakedTrainerSkinEntry[] = [];

  async function bakeRoleGroup(
    role: "trainer" | "gym_leader",
    defs: TrainerRoleConfig[],
    presets: readonly TrainerVisualPreset[],
    prefix: string
  ): Promise<BakedTrainerSkinEntry[]> {
    const groupEntries: BakedTrainerSkinEntry[] = [];
    for (const def of defs) {
      const padded = String(def.variant).padStart(2, "0");
      const id = `${prefix}_${padded}`;
      const preset = presets[def.variant % presets.length]!;
      const skin = generateTrainerStyleSkin(preset, def.slimArms, role === "gym_leader");
      const texturePath = `textures/entity/npc/${id}`;
      const pngBuffer = encodePng64x64(skin.argbPixels);
      await fs.writeFile(path.join(opts.rpOutDir, `${texturePath}.png`), pngBuffer);
      const entry: BakedTrainerSkinEntry = {
        id,
        role,
        variant: def.variant,
        slimArms: def.slimArms,
        alphaBlend: detectAlphaBlend(skin.argbPixels),
        texturePath,
        displayName: def.displayName
      };
      groupEntries.push(entry);
      allEntries.push(entry);
    }
    return groupEntries;
  }

  const trainerEntries = await bakeRoleGroup(
    "trainer",
    cfg.trainers,
    TRAINER_PRESETS,
    "trainer"
  );
  const leaderEntries = await bakeRoleGroup(
    "gym_leader",
    cfg.gymLeaders,
    GYM_LEADER_PRESETS,
    "gym_leader"
  );

  // BP entities
  await writeJson(
    path.join(opts.bpOutDir, "entities", "npc_trainer.json"),
    buildBpVariantEntity({
      identifier: "livingrealms:npc_trainer",
      families: ["livingrealms_npc", "trainer", "mob"],
      entries: trainerEntries
    })
  );
  await writeJson(
    path.join(opts.bpOutDir, "entities", "npc_gym_leader.json"),
    buildBpVariantEntity({
      identifier: "livingrealms:npc_gym_leader",
      families: ["livingrealms_npc", "gym_leader", "mob"],
      entries: leaderEntries
    })
  );

  // Spawn rule for roaming Trainers across Overworld surface biomes
  await writeJson(path.join(opts.bpOutDir, "spawn_rules", "npc_trainer.json"), {
    format_version: "1.8.0",
    "minecraft:spawn_rules": {
      description: {
        identifier: "livingrealms:npc_trainer",
        population_control: "animal"
      },
      conditions: [
        {
          "minecraft:spawns_on_surface": {},
          "minecraft:brightness_filter": {
            min: 7,
            max: 15,
            adjust_for_weather: true
          },
          "minecraft:weight": {
            default: 6
          },
          "minecraft:herd": {
            min_size: 1,
            max_size: 1
          },
          "minecraft:density_limit": {
            surface: 2
          },
          "minecraft:biome_filter": {
            any_of: [
              { test: "has_biome_tag", operator: "==", value: "overworld" },
              { test: "has_biome_tag", operator: "==", value: "plains" },
              { test: "has_biome_tag", operator: "==", value: "forest" },
              { test: "has_biome_tag", operator: "==", value: "flower_forest" },
              { test: "has_biome_tag", operator: "==", value: "meadow" },
              { test: "has_biome_tag", operator: "==", value: "hills" },
              { test: "has_biome_tag", operator: "==", value: "swamp" },
              { test: "has_biome_tag", operator: "==", value: "taiga" },
              { test: "has_biome_tag", operator: "==", value: "mesa" },
              { test: "has_biome_tag", operator: "==", value: "desert" },
              { test: "has_biome_tag", operator: "==", value: "livingrealms:autumn_maple_grove" },
              { test: "has_biome_tag", operator: "==", value: "livingrealms:sakura_blossom_meadow" },
              { test: "has_biome_tag", operator: "==", value: "livingrealms:lavender_highlands" },
              { test: "has_biome_tag", operator: "==", value: "livingrealms:cypress_bayou" },
              { test: "has_biome_tag", operator: "==", value: "livingrealms:frostpine_taiga" },
              { test: "has_biome_tag", operator: "==", value: "livingrealms:sunstone_canyon" }
            ]
          }
        }
      ]
    }
  });

  // RP client entities & render controllers
  const roleGroups = [
    {
      entityId: "livingrealms:npc_trainer",
      slug: "npc_trainer",
      entries: trainerEntries,
      spawnEgg: { base_color: "#D13B3B", overlay_color: "#2D66B8" }
    },
    {
      entityId: "livingrealms:npc_gym_leader",
      slug: "npc_gym_leader",
      entries: leaderEntries,
      spawnEgg: { base_color: "#2C303A", overlay_color: "#E4B846" }
    }
  ];

  for (const grp of roleGroups) {
    const textures: Record<string, string> = {};
    const skinRefs: string[] = [];
    for (const entry of grp.entries) {
      textures[entry.id] = entry.texturePath;
      skinRefs.push(`Texture.${entry.id}`);
    }

    await writeJson(path.join(opts.rpOutDir, "entity", `${grp.slug}.entity.json`), {
      ...buildRpClientEntity({
        identifier: grp.entityId,
        textures,
        geometry: {
          wide: "geometry.livingrealms.humanoid_wide",
          slim: "geometry.livingrealms.humanoid_slim"
        },
        renderControllerId: `controller.render.livingrealms.${grp.slug}`,
        alphaBlend: grp.entries.some((e) => e.alphaBlend),
        spawnEgg: grp.spawnEgg
      })
    });

    await writeJson(
      path.join(opts.rpOutDir, "render_controllers", `${grp.slug}.render_controllers.json`),
      {
        format_version: "1.8.0",
        render_controllers: {
          [`controller.render.livingrealms.${grp.slug}`]: {
            arrays: {
              geometries: {
                "Array.geos": ["Geometry.wide", "Geometry.slim"]
              },
              textures: {
                "Array.skins": skinRefs
              }
            },
            geometry: "Array.geos[query.mark_variant]",
            materials: [{ "*": "Material.default" }],
            textures: ["Array.skins[query.variant]"]
          }
        }
      }
    );
  }

  await mergeLangEntries(opts.rpOutDir, [
    ["entity.livingrealms:npc_trainer.name", "Pokemon Trainer"],
    ["entity.livingrealms:npc_gym_leader.name", "Gym Leader"]
  ]);

  return allEntries;
}

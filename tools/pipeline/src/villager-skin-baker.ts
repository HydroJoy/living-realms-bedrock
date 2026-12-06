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

function buildBpVillagerEntity(villagers: BakedSkinEntry[]): Record<string, unknown> {
  const componentGroups: Record<string, unknown> = {};
  const randomize: Array<{ weight: number; add: { component_groups: string[] } }> = [];

  for (let i = 0; i < villagers.length; i++) {
    const entry = villagers[i]!;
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
        identifier: "livingrealms:npc_villager",
        is_spawnable: true,
        is_summonable: true,
        is_experimental: false
      },
      component_groups: componentGroups,
      components: {
        ...createBaseNpcComponents(["livingrealms_npc", "villager", "mob"]),
        "minecraft:variant": { value: 0 },
        "minecraft:mark_variant": { value: villagers[0]?.slimArms ? 1 : 0 }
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

  const safariScoutEntry = await writeSkin(
    {
      id: "traveler_safari_scout",
      role: "traveler",
      archetype: "safari_scout",
      slimArms: false
    },
    generateSafariScout()
  );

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

  // Emit BP & RP files for Traveler (Safari Scout)
  await writeJson(
    path.join(opts.bpOutDir, "entities", "npc_traveler.json"),
    buildBpSingleNpcEntity({
      identifier: "livingrealms:npc_traveler",
      families: ["livingrealms_npc", "traveler", "mob"],
      variant: 0,
      markVariant: safariScoutEntry.slimArms ? 1 : 0
    })
  );
  await writeJson(
    path.join(opts.rpOutDir, "entity", "npc_traveler.entity.json"),
    buildRpClientEntity({
      identifier: "livingrealms:npc_traveler",
      textures: { safari_scout: safariScoutEntry.texturePath },
      geometry: {
        wide: "geometry.livingrealms.humanoid_wide",
        slim: "geometry.livingrealms.humanoid_slim"
      },
      renderControllerId: "controller.render.livingrealms.npc_traveler",
      alphaBlend: safariScoutEntry.alphaBlend,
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
              "Array.skins": ["Texture.safari_scout"]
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
      buildBpVillagerEntity(villagerEntries)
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

  return entries;
}

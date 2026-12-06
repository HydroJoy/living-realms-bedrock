import fs from "node:fs/promises";
import path from "node:path";

const NAMESPACE = "livingrealms";
const FEATURE_FORMAT_VERSION = "1.13.0";
const BLOCK_STATE_VERSION = 18168865;
const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;

export const NBT_TAG = {
  END: 0,
  BYTE: 1,
  SHORT: 2,
  INT: 3,
  LONG: 4,
  FLOAT: 5,
  DOUBLE: 6,
  BYTE_ARRAY: 7,
  STRING: 8,
  LIST: 9,
  COMPOUND: 10,
  INT_ARRAY: 11,
  LONG_ARRAY: 12
} as const;

export type NbtTagValue =
  | { type: typeof NBT_TAG.BYTE; value: number }
  | { type: typeof NBT_TAG.SHORT; value: number }
  | { type: typeof NBT_TAG.INT; value: number }
  | { type: typeof NBT_TAG.LONG; value: bigint }
  | { type: typeof NBT_TAG.FLOAT; value: number }
  | { type: typeof NBT_TAG.DOUBLE; value: number }
  | { type: typeof NBT_TAG.STRING; value: string }
  | { type: typeof NBT_TAG.LIST; elemType: number; value: NbtTagValue[] }
  | { type: typeof NBT_TAG.COMPOUND; value: Record<string, NbtTagValue> };

export function nbtByte(value: number): NbtTagValue {
  return { type: NBT_TAG.BYTE, value };
}

export function nbtShort(value: number): NbtTagValue {
  return { type: NBT_TAG.SHORT, value };
}

export function nbtInt(value: number): NbtTagValue {
  return { type: NBT_TAG.INT, value };
}

export function nbtLong(value: bigint): NbtTagValue {
  return { type: NBT_TAG.LONG, value };
}

export function nbtFloat(value: number): NbtTagValue {
  return { type: NBT_TAG.FLOAT, value };
}

export function nbtDouble(value: number): NbtTagValue {
  return { type: NBT_TAG.DOUBLE, value };
}

export function nbtString(value: string): NbtTagValue {
  return { type: NBT_TAG.STRING, value };
}

export function nbtList(elemType: number, value: NbtTagValue[]): NbtTagValue {
  return { type: NBT_TAG.LIST, elemType, value };
}

export function nbtCompound(value: Record<string, NbtTagValue>): NbtTagValue {
  return { type: NBT_TAG.COMPOUND, value };
}

class LeBufferWriter {
  private chunks: Buffer[] = [];

  writeU8(v: number): void {
    const b = Buffer.allocUnsafe(1);
    b.writeUInt8(v & 0xff, 0);
    this.chunks.push(b);
  }

  writeI8(v: number): void {
    const b = Buffer.allocUnsafe(1);
    b.writeInt8(v, 0);
    this.chunks.push(b);
  }

  writeI16(v: number): void {
    const b = Buffer.allocUnsafe(2);
    b.writeInt16LE(v, 0);
    this.chunks.push(b);
  }

  writeU16(v: number): void {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v, 0);
    this.chunks.push(b);
  }

  writeI32(v: number): void {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32LE(v, 0);
    this.chunks.push(b);
  }

  writeI64(v: bigint): void {
    const b = Buffer.allocUnsafe(8);
    b.writeBigInt64LE(v, 0);
    this.chunks.push(b);
  }

  writeF32(v: number): void {
    const b = Buffer.allocUnsafe(4);
    b.writeFloatLE(v, 0);
    this.chunks.push(b);
  }

  writeF64(v: number): void {
    const b = Buffer.allocUnsafe(8);
    b.writeDoubleLE(v, 0);
    this.chunks.push(b);
  }

  writeString(s: string): void {
    const strBuf = Buffer.from(s, "utf8");
    this.writeU16(strBuf.length);
    if (strBuf.length > 0) {
      this.chunks.push(strBuf);
    }
  }

  writePayload(tag: NbtTagValue): void {
    switch (tag.type) {
      case NBT_TAG.BYTE:
        this.writeI8(tag.value);
        break;
      case NBT_TAG.SHORT:
        this.writeI16(tag.value);
        break;
      case NBT_TAG.INT:
        this.writeI32(tag.value);
        break;
      case NBT_TAG.LONG:
        this.writeI64(tag.value);
        break;
      case NBT_TAG.FLOAT:
        this.writeF32(tag.value);
        break;
      case NBT_TAG.DOUBLE:
        this.writeF64(tag.value);
        break;
      case NBT_TAG.STRING:
        this.writeString(tag.value);
        break;
      case NBT_TAG.LIST:
        this.writeU8(tag.elemType);
        this.writeI32(tag.value.length);
        for (const item of tag.value) {
          this.writePayload(item);
        }
        break;
      case NBT_TAG.COMPOUND:
        for (const [key, child] of Object.entries(tag.value)) {
          this.writeU8(child.type);
          this.writeString(key);
          this.writePayload(child);
        }
        this.writeU8(NBT_TAG.END);
        break;
    }
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

export function encodeNbtRootCompound(root: Record<string, NbtTagValue>, rootName = ""): Buffer {
  const w = new LeBufferWriter();
  w.writeU8(NBT_TAG.COMPOUND);
  w.writeString(rootName);
  w.writePayload(nbtCompound(root));
  return w.toBuffer();
}

export interface EmbeddedStructureEntity {
  identifier: string;
  definitions: string[];
  x: number;
  y: number;
  z: number;
  yaw?: number;
  pitch?: number;
  variant: number;
  markVariant: number;
}

interface PaletteEntry {
  name: string;
  states: Record<string, NbtTagValue>;
}

export class StructureBuilder {
  readonly sizeX: number;
  readonly sizeY: number;
  readonly sizeZ: number;
  private readonly layer0: Int32Array;
  private readonly layer1: Int32Array;
  private readonly palette: PaletteEntry[] = [];
  private readonly paletteKeyToIndex = new Map<string, number>();
  private readonly entities: EmbeddedStructureEntity[] = [];

  constructor(sizeX: number, sizeY: number, sizeZ: number) {
    if (sizeX <= 0 || sizeY <= 0 || sizeZ <= 0) {
      throw new Error(`Invalid structure dimensions: ${sizeX}x${sizeY}x${sizeZ}`);
    }
    this.sizeX = sizeX;
    this.sizeY = sizeY;
    this.sizeZ = sizeZ;
    const total = sizeX * sizeY * sizeZ;
    this.layer0 = new Int32Array(total).fill(-1);
    this.layer1 = new Int32Array(total).fill(-1);
  }

  private getOrAddPaletteIndex(name: string, states: Record<string, NbtTagValue> = {}): number {
    const stateKey = Object.entries(states)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v.type}:${"value" in v ? String(v.value) : ""}`)
      .join("|");
    const key = `${name}#${stateKey}`;
    const existing = this.paletteKeyToIndex.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const idx = this.palette.length;
    this.palette.push({ name, states });
    this.paletteKeyToIndex.set(key, idx);
    return idx;
  }

  private indexOf(x: number, y: number, z: number): number {
    if (x < 0 || x >= this.sizeX || y < 0 || y >= this.sizeY || z < 0 || z >= this.sizeZ) {
      throw new Error(
        `Block coordinate (${x},${y},${z}) out of bounds for ${this.sizeX}x${this.sizeY}x${this.sizeZ}`
      );
    }
    return (x * this.sizeY + y) * this.sizeZ + z;
  }

  setBlock(
    x: number,
    y: number,
    z: number,
    name: string,
    states: Record<string, NbtTagValue> = {}
  ): void {
    const paletteIdx = this.getOrAddPaletteIndex(name, states);
    this.layer0[this.indexOf(x, y, z)] = paletteIdx;
  }

  fill(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    name: string,
    states: Record<string, NbtTagValue> = {}
  ): void {
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minY = Math.min(y0, y1);
    const maxY = Math.max(y0, y1);
    const minZ = Math.min(z0, z1);
    const maxZ = Math.max(z0, z1);
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          this.setBlock(x, y, z, name, states);
        }
      }
    }
  }

  addEntity(entity: EmbeddedStructureEntity): void {
    this.entities.push(entity);
  }

  toMcstructureBuffer(): Buffer {
    const blockIndices0: NbtTagValue[] = Array.from(this.layer0, (v) => nbtInt(v));
    const blockIndices1: NbtTagValue[] = Array.from(this.layer1, (v) => nbtInt(v));

    const paletteEntries: NbtTagValue[] = this.palette.map((entry) =>
      nbtCompound({
        name: nbtString(entry.name),
        states: nbtCompound(entry.states),
        version: nbtInt(BLOCK_STATE_VERSION)
      })
    );

    const entityTags: NbtTagValue[] = this.entities.map((ent, idx) =>
      nbtCompound({
        identifier: nbtString(ent.identifier),
        definitions: nbtList(
          NBT_TAG.STRING,
          ent.definitions.map((d) => nbtString(d))
        ),
        Pos: nbtList(NBT_TAG.FLOAT, [
          nbtFloat(ent.x + 0.5),
          nbtFloat(ent.y),
          nbtFloat(ent.z + 0.5)
        ]),
        Rotation: nbtList(NBT_TAG.FLOAT, [
          nbtFloat(ent.yaw ?? 0),
          nbtFloat(ent.pitch ?? 0)
        ]),
        Persistent: nbtByte(1),
        Variant: nbtInt(ent.variant),
        MarkVariant: nbtInt(ent.markVariant),
        UniqueID: nbtLong(BigInt(-100000 - idx))
      })
    );

    return encodeNbtRootCompound({
      format_version: nbtInt(1),
      size: nbtList(NBT_TAG.INT, [
        nbtInt(this.sizeX),
        nbtInt(this.sizeY),
        nbtInt(this.sizeZ)
      ]),
      structure: nbtCompound({
        block_indices: nbtList(NBT_TAG.LIST, [
          nbtList(NBT_TAG.INT, blockIndices0),
          nbtList(NBT_TAG.INT, blockIndices1)
        ]),
        entities: nbtList(NBT_TAG.COMPOUND, entityTags),
        palette: nbtCompound({
          default: nbtCompound({
            block_palette: nbtList(NBT_TAG.COMPOUND, paletteEntries),
            block_position_data: nbtCompound({})
          })
        })
      }),
      structure_world_origin: nbtList(NBT_TAG.INT, [nbtInt(0), nbtInt(0), nbtInt(0)])
    });
  }
}

interface GymLeaderEntry {
  id: string;
  variant: number;
  slimArms: boolean;
}

const DEFAULT_GYM_LEADERS: GymLeaderEntry[] = [
  { id: "brock_boulder", variant: 0, slimArms: false },
  { id: "misty_cascade", variant: 1, slimArms: true },
  { id: "surge_thunder", variant: 2, slimArms: false },
  { id: "erika_rainbow", variant: 3, slimArms: true },
  { id: "koga_soul", variant: 4, slimArms: false },
  { id: "sabrina_marsh", variant: 5, slimArms: true },
  { id: "blaine_volcano", variant: 6, slimArms: false },
  { id: "giovanni_earth", variant: 7, slimArms: false }
];

async function loadGymLeaders(trainersConfigPath?: string): Promise<GymLeaderEntry[]> {
  const candidates = trainersConfigPath
    ? [trainersConfigPath]
    : [path.resolve(process.cwd(), "config/trainers.json")];
  for (const cand of candidates) {
    try {
      const raw = await fs.readFile(cand, "utf8");
      if (EMOJI_PATTERN.test(raw)) {
        throw new Error(`Unicode emoji detected in ${cand}; emojis are strictly forbidden.`);
      }
      const parsed = JSON.parse(raw) as { gymLeaders?: GymLeaderEntry[] };
      if (Array.isArray(parsed.gymLeaders) && parsed.gymLeaders.length === 8) {
        return [...parsed.gymLeaders].sort((a, b) => a.variant - b.variant);
      }
    } catch (err) {
      if (trainersConfigPath) {
        throw err;
      }
    }
  }
  return DEFAULT_GYM_LEADERS;
}

function buildPokemonCenterStructure(): Buffer {
  const b = new StructureBuilder(11, 7, 11);

  // Foundation & quartz floor
  b.fill(0, 0, 0, 10, 0, 10, "minecraft:stone_bricks");
  b.fill(2, 0, 2, 8, 0, 8, "minecraft:quartz_block");

  // Poke Ball center floor emblem
  b.fill(4, 0, 4, 6, 0, 4, "minecraft:red_wool");
  b.fill(4, 0, 5, 6, 0, 5, "minecraft:black_wool");
  b.setBlock(5, 0, 5, "minecraft:quartz_block");
  b.fill(4, 0, 6, 6, 0, 6, "minecraft:white_wool");

  // Hollow clinic interior (y=1..4)
  b.fill(1, 1, 1, 9, 4, 9, `${NAMESPACE}:tudor_plaster`);
  b.fill(2, 1, 2, 8, 4, 8, "minecraft:air");

  // Tudor beam corner pillars & top belt
  for (const [cx, cz] of [
    [1, 1],
    [9, 1],
    [1, 9],
    [9, 9]
  ] as const) {
    b.fill(cx, 1, cz, cx, 4, cz, `${NAMESPACE}:tudor_beam`);
  }
  b.fill(1, 4, 1, 9, 4, 1, `${NAMESPACE}:tudor_beam`);
  b.fill(1, 4, 9, 9, 4, 9, `${NAMESPACE}:tudor_beam`);
  b.fill(1, 4, 1, 1, 4, 9, `${NAMESPACE}:tudor_beam`);
  b.fill(9, 4, 1, 9, 4, 9, `${NAMESPACE}:tudor_beam`);

  // Windows
  b.fill(1, 2, 4, 1, 3, 6, "minecraft:glass_pane");
  b.fill(9, 2, 4, 9, 3, 6, "minecraft:glass_pane");
  b.fill(4, 2, 9, 6, 3, 9, "minecraft:glass_pane");

  // Front doorway & carpet
  b.fill(4, 1, 1, 6, 3, 1, "minecraft:air");
  b.fill(4, 0, 1, 6, 0, 1, "minecraft:quartz_block");
  b.fill(5, 1, 1, 5, 1, 2, "minecraft:red_carpet");

  // Roof (y=5..6)
  b.fill(0, 5, 0, 10, 5, 10, `${NAMESPACE}:tudor_slate_roof`);
  b.fill(2, 6, 2, 8, 6, 8, `${NAMESPACE}:tudor_slate_roof`);

  // Clinic counter, Healing Machine, PC Terminal
  b.fill(4, 1, 7, 6, 1, 7, "minecraft:quartz_block");
  b.setBlock(5, 1, 8, `${NAMESPACE}:healing_machine`, {
    "minecraft:cardinal_direction": nbtString("north")
  });
  b.setBlock(8, 1, 7, `${NAMESPACE}:pc_terminal`, {
    "minecraft:cardinal_direction": nbtString("west")
  });

  // Recovery beds (paired foot + head)
  b.setBlock(2, 1, 4, "minecraft:bed", {
    direction: nbtInt(0),
    head_piece_bit: nbtByte(0),
    occupied_bit: nbtByte(0)
  });
  b.setBlock(2, 1, 5, "minecraft:bed", {
    direction: nbtInt(0),
    head_piece_bit: nbtByte(1),
    occupied_bit: nbtByte(0)
  });
  b.setBlock(2, 1, 7, "minecraft:bed", {
    direction: nbtInt(0),
    head_piece_bit: nbtByte(0),
    occupied_bit: nbtByte(0)
  });
  b.setBlock(2, 1, 8, "minecraft:bed", {
    direction: nbtInt(0),
    head_piece_bit: nbtByte(1),
    occupied_bit: nbtByte(0)
  });

  // Lanterns
  b.setBlock(2, 3, 2, `${NAMESPACE}:tudor_lantern`);
  b.setBlock(8, 3, 2, `${NAMESPACE}:tudor_lantern`);
  b.setBlock(2, 3, 8, `${NAMESPACE}:tudor_lantern`);
  b.setBlock(8, 3, 8, `${NAMESPACE}:tudor_lantern`);
  b.setBlock(3, 3, 0, `${NAMESPACE}:tudor_lantern`);
  b.setBlock(7, 3, 0, `${NAMESPACE}:tudor_lantern`);

  // Waystone outside clinic entrance
  b.setBlock(9, 1, 0, `${NAMESPACE}:waystone`);

  // Embedded Nurse Joy
  b.addEntity({
    identifier: `${NAMESPACE}:npc_nurse_joy`,
    definitions: [`+${NAMESPACE}:npc_nurse_joy`],
    x: 5,
    y: 1,
    z: 6,
    yaw: 180,
    pitch: 0,
    variant: 0,
    markVariant: 1
  });

  return b.toMcstructureBuffer();
}

function buildLivingVillageOutpostStructure(): Buffer {
  const b = new StructureBuilder(13, 7, 13);

  // Village plaza & stone paths
  b.fill(0, 0, 0, 12, 0, 12, "minecraft:cobblestone");
  b.fill(1, 0, 1, 5, 0, 5, "minecraft:stone_bricks");
  b.fill(1, 0, 7, 4, 0, 11, "minecraft:grass_block");

  // Waystone in town square
  b.setBlock(3, 0, 3, "minecraft:stone_bricks");
  b.setBlock(3, 1, 3, `${NAMESPACE}:waystone`);

  // Streetlamp posts
  b.setBlock(1, 1, 6, "minecraft:oak_fence");
  b.setBlock(1, 2, 6, "minecraft:oak_fence");
  b.setBlock(1, 3, 6, `${NAMESPACE}:tudor_lantern`);
  b.setBlock(6, 1, 1, "minecraft:oak_fence");
  b.setBlock(6, 2, 1, "minecraft:oak_fence");
  b.setBlock(6, 3, 1, `${NAMESPACE}:tudor_lantern`);

  // Architect Cottage (x=5..11, z=5..11)
  b.fill(5, 0, 5, 11, 0, 11, `${NAMESPACE}:maple_planks`);
  b.fill(5, 1, 5, 11, 4, 11, `${NAMESPACE}:tudor_plaster`);
  b.fill(6, 1, 6, 10, 4, 10, "minecraft:air");

  for (const [cx, cz] of [
    [5, 5],
    [11, 5],
    [5, 11],
    [11, 11]
  ] as const) {
    b.fill(cx, 1, cz, cx, 4, cz, `${NAMESPACE}:tudor_beam`);
  }
  b.fill(5, 4, 5, 11, 4, 5, `${NAMESPACE}:tudor_beam`);
  b.fill(5, 4, 11, 11, 4, 11, `${NAMESPACE}:tudor_beam`);
  b.fill(5, 4, 5, 5, 4, 11, `${NAMESPACE}:tudor_beam`);
  b.fill(11, 4, 5, 11, 4, 11, `${NAMESPACE}:tudor_beam`);

  // Doorway & windows
  b.fill(7, 1, 5, 8, 3, 5, "minecraft:air");
  b.fill(5, 2, 7, 5, 3, 9, "minecraft:glass_pane");
  b.fill(11, 2, 7, 11, 3, 9, "minecraft:glass_pane");
  b.fill(7, 2, 11, 9, 3, 11, "minecraft:glass_pane");

  // Pitched roof
  b.fill(4, 5, 4, 12, 5, 12, `${NAMESPACE}:tudor_slate_roof`);
  b.fill(6, 6, 6, 10, 6, 10, `${NAMESPACE}:tudor_slate_roof`);

  // Cottage interior furnishings
  b.setBlock(9, 1, 9, `${NAMESPACE}:architect_workbench`, {
    "minecraft:cardinal_direction": nbtString("north")
  });
  b.setBlock(6, 1, 9, "minecraft:crafting_table");
  b.setBlock(7, 1, 9, "minecraft:chest");
  b.setBlock(6, 3, 6, `${NAMESPACE}:tudor_lantern`);
  b.setBlock(10, 3, 10, `${NAMESPACE}:tudor_lantern`);

  // Embedded villagers, Safari Scout traveler, and roaming Trainer
  b.addEntity({
    identifier: `${NAMESPACE}:npc_villager`,
    definitions: [`+${NAMESPACE}:npc_villager`, `+${NAMESPACE}:variant_00`],
    x: 7,
    y: 1,
    z: 7,
    yaw: 180,
    pitch: 0,
    variant: 0,
    markVariant: 0
  });
  b.addEntity({
    identifier: `${NAMESPACE}:npc_villager`,
    definitions: [`+${NAMESPACE}:npc_villager`, `+${NAMESPACE}:variant_01`],
    x: 3,
    y: 1,
    z: 8,
    yaw: 90,
    pitch: 0,
    variant: 1,
    markVariant: 1
  });
  b.addEntity({
    identifier: `${NAMESPACE}:npc_traveler`,
    definitions: [`+${NAMESPACE}:npc_traveler`],
    x: 4,
    y: 1,
    z: 2,
    yaw: 0,
    pitch: 0,
    variant: 0,
    markVariant: 0
  });
  b.addEntity({
    identifier: `${NAMESPACE}:npc_trainer`,
    definitions: [`+${NAMESPACE}:npc_trainer`, `+${NAMESPACE}:variant_00`],
    x: 9,
    y: 1,
    z: 2,
    yaw: 180,
    pitch: 0,
    variant: 0,
    markVariant: 0
  });

  return b.toMcstructureBuffer();
}

interface GymThemeBlocks {
  wall: string;
  trim: string;
  roof: string;
  lantern: string;
}

const GYM_THEME_PALETTES: readonly GymThemeBlocks[] = [
  // 0: Brock (Rock)
  {
    wall: "minecraft:stone_bricks",
    trim: `${NAMESPACE}:nordic_hearth_stone`,
    roof: `${NAMESPACE}:tudor_slate_roof`,
    lantern: `${NAMESPACE}:tudor_lantern`
  },
  // 1: Misty (Water)
  {
    wall: "minecraft:quartz_block",
    trim: "minecraft:prismarine_bricks",
    roof: `${NAMESPACE}:nordic_ice_glass`,
    lantern: `${NAMESPACE}:tudor_lantern`
  },
  // 2: Lt. Surge (Electric)
  {
    wall: `${NAMESPACE}:adobe_sun_brick`,
    trim: "minecraft:iron_block",
    roof: `${NAMESPACE}:cottage_slate_shingle`,
    lantern: `${NAMESPACE}:cottage_wrought_lantern`
  },
  // 3: Erika (Grass)
  {
    wall: `${NAMESPACE}:zen_shoji_screen`,
    trim: `${NAMESPACE}:zen_dark_timber`,
    roof: `${NAMESPACE}:zen_kawara_tile`,
    lantern: `${NAMESPACE}:zen_paper_lantern`
  },
  // 4: Koga (Poison)
  {
    wall: `${NAMESPACE}:cottage_lavender_brick`,
    trim: `${NAMESPACE}:zen_dark_timber`,
    roof: `${NAMESPACE}:cottage_slate_shingle`,
    lantern: `${NAMESPACE}:cottage_wrought_lantern`
  },
  // 5: Sabrina (Psychic)
  {
    wall: `${NAMESPACE}:cottage_limestone`,
    trim: `${NAMESPACE}:cottage_lavender_brick`,
    roof: `${NAMESPACE}:cottage_slate_shingle`,
    lantern: `${NAMESPACE}:cottage_wrought_lantern`
  },
  // 6: Blaine (Fire)
  {
    wall: `${NAMESPACE}:adobe_stucco`,
    trim: `${NAMESPACE}:adobe_terracotta_trim`,
    roof: `${NAMESPACE}:adobe_sun_brick`,
    lantern: `${NAMESPACE}:adobe_clay_lantern`
  },
  // 7: Giovanni (Earth)
  {
    wall: `${NAMESPACE}:nordic_hearth_stone`,
    trim: `${NAMESPACE}:tudor_beam`,
    roof: `${NAMESPACE}:tudor_slate_roof`,
    lantern: `${NAMESPACE}:nordic_brazier`
  }
];

function buildGymArenaStructure(leader: GymLeaderEntry): Buffer {
  const b = new StructureBuilder(13, 8, 13);
  const pal = GYM_THEME_PALETTES[leader.variant % GYM_THEME_PALETTES.length]!;

  // Arena foundation
  b.fill(0, 0, 0, 12, 0, 12, pal.trim);
  b.fill(1, 0, 1, 11, 0, 11, pal.wall);

  // Battle court markings
  b.fill(3, 0, 3, 9, 0, 9, "minecraft:white_wool");
  b.fill(4, 0, 4, 8, 0, 8, pal.wall);
  b.fill(5, 0, 6, 7, 0, 6, "minecraft:red_wool");
  b.setBlock(6, 0, 6, "minecraft:quartz_block");

  // Clear arena air volume
  b.fill(1, 1, 1, 11, 5, 11, "minecraft:air");

  // Perimeter low battle walls with front/back openings
  b.fill(1, 1, 1, 4, 2, 1, pal.wall);
  b.fill(8, 1, 1, 11, 2, 1, pal.wall);
  b.fill(1, 1, 11, 11, 2, 11, pal.wall);
  b.fill(1, 1, 1, 1, 2, 11, pal.wall);
  b.fill(11, 1, 1, 11, 2, 11, pal.wall);

  // Corner pillars & overhead pavilion frame
  for (const [cx, cz] of [
    [1, 1],
    [11, 1],
    [1, 11],
    [11, 11]
  ] as const) {
    b.fill(cx, 1, cz, cx, 5, cz, pal.trim);
  }
  b.fill(1, 6, 1, 11, 6, 11, pal.roof);
  b.fill(3, 7, 3, 9, 7, 9, pal.roof);
  b.fill(3, 6, 3, 9, 6, 9, "minecraft:air"); // skylight opening over battle court

  // Lanterns on columns
  b.setBlock(2, 4, 2, pal.lantern);
  b.setBlock(10, 4, 2, pal.lantern);
  b.setBlock(2, 4, 10, pal.lantern);
  b.setBlock(10, 4, 10, pal.lantern);

  // Leader podium, Healing Machine & Waystone
  b.fill(5, 1, 9, 7, 1, 10, pal.trim);
  b.setBlock(2, 1, 10, `${NAMESPACE}:healing_machine`, {
    "minecraft:cardinal_direction": nbtString("north")
  });
  b.setBlock(10, 1, 1, `${NAMESPACE}:waystone`);

  const variantPadded = String(leader.variant).padStart(2, "0");
  b.addEntity({
    identifier: `${NAMESPACE}:npc_gym_leader`,
    definitions: [
      `+${NAMESPACE}:npc_gym_leader`,
      `+${NAMESPACE}:variant_${variantPadded}`
    ],
    x: 6,
    y: 2,
    z: 9,
    yaw: 180,
    pitch: 0,
    variant: leader.variant,
    markVariant: leader.slimArms ? 1 : 0
  });

  return b.toMcstructureBuffer();
}

function buildStructureFeatureJson(featureId: string, structureName: string): Record<string, unknown> {
  return {
    format_version: FEATURE_FORMAT_VERSION,
    "minecraft:structure_template_feature": {
      description: {
        identifier: featureId
      },
      structure_name: structureName,
      adjustment_radius: 4,
      facing_direction: "random",
      constraints: {
        grounded: {}
      }
    }
  };
}

function buildStructureFeatureRuleJson(opts: {
  ruleId: string;
  placesFeature: string;
  scatterDenominator: number;
  biomeTags?: string[];
}): Record<string, unknown> {
  const tags = opts.biomeTags && opts.biomeTags.length > 0 ? opts.biomeTags : ["overworld"];
  const biomeFilter =
    tags.length === 1
      ? [{ test: "has_biome_tag", operator: "==", value: tags[0] }]
      : {
          any_of: tags.map((tag) => ({
            test: "has_biome_tag",
            operator: "==",
            value: tag
          }))
        };

  return {
    format_version: FEATURE_FORMAT_VERSION,
    "minecraft:feature_rules": {
      description: {
        identifier: opts.ruleId,
        places_feature: opts.placesFeature
      },
      conditions: {
        placement_pass: "after_surface_pass",
        "minecraft:biome_filter": biomeFilter
      },
      distribution: {
        iterations: 1,
        scatter_chance: {
          numerator: 1,
          denominator: opts.scatterDenominator
        },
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
}

async function writeJson(filePath: string, data: unknown): Promise<void> {
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  if (EMOJI_PATTERN.test(serialized)) {
    throw new Error(`Unicode emoji detected in ${filePath}; emojis are strictly forbidden.`);
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, serialized, "utf8");
}

async function writeBinary(filePath: string, buf: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, buf);
}

export async function compileStructures(opts: {
  bpOutDir: string;
  trainersConfigPath?: string;
}): Promise<{ structureCount: number; structures: string[] }> {
  const gymLeaders = await loadGymLeaders(opts.trainersConfigPath);
  const emitted: string[] = [];

  async function emitStructureBundle(bundle: {
    slug: string;
    buffer: Buffer;
    scatterDenominator: number;
    biomeTags?: string[];
  }): Promise<void> {
    const structRel = `structures/${NAMESPACE}/${bundle.slug}.mcstructure`;
    await writeBinary(path.join(opts.bpOutDir, structRel), bundle.buffer);

    const featureId = `${NAMESPACE}:${bundle.slug}_feature`;
    const ruleId = `${NAMESPACE}:${bundle.slug}_rule`;

    await writeJson(
      path.join(opts.bpOutDir, `features/${bundle.slug}_feature.json`),
      buildStructureFeatureJson(featureId, `${NAMESPACE}:${bundle.slug}`)
    );
    await writeJson(
      path.join(opts.bpOutDir, `feature_rules/${bundle.slug}_rule.json`),
      buildStructureFeatureRuleJson({
        ruleId,
        placesFeature: featureId,
        scatterDenominator: bundle.scatterDenominator,
        biomeTags: bundle.biomeTags
      })
    );

    emitted.push(bundle.slug);
  }

  await emitStructureBundle({
    slug: "pokemon_center",
    buffer: buildPokemonCenterStructure(),
    scatterDenominator: 48,
    biomeTags: [
      "overworld",
      "plains",
      "forest",
      "meadow",
      "livingrealms:autumn_maple_grove",
      "livingrealms:sakura_blossom_meadow",
      "livingrealms:lavender_highlands"
    ]
  });

  await emitStructureBundle({
    slug: "living_village_outpost",
    buffer: buildLivingVillageOutpostStructure(),
    scatterDenominator: 56,
    biomeTags: [
      "overworld",
      "plains",
      "forest",
      "meadow",
      "livingrealms:autumn_maple_grove",
      "livingrealms:sakura_blossom_meadow",
      "livingrealms:lavender_highlands"
    ]
  });

  for (const leader of gymLeaders) {
    await emitStructureBundle({
      slug: `gym_arena_${leader.variant}`,
      buffer: buildGymArenaStructure(leader),
      scatterDenominator: 96,
      biomeTags: ["overworld"]
    });
  }

  return {
    structureCount: emitted.length,
    structures: emitted
  };
}

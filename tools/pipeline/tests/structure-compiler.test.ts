import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compilePalettes } from "../src/palette-compiler.js";
import { compileStructures } from "../src/structure-compiler.js";
import { validatePacks } from "../src/pack-validator.js";
import { bakeTrainerSkins, bakeVillagerSkins } from "../src/villager-skin-baker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lr-structure-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  );
});

function parseMcstructureLeNbt(buf: Buffer): Record<string, unknown> {
  expect(buf[0]).toBe(0x0a);
  expect(buf[1]).toBe(0x00);
  expect(buf[2]).toBe(0x00);

  let offset = 3;
  const readU8 = (): number => {
    const v = buf.readUInt8(offset);
    offset += 1;
    return v;
  };
  const readI8 = (): number => {
    const v = buf.readInt8(offset);
    offset += 1;
    return v;
  };
  const readI16 = (): number => {
    const v = buf.readInt16LE(offset);
    offset += 2;
    return v;
  };
  const readU16 = (): number => {
    const v = buf.readUInt16LE(offset);
    offset += 2;
    return v;
  };
  const readI32 = (): number => {
    const v = buf.readInt32LE(offset);
    offset += 4;
    return v;
  };
  const readI64 = (): bigint => {
    const v = buf.readBigInt64LE(offset);
    offset += 8;
    return v;
  };
  const readF32 = (): number => {
    const v = buf.readFloatLE(offset);
    offset += 4;
    return v;
  };
  const readF64 = (): number => {
    const v = buf.readDoubleLE(offset);
    offset += 8;
    return v;
  };
  const readString = (): string => {
    const len = readU16();
    const s = buf.toString("utf8", offset, offset + len);
    offset += len;
    return s;
  };

  const readPayload = (tagType: number): unknown => {
    switch (tagType) {
      case 1:
        return readI8();
      case 2:
        return readI16();
      case 3:
        return readI32();
      case 4:
        return readI64();
      case 5:
        return readF32();
      case 6:
        return readF64();
      case 8:
        return readString();
      case 9: {
        const elemType = readU8();
        const count = readI32();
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
      default:
        throw new Error(`Unsupported NBT tag type ${tagType}`);
    }
  };

  const root = readPayload(10) as Record<string, unknown>;
  expect(offset).toBe(buf.length);
  return root;
}

describe("structure-compiler", () => {
  it("compiles pokemon_center, living_village_outpost, and gym_arena_0..7 with valid LE NBT and embedded entities", async () => {
    const outRoot = await makeTempDir();
    const bpOutDir = path.join(outRoot, "bp");
    const trainersConfigPath = path.join(REPO_ROOT, "config/trainers.json");
    const trainersCfg = JSON.parse(await fs.readFile(trainersConfigPath, "utf8")) as {
      gymLeaders: Array<{ id: string; variant: number; slimArms: boolean }>;
    };

    const res = await compileStructures({ bpOutDir, trainersConfigPath });
    expect(res.structureCount).toBe(10);
    expect(res.structures).toEqual([
      "pokemon_center",
      "living_village_outpost",
      "gym_arena_0",
      "gym_arena_1",
      "gym_arena_2",
      "gym_arena_3",
      "gym_arena_4",
      "gym_arena_5",
      "gym_arena_6",
      "gym_arena_7"
    ]);

    // 1. Pokemon Center
    const pcNbt = parseMcstructureLeNbt(
      await fs.readFile(path.join(bpOutDir, "structures/livingrealms/pokemon_center.mcstructure"))
    );
    expect(pcNbt["format_version"]).toBe(1);
    expect(pcNbt["size"]).toEqual([11, 7, 11]);
    expect(pcNbt["structure_world_origin"]).toEqual([0, 0, 0]);
    const pcStruct = pcNbt["structure"] as {
      block_indices: [number[], number[]];
      entities: Array<Record<string, unknown>>;
      palette: { default: { block_palette: Array<{ name: string }> } };
    };
    expect(pcStruct.block_indices[0]).toHaveLength(11 * 7 * 11);
    expect(pcStruct.block_indices[1]).toHaveLength(11 * 7 * 11);
    const pcBlockNames = new Set(pcStruct.palette.default.block_palette.map((p) => p.name));
    expect(pcBlockNames.has("livingrealms:healing_machine")).toBe(true);
    expect(pcBlockNames.has("livingrealms:pc_terminal")).toBe(true);
    expect(pcBlockNames.has("livingrealms:waystone")).toBe(true);
    expect(pcBlockNames.has("livingrealms:tudor_lantern")).toBe(true);
    expect(pcBlockNames.has("minecraft:bed")).toBe(true);
    expect(pcStruct.entities).toHaveLength(1);
    expect(pcStruct.entities[0]).toMatchObject({
      identifier: "livingrealms:npc_nurse_joy",
      definitions: ["+livingrealms:npc_nurse_joy"],
      Persistent: 1,
      Variant: 0,
      MarkVariant: 1
    });

    // 2. Living Village Outpost
    const villageNbt = parseMcstructureLeNbt(
      await fs.readFile(
        path.join(bpOutDir, "structures/livingrealms/living_village_outpost.mcstructure")
      )
    );
    expect(villageNbt["size"]).toEqual([13, 7, 13]);
    const villageStruct = villageNbt["structure"] as {
      block_indices: [number[], number[]];
      entities: Array<Record<string, unknown>>;
      palette: { default: { block_palette: Array<{ name: string }> } };
    };
    const villageBlocks = new Set(villageStruct.palette.default.block_palette.map((p) => p.name));
    expect(villageBlocks.has("livingrealms:architect_workbench")).toBe(true);
    expect(villageBlocks.has("livingrealms:waystone")).toBe(true);
    const villageEntities = villageStruct.entities.map((e) => e["identifier"]);
    expect(villageEntities.filter((id) => id === "livingrealms:npc_villager")).toHaveLength(2);
    expect(villageEntities).toContain("livingrealms:npc_traveler");
    expect(villageEntities).toContain("livingrealms:npc_trainer");

    // 3. Gym Arenas 0..7
    for (let i = 0; i < 8; i++) {
      const leaderCfg = trainersCfg.gymLeaders.find((g) => g.variant === i)!;
      const gymNbt = parseMcstructureLeNbt(
        await fs.readFile(path.join(bpOutDir, `structures/livingrealms/gym_arena_${i}.mcstructure`))
      );
      expect(gymNbt["size"]).toEqual([13, 8, 13]);
      const gymStruct = gymNbt["structure"] as {
        block_indices: [number[], number[]];
        entities: Array<Record<string, unknown>>;
        palette: { default: { block_palette: Array<{ name: string }> } };
      };
      const gymBlocks = new Set(gymStruct.palette.default.block_palette.map((p) => p.name));
      expect(gymBlocks.has("livingrealms:healing_machine")).toBe(true);
      expect(gymBlocks.has("livingrealms:waystone")).toBe(true);
      expect(gymStruct.entities).toHaveLength(1);
      expect(gymStruct.entities[0]).toMatchObject({
        identifier: "livingrealms:npc_gym_leader",
        definitions: [
          "+livingrealms:npc_gym_leader",
          `+livingrealms:variant_${String(i).padStart(2, "0")}`
        ],
        Persistent: 1,
        Variant: i,
        MarkVariant: leaderCfg.slimArms ? 1 : 0
      });
    }

    // 4. Feature + Feature Rules cross-references
    for (const slug of res.structures) {
      const feature = JSON.parse(
        await fs.readFile(path.join(bpOutDir, `features/${slug}_feature.json`), "utf8")
      );
      expect(feature["minecraft:structure_template_feature"].description.identifier).toBe(
        `livingrealms:${slug}_feature`
      );
      expect(feature["minecraft:structure_template_feature"].structure_name).toBe(
        `livingrealms:${slug}`
      );

      const rule = JSON.parse(
        await fs.readFile(path.join(bpOutDir, `feature_rules/${slug}_rule.json`), "utf8")
      );
      expect(rule["minecraft:feature_rules"].description.places_feature).toBe(
        `livingrealms:${slug}_feature`
      );
      expect(rule["minecraft:feature_rules"].conditions.placement_pass).toBe("after_surface_pass");
    }
  });

  it("passes full pack-validator checks when combined with palettes, villager, and trainer outputs", async () => {
    const outRoot = await makeTempDir();
    const bpOutDir = path.join(outRoot, "bp");
    const rpOutDir = path.join(outRoot, "rp");
    const trainersConfigPath = path.join(REPO_ROOT, "config/trainers.json");

    await fs.mkdir(path.join(bpOutDir, "scripts"), { recursive: true });
    await fs.mkdir(rpOutDir, { recursive: true });
    await fs.writeFile(
      path.join(bpOutDir, "manifest.json"),
      await fs.readFile(path.join(REPO_ROOT, "packs/behavior_pack/manifest.template.json"), "utf8")
    );
    await fs.writeFile(
      path.join(rpOutDir, "manifest.json"),
      await fs.readFile(path.join(REPO_ROOT, "packs/resource_pack/manifest.template.json"), "utf8")
    );
    await fs.writeFile(path.join(bpOutDir, "scripts/main.js"), 'console.log("ok");\n');

    await compilePalettes({
      biomesPath: path.join(REPO_ROOT, "config/biomes.json"),
      themesPath: path.join(REPO_ROOT, "config/themes.json"),
      bpOutDir,
      rpOutDir
    });
    await bakeVillagerSkins({ bpOutDir, rpOutDir, villagerCount: 8 });
    await bakeTrainerSkins({ bpOutDir, rpOutDir, trainersConfigPath });
    await compileStructures({ bpOutDir, trainersConfigPath });

    const report = await validatePacks({ bpDir: bpOutDir, rpDir: rpOutDir });
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

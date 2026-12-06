import { describe, expect, it, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { bakeTrainerSkins, bakeVillagerSkins } from "../src/villager-skin-baker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const EMOJI_REGEX = /\p{Extended_Pictographic}/u;

const tempDirs: string[] = [];

async function makeTempOutDirs(): Promise<{ root: string; bpOutDir: string; rpOutDir: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lr-villager-baker-"));
  tempDirs.push(root);
  const bpOutDir = path.join(root, "bp");
  const rpOutDir = path.join(root, "rp");
  return { root, bpOutDir, rpOutDir };
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  );
});

function getPixelRgba(png: PNG, x: number, y: number): [number, number, number, number] {
  const idx = (y * png.width + x) * 4;
  return [
    png.data[idx]!,
    png.data[idx + 1]!,
    png.data[idx + 2]!,
    png.data[idx + 3]!
  ];
}

function assertRegionOpaque(png: PNG, x0: number, y0: number, w: number, h: number, label: string): void {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const [, , , a] = getPixelRgba(png, x, y);
      expect(a, `${label} pixel (${x},${y}) should be opaque`).toBe(255);
    }
  }
}

describe("bakeVillagerSkins", () => {
  it("bakes strict 64x64 RGBA PNGs and valid BP/RP/render controller files for nurse_joy, 5 travelers, and 8 villagers", async () => {
    const { bpOutDir, rpOutDir } = await makeTempOutDirs();

    const entries = await bakeVillagerSkins({
      bpOutDir,
      rpOutDir,
      villagerCount: 8
    });

    expect(entries).toHaveLength(14);

    const nurseJoy = entries.find((e) => e.role === "nurse_joy");
    expect(nurseJoy).toBeDefined();
    expect(nurseJoy?.id).toBe("nurse_joy");
    expect(nurseJoy?.slimArms).toBe(true);
    expect(nurseJoy?.alphaBlend).toBe(false);
    expect(nurseJoy?.texturePath).toBe("textures/entity/npc/nurse_joy");

    const travelers = entries.filter((e) => e.role === "traveler");
    expect(travelers).toHaveLength(5);
    expect(travelers.map((t) => t.archetype)).toEqual([
      "safari_scout",
      "arcane_cartographer",
      "master_tinkerer",
      "botanist_herbalist",
      "battle_veteran"
    ]);
    expect(travelers.map((t) => t.id)).toEqual([
      "traveler_0",
      "traveler_1",
      "traveler_2",
      "traveler_3",
      "traveler_4"
    ]);

    const villagers = entries.filter((e) => e.role === "villager");
    expect(villagers).toHaveLength(8);
    expect(villagers.map((v) => v.id)).toEqual([
      "villager_00",
      "villager_01",
      "villager_02",
      "villager_03",
      "villager_04",
      "villager_05",
      "villager_06",
      "villager_07"
    ]);
    expect(villagers.some((v) => v.slimArms)).toBe(true);
    expect(villagers.some((v) => !v.slimArms)).toBe(true);

    // Verify all PNGs exist, are strict 64x64 RGBA, and have opaque head/torso regions
    const villagerBuffers: string[] = [];
    const travelerBuffers: string[] = [];
    for (const entry of entries) {
      expect(entry.texturePath.endsWith(".png")).toBe(false);
      const pngFile = path.join(rpOutDir, `${entry.texturePath}.png`);
      const buf = await fs.readFile(pngFile);
      const png = PNG.sync.read(buf);

      // Verify strict 8-bit RGBA PNG IHDR header
      expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
      expect(buf.readUInt32BE(16)).toBe(64);
      expect(buf.readUInt32BE(20)).toBe(64);
      expect(buf[24]).toBe(8);
      expect(buf[25]).toBe(6);

      expect(png.width).toBe(64);
      expect(png.height).toBe(64);
      expect(png.data.length).toBe(64 * 64 * 4);

      // Head face (8..15, 8..15), torso front (20..27, 20..31), and legs
      assertRegionOpaque(png, 8, 8, 8, 8, `${entry.id} head face`);
      assertRegionOpaque(png, 20, 20, 8, 12, `${entry.id} torso front`);
      assertRegionOpaque(png, 0, 20, 16, 12, `${entry.id} right leg`);
      assertRegionOpaque(png, 16, 52, 16, 12, `${entry.id} left leg`);

      // Slim arms (3px wide front) leave outer 2 columns of 16px strip transparent
      // Wide arms (4px wide front) fill all 16 columns of right arm (40..55, 20..31) & left arm (32..47, 52..63)
      const [, , , rightArmEdgeA] = getPixelRgba(png, 54, 24);
      const [, , , leftArmEdgeA] = getPixelRgba(png, 46, 56);
      if (entry.slimArms) {
        expect(rightArmEdgeA, `${entry.id} slim right arm unused column`).toBe(0);
        expect(leftArmEdgeA, `${entry.id} slim left arm unused column`).toBe(0);
      } else {
        expect(rightArmEdgeA, `${entry.id} wide right arm outer column`).toBe(255);
        expect(leftArmEdgeA, `${entry.id} wide left arm outer column`).toBe(255);
      }

      if (entry.role === "villager") {
        villagerBuffers.push(buf.toString("base64"));
      } else if (entry.role === "traveler") {
        travelerBuffers.push(buf.toString("base64"));
      }
    }

    // All 8 villagers and all 5 travelers should be visually distinct
    expect(new Set(villagerBuffers).size).toBe(8);
    expect(new Set(travelerBuffers).size).toBe(5);

    // Verify Nurse Joy signature pink hair on head top (10, 2)
    const nursePng = PNG.sync.read(
      await fs.readFile(path.join(rpOutDir, "textures/entity/npc/nurse_joy.png"))
    );
    const [nr, ng, nb, na] = getPixelRgba(nursePng, 10, 2);
    expect(na).toBe(255);
    expect(nr).toBeGreaterThan(ng);
    expect(nr).toBeGreaterThan(nb);

    // Verify no vanilla villager_v2 override exists
    await expect(
      fs.access(path.join(bpOutDir, "entities/villager_v2.json"))
    ).rejects.toThrow();

    // Verify BP entity JSONs
    const bpVillagerRaw = await fs.readFile(
      path.join(bpOutDir, "entities/npc_villager.json"),
      "utf8"
    );
    const bpNurseRaw = await fs.readFile(
      path.join(bpOutDir, "entities/npc_nurse_joy.json"),
      "utf8"
    );
    const bpTravelerRaw = await fs.readFile(
      path.join(bpOutDir, "entities/npc_traveler.json"),
      "utf8"
    );

    for (const raw of [bpVillagerRaw, bpNurseRaw, bpTravelerRaw]) {
      expect(EMOJI_REGEX.test(raw)).toBe(false);
    }

    const bpVillager = JSON.parse(bpVillagerRaw);
    expect(bpVillager["minecraft:entity"].description.identifier).toBe(
      "livingrealms:npc_villager"
    );
    expect(bpVillager["minecraft:entity"].description.is_experimental).toBe(false);

    const groups = bpVillager["minecraft:entity"].component_groups as Record<
      string,
      Record<string, { value: number }>
    >;
    const variantIndices = new Set<number>();
    const markVariants = new Set<number>();
    for (let i = 0; i < 8; i++) {
      const key = `livingrealms:variant_${String(i).padStart(2, "0")}`;
      expect(groups[key]).toBeDefined();
      const v = groups[key]!["minecraft:variant"]!.value;
      const mv = groups[key]!["minecraft:mark_variant"]!.value;
      expect(v).toBe(i);
      expect(mv).toBe(villagers[i]!.slimArms ? 1 : 0);
      variantIndices.add(v);
      markVariants.add(mv);
    }
    expect(variantIndices.size).toBe(8);
    expect(markVariants).toEqual(new Set([0, 1]));

    const spawnRandomize = bpVillager["minecraft:entity"].events["minecraft:entity_spawned"]
      .randomize as Array<{ add: { component_groups: string[] } }>;
    expect(spawnRandomize).toHaveLength(8);

    const bpNurse = JSON.parse(bpNurseRaw);
    expect(bpNurse["minecraft:entity"].description.identifier).toBe(
      "livingrealms:npc_nurse_joy"
    );
    expect(bpNurse["minecraft:entity"].description.is_experimental).toBe(false);
    expect(bpNurse["minecraft:entity"].components["minecraft:mark_variant"].value).toBe(1);

    const bpTraveler = JSON.parse(bpTravelerRaw);
    expect(bpTraveler["minecraft:entity"].description.identifier).toBe(
      "livingrealms:npc_traveler"
    );
    expect(bpTraveler["minecraft:entity"].description.is_experimental).toBe(false);
    expect(bpTraveler["minecraft:entity"].events["minecraft:entity_spawned"].randomize).toHaveLength(5);
    for (let i = 0; i < 5; i++) {
      const grp = bpTraveler["minecraft:entity"].component_groups[
        `livingrealms:variant_${String(i).padStart(2, "0")}`
      ];
      expect(grp).toBeDefined();
      expect(grp["minecraft:variant"].value).toBe(i);
      expect(grp["minecraft:mark_variant"].value).toBe(travelers[i]!.slimArms ? 1 : 0);
    }

    const geoRaw = await fs.readFile(
      path.join(rpOutDir, "models/entity/npc_humanoid.geo.json"),
      "utf8"
    );
    expect(geoRaw).not.toContain("lead_hold");
    const geoJson = JSON.parse(geoRaw) as {
      "minecraft:geometry": Array<{ description: { identifier: string } }>;
    };
    expect(geoJson["minecraft:geometry"].map((g) => g.description.identifier)).toEqual([
      "geometry.livingrealms.humanoid_wide",
      "geometry.livingrealms.humanoid_slim"
    ]);

    // Verify RP client entities & render controllers cross-references
    const entitySpecs = [
      {
        entityFile: "entity/npc_villager.entity.json",
        rcFile: "render_controllers/npc_villager.render_controllers.json",
        identifier: "livingrealms:npc_villager",
        expectedTextureCount: 8,
        expectedGeometries: [
          "geometry.livingrealms.humanoid_wide",
          "geometry.livingrealms.humanoid_slim"
        ]
      },
      {
        entityFile: "entity/npc_nurse_joy.entity.json",
        rcFile: "render_controllers/npc_nurse_joy.render_controllers.json",
        identifier: "livingrealms:npc_nurse_joy",
        expectedTextureCount: 1,
        expectedGeometries: ["geometry.livingrealms.humanoid_slim"]
      },
      {
        entityFile: "entity/npc_traveler.entity.json",
        rcFile: "render_controllers/npc_traveler.render_controllers.json",
        identifier: "livingrealms:npc_traveler",
        expectedTextureCount: 5,
        expectedGeometries: [
          "geometry.livingrealms.humanoid_wide",
          "geometry.livingrealms.humanoid_slim"
        ]
      }
    ];

    for (const spec of entitySpecs) {
      const entityRaw = await fs.readFile(path.join(rpOutDir, spec.entityFile), "utf8");
      const rcRaw = await fs.readFile(path.join(rpOutDir, spec.rcFile), "utf8");
      expect(EMOJI_REGEX.test(entityRaw)).toBe(false);
      expect(EMOJI_REGEX.test(rcRaw)).toBe(false);

      const entityJson = JSON.parse(entityRaw);
      const rcJson = JSON.parse(rcRaw);

      const desc = entityJson["minecraft:client_entity"].description;
      expect(desc.identifier).toBe(spec.identifier);
      expect(desc.materials.default).toBe("entity_alphatest");
      expect(desc.scripts.pre_animation).toEqual([
        expect.stringContaining("variable.tcos0")
      ]);

      const textureMap = desc.textures as Record<string, string>;
      expect(Object.keys(textureMap)).toHaveLength(spec.expectedTextureCount);
      for (const texPath of Object.values(textureMap)) {
        expect(texPath.startsWith("textures/entity/npc/")).toBe(true);
        expect(texPath.endsWith(".png")).toBe(false);
        await fs.access(path.join(rpOutDir, `${texPath}.png`));
      }

      const geoMap = desc.geometry as Record<string, string>;
      for (const expectedGeo of spec.expectedGeometries) {
        expect(Object.values(geoMap)).toContain(expectedGeo);
      }

      const rcRefs = desc.render_controllers as string[];
      expect(rcRefs.length).toBeGreaterThanOrEqual(1);
      for (const rcId of rcRefs) {
        const rcDef = rcJson.render_controllers[rcId];
        expect(rcDef, `missing render controller ${rcId}`).toBeDefined();

        // Check texture keys referenced in render controller exist in entity.textures
        const rcTextureRefs: string[] = [
          ...(rcDef.arrays?.textures
            ? Object.values(rcDef.arrays.textures as Record<string, string[]>).flat()
            : []),
          ...(Array.isArray(rcDef.textures)
            ? (rcDef.textures as string[]).filter((t) => t.startsWith("Texture."))
            : [])
        ];
        for (const ref of rcTextureRefs) {
          const key = ref.replace(/^Texture\./, "");
          expect(textureMap[key], `missing texture key ${key} in ${spec.entityFile}`).toBeDefined();
        }

        // Check geometry keys referenced in render controller exist in entity.geometry
        const rcGeoRefs: string[] = [
          ...(rcDef.arrays?.geometries
            ? Object.values(rcDef.arrays.geometries as Record<string, string[]>).flat()
            : []),
          ...(typeof rcDef.geometry === "string" && rcDef.geometry.startsWith("Geometry.")
            ? [rcDef.geometry]
            : [])
        ];
        for (const ref of rcGeoRefs) {
          const key = ref.replace(/^Geometry\./, "");
          expect(geoMap[key], `missing geometry key ${key} in ${spec.entityFile}`).toBeDefined();
        }
      }
    }
  });

  it("handles villagerCount: 0 without emitting empty npc_villager arrays", async () => {
    const { bpOutDir, rpOutDir } = await makeTempOutDirs();

    const entries = await bakeVillagerSkins({
      bpOutDir,
      rpOutDir,
      villagerCount: 0
    });

    expect(entries).toHaveLength(6);
    expect(entries.map((e) => e.role)).toEqual([
      "nurse_joy",
      "traveler",
      "traveler",
      "traveler",
      "traveler",
      "traveler"
    ]);
    await expect(
      fs.access(path.join(bpOutDir, "entities/npc_villager.json"))
    ).rejects.toThrow();
    await fs.access(path.join(bpOutDir, "entities/npc_nurse_joy.json"));
    await fs.access(path.join(bpOutDir, "entities/npc_traveler.json"));
  });

  it("handles villagerCount: 1 boundary with single-entry randomize and skin array", async () => {
    const { bpOutDir, rpOutDir } = await makeTempOutDirs();

    const entries = await bakeVillagerSkins({
      bpOutDir,
      rpOutDir,
      villagerCount: 1
    });

    expect(entries).toHaveLength(7);
    const villager = entries.find((e) => e.role === "villager");
    expect(villager?.id).toBe("villager_00");
    expect(villager?.slimArms).toBe(false);

    const bpVillager = JSON.parse(
      await fs.readFile(path.join(bpOutDir, "entities/npc_villager.json"), "utf8")
    );
    expect(
      bpVillager["minecraft:entity"].events["minecraft:entity_spawned"].randomize
    ).toHaveLength(1);

    const rcVillager = JSON.parse(
      await fs.readFile(
        path.join(rpOutDir, "render_controllers/npc_villager.render_controllers.json"),
        "utf8"
      )
    );
    expect(
      rcVillager.render_controllers["controller.render.livingrealms.npc_villager"].arrays.textures[
        "Array.skins"
      ]
    ).toEqual(["Texture.villager_00"]);
  });

  it("bakes 16 distinct villager skins for living towns", async () => {
    const { bpOutDir, rpOutDir } = await makeTempOutDirs();

    const entries = await bakeVillagerSkins({
      bpOutDir,
      rpOutDir,
      villagerCount: 16
    });

    const villagers = entries.filter((e) => e.role === "villager");
    expect(villagers).toHaveLength(16);
    const buffers = await Promise.all(
      villagers.map(async (v) =>
        (await fs.readFile(path.join(rpOutDir, `${v.texturePath}.png`))).toString("base64")
      )
    );
    expect(new Set(buffers).size).toBe(16);
  });

  it("rejects negative or non-integer villagerCount", async () => {
    const { bpOutDir, rpOutDir } = await makeTempOutDirs();

    await expect(
      bakeVillagerSkins({ bpOutDir, rpOutDir, villagerCount: -1 })
    ).rejects.toThrow();
    await expect(
      bakeVillagerSkins({ bpOutDir, rpOutDir, villagerCount: 1.5 })
    ).rejects.toThrow();
  });
});

describe("bakeTrainerSkins", () => {
  it("bakes 8 trainer and 8 gym leader skins with matching slimArms, damage_sensor, spawn_rules, and RP assets", async () => {
    const { bpOutDir, rpOutDir } = await makeTempOutDirs();
    const trainersConfigPath = path.join(REPO_ROOT, "config/trainers.json");
    const cfg = JSON.parse(await fs.readFile(trainersConfigPath, "utf8")) as {
      trainers: Array<{ variant: number; slimArms: boolean; displayName: string }>;
      gymLeaders: Array<{ variant: number; slimArms: boolean; displayName: string }>;
    };

    const entries = await bakeTrainerSkins({
      bpOutDir,
      rpOutDir,
      trainersConfigPath
    });

    expect(entries).toHaveLength(16);
    const trainers = entries.filter((e) => e.role === "trainer");
    const leaders = entries.filter((e) => e.role === "gym_leader");
    expect(trainers).toHaveLength(8);
    expect(leaders).toHaveLength(8);

    const trainerPngBuffers = new Set<string>();
    const leaderPngBuffers = new Set<string>();

    for (const entry of entries) {
      expect(entry.alphaBlend).toBe(false);
      const buf = await fs.readFile(path.join(rpOutDir, `${entry.texturePath}.png`));
      const png = PNG.sync.read(buf);
      expect(png.width).toBe(64);
      expect(png.height).toBe(64);

      assertRegionOpaque(png, 8, 8, 8, 8, `${entry.id} head face`);
      assertRegionOpaque(png, 20, 20, 8, 12, `${entry.id} torso front`);
      assertRegionOpaque(png, 0, 20, 16, 12, `${entry.id} right leg`);
      assertRegionOpaque(png, 16, 52, 16, 12, `${entry.id} left leg`);

      const [, , , rightArmEdgeA] = getPixelRgba(png, 54, 24);
      const [, , , leftArmEdgeA] = getPixelRgba(png, 46, 56);
      if (entry.slimArms) {
        expect(rightArmEdgeA).toBe(0);
        expect(leftArmEdgeA).toBe(0);
      } else {
        expect(rightArmEdgeA).toBe(255);
        expect(leftArmEdgeA).toBe(255);
      }

      if (entry.role === "trainer") {
        trainerPngBuffers.add(buf.toString("base64"));
        const expected = cfg.trainers.find((t) => t.variant === entry.variant)!;
        expect(entry.slimArms).toBe(expected.slimArms);
      } else {
        leaderPngBuffers.add(buf.toString("base64"));
        const expected = cfg.gymLeaders.find((g) => g.variant === entry.variant)!;
        expect(entry.slimArms).toBe(expected.slimArms);
      }
    }

    expect(trainerPngBuffers.size).toBe(8);
    expect(leaderPngBuffers.size).toBe(8);

    // BP entity checks
    for (const [slug, id, roleList] of [
      ["npc_trainer", "livingrealms:npc_trainer", cfg.trainers],
      ["npc_gym_leader", "livingrealms:npc_gym_leader", cfg.gymLeaders]
    ] as const) {
      const raw = await fs.readFile(path.join(bpOutDir, `entities/${slug}.json`), "utf8");
      expect(EMOJI_REGEX.test(raw)).toBe(false);
      const json = JSON.parse(raw);
      expect(json["minecraft:entity"].description.identifier).toBe(id);

      const damageSensor = json["minecraft:entity"].components["minecraft:damage_sensor"];
      expect(damageSensor.triggers[0].deals_damage).toBe("no");

      const groups = json["minecraft:entity"].component_groups as Record<
        string,
        Record<string, { value: number }>
      >;
      for (const item of roleList) {
        const key = `livingrealms:variant_${String(item.variant).padStart(2, "0")}`;
        expect(groups[key]).toBeDefined();
        expect(groups[key]!["minecraft:variant"]!.value).toBe(item.variant);
        expect(groups[key]!["minecraft:mark_variant"]!.value).toBe(item.slimArms ? 1 : 0);
      }
    }

    // Spawn rules for roaming npc_trainer
    const spawnRule = JSON.parse(
      await fs.readFile(path.join(bpOutDir, "spawn_rules/npc_trainer.json"), "utf8")
    );
    expect(spawnRule["minecraft:spawn_rules"].description.identifier).toBe(
      "livingrealms:npc_trainer"
    );
    expect(spawnRule["minecraft:spawn_rules"].conditions.length).toBeGreaterThan(0);

    // RP client entities, render controllers, and en_US.lang
    for (const slug of ["npc_trainer", "npc_gym_leader"]) {
      const clientEntity = JSON.parse(
        await fs.readFile(path.join(rpOutDir, `entity/${slug}.entity.json`), "utf8")
      );
      const rc = JSON.parse(
        await fs.readFile(
          path.join(rpOutDir, `render_controllers/${slug}.render_controllers.json`),
          "utf8"
        )
      );
      const desc = clientEntity["minecraft:client_entity"].description;
      expect(Object.keys(desc.textures)).toHaveLength(8);
      expect(desc.materials.default).toBe("entity_alphatest");
      expect(
        rc.render_controllers[`controller.render.livingrealms.${slug}`].arrays.textures[
          "Array.skins"
        ]
      ).toHaveLength(8);
    }

    const lang = await fs.readFile(path.join(rpOutDir, "texts/en_US.lang"), "utf8");
    expect(lang).toContain("entity.livingrealms:npc_trainer.name=Pokemon Trainer");
    expect(lang).toContain("entity.livingrealms:npc_gym_leader.name=Gym Leader");
    expect(EMOJI_REGEX.test(lang)).toBe(false);
  });
});

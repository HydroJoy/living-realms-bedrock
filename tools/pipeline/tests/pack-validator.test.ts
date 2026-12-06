import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { validatePacks } from "../src/pack-validator.js";
import { bundleMcaddon } from "../src/mcaddon-bundler.js";

const tempDirs: string[] = [];

async function makeValidPackPair(): Promise<{ bpDir: string; rpDir: string; root: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lr-validator-"));
  tempDirs.push(root);
  const bpDir = path.join(root, "living_realms_bp");
  const rpDir = path.join(root, "living_realms_rp");

  await fs.mkdir(path.join(bpDir, "scripts"), { recursive: true });
  await fs.mkdir(path.join(bpDir, "blocks"), { recursive: true });
  await fs.mkdir(path.join(rpDir, "textures/blocks"), { recursive: true });
  await fs.mkdir(path.join(rpDir, "texts"), { recursive: true });

  const bpManifest = await fs.readFile(
    path.resolve("packs/behavior_pack/manifest.template.json"),
    "utf8"
  );
  const rpManifest = await fs.readFile(
    path.resolve("packs/resource_pack/manifest.template.json"),
    "utf8"
  );

  await fs.writeFile(path.join(bpDir, "manifest.json"), bpManifest);
  await fs.writeFile(path.join(bpDir, "scripts/main.js"), 'console.log("ok");\n');
  await fs.writeFile(
    path.join(bpDir, "blocks/sample.json"),
    JSON.stringify({
      format_version: "1.21.110",
      "minecraft:block": {
        description: { identifier: "livingrealms:sample" },
        components: {}
      }
    })
  );

  await fs.writeFile(path.join(rpDir, "manifest.json"), rpManifest);
  await fs.writeFile(path.join(rpDir, "textures/blocks/sample.png"), Buffer.alloc(64, 1));
  await fs.writeFile(
    path.join(rpDir, "textures/terrain_texture.json"),
    JSON.stringify({
      resource_pack_name: "living_realms",
      texture_name: "atlas.terrain",
      texture_data: {
        sample: { textures: "textures/blocks/sample" }
      }
    })
  );
  await fs.writeFile(
    path.join(rpDir, "texts/en_US.lang"),
    "tile.livingrealms:sample.name=Sample Block\n"
  );

  return { bpDir, rpDir, root };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("pack-validator and mcaddon-bundler", () => {
  it("rejects Unicode emojis in lang or json files", async () => {
    const { bpDir, rpDir } = await makeValidPackPair();
    await fs.writeFile(
      path.join(rpDir, "texts/en_US.lang"),
      "tile.livingrealms:sample.name=Sample Block \u{1F525}\n"
    );

    const report = await validatePacks({ bpDir, rpDir });
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => /emoji/i.test(e))).toBe(true);
  });

  it("rejects broken texture references", async () => {
    const { bpDir, rpDir } = await makeValidPackPair();
    await fs.writeFile(
      path.join(rpDir, "textures/terrain_texture.json"),
      JSON.stringify({
        resource_pack_name: "living_realms",
        texture_name: "atlas.terrain",
        texture_data: {
          missing_block: { textures: "textures/blocks/does_not_exist" }
        }
      })
    );

    const report = await validatePacks({ bpDir, rpDir });
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes("does_not_exist"))).toBe(true);
  });

  it("rejects resource packs exceeding maxRpBytes", async () => {
    const { bpDir, rpDir } = await makeValidPackPair();
    const report = await validatePacks({ bpDir, rpDir, maxRpBytes: 100 });
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => /byte|size|budget/i.test(e))).toBe(true);
  });

  it("passes valid packs and bundles a clean .mcaddon archive", async () => {
    const { bpDir, rpDir, root } = await makeValidPackPair();
    const report = await validatePacks({ bpDir, rpDir });
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.permutationCount).toBe(1);

    const outFile = path.join(root, "living-realms.mcaddon");
    const bundled = await bundleMcaddon({ bpDir, rpDir, outFile });
    expect(bundled.bytes).toBeGreaterThan(0);

    const zip = await JSZip.loadAsync(await fs.readFile(outFile));
    expect(zip.file("living_realms_bp/manifest.json")).toBeTruthy();
    expect(zip.file("living_realms_bp/scripts/main.js")).toBeTruthy();
    expect(zip.file("living_realms_rp/manifest.json")).toBeTruthy();
  });

  it("rejects input-locking controls or focus_enabled: true in ui/hud_screen.json", async () => {
    const { bpDir, rpDir } = await makeValidPackPair();
    await fs.mkdir(path.join(rpDir, "ui"), { recursive: true });
    await fs.writeFile(
      path.join(rpDir, "ui/hud_screen.json"),
      JSON.stringify({
        namespace: "hud",
        lr_jade_panel: {
          type: "panel",
          focus_enabled: true,
          absorbs_input: true,
          always_accepts_input: true,
          controls: [{ bad_input: { type: "edit_box" } }]
        }
      })
    );

    const report = await validatePacks({ bpDir, rpDir });
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes("edit_box"))).toBe(true);
    expect(report.errors.some((e) => e.includes("absorbs_input"))).toBe(true);
    expect(report.errors.some((e) => e.includes("always_accepts_input"))).toBe(true);
    expect(report.errors.some((e) => e.includes("focus_enabled"))).toBe(true);

    // Clean HUD passes
    await fs.writeFile(
      path.join(rpDir, "ui/hud_screen.json"),
      JSON.stringify({
        namespace: "hud",
        lr_jade_panel: {
          type: "image",
          focus_enabled: false,
          absorbs_input: false,
          always_accepts_input: false,
          controls: [{ jade_label: { type: "label", focus_enabled: false } }]
        }
      })
    );
    const cleanReport = await validatePacks({ bpDir, rpDir });
    expect(cleanReport.ok).toBe(true);
  });

  it("rejects biomes/*.biome.json replace_biomes targets missing namespace prefix", async () => {
    const { bpDir, rpDir } = await makeValidPackPair();
    await fs.mkdir(path.join(bpDir, "biomes"), { recursive: true });
    await fs.writeFile(
      path.join(bpDir, "biomes/sample.biome.json"),
      JSON.stringify({
        format_version: "1.21.110",
        "minecraft:biome": {
          description: { identifier: "livingrealms:sample_biome" },
          components: {
            "minecraft:replace_biomes": {
              replacements: [{ dimension: "minecraft:overworld", targets: ["forest"] }]
            }
          }
        }
      })
    );

    const report = await validatePacks({ bpDir, rpDir });
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes("replace_biomes") && e.includes("forest"))).toBe(
      true
    );
  });

  it("rejects tree_feature trunk.trunk_height that is not { range_min, range_max }", async () => {
    const { bpDir, rpDir } = await makeValidPackPair();
    await fs.mkdir(path.join(bpDir, "features"), { recursive: true });
    await fs.writeFile(
      path.join(bpDir, "features/bad_tree.json"),
      JSON.stringify({
        format_version: "1.20.30",
        "minecraft:tree_feature": {
          description: { identifier: "livingrealms:bad_tree" },
          trunk: {
            trunk_height: 5,
            trunk_block: { name: "minecraft:oak_log" }
          }
        }
      })
    );

    const report = await validatePacks({ bpDir, rpDir });
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes("trunk_height"))).toBe(true);
  });

  it("rejects shaped recipes colliding with vanilla minecraft:clock", async () => {
    const { bpDir, rpDir } = await makeValidPackPair();
    await fs.mkdir(path.join(bpDir, "recipes"), { recursive: true });
    await fs.writeFile(
      path.join(bpDir, "recipes/bad_clock.json"),
      JSON.stringify({
        format_version: "1.20.10",
        "minecraft:recipe_shaped": {
          description: { identifier: "livingrealms:bad_clock" },
          tags: ["crafting_table"],
          pattern: [" A ", "ABA", " A "],
          key: {
            A: { item: "minecraft:gold_ingot" },
            B: { item: "minecraft:redstone" }
          },
          result: { item: "livingrealms:sample", count: 1 }
        }
      })
    );

    const report = await validatePacks({ bpDir, rpDir });
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes("minecraft:clock"))).toBe(true);
  });

  it("rejects orphan spawn_rules or empty spawn conditions", async () => {
    const { bpDir, rpDir } = await makeValidPackPair();
    await fs.mkdir(path.join(bpDir, "spawn_rules"), { recursive: true });
    await fs.writeFile(
      path.join(bpDir, "spawn_rules/orphan.json"),
      JSON.stringify({
        format_version: "1.8.0",
        "minecraft:spawn_rules": {
          description: { identifier: "livingrealms:does_not_exist", population_control: "animal" },
          conditions: []
        }
      })
    );

    const report = await validatePacks({ bpDir, rpDir });
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes("Orphan spawn_rule"))).toBe(true);
    expect(report.errors.some((e) => e.includes("non-empty conditions"))).toBe(true);
  });

  it("validates structure_template_feature, feature_rules, and .mcstructure LE NBT headers", async () => {
    const { bpDir, rpDir } = await makeValidPackPair();
    await fs.mkdir(path.join(bpDir, "features"), { recursive: true });
    await fs.mkdir(path.join(bpDir, "feature_rules"), { recursive: true });
    await fs.mkdir(path.join(bpDir, "structures/livingrealms"), { recursive: true });

    // Invalid NBT header
    await fs.writeFile(
      path.join(bpDir, "structures/livingrealms/clinic.mcstructure"),
      Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04])
    );
    await fs.writeFile(
      path.join(bpDir, "features/clinic_feature.json"),
      JSON.stringify({
        format_version: "1.13.0",
        "minecraft:structure_template_feature": {
          description: { identifier: "livingrealms:clinic_feature" },
          structure_name: "livingrealms:missing_clinic"
        }
      })
    );
    await fs.writeFile(
      path.join(bpDir, "feature_rules/clinic_rule.json"),
      JSON.stringify({
        format_version: "1.13.0",
        "minecraft:feature_rules": {
          description: {
            identifier: "livingrealms:clinic_rule",
            places_feature: "livingrealms:unknown_feature"
          }
        }
      })
    );

    const badReport = await validatePacks({ bpDir, rpDir });
    expect(badReport.ok).toBe(false);
    expect(badReport.errors.some((e) => e.includes("Little-Endian NBT"))).toBe(true);
    expect(badReport.errors.some((e) => e.includes("livingrealms:missing_clinic"))).toBe(true);
    expect(badReport.errors.some((e) => e.includes("livingrealms:unknown_feature"))).toBe(true);

    // Build minimal valid LE NBT .mcstructure with format_version=1 and size=[3,3,3]
    const nbtParts: Buffer[] = [];
    const writeName = (tagType: number, name: string) => {
      const nameBuf = Buffer.from(name, "utf8");
      const hdr = Buffer.alloc(3 + nameBuf.length);
      hdr.writeUInt8(tagType, 0);
      hdr.writeUInt16LE(nameBuf.length, 1);
      nameBuf.copy(hdr, 3);
      nbtParts.push(hdr);
    };
    nbtParts.push(Buffer.from([0x0a, 0x00, 0x00])); // root TAG_Compound ""
    writeName(3, "format_version"); // TAG_Int
    const fv = Buffer.alloc(4);
    fv.writeInt32LE(1, 0);
    nbtParts.push(fv);
    writeName(9, "size"); // TAG_List of 3 TAG_Int
    const sizeHdr = Buffer.alloc(5 + 12);
    sizeHdr.writeUInt8(3, 0); // elemType = TAG_Int
    sizeHdr.writeInt32LE(3, 1); // count = 3
    sizeHdr.writeInt32LE(3, 5);
    sizeHdr.writeInt32LE(3, 9);
    sizeHdr.writeInt32LE(3, 13);
    nbtParts.push(sizeHdr);
    nbtParts.push(Buffer.from([0x00])); // TAG_End

    await fs.writeFile(
      path.join(bpDir, "structures/livingrealms/clinic.mcstructure"),
      Buffer.concat(nbtParts)
    );
    await fs.writeFile(
      path.join(bpDir, "features/clinic_feature.json"),
      JSON.stringify({
        format_version: "1.13.0",
        "minecraft:structure_template_feature": {
          description: { identifier: "livingrealms:clinic_feature" },
          structure_name: "livingrealms:clinic"
        }
      })
    );
    await fs.writeFile(
      path.join(bpDir, "feature_rules/clinic_rule.json"),
      JSON.stringify({
        format_version: "1.13.0",
        "minecraft:feature_rules": {
          description: {
            identifier: "livingrealms:clinic_rule",
            places_feature: "livingrealms:clinic_feature"
          }
        }
      })
    );

    const goodReport = await validatePacks({ bpDir, rpDir });
    expect(goodReport.ok).toBe(true);
    expect(goodReport.errors).toEqual([]);
  });

  it("rejects Java-only vanilla block IDs like minecraft:terracotta in biomes and features", async () => {
    const { bpDir, rpDir } = await makeValidPackPair();
    await fs.mkdir(path.join(bpDir, "biomes"), { recursive: true });
    await fs.mkdir(path.join(bpDir, "features"), { recursive: true });

    await fs.writeFile(
      path.join(bpDir, "biomes/canyon.biome.json"),
      JSON.stringify({
        format_version: "1.21.110",
        "minecraft:biome": {
          description: { identifier: "livingrealms:sunstone_canyon" },
          components: {
            "minecraft:surface_builder": {
              builder: {
                type: "minecraft:overworld",
                sea_floor_depth: 7,
                sea_floor_material: "minecraft:sand",
                foundation_material: "minecraft:stone",
                mid_material: "minecraft:terracotta",
                top_material: "minecraft:red_sand",
                sea_material: "minecraft:water"
              }
            },
            "minecraft:replace_biomes": {
              replacements: [{ dimension: "minecraft:overworld", targets: ["minecraft:badlands"] }]
            }
          }
        }
      })
    );

    await fs.writeFile(
      path.join(bpDir, "features/azalea_tree.json"),
      JSON.stringify({
        format_version: "1.20.30",
        "minecraft:tree_feature": {
          description: { identifier: "livingrealms:azalea_tree" },
          trunk: {
            trunk_height: { range_min: 4, range_max: 6 },
            trunk_block: { name: "minecraft:birch_log" }
          },
          canopy: {
            leaf_block: "minecraft:flowering_azalea_leaves"
          }
        }
      })
    );

    const badReport = await validatePacks({ bpDir, rpDir });
    expect(badReport.ok).toBe(false);
    expect(badReport.errors.some((e) => e.includes("minecraft:terracotta"))).toBe(true);
    expect(badReport.errors.some((e) => e.includes("minecraft:flowering_azalea_leaves"))).toBe(
      true
    );

    // Valid Bedrock IDs pass cleanly
    await fs.writeFile(
      path.join(bpDir, "biomes/canyon.biome.json"),
      JSON.stringify({
        format_version: "1.21.110",
        "minecraft:biome": {
          description: { identifier: "livingrealms:sunstone_canyon" },
          components: {
            "minecraft:surface_builder": {
              builder: {
                type: "minecraft:overworld",
                sea_floor_depth: 7,
                sea_floor_material: "minecraft:sand",
                foundation_material: "minecraft:stone",
                mid_material: "minecraft:hardened_clay",
                top_material: "minecraft:red_sand",
                sea_material: "minecraft:water"
              }
            },
            "minecraft:replace_biomes": {
              replacements: [{ dimension: "minecraft:overworld", targets: ["minecraft:badlands"] }]
            }
          }
        }
      })
    );
    await fs.writeFile(
      path.join(bpDir, "features/azalea_tree.json"),
      JSON.stringify({
        format_version: "1.20.30",
        "minecraft:tree_feature": {
          description: { identifier: "livingrealms:azalea_tree" },
          trunk: {
            trunk_height: { range_min: 4, range_max: 6 },
            trunk_block: { name: "minecraft:birch_log" }
          },
          canopy: {
            leaf_block: "minecraft:azalea_leaves_flowered"
          }
        }
      })
    );

    const goodReport = await validatePacks({ bpDir, rpDir });
    expect(goodReport.ok).toBe(true);
    expect(goodReport.errors).toEqual([]);
  });

  it("counts block permutations from description.traits such as cardinal_direction", async () => {
    const { bpDir, rpDir } = await makeValidPackPair();
    await fs.writeFile(
      path.join(bpDir, "blocks/rotatable.json"),
      JSON.stringify({
        format_version: "1.21.110",
        "minecraft:block": {
          description: {
            identifier: "livingrealms:rotatable",
            traits: {
              "minecraft:placement_direction": {
                enabled_states: ["minecraft:cardinal_direction"]
              }
            }
          },
          components: {}
        }
      })
    );

    const report = await validatePacks({ bpDir, rpDir });
    expect(report.ok).toBe(true);
    expect(report.permutationCount).toBe(5); // 1 (sample) + 4 (cardinal_direction)
  });
});

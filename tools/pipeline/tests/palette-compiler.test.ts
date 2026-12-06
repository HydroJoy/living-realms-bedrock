import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { compilePalettes } from "../src/palette-compiler.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "living-realms-palette-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  );
});

describe("palette-compiler", () => {
  it("compiles M1 biomes, blocks, items, entities, recipes, and RP assets cleanly", async () => {
    const outRoot = await makeTempDir();
    const bpOutDir = path.join(outRoot, "bp");
    const rpOutDir = path.join(outRoot, "rp");

    const result = await compilePalettes({
      biomesPath: path.join(REPO_ROOT, "config/biomes.json"),
      themesPath: path.join(REPO_ROOT, "config/themes.json"),
      bpOutDir,
      rpOutDir
    });

    expect(result.biomeCount).toBe(6);
    expect(result.blockCount).toBe(42);
    expect(result.permutationCount).toBeLessThan(500);
    expect(result.permutationCount).toBeGreaterThanOrEqual(result.blockCount);

    // 1. Biome BP verification
    const biomePath = path.join(bpOutDir, "biomes/autumn_maple_grove.biome.json");
    const biomeJson = JSON.parse(await fs.readFile(biomePath, "utf8"));
    const biomeComp = biomeJson["minecraft:biome"].components;
    expect(biomeJson["minecraft:biome"].description.identifier).toBe(
      "livingrealms:autumn_maple_grove"
    );
    expect(biomeComp["minecraft:replace_biomes"]).toBeDefined();
    expect(biomeComp["minecraft:replace_biomes"].replacements[0].targets).toEqual([
      "minecraft:forest",
      "minecraft:plains"
    ]);
    for (const target of biomeComp["minecraft:replace_biomes"].replacements[0].targets) {
      expect(target.startsWith("minecraft:")).toBe(true);
    }
    expect(biomeComp["minecraft:tags"].tags).toContain("livingrealms:autumn_maple_grove");
    expect(biomeComp["minecraft:climate"]).toBeDefined();
    expect(biomeComp["minecraft:surface_builder"]).toBeDefined();

    // 2. Client biome RP verification
    const clientBiomePath = path.join(
      rpOutDir,
      "biomes/autumn_maple_grove.client_biome.json"
    );
    const clientBiomeJson = JSON.parse(await fs.readFile(clientBiomePath, "utf8"));
    expect(clientBiomeJson["minecraft:client_biome"].description.identifier).toBe(
      "livingrealms:autumn_maple_grove"
    );
    expect(
      clientBiomeJson["minecraft:client_biome"].components["minecraft:sky_color"]
    ).toBeDefined();
    expect(
      clientBiomeJson["minecraft:client_biome"].components["minecraft:water_appearance"]
    ).toBeDefined();
    expect(
      clientBiomeJson["minecraft:client_biome"].components["minecraft:fog_appearance"]
    ).toBeDefined();
    expect(
      clientBiomeJson["minecraft:client_biome"].components["minecraft:grass_appearance"]
    ).toEqual({ color: "#C87D32" });
    expect(
      clientBiomeJson["minecraft:client_biome"].components["minecraft:foliage_appearance"]
    ).toEqual({ color: "#D96426" });

    // 3. Features and feature rules
    const trunkFeature = JSON.parse(
      await fs.readFile(
        path.join(bpOutDir, "features/maple_tree_trunk_feature.json"),
        "utf8"
      )
    );
    expect(trunkFeature).toBeDefined();
    const canopyFeature = JSON.parse(
      await fs.readFile(
        path.join(bpOutDir, "features/maple_tree_canopy_feature.json"),
        "utf8"
      )
    );
    expect(canopyFeature).toBeDefined();
    const treeFeature = JSON.parse(
      await fs.readFile(
        path.join(bpOutDir, "features/autumn_maple_grove_tree_feature.json"),
        "utf8"
      )
    );
    expect(treeFeature.format_version).toBe("1.20.30");
    expect(treeFeature["minecraft:tree_feature"].trunk).toBeDefined();
    expect(treeFeature["minecraft:tree_feature"].trunk.trunk_height.range_min).toBeGreaterThanOrEqual(1);
    expect(treeFeature["minecraft:tree_feature"].trunk.trunk_height.range_max).toBeGreaterThanOrEqual(
      treeFeature["minecraft:tree_feature"].trunk.trunk_height.range_min
    );
    expect(treeFeature["minecraft:tree_feature"].canopy).toBeDefined();
    expect(treeFeature["minecraft:tree_feature"].oak_trunk).toBeUndefined();
    expect(treeFeature["minecraft:tree_feature"].oak_canopy).toBeUndefined();
    const treeRule = JSON.parse(
      await fs.readFile(
        path.join(bpOutDir, "feature_rules/autumn_maple_grove_trees_rule.json"),
        "utf8"
      )
    );
    expect(treeRule.format_version).toBe("1.13.0");
    const filters = treeRule["minecraft:feature_rules"].conditions["minecraft:biome_filter"];
    expect(filters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          test: "has_biome_tag",
          operator: "==",
          value: "livingrealms:autumn_maple_grove"
        })
      ])
    );

    // 3b. Additional R4 biomes & optional mapleTreeFeature handling (sunstone_canyon has no trees)
    for (const slug of [
      "sakura_blossom_meadow",
      "lavender_highlands",
      "cypress_bayou",
      "frostpine_taiga"
    ]) {
      await fs.access(path.join(bpOutDir, `biomes/${slug}.biome.json`));
      await fs.access(path.join(rpOutDir, `biomes/${slug}.client_biome.json`));
      await fs.access(path.join(bpOutDir, `features/${slug}_tree_trunk_feature.json`));
      await fs.access(path.join(bpOutDir, `features/${slug}_tree_canopy_feature.json`));
      await fs.access(path.join(bpOutDir, `features/${slug}_tree_feature.json`));
      await fs.access(path.join(bpOutDir, `feature_rules/${slug}_trees_rule.json`));
    }
    await fs.access(path.join(bpOutDir, "biomes/sunstone_canyon.biome.json"));
    await fs.access(path.join(rpOutDir, "biomes/sunstone_canyon.client_biome.json"));
    await expect(
      fs.access(path.join(bpOutDir, "features/sunstone_canyon_tree_feature.json"))
    ).rejects.toThrow();

    // 4. All 41 blocks (M1/M2 + R3 QoL + R4 Biome Nature + 4 new Building Themes)
    const expectedBlocks = [
      "maple_log",
      "maple_leaves",
      "maple_planks",
      "tudor_plaster",
      "tudor_beam",
      "tudor_slate_roof",
      "tudor_lantern",
      "architect_workbench",
      "pc_terminal",
      "healing_machine",
      "gravestone",
      "waystone",
      "sakura_log",
      "sakura_leaves",
      "sakura_planks",
      "cypress_log",
      "cypress_leaves",
      "cypress_planks",
      "frostpine_log",
      "frostpine_leaves",
      "frostpine_planks",
      "zen_shoji_screen",
      "zen_dark_timber",
      "zen_kawara_tile",
      "zen_paper_lantern",
      "cottage_limestone",
      "cottage_slate_shingle",
      "cottage_lavender_brick",
      "cottage_wrought_lantern",
      "nordic_hearth_stone",
      "nordic_carved_timber",
      "nordic_ice_glass",
      "nordic_brazier",
      "adobe_stucco",
      "adobe_terracotta_trim",
      "adobe_sun_brick",
      "adobe_clay_lantern",
      "pokeball_display_case",
      "trainer_plush_shelf",
      "cozy_lantern_table",
      "camp_hearth",
      "trophy_pedestal"
    ];
    expect(expectedBlocks).toHaveLength(42);
    const allBlockFiles = await fs.readdir(path.join(bpOutDir, "blocks"));
    expect(allBlockFiles).toHaveLength(expectedBlocks.length);
    for (const slug of expectedBlocks) {
      const blockJson = JSON.parse(
        await fs.readFile(path.join(bpOutDir, `blocks/${slug}.json`), "utf8")
      );
      expect(blockJson["minecraft:block"].description.identifier).toBe(
        `livingrealms:${slug}`
      );
    }
    const lanternJson = JSON.parse(
      await fs.readFile(path.join(bpOutDir, "blocks/tudor_lantern.json"), "utf8")
    );
    expect(lanternJson["minecraft:block"].components["minecraft:light_emission"]).toBe(15);

    const benchJson = JSON.parse(
      await fs.readFile(path.join(bpOutDir, "blocks/architect_workbench.json"), "utf8")
    );
    expect(
      benchJson["minecraft:block"].description.traits["minecraft:placement_direction"]
        .enabled_states
    ).toEqual(["minecraft:cardinal_direction"]);
    expect(benchJson["minecraft:block"].permutations).toHaveLength(4);
    expect(
      benchJson["minecraft:block"].permutations.map(
        (p: { components: { "minecraft:transformation": { rotation: number[] } } }) =>
          p.components["minecraft:transformation"].rotation
      )
    ).toEqual([
      [0, 0, 0],
      [0, 180, 0],
      [0, 90, 0],
      [0, 270, 0]
    ]);

    // 5. Core M1 + M2 items
    const expectedItems: Array<{ slug: string; maxStack: number }> = [
      { slug: "poke_ball", maxStack: 16 },
      { slug: "great_ball", maxStack: 16 },
      { slug: "ultra_ball", maxStack: 16 },
      { slug: "nest_ball", maxStack: 16 },
      { slug: "dusk_ball", maxStack: 16 },
      { slug: "party_roster", maxStack: 1 },
      { slug: "coop_guidebook", maxStack: 1 },
      { slug: "leather_backpack", maxStack: 1 },
      { slug: "iron_backpack", maxStack: 1 },
      { slug: "gold_backpack", maxStack: 1 },
      { slug: "diamond_backpack", maxStack: 1 },
      { slug: "netherite_backpack", maxStack: 1 },
      { slug: "magnet_chip", maxStack: 16 },
      { slug: "autofeed_chip", maxStack: 16 },
      { slug: "crafting_chip", maxStack: 16 },
      { slug: "void_filter_chip", maxStack: 16 },
      { slug: "pokecare_chip", maxStack: 16 },
      { slug: "architect_chisel", maxStack: 1 },
      { slug: "mystery_egg", maxStack: 1 },
      { slug: "fire_stone", maxStack: 16 },
      { slug: "water_stone", maxStack: 16 },
      { slug: "thunder_stone", maxStack: 16 },
      { slug: "leaf_stone", maxStack: 16 },
      { slug: "moon_stone", maxStack: 16 },
      { slug: "sun_stone", maxStack: 16 },
      { slug: "dusk_stone", maxStack: 16 },
      { slug: "shiny_stone", maxStack: 16 },
      { slug: "dawn_stone", maxStack: 16 },
      { slug: "ice_stone", maxStack: 16 },
      { slug: "link_cable", maxStack: 16 }
    ];
    for (const item of expectedItems) {
      const itemJson = JSON.parse(
        await fs.readFile(path.join(bpOutDir, `items/${item.slug}.json`), "utf8")
      );
      expect(itemJson["minecraft:item"].description.identifier).toBe(
        `livingrealms:${item.slug}`
      );
      expect(itemJson["minecraft:item"].components["minecraft:max_stack_size"]).toBe(
        item.maxStack
      );
    }
    const pokeBallItem = JSON.parse(
      await fs.readFile(path.join(bpOutDir, "items/poke_ball.json"), "utf8")
    );
    expect(pokeBallItem["minecraft:item"].components["minecraft:throwable"]).toBeDefined();
    expect(
      pokeBallItem["minecraft:item"].components["minecraft:projectile"].projectile_entity
    ).toBe("livingrealms:poke_ball_projectile");

    // 6. Entities (backpack prop & poke ball projectile)
    const expectedBackpacks: Array<{ slug: string; slots: number }> = [
      { slug: "leather", slots: 18 },
      { slug: "iron", slots: 27 },
      { slug: "gold", slots: 27 },
      { slug: "diamond", slots: 27 },
      { slug: "netherite", slots: 27 }
    ];
    for (const bp of expectedBackpacks) {
      const bpProp = JSON.parse(
        await fs.readFile(path.join(bpOutDir, `entities/${bp.slug}_backpack_prop.json`), "utf8")
      );
      expect(bpProp["minecraft:entity"].description.identifier).toBe(
        `livingrealms:${bp.slug}_backpack_prop`
      );
      expect(bpProp["minecraft:entity"].components["minecraft:inventory"]).toMatchObject({
        inventory_size: bp.slots,
        container_type: "container"
      });
    }
    for (const ballSlug of ["poke_ball", "great_ball", "ultra_ball", "nest_ball", "dusk_ball"]) {
      const ballProj = JSON.parse(
        await fs.readFile(path.join(bpOutDir, `entities/${ballSlug}_projectile.json`), "utf8")
      );
      expect(ballProj["minecraft:entity"].description.identifier).toBe(
        `livingrealms:${ballSlug}_projectile`
      );
      expect(ballProj["minecraft:entity"].components["minecraft:projectile"]).toBeDefined();
    }

    // 7. Recipes
    for (const recipeSlug of [
      "architect_workbench",
      "architect_chisel",
      "leather_backpack",
      "iron_backpack",
      "gold_backpack",
      "diamond_backpack",
      "netherite_backpack",
      "coop_guidebook",
      "party_roster",
      "poke_ball",
      "magnet_chip",
      "autofeed_chip",
      "crafting_chip",
      "void_filter_chip",
      "pokecare_chip",
      "great_ball",
      "ultra_ball",
      "nest_ball",
      "dusk_ball",
      "pc_terminal",
      "healing_machine",
      "waystone",
      "fire_stone",
      "water_stone",
      "thunder_stone",
      "leaf_stone",
      "moon_stone",
      "sun_stone",
      "dusk_stone",
      "shiny_stone",
      "dawn_stone",
      "ice_stone",
      "link_cable"
    ]) {
      const recipeJson = JSON.parse(
        await fs.readFile(path.join(bpOutDir, `recipes/${recipeSlug}.json`), "utf8")
      );
      expect(recipeJson.format_version).toBeDefined();
    }

    const partyRosterRecipe = JSON.parse(
      await fs.readFile(path.join(bpOutDir, "recipes/party_roster.json"), "utf8")
    );
    expect(partyRosterRecipe["minecraft:recipe_shapeless"].ingredients).toEqual([
      { item: "minecraft:book" },
      { item: "minecraft:red_dye" }
    ]);
    expect(partyRosterRecipe["minecraft:recipe_shapeless"].result).toEqual({
      item: "livingrealms:party_roster",
      count: 1
    });

    const waystoneRecipe = JSON.parse(
      await fs.readFile(path.join(bpOutDir, "recipes/waystone.json"), "utf8")
    );
    expect(waystoneRecipe["minecraft:recipe_shaped"].pattern).toEqual([" S ", "SES", "OOO"]);
    expect(waystoneRecipe["minecraft:recipe_shaped"].result).toEqual({
      item: "livingrealms:waystone",
      count: 1
    });

    // Ensure transparent pixels in alpha_test textures are strictly [0, 0, 0, 0]
    for (const alphaSlug of ["maple_leaves", "nordic_ice_glass"]) {
      const buf = await fs.readFile(path.join(rpOutDir, `textures/blocks/${alphaSlug}.png`));
      const decoded = PNG.sync.read(buf);
      let sawTransparent = false;
      for (let i = 0; i < decoded.data.length; i += 4) {
        if (decoded.data[i + 3] === 0) {
          sawTransparent = true;
          expect([decoded.data[i], decoded.data[i + 1], decoded.data[i + 2]]).toEqual([0, 0, 0]);
        }
      }
      expect(sawTransparent).toBe(true);
    }

    // Ensure Thunder Stone does not collide with vanilla minecraft:clock recipe ([" G ", "GRG", " G "])
    const thunderRecipe = JSON.parse(
      await fs.readFile(path.join(bpOutDir, "recipes/thunder_stone.json"), "utf8")
    );
    expect(thunderRecipe["minecraft:recipe_shaped"].pattern).not.toEqual([" G ", "GRG", " G "]);

    // 8. terrain_texture.json & item_texture.json resolve to real PNGs on disk
    const terrainTex = JSON.parse(
      await fs.readFile(path.join(rpOutDir, "textures/terrain_texture.json"), "utf8")
    );
    for (const [, entry] of Object.entries(terrainTex.texture_data) as Array<
      [string, { textures: string }]
    >) {
      const pngPath = path.join(rpOutDir, `${entry.textures}.png`);
      const buf = await fs.readFile(pngPath);
      const decoded = PNG.sync.read(buf);
      expect(decoded.width).toBe(16);
      expect(decoded.height).toBe(16);
    }

    const itemTex = JSON.parse(
      await fs.readFile(path.join(rpOutDir, "textures/item_texture.json"), "utf8")
    );
    for (const [, entry] of Object.entries(itemTex.texture_data) as Array<
      [string, { textures: string }]
    >) {
      const pngPath = path.join(rpOutDir, `${entry.textures}.png`);
      const buf = await fs.readFile(pngPath);
      const decoded = PNG.sync.read(buf);
      expect(decoded.width).toBe(16);
      expect(decoded.height).toBe(16);
    }

    // Entity textures (32x32 backpack prop & 16x16 poke ball projectile)
    const bpTexBuf = await fs.readFile(
      path.join(rpOutDir, "textures/entity/leather_backpack_prop.png")
    );
    const bpTex = PNG.sync.read(bpTexBuf);
    expect(bpTex.width).toBe(32);
    expect(bpTex.height).toBe(32);

    const pbTexBuf = await fs.readFile(
      path.join(rpOutDir, "textures/entity/poke_ball_projectile.png")
    );
    const pbTex = PNG.sync.read(pbTexBuf);
    expect(pbTex.width).toBe(16);
    expect(pbTex.height).toBe(16);
    // Top face (+Y) at (5,1) is red, bottom face (-Y) at (9,1) is white
    const topIdx = (16 * 1 + 5) << 2;
    const botIdx = (16 * 1 + 9) << 2;
    expect(pbTex.data[topIdx]).toBeGreaterThan(180);
    expect(pbTex.data[topIdx + 1]).toBeLessThan(80);
    expect(pbTex.data[botIdx]).toBeGreaterThan(220);
    expect(pbTex.data[botIdx + 1]).toBeGreaterThan(220);
    expect(pbTex.data[botIdx + 2]).toBeGreaterThan(220);

    // 9. RP blocks.json, models, client entities, render controllers, en_US.lang
    const rpBlocks = JSON.parse(await fs.readFile(path.join(rpOutDir, "blocks.json"), "utf8"));
    for (const slug of expectedBlocks) {
      expect(rpBlocks[`livingrealms:${slug}`]).toBeDefined();
    }

    const backpackGeo = JSON.parse(
      await fs.readFile(
        path.join(rpOutDir, "models/entity/leather_backpack_prop.geo.json"),
        "utf8"
      )
    );
    expect(backpackGeo["minecraft:geometry"][0].description.identifier).toBe(
      "geometry.livingrealms.leather_backpack_prop"
    );
    // Verify backpack cubes have non-overlapping integer box UVs within 32x32
    const occupied = new Set<string>();
    for (const cube of backpackGeo["minecraft:geometry"][0].bones[0].cubes as Array<{
      size: [number, number, number];
      uv: [number, number];
    }>) {
      const [w, h, d] = cube.size;
      const [u0, v0] = cube.uv;
      expect(Number.isInteger(w) && Number.isInteger(h) && Number.isInteger(d)).toBe(true);
      const uvW = 2 * d + 2 * w;
      const uvH = d + h;
      expect(u0 + uvW).toBeLessThanOrEqual(32);
      expect(v0 + uvH).toBeLessThanOrEqual(32);
      for (let v = v0; v < v0 + uvH; v++) {
        for (let u = u0; u < u0 + uvW; u++) {
          const key = `${u},${v}`;
          expect(occupied.has(key)).toBe(false);
          occupied.add(key);
        }
      }
    }
    const pokeBallGeo = JSON.parse(
      await fs.readFile(
        path.join(rpOutDir, "models/entity/poke_ball_projectile.geo.json"),
        "utf8"
      )
    );
    expect(pokeBallGeo["minecraft:geometry"][0].description.identifier).toBe(
      "geometry.livingrealms.poke_ball_projectile"
    );

    const backpackClientEntity = JSON.parse(
      await fs.readFile(
        path.join(rpOutDir, "entity/leather_backpack_prop.entity.json"),
        "utf8"
      )
    );
    expect(backpackClientEntity["minecraft:client_entity"].description.identifier).toBe(
      "livingrealms:leather_backpack_prop"
    );

    // 10. Render controllers and fog settings
    const bpRc = JSON.parse(
      await fs.readFile(
        path.join(rpOutDir, "render_controllers/leather_backpack_prop.render_controllers.json"),
        "utf8"
      )
    );
    expect(
      bpRc.render_controllers["controller.render.livingrealms.leather_backpack_prop"]
    ).toBeDefined();

    const pbRc = JSON.parse(
      await fs.readFile(
        path.join(rpOutDir, "render_controllers/poke_ball_projectile.render_controllers.json"),
        "utf8"
      )
    );
    expect(
      pbRc.render_controllers["controller.render.livingrealms.poke_ball_projectile"]
    ).toBeDefined();

    await fs.access(path.join(bpOutDir, "features/amethyst_grotto_feature.json"));
    await fs.access(path.join(bpOutDir, "feature_rules/overworld_amethyst_grotto_rule.json"));
    for (const furnitureSlug of [
      "pokeball_display_case",
      "trainer_plush_shelf",
      "cozy_lantern_table",
      "camp_hearth",
      "trophy_pedestal"
    ]) {
      const furnGeo = JSON.parse(
        await fs.readFile(path.join(rpOutDir, `models/blocks/${furnitureSlug}.geo.json`), "utf8")
      );
      expect(furnGeo["minecraft:geometry"][0].description.identifier).toBe(
        `geometry.livingrealms.${furnitureSlug}`
      );
      for (const cube of furnGeo["minecraft:geometry"][0].bones[0].cubes as Array<{
        uv: Record<string, { uv: [number, number]; uv_size: [number, number] }>;
      }>) {
        for (const face of ["north", "south", "east", "west", "up", "down"]) {
          expect(cube.uv[face]).toBeDefined();
          expect(cube.uv[face]!.uv[0] + cube.uv[face]!.uv_size[0]).toBeLessThanOrEqual(16);
          expect(cube.uv[face]!.uv[1] + cube.uv[face]!.uv_size[1]).toBeLessThanOrEqual(16);
        }
      }
    }

    const fogJson = JSON.parse(
      await fs.readFile(path.join(rpOutDir, "fogs/autumn_maple_grove.json"), "utf8")
    );
    expect(fogJson["minecraft:fog_settings"].description.identifier).toBe(
      "livingrealms:fog_autumn_maple_grove"
    );

    const langText = await fs.readFile(path.join(rpOutDir, "texts/en_US.lang"), "utf8");
    expect(langText).toContain("tile.livingrealms:maple_log.name=Maple Log");
    expect(langText).toContain("item.livingrealms:poke_ball.name=Poke Ball");
    expect(langText).toContain("entity.livingrealms:leather_backpack_prop.name=Leather Backpack");
    expect(langText).toContain("biome.livingrealms:autumn_maple_grove.name=Autumn Maple Grove");
    // Ensure strictly zero Unicode emojis (Extended_Pictographic) in langText
    expect(/\p{Extended_Pictographic}/u.test(langText)).toBe(false);
  });

  it("normalizes bare replace_biomes targets to minecraft: and rejects invalid biome ids", async () => {
    const outRoot = await makeTempDir();
    const bareBiomesPath = path.join(outRoot, "bare-biomes.json");
    const bareBiomes = JSON.parse(
      await fs.readFile(path.join(REPO_ROOT, "config/biomes.json"), "utf8")
    );
    bareBiomes.biomes[0].replaces = ["forest"];
    await fs.writeFile(bareBiomesPath, JSON.stringify(bareBiomes, null, 2), "utf8");
    const bpNorm = path.join(outRoot, "bp-norm");
    await compilePalettes({
      biomesPath: bareBiomesPath,
      themesPath: path.join(REPO_ROOT, "config/themes.json"),
      bpOutDir: bpNorm,
      rpOutDir: path.join(outRoot, "rp-norm")
    });
    const normBiome = JSON.parse(
      await fs.readFile(path.join(bpNorm, "biomes/autumn_maple_grove.biome.json"), "utf8")
    );
    expect(normBiome["minecraft:biome"].components["minecraft:replace_biomes"].replacements[0].targets).toEqual([
      "minecraft:forest"
    ]);

    const badBiomesPath = path.join(outRoot, "bad-biomes.json");
    const validBiomes = JSON.parse(
      await fs.readFile(path.join(REPO_ROOT, "config/biomes.json"), "utf8")
    );
    validBiomes.biomes[0].replaces = ["Invalid Biome!"];
    await fs.writeFile(badBiomesPath, JSON.stringify(validBiomes, null, 2), "utf8");

    await expect(
      compilePalettes({
        biomesPath: badBiomesPath,
        themesPath: path.join(REPO_ROOT, "config/themes.json"),
        bpOutDir: path.join(outRoot, "bp"),
        rpOutDir: path.join(outRoot, "rp")
      })
    ).rejects.toThrow(/valid biome identifier/i);
  });

  it("rejects non-livingrealms block namespaces and Unicode emojis in config", async () => {
    const outRoot = await makeTempDir();
    const badThemesPath = path.join(outRoot, "bad-themes.json");
    const validThemes = JSON.parse(
      await fs.readFile(path.join(REPO_ROOT, "config/themes.json"), "utf8")
    );
    validThemes.blocks[0].id = "otherns:maple_log";
    await fs.writeFile(badThemesPath, JSON.stringify(validThemes, null, 2), "utf8");

    await expect(
      compilePalettes({
        biomesPath: path.join(REPO_ROOT, "config/biomes.json"),
        themesPath: badThemesPath,
        bpOutDir: path.join(outRoot, "bp"),
        rpOutDir: path.join(outRoot, "rp")
      })
    ).rejects.toThrow(/livingrealms:/);

    const emojiThemes = JSON.parse(
      await fs.readFile(path.join(REPO_ROOT, "config/themes.json"), "utf8")
    );
    emojiThemes.blocks[0].displayName = "Maple Log \u{1F341}";
    await fs.writeFile(badThemesPath, JSON.stringify(emojiThemes, null, 2), "utf8");

    await expect(
      compilePalettes({
        biomesPath: path.join(REPO_ROOT, "config/biomes.json"),
        themesPath: badThemesPath,
        bpOutDir: path.join(outRoot, "bp"),
        rpOutDir: path.join(outRoot, "rp")
      })
    ).rejects.toThrow(/emoji/i);
  });

  it("rejects configs exceeding the safe permutation budget (< 500)", async () => {
    const outRoot = await makeTempDir();
    const bloatedThemesPath = path.join(outRoot, "bloated-themes.json");
    const validThemes = JSON.parse(
      await fs.readFile(path.join(REPO_ROOT, "config/themes.json"), "utf8")
    );
    const template = validThemes.blocks[7]; // rotatable (4 perms)
    validThemes.blocks = Array.from({ length: 126 }, (_, idx) => ({
      ...template,
      id: `livingrealms:bench_${idx}`,
      slug: `bench_${idx}`
    }));
    await fs.writeFile(bloatedThemesPath, JSON.stringify(validThemes, null, 2), "utf8");

    const bpOutDir = path.join(outRoot, "bp");
    const rpOutDir = path.join(outRoot, "rp");
    await expect(
      compilePalettes({
        biomesPath: path.join(REPO_ROOT, "config/biomes.json"),
        themesPath: bloatedThemesPath,
        bpOutDir,
        rpOutDir
      })
    ).rejects.toThrow(/permutation/i);

    // Pre-flight validation must fail before writing any partial outputs
    await expect(fs.access(bpOutDir)).rejects.toThrow();
    await expect(fs.access(rpOutDir)).rejects.toThrow();
  });

  it("rejects bad themes namespace, duplicate ids, invalid slugs, invalid hex, and light > 15", async () => {
    const outRoot = await makeTempDir();
    const badThemesPath = path.join(outRoot, "bad-themes.json");
    const baseThemes = JSON.parse(
      await fs.readFile(path.join(REPO_ROOT, "config/themes.json"), "utf8")
    );

    const wrongNs = structuredClone(baseThemes);
    wrongNs.namespace = "otherns";
    await fs.writeFile(badThemesPath, JSON.stringify(wrongNs, null, 2), "utf8");
    await expect(
      compilePalettes({
        biomesPath: path.join(REPO_ROOT, "config/biomes.json"),
        themesPath: badThemesPath,
        bpOutDir: path.join(outRoot, "bp1"),
        rpOutDir: path.join(outRoot, "rp1")
      })
    ).rejects.toThrow(/namespace/i);

    const dupBlock = structuredClone(baseThemes);
    dupBlock.blocks.push(structuredClone(dupBlock.blocks[0]));
    await fs.writeFile(badThemesPath, JSON.stringify(dupBlock, null, 2), "utf8");
    await expect(
      compilePalettes({
        biomesPath: path.join(REPO_ROOT, "config/biomes.json"),
        themesPath: badThemesPath,
        bpOutDir: path.join(outRoot, "bp2"),
        rpOutDir: path.join(outRoot, "rp2")
      })
    ).rejects.toThrow(/duplicate/i);

    const badSlug = structuredClone(baseThemes);
    badSlug.blocks[0].slug = "../escape";
    await fs.writeFile(badThemesPath, JSON.stringify(badSlug, null, 2), "utf8");
    await expect(
      compilePalettes({
        biomesPath: path.join(REPO_ROOT, "config/biomes.json"),
        themesPath: badThemesPath,
        bpOutDir: path.join(outRoot, "bp3"),
        rpOutDir: path.join(outRoot, "rp3")
      })
    ).rejects.toThrow(/slug/i);

    const badLight = structuredClone(baseThemes);
    badLight.blocks[6].lightEmission = 16;
    await fs.writeFile(badThemesPath, JSON.stringify(badLight, null, 2), "utf8");
    await expect(
      compilePalettes({
        biomesPath: path.join(REPO_ROOT, "config/biomes.json"),
        themesPath: badThemesPath,
        bpOutDir: path.join(outRoot, "bp4"),
        rpOutDir: path.join(outRoot, "rp4")
      })
    ).rejects.toThrow(/lightEmission/i);

    const badBiomesPath = path.join(outRoot, "bad-biomes.json");
    const badColorBiomes = JSON.parse(
      await fs.readFile(path.join(REPO_ROOT, "config/biomes.json"), "utf8")
    );
    badColorBiomes.biomes[0].colors.grassTint = "not-a-hex";
    await fs.writeFile(badBiomesPath, JSON.stringify(badColorBiomes, null, 2), "utf8");
    await expect(
      compilePalettes({
        biomesPath: badBiomesPath,
        themesPath: path.join(REPO_ROOT, "config/themes.json"),
        bpOutDir: path.join(outRoot, "bp5"),
        rpOutDir: path.join(outRoot, "rp5")
      })
    ).rejects.toThrow(/hex color/i);
  });
});

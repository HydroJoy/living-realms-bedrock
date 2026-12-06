import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it } from "vitest";
import {
  importCobblemonRoster,
  sanitizeCobblemonMolang
} from "../src/cobblemon-importer.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const DEFAULT_JAR_PATH =
  "/home/hydrojoy/Documents/curseforge/minecraft/Instances/All the Mons - ATMons/mods/Cobblemon-neoforge-1.8.4+1.21.1.jar";
const ROSTER_PATH = path.join(REPO_ROOT, "config/roster.json");

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("sanitizeCobblemonMolang", () => {
  it("rewrites q.r.yaw_change calls to 0 including nested parentheses", () => {
    expect(sanitizeCobblemonMolang("q.r.yaw_change(0.5)")).toBe("0");
    expect(
      sanitizeCobblemonMolang("math.clamp(q.r.yaw_change(math.sin(q.anim_time)) * 2, -20, 20)")
    ).toBe("math.clamp(0 * 2, -20, 20)");
    expect(sanitizeCobblemonMolang("query.r.yaw_change(1.0)")).toBe("0");
  });

  it("rewrites Cobblemon limb swing queries to Bedrock movement queries", () => {
    expect(sanitizeCobblemonMolang("math.sin(q.limb_swing * 30) * q.limb_swing_amount")).toBe(
      "math.sin(q.modified_distance_moved * 30) * q.modified_move_speed"
    );
    expect(sanitizeCobblemonMolang("query.limb_swing + query.limb_swing_amount")).toBe(
      "q.modified_distance_moved + q.modified_move_speed"
    );
  });

  it("strips q.has_entity sound blocks and standalone q.sound calls", () => {
    expect(sanitizeCobblemonMolang("q.has_entity ? { q.sound('pokemon.pikachu.cry'); }")).toBe("0");
    expect(sanitizeCobblemonMolang("q.sound('pokemon.pikachu.cry')")).toBe("0");
    expect(
      sanitizeCobblemonMolang("q.has_entity ? { q.sound('pokemon.eevee.cry'); }; v.done = 1;")
    ).toBe("v.done = 1;");
  });

  it("normalizes uppercase Math. functions to lowercase math. and preserves valid Bedrock Molang", () => {
    expect(sanitizeCobblemonMolang("0.5+Math.sin((query.anim_time-0.3) * 90 * 8) * 0.3")).toBe(
      "0.5+math.sin((query.anim_time-0.3) * 90 * 8) * 0.3"
    );
    expect(sanitizeCobblemonMolang("Math.Sin(q.anim_time * 90) + Math.Cos(q.anim_time * 45)")).toBe(
      "math.sin(q.anim_time * 90) + math.cos(q.anim_time * 45)"
    );
    expect(sanitizeCobblemonMolang("math.sin(q.anim_time*90*4)*2")).toBe(
      "math.sin(q.anim_time*90*4)*2"
    );
  });

  it("strips unparenthesized q.r.*, riding/input queries, and nested q.has_entity blocks", () => {
    expect(sanitizeCobblemonMolang("0+q.r.yaw_change*-10")).toBe("0+0*-10");
    expect(sanitizeCobblemonMolang("0+math.abs(q.riding_yaw_change(0))*-25")).toBe(
      "0+math.abs(0)*-25"
    );
    expect(sanitizeCobblemonMolang("q.input_up(0) > 0;")).toBe("0 > 0;");
    expect(
      sanitizeCobblemonMolang("q.has_entity ? { if (v.a) { q.sound('foo'); } }; v.x = 1;")
    ).toBe("v.x = 1;");
  });

  it("replaces NaN/Infinity with 0 and strips Bedrock-illegal unary '+' operators", () => {
    expect(sanitizeCobblemonMolang("NaN-math.sin(q.anim_time*90*1-45)*0.05")).toBe(
      "0-math.sin(q.anim_time*90*1-45)*0.05"
    );
    expect(sanitizeCobblemonMolang("Infinity + math.cos(0)")).toBe("0 + math.cos(0)");
    expect(sanitizeCobblemonMolang("+math.clamp(0*-2.6, -2.6, 0)")).toBe(
      "math.clamp(0*-2.6, -2.6, 0)"
    );
    expect(sanitizeCobblemonMolang("math.sin(q.anim_time*90*2)*+1")).toBe(
      "math.sin(q.anim_time*90*2)*1"
    );
    expect(sanitizeCobblemonMolang("q.anim_time > 0 ? +5 : -+2")).toBe(
      "q.anim_time > 0 ? 5 : -2"
    );
  });

  it("repairs unbalanced parentheses and double-decimal typos in Molang", () => {
    expect(
      sanitizeCobblemonMolang(
        "0.3933+math.sin(q.anim_time*90*3-150)*1-1)+6*(math.sin(q.anim_time*90*3/2-90)*10"
      )
    ).toBe("0.3933+math.sin(q.anim_time*90*3-150)*1-1+6*(math.sin(q.anim_time*90*3/2-90)*10)");
    expect(sanitizeCobblemonMolang("Math.cos(query.anim_time*90*4)*-0.0.5")).toBe(
      "math.cos(query.anim_time*90*4)*-0.05"
    );
  });
});

describe("importCobblemonRoster", () => {
  it(
    "imports the full 905-species implemented roster from the Cobblemon JAR with biome spawns and pruned animations",
    async () => {
      const outRoot = createTempDir("living-realms-importer-");
      const bpOutDir = path.join(outRoot, "bp");
      const rpOutDir = path.join(outRoot, "rp");
      const coreGeneratedDir = path.join(outRoot, "core-generated");

      const result = await importCobblemonRoster({
        jarPath: DEFAULT_JAR_PATH,
        rosterPath: ROSTER_PATH,
        bpOutDir,
        rpOutDir,
        coreGeneratedDir
      });

      expect(result.speciesCount).toBe(905);
      expect(result.moveCount).toBeGreaterThan(600);
      expect(result.maxBoneCount).toBeGreaterThanOrEqual(90);
      expect(result.fallbackPoserSpecies).toEqual(
        expect.arrayContaining(["squirtle", "gengar", "gardevoir", "wooloo"])
      );
      expect(result.fallbackPoserSpecies).not.toContain("bulbasaur");
      expect(result.fallbackPoserSpecies).not.toContain("charmander");
      expect(result.fallbackPoserSpecies).not.toContain("pikachu");
      expect(result.fallbackPoserSpecies).not.toContain("eevee");

      const movesTsPath = path.join(coreGeneratedDir, "moves.generated.ts");
      const speciesTsPath = path.join(coreGeneratedDir, "species.generated.ts");
      expect(fs.existsSync(movesTsPath)).toBe(true);
      expect(fs.existsSync(speciesTsPath)).toBe(true);

      const movesModule = (await import(movesTsPath)) as {
        MOVES: Record<string, { id: string; type: string; power: number; status?: string; statusChance?: number }>;
      };
      for (const moveId of ["tackle", "ember", "watergun", "vinewhip", "thundershock"]) {
        expect(movesModule.MOVES[moveId]).toBeDefined();
      }
      expect(movesModule.MOVES.ember.type).toBe("Fire");
      expect(movesModule.MOVES.ember.status).toBe("brn");
      expect(movesModule.MOVES.ember.statusChance).toBe(10);
      expect(movesModule.MOVES.tackle.power).toBe(40);

      const speciesModule = (await import(speciesTsPath)) as {
        SPECIES: Array<{
          id: string;
          dex: number;
          learnset: Array<{ level: number; moveId: string }>;
          evolutions: Array<{ targetId: string; level?: number; item?: string; friendship?: number; timeOfDay?: string }>;
        }>;
        SPECIES_BY_ID: Record<
          string,
          {
            id: string;
            spawnLevelMin?: number;
            spawnLevelMax?: number;
            evolutions: Array<{ targetId: string; level?: number; item?: string; friendship?: number; timeOfDay?: string }>;
          }
        >;
      };
      expect(speciesModule.SPECIES).toHaveLength(905);
      // Verify representatives across all 9 generations are imported
      for (const genRep of [
        "bulbasaur",
        "chikorita",
        "treecko",
        "turtwig",
        "snivy",
        "chespin",
        "rowlet",
        "grookey",
        "sprigatito"
      ]) {
        expect(speciesModule.SPECIES_BY_ID[genRep]).toBeDefined();
      }
      expect(speciesModule.SPECIES_BY_ID.pikachu.evolutions).toContainEqual(
        expect.objectContaining({ targetId: "raichu", item: "livingrealms:thunder_stone" })
      );
      expect(speciesModule.SPECIES_BY_ID.haunter.evolutions).toContainEqual(
        expect.objectContaining({ targetId: "gengar", item: "livingrealms:link_cable" })
      );
      expect(speciesModule.SPECIES_BY_ID.scyther.evolutions).toContainEqual(
        expect.objectContaining({ targetId: "scizor", item: "livingrealms:link_cable" })
      );
      expect(speciesModule.SPECIES_BY_ID.eevee.evolutions).toContainEqual(
        expect.objectContaining({ targetId: "espeon", friendship: 160, timeOfDay: "day" })
      );
      expect(speciesModule.SPECIES_BY_ID.eevee.evolutions).toContainEqual(
        expect.objectContaining({ targetId: "umbreon", friendship: 160, timeOfDay: "night" })
      );
      expect(speciesModule.SPECIES_BY_ID.piloswine.evolutions).toContainEqual(
        expect.objectContaining({ targetId: "mamoswine", level: 36 })
      );
      expect(speciesModule.SPECIES_BY_ID.magikarp.spawnLevelMin).toBeGreaterThanOrEqual(2);
      expect(speciesModule.SPECIES_BY_ID.magikarp.spawnLevelMax).toBeGreaterThanOrEqual(
        speciesModule.SPECIES_BY_ID.magikarp.spawnLevelMin ?? 2
      );

      const soundDefsPath = path.join(rpOutDir, "sounds/sound_definitions.json");
      expect(fs.existsSync(soundDefsPath)).toBe(true);
      const soundDefs = JSON.parse(fs.readFileSync(soundDefsPath, "utf8")) as {
        sound_definitions: Record<string, unknown>;
      };

      const seenCustomBiomes = new Set<string>();

      for (const entry of speciesModule.SPECIES) {
        const id = entry.id;
        const geoPath = path.join(rpOutDir, `models/entity/mon_${id}.geo.json`);
        const animPath = path.join(rpOutDir, `animations/mon_${id}.animation.json`);
        const animCtrlPath = path.join(
          rpOutDir,
          `animation_controllers/mon_${id}.animation_controllers.json`
        );
        const normalPngPath = path.join(rpOutDir, `textures/entity/mon_${id}/${id}.png`);
        const shinyPngPath = path.join(rpOutDir, `textures/entity/mon_${id}/${id}_shiny.png`);
        const cryOggPath = path.join(rpOutDir, `sounds/pokemon/${id}_cry.ogg`);
        const rpEntityPath = path.join(rpOutDir, `entity/mon_${id}.entity.json`);
        const renderCtrlPath = path.join(
          rpOutDir,
          `render_controllers/mon_${id}.render_controllers.json`
        );
        const bpEntityPath = path.join(bpOutDir, `entities/mon_${id}.json`);
        const spawnRulePath = path.join(bpOutDir, `spawn_rules/mon_${id}.json`);

        expect(fs.existsSync(geoPath)).toBe(true);
        expect(fs.existsSync(animPath)).toBe(true);
        expect(fs.existsSync(animCtrlPath)).toBe(true);
        expect(fs.existsSync(normalPngPath)).toBe(true);
        expect(fs.existsSync(shinyPngPath)).toBe(true);
        expect(fs.existsSync(cryOggPath)).toBe(true);
        expect(fs.existsSync(rpEntityPath)).toBe(true);
        expect(fs.existsSync(renderCtrlPath)).toBe(true);
        expect(fs.existsSync(bpEntityPath)).toBe(true);
        expect(fs.existsSync(spawnRulePath)).toBe(true);
        expect(soundDefs.sound_definitions[`livingrealms.cry.${id}`]).toBeDefined();

        const geoJson = JSON.parse(fs.readFileSync(geoPath, "utf8")) as {
          "minecraft:geometry": Array<{
            description: { identifier: string };
            bones?: Array<{ locators?: Record<string, unknown> }>;
          }>;
        };
        expect(geoJson["minecraft:geometry"][0].description.identifier).toBe(
          `geometry.livingrealms.${id}`
        );
        for (const geo of geoJson["minecraft:geometry"]) {
          const seenLocators = new Set<string>();
          for (const bone of geo.bones ?? []) {
            for (const locName of Object.keys(bone.locators ?? {})) {
              expect(seenLocators.has(locName)).toBe(false);
              seenLocators.add(locName);
            }
          }
        }

        const animText = fs.readFileSync(animPath, "utf8");
        expect(animText).not.toMatch(/q\.r\.yaw_change|q\.limb_swing|q\.sound\(|q\.has_entity/);
        expect(animText).not.toMatch(/\n/); // minified JSON

        // Cross-reference RP entity textures, geometry, animations, sound_effects, and render controllers
        const animJson = JSON.parse(animText) as {
          geckolib_format_version?: unknown;
          animations: Record<string, unknown>;
        };
        expect(animJson.geckolib_format_version).toBeUndefined();
        for (const k of Object.keys(animJson.animations)) {
          expect(k.startsWith("animation.")).toBe(true);
        }
        const animCtrlJson = JSON.parse(fs.readFileSync(animCtrlPath, "utf8")) as {
          animation_controllers: Record<
            string,
            { states: Record<string, { animations?: string[] }> }
          >;
        };
        const rpEntity = JSON.parse(fs.readFileSync(rpEntityPath, "utf8")) as {
          "minecraft:client_entity": {
            description: {
              materials: Record<string, string>;
              textures: Record<string, string>;
              geometry: Record<string, string>;
              animations: Record<string, string>;
              sound_effects: Record<string, string>;
              render_controllers: string[];
            };
          };
        };
        const rpDesc = rpEntity["minecraft:client_entity"].description;
        expect(rpDesc.materials).toEqual({ default: "entity_alphatest" });
        expect(rpDesc.geometry.default).toBe(`geometry.livingrealms.${id}`);
        for (const texRelPath of Object.values(rpDesc.textures)) {
          expect(fs.existsSync(path.join(rpOutDir, `${texRelPath}.png`))).toBe(true);
        }
        const rcJson = JSON.parse(fs.readFileSync(renderCtrlPath, "utf8")) as {
          render_controllers: Record<string, unknown>;
        };
        for (const rcId of rpDesc.render_controllers) {
          expect(rcJson.render_controllers[rcId]).toBeDefined();
        }
        for (const [shortName, target] of Object.entries(rpDesc.animations)) {
          if (shortName === "controller") {
            expect(animCtrlJson.animation_controllers[target]).toBeDefined();
          } else {
            expect(animJson.animations[target]).toBeDefined();
          }
        }
        for (const state of Object.values(
          animCtrlJson.animation_controllers[`controller.animation.livingrealms.${id}`].states
        )) {
          for (const animRef of state.animations ?? []) {
            expect(rpDesc.animations[animRef]).toBeDefined();
          }
        }
        for (const soundKey of Object.values(rpDesc.sound_effects)) {
          const def = soundDefs.sound_definitions[soundKey] as {
            sounds: Array<{ name: string }>;
          };
          expect(def).toBeDefined();
          for (const s of def.sounds) {
            expect(fs.existsSync(path.join(rpOutDir, `${s.name}.ogg`))).toBe(true);
          }
        }

        const bpEntity = JSON.parse(fs.readFileSync(bpEntityPath, "utf8")) as {
          "minecraft:entity": {
            description: { identifier: string; is_experimental?: boolean };
            component_groups: Record<string, Record<string, unknown>>;
          };
        };
        expect(bpEntity["minecraft:entity"].description.identifier).toBe(`livingrealms:mon_${id}`);
        expect(bpEntity["minecraft:entity"].description.is_experimental).toBe(false);
        expect(bpEntity["minecraft:entity"].component_groups["livingrealms:wild"]).toBeDefined();
        const wildSensor = bpEntity["minecraft:entity"].component_groups["livingrealms:wild"][
          "minecraft:damage_sensor"
        ] as { triggers: Array<{ deals_damage: unknown }> };
        expect(wildSensor).toBeDefined();
        expect(wildSensor.triggers[0].deals_damage).toBe("no");
        expect(bpEntity["minecraft:entity"].component_groups["livingrealms:companion"]).toBeDefined();
        const compSensor = bpEntity["minecraft:entity"].component_groups["livingrealms:companion"][
          "minecraft:damage_sensor"
        ] as { triggers: Array<{ deals_damage: unknown }> };
        expect(compSensor.triggers[0].deals_damage).toBe("no");

        for (const animVal of Object.values(animJson.animations)) {
          const bones = (animVal as { bones?: Record<string, Record<string, unknown>> }).bones ?? {};
          for (const bone of Object.values(bones)) {
            for (const ch of ["rotation", "position", "scale"]) {
              const kfMap = bone?.[ch];
              if (kfMap && typeof kfMap === "object" && !Array.isArray(kfMap)) {
                const jsonStr = JSON.stringify(kfMap);
                if (jsonStr.includes('"lerp_mode":"catmullrom"')) {
                  expect(jsonStr).not.toMatch(/q\.|math\.|v\.|variable\./);
                }
              }
            }
          }
        }
        expect(
          bpEntity["minecraft:entity"].component_groups["livingrealms:companion"]["minecraft:tameable"]
        ).toBeDefined();
        expect(bpEntity["minecraft:entity"].component_groups["livingrealms:normal_variant"]).toEqual({
          "minecraft:variant": { value: 0 }
        });
        expect(bpEntity["minecraft:entity"].component_groups["livingrealms:shiny_variant"]).toEqual({
          "minecraft:variant": { value: 1 }
        });

        const spawnRule = JSON.parse(fs.readFileSync(spawnRulePath, "utf8")) as {
          "minecraft:spawn_rules": {
            description: { identifier: string; population_control: string };
            conditions: Array<{ "minecraft:biome_filter": unknown }>;
          };
        };
        expect(spawnRule["minecraft:spawn_rules"].description.identifier).toBe(
          `livingrealms:mon_${id}`
        );
        expect(spawnRule["minecraft:spawn_rules"].conditions.length).toBeGreaterThan(0);
        const biomeFilterStr = JSON.stringify(
          spawnRule["minecraft:spawn_rules"].conditions[0]["minecraft:biome_filter"]
        );
        expect(biomeFilterStr.length).toBeGreaterThan(2);
        for (const customBiome of [
          "livingrealms:autumn_maple_grove",
          "livingrealms:sakura_blossom_meadow",
          "livingrealms:lavender_highlands",
          "livingrealms:cypress_bayou",
          "livingrealms:frostpine_taiga",
          "livingrealms:sunstone_canyon"
        ]) {
          if (biomeFilterStr.includes(customBiome)) {
            seenCustomBiomes.add(customBiome);
          }
        }
      }

      // All 6 custom biomes receive natural spawn mappings across the 905-species roster
      expect([...seenCustomBiomes].sort()).toEqual([
        "livingrealms:autumn_maple_grove",
        "livingrealms:cypress_bayou",
        "livingrealms:frostpine_taiga",
        "livingrealms:lavender_highlands",
        "livingrealms:sakura_blossom_meadow",
        "livingrealms:sunstone_canyon"
      ]);

      // Verify water spawn mapping on Magikarp & animation cleanup on Pupitar
      const magikarpSpawn = JSON.parse(
        fs.readFileSync(path.join(bpOutDir, "spawn_rules/mon_magikarp.json"), "utf8")
      ) as {
        "minecraft:spawn_rules": {
          description: { population_control: string };
          conditions: Array<Record<string, unknown>>;
        };
      };
      expect(magikarpSpawn["minecraft:spawn_rules"].description.population_control).toBe("water_animal");
      expect(magikarpSpawn["minecraft:spawn_rules"].conditions[0]["minecraft:spawns_underwater"]).toBeDefined();

      const pupitarAnim = JSON.parse(
        fs.readFileSync(path.join(rpOutDir, "animations/mon_pupitar.animation.json"), "utf8")
      ) as { animations: Record<string, unknown> };
      expect(pupitarAnim.animations.demopose).toBeUndefined();

      // Single-pass baked emissive & clean transparent pixels (no entity_emissive_alpha cutout bleed)
      for (const emissiveId of ["charmander", "pikachu", "venomoth"]) {
        const emissivePng = path.join(
          rpOutDir,
          `textures/entity/mon_${emissiveId}/${emissiveId}_emissive.png`
        );
        expect(fs.existsSync(emissivePng)).toBe(false);
        const rc = JSON.parse(
          fs.readFileSync(
            path.join(rpOutDir, `render_controllers/mon_${emissiveId}.render_controllers.json`),
            "utf8"
          )
        ) as { render_controllers: Record<string, unknown> };
        expect(rc.render_controllers[`controller.render.livingrealms.${emissiveId}`]).toBeDefined();
        expect(
          rc.render_controllers[`controller.render.livingrealms.${emissiveId}_emissive`]
        ).toBeUndefined();

        const bakedPng = PNG.sync.read(
          fs.readFileSync(path.join(rpOutDir, `textures/entity/mon_${emissiveId}/${emissiveId}.png`))
        );
        let dirtyTransparent = 0;
        let opaqueCount = 0;
        for (let i = 0; i < bakedPng.data.length; i += 4) {
          if (bakedPng.data[i + 3] === 0) {
            if (bakedPng.data[i] !== 0 || bakedPng.data[i + 1] !== 0 || bakedPng.data[i + 2] !== 0) {
              dirtyTransparent += 1;
            }
          } else {
            opaqueCount += 1;
          }
        }
        expect(dirtyTransparent).toBe(0);
        if (emissiveId === "charmander") {
          expect(opaqueCount).toBeGreaterThan(1500);
        }
      }
    },
    120_000
  );

  it("merges existing sound_definitions.json and fails loudly on missing species", async () => {
    const outRoot = createTempDir("living-realms-importer-edge-");
    const bpOutDir = path.join(outRoot, "bp");
    const rpOutDir = path.join(outRoot, "rp");
    const coreGeneratedDir = path.join(outRoot, "core-generated");
    const miniRosterPath = path.join(outRoot, "mini-roster.json");
    fs.writeFileSync(
      miniRosterPath,
      JSON.stringify([
        { id: "bulbasaur", dex: 1, generation: 1, biomes: ["plains"], weight: 5 },
        { id: "charmander", dex: 4, generation: 1, biomes: ["hills"], weight: 5 }
      ]),
      "utf8"
    );

    fs.mkdirSync(path.join(rpOutDir, "sounds"), { recursive: true });
    fs.writeFileSync(
      path.join(rpOutDir, "sounds/sound_definitions.json"),
      JSON.stringify({
        format_version: "1.14.0",
        sound_definitions: {
          "livingrealms.custom.ping": {
            category: "neutral",
            sounds: [{ name: "sounds/custom/ping" }]
          }
        }
      }),
      "utf8"
    );

    await importCobblemonRoster({
      jarPath: DEFAULT_JAR_PATH,
      rosterPath: miniRosterPath,
      bpOutDir,
      rpOutDir,
      coreGeneratedDir
    });

    const merged = JSON.parse(
      fs.readFileSync(path.join(rpOutDir, "sounds/sound_definitions.json"), "utf8")
    ) as { sound_definitions: Record<string, unknown> };
    expect(merged.sound_definitions["livingrealms.custom.ping"]).toBeDefined();
    expect(merged.sound_definitions["livingrealms.cry.bulbasaur"]).toBeDefined();

    const badRosterPath = path.join(outRoot, "bad-roster.json");
    fs.writeFileSync(
      badRosterPath,
      JSON.stringify([
        { id: "missingno_fake", dex: 9999, generation: 1, biomes: ["plains"], weight: 1 }
      ]),
      "utf8"
    );

    await expect(
      importCobblemonRoster({
        jarPath: DEFAULT_JAR_PATH,
        rosterPath: badRosterPath,
        bpOutDir,
        rpOutDir,
        coreGeneratedDir
      })
    ).rejects.toThrow();
  });

  it("sanitizes complex Cobblemon-only Molang across non-M1 species (charizard, blastoise, magnemite, rhyperior)", async () => {
    const outRoot = createTempDir("living-realms-importer-molang-");
    const rosterPath = path.join(outRoot, "extra-roster.json");
    fs.writeFileSync(
      rosterPath,
      JSON.stringify([
        { id: "charizard", dex: 6, generation: 1, biomes: ["hills"], weight: 5 },
        { id: "blastoise", dex: 9, generation: 1, biomes: ["beach"], weight: 5 },
        { id: "magnemite", dex: 81, generation: 1, biomes: ["plains"], weight: 5 },
        { id: "rhyperior", dex: 464, generation: 4, biomes: ["hills"], weight: 5 }
      ]),
      "utf8"
    );

    const rpOutDir = path.join(outRoot, "rp");
    await importCobblemonRoster({
      jarPath: DEFAULT_JAR_PATH,
      rosterPath,
      bpOutDir: path.join(outRoot, "bp"),
      rpOutDir,
      coreGeneratedDir: path.join(outRoot, "core-generated")
    });

    for (const id of ["charizard", "blastoise", "magnemite", "rhyperior"]) {
      const animText = fs.readFileSync(
        path.join(rpOutDir, `animations/mon_${id}.animation.json`),
        "utf8"
      );
      expect(animText).not.toMatch(
        /\b(?:Math\.|math\.[A-Z]|(?:q|query)\.(?:r\.|riding_|input_|limb_swing|sound\(|has_entity))/
      );
    }
  });
});

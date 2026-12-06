import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { importCobblemonRoster } from "./cobblemon-importer.js";
import { bakeTrainerSkins, bakeVillagerSkins } from "./villager-skin-baker.js";
import { compilePalettes } from "./palette-compiler.js";
import { compileStructures } from "./structure-compiler.js";
import { validatePacks } from "./pack-validator.js";
import { bundleMcaddon } from "./mcaddon-bundler.js";

const DEFAULT_COBBLEMON_JAR =
  "/home/hydrojoy/Documents/curseforge/minecraft/Instances/All the Mons - ATMons/mods/Cobblemon-neoforge-1.8.4+1.21.1.jar";

export async function runBuild(rootDir = process.cwd()): Promise<void> {
  const distDir = path.join(rootDir, "dist");
  const bpOutDir = path.join(distDir, "living_realms_bp");
  const rpOutDir = path.join(distDir, "living_realms_rp");
  const coreGeneratedDir = path.join(rootDir, "packages/core/src/pokemon");

  await fs.rm(bpOutDir, { recursive: true, force: true });
  await fs.rm(rpOutDir, { recursive: true, force: true });
  await fs.mkdir(bpOutDir, { recursive: true });
  await fs.mkdir(rpOutDir, { recursive: true });

  const bpManifest = await fs.readFile(
    path.join(rootDir, "packs/behavior_pack/manifest.template.json"),
    "utf8"
  );
  const rpManifest = await fs.readFile(
    path.join(rootDir, "packs/resource_pack/manifest.template.json"),
    "utf8"
  );
  await fs.writeFile(path.join(bpOutDir, "manifest.json"), bpManifest);
  await fs.writeFile(path.join(rpOutDir, "manifest.json"), rpManifest);

  const rpUiSrcDir = path.join(rootDir, "packs/resource_pack/ui");
  try {
    await fs.access(rpUiSrcDir);
    await fs.cp(rpUiSrcDir, path.join(rpOutDir, "ui"), { recursive: true });
  } catch {
    // optional UI overrides directory not present
  }

  const jarPath = process.env.COBBLEMON_JAR || DEFAULT_COBBLEMON_JAR;

  const paletteResult = await compilePalettes({
    biomesPath: path.join(rootDir, "config/biomes.json"),
    themesPath: path.join(rootDir, "config/themes.json"),
    bpOutDir,
    rpOutDir
  });

  const villagerResult = await bakeVillagerSkins({
    bpOutDir,
    rpOutDir,
    villagerCount: 16
  });

  const trainersConfigPath = path.join(rootDir, "config/trainers.json");
  const trainerResult = await bakeTrainerSkins({
    bpOutDir,
    rpOutDir,
    trainersConfigPath
  });

  const structureResult = await compileStructures({
    bpOutDir,
    trainersConfigPath
  });

  const cobblemonResult = await importCobblemonRoster({
    jarPath,
    rosterPath: path.join(rootDir, "config/roster.json"),
    bpOutDir,
    rpOutDir,
    coreGeneratedDir
  });

  console.log(
    JSON.stringify({
      stage: "build",
      biomes: paletteResult.biomeCount,
      blocks: paletteResult.blockCount,
      permutations: paletteResult.permutationCount,
      villagerSkins: villagerResult.length,
      trainerSkins: trainerResult.length,
      structures: structureResult.structureCount,
      species: cobblemonResult.speciesCount,
      moves: cobblemonResult.moveCount,
      maxBoneCount: cobblemonResult.maxBoneCount,
      fallbackPoserSpecies: cobblemonResult.fallbackPoserSpecies
    })
  );
}

export async function runValidate(rootDir = process.cwd()): Promise<void> {
  const bpDir = path.join(rootDir, "dist/living_realms_bp");
  const rpDir = path.join(rootDir, "dist/living_realms_rp");
  const report = await validatePacks({ bpDir, rpDir });
  console.log(JSON.stringify({ stage: "validate", ...report }, null, 2));
  if (!report.ok) {
    process.exitCode = 1;
  }
}

export async function runPackage(rootDir = process.cwd()): Promise<void> {
  const bpDir = path.join(rootDir, "dist/living_realms_bp");
  const rpDir = path.join(rootDir, "dist/living_realms_rp");
  const outFile = path.join(rootDir, "dist/living-realms.mcaddon");
  const res = await bundleMcaddon({ bpDir, rpDir, outFile });
  console.log(JSON.stringify({ stage: "package", ...res }));
}

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? "build";
  if (cmd === "build") {
    await runBuild();
  } else if (cmd === "validate") {
    await runValidate();
  } else if (cmd === "package") {
    await runPackage();
  } else {
    console.error(`Unknown pipeline command: ${cmd}`);
    process.exitCode = 1;
  }
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  void main();
}

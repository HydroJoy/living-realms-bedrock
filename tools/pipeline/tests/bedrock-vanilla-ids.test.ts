import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MinecraftBlockTypes } from "@minecraft/vanilla-data";

const VALID_BEDROCK_BLOCKS = new Set<string>(Object.values(MinecraftBlockTypes));

function readJson<T>(relPath: string): T {
  const fullPath = path.resolve(process.cwd(), relPath);
  return JSON.parse(fs.readFileSync(fullPath, "utf8")) as T;
}

describe("Bedrock 1.21.114 vanilla block ID integrity", () => {
  it("all surface materials and tree feature blocks in config/biomes.json exist in Bedrock @minecraft/vanilla-data or config/themes.json", () => {
    const themes = readJson<{ blocks: Array<{ id: string }> }>("config/themes.json");
    const customBlocks = new Set(themes.blocks.map((b) => b.id));
    const isKnownBlock = (id: string) => VALID_BEDROCK_BLOCKS.has(id) || customBlocks.has(id);

    const biomesCfg = readJson<{
      biomes: Array<{
        id: string;
        surface: {
          seaFloorMaterial?: string;
          foundationMaterial?: string;
          midMaterial?: string;
          topMaterial?: string;
          seaMaterial?: string;
        };
        mapleTreeFeature?: {
          trunkBlock: string;
          canopyBlock: string;
        };
      }>;
    }>("config/biomes.json");

    const invalidRefs: string[] = [];
    for (const biome of biomesCfg.biomes) {
      for (const [field, val] of Object.entries(biome.surface ?? {})) {
        if (typeof val === "string" && !isKnownBlock(val)) {
          invalidRefs.push(`${biome.id}.surface.${field}=${val}`);
        }
      }
      if (biome.mapleTreeFeature) {
        if (!isKnownBlock(biome.mapleTreeFeature.trunkBlock)) {
          invalidRefs.push(`${biome.id}.mapleTreeFeature.trunkBlock=${biome.mapleTreeFeature.trunkBlock}`);
        }
        if (!isKnownBlock(biome.mapleTreeFeature.canopyBlock)) {
          invalidRefs.push(`${biome.id}.mapleTreeFeature.canopyBlock=${biome.mapleTreeFeature.canopyBlock}`);
        }
      }
    }

    expect(invalidRefs).toEqual([]);
  });

  it("all minecraft:* block literals in packages/bedrock-runtime/src/adapters/biome-detect.ts exist in Bedrock @minecraft/vanilla-data", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "packages/bedrock-runtime/src/adapters/biome-detect.ts"),
      "utf8"
    );
    const matches = [...new Set([...src.matchAll(/"(minecraft:[a-z0-9_]+)"/g)].map((m) => m[1]))];
    const invalid = matches.filter((id) => !VALID_BEDROCK_BLOCKS.has(id));
    expect(invalid).toEqual([]);
  });
});

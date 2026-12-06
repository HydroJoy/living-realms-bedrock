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
});

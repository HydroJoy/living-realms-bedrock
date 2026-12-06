import fs from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";

async function addDirToZip(zip: JSZip, fsDir: string, zipPrefix: string): Promise<void> {
  const entries = await fs.readdir(fsDir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(fsDir, entry.name);
    const rel = `${zipPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      await addDirToZip(zip, full, rel);
    } else if (entry.isFile()) {
      const data = await fs.readFile(full);
      zip.file(rel, data);
    }
  }
}

export async function bundleMcaddon(opts: {
  bpDir: string;
  rpDir: string;
  outFile: string;
}): Promise<{ outFile: string; bytes: number }> {
  const zip = new JSZip();
  await addDirToZip(zip, opts.bpDir, "living_realms_bp");
  await addDirToZip(zip, opts.rpDir, "living_realms_rp");

  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 }
  });

  await fs.mkdir(path.dirname(opts.outFile), { recursive: true });
  await fs.writeFile(opts.outFile, buffer);

  return {
    outFile: opts.outFile,
    bytes: buffer.byteLength
  };
}

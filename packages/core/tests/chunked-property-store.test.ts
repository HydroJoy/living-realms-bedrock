import { describe, expect, it } from "vitest";
import {
  ChunkedPropertyStore,
  ChunkedStorageCorruptionError,
  type KeyValueBackend
} from "../src/storage/chunked-property-store.js";

function createMemoryBackend(): {
  backend: KeyValueBackend;
  raw: Map<string, string>;
} {
  const raw = new Map<string, string>();
  const backend: KeyValueBackend = {
    get(key: string): string | undefined {
      return raw.get(key);
    },
    set(key: string, value: string | undefined): void {
      if (value === undefined) {
        raw.delete(key);
      } else {
        raw.set(key, value);
      }
    }
  };
  return { backend, raw };
}

describe("ChunkedPropertyStore", () => {
  it("round-trips a multi-chunk payload exceeding 32KB while keeping each chunk <= 28000 bytes", () => {
    const { backend, raw } = createMemoryBackend();
    const store = new ChunkedPropertyStore(backend, 28000);
    const largePayload = {
      entries: Array.from({ length: 1800 }, (_, i) => ({
        id: `entry-${i}`,
        label: "A".repeat(32)
      }))
    };

    store.writeJson("lr:pc:player1", largePayload);

    expect(raw.size).toBeGreaterThan(3);
    for (const [key, value] of raw.entries()) {
      expect(Buffer.byteLength(value, "utf8"), `chunk ${key} too large`).toBeLessThanOrEqual(28000);
    }

    const loaded = store.readJson<typeof largePayload>("lr:pc:player1");
    expect(loaded).toEqual(largePayload);
  });

  it("prunes orphaned trailing chunks when overwriting with a smaller payload", () => {
    const { backend, raw } = createMemoryBackend();
    const store = new ChunkedPropertyStore(backend, 28000);
    const big = { blob: "X".repeat(90000) };
    store.writeJson("lr:backpack:bp1", big);
    expect(raw.has("lr:backpack:bp1:3")).toBe(true);

    store.writeJson("lr:backpack:bp1", { blob: "small" });

    expect(raw.get("lr:backpack:bp1:1")).toBeUndefined();
    expect(raw.get("lr:backpack:bp1:2")).toBeUndefined();
    expect(raw.get("lr:backpack:bp1:3")).toBeUndefined();
    expect(store.readJson<{ blob: string }>("lr:backpack:bp1")).toEqual({ blob: "small" });
  });

  it("throws ChunkedStorageCorruptionError when a chunk is missing", () => {
    const { backend, raw } = createMemoryBackend();
    const store = new ChunkedPropertyStore(backend, 28000);
    store.writeJson("lr:claims:overworld", { blob: "Y".repeat(60000) });
    raw.delete("lr:claims:overworld:1");

    expect(() => store.readJson("lr:claims:overworld")).toThrow(ChunkedStorageCorruptionError);
  });

  it("deletes meta and all chunks cleanly", () => {
    const { backend, raw } = createMemoryBackend();
    const store = new ChunkedPropertyStore(backend, 28000);
    store.writeJson("lr:temp:1", { blob: "Z".repeat(60000) });
    store.delete("lr:temp:1");

    expect(raw.size).toBe(0);
    expect(store.readJson("lr:temp:1")).toBeUndefined();
  });
});

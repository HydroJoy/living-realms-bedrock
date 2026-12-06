export interface KeyValueBackend {
  get(key: string): string | undefined;
  set(key: string, value: string | undefined): void;
}

export interface ChunkMeta {
  chunks: number;
  checksum: number;
}

export class ChunkedStorageCorruptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChunkedStorageCorruptionError";
  }
}

export const BEDROCK_MAX_PROPERTY_BYTES = 32767;
export const DEFAULT_CHUNK_BYTES = 28000;

function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
        continue;
      }
      bytes += 3;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function splitUtf8Chunks(serialized: string, maxBytes: number): string[] {
  if (serialized.length === 0) {
    return [""];
  }
  const chunks: string[] = [];
  let start = 0;
  let currentBytes = 0;

  for (let i = 0; i < serialized.length; i++) {
    const code = serialized.charCodeAt(i);
    let charUnits = 1;
    let charBytes = 1;

    if (code < 0x80) {
      charBytes = 1;
    } else if (code < 0x800) {
      charBytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < serialized.length) {
      const next = serialized.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        charUnits = 2;
        charBytes = 4;
      } else {
        charBytes = 3;
      }
    } else {
      charBytes = 3;
    }

    if (currentBytes + charBytes > maxBytes && i > start) {
      chunks.push(serialized.slice(start, i));
      start = i;
      currentBytes = 0;
    }

    currentBytes += charBytes;
    if (charUnits === 2) {
      i += 1;
    }
  }

  if (start < serialized.length) {
    chunks.push(serialized.slice(start));
  }
  return chunks;
}

export class ChunkedPropertyStore {
  private readonly backend: KeyValueBackend;
  private readonly chunkSize: number;

  constructor(backend: KeyValueBackend, chunkSize = DEFAULT_CHUNK_BYTES) {
    if (chunkSize <= 0 || chunkSize > BEDROCK_MAX_PROPERTY_BYTES) {
      throw new Error(
        `chunkSize must be between 1 and ${BEDROCK_MAX_PROPERTY_BYTES}, received ${chunkSize}`
      );
    }
    this.backend = backend;
    this.chunkSize = chunkSize;
  }

  writeJson<T>(namespaceKey: string, data: T): void {
    const serialized = JSON.stringify(data);
    if (serialized === undefined) {
      throw new Error(`Cannot serialize undefined value for key "${namespaceKey}"`);
    }

    const previousMeta = this.readMetaSafe(namespaceKey);
    const chunks = splitUtf8Chunks(serialized, this.chunkSize);

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      if (utf8ByteLength(chunk) > this.chunkSize) {
        throw new Error(`Chunk ${i} exceeded chunkSize ${this.chunkSize}`);
      }
      this.backend.set(`${namespaceKey}:${i}`, chunk);
    }

    const nextMeta: ChunkMeta = {
      chunks: chunks.length,
      checksum: fnv1a32(serialized)
    };
    const metaJson = JSON.stringify(nextMeta);
    if (utf8ByteLength(metaJson) > BEDROCK_MAX_PROPERTY_BYTES) {
      throw new Error(`Metadata exceeded Bedrock property limit for "${namespaceKey}"`);
    }
    this.backend.set(`${namespaceKey}:meta`, metaJson);

    if (previousMeta && previousMeta.chunks > chunks.length) {
      for (let i = chunks.length; i < previousMeta.chunks; i++) {
        this.backend.set(`${namespaceKey}:${i}`, undefined);
      }
    }
  }

  readJson<T>(namespaceKey: string): T | undefined {
    const rawMeta = this.backend.get(`${namespaceKey}:meta`);
    if (rawMeta === undefined) {
      return undefined;
    }

    let meta: ChunkMeta;
    try {
      meta = JSON.parse(rawMeta) as ChunkMeta;
    } catch (err) {
      throw new ChunkedStorageCorruptionError(
        `Corrupt meta JSON for "${namespaceKey}": ${String(err)}`
      );
    }

    if (
      typeof meta !== "object" ||
      meta === null ||
      !Number.isInteger(meta.chunks) ||
      meta.chunks < 1 ||
      typeof meta.checksum !== "number"
    ) {
      throw new ChunkedStorageCorruptionError(`Invalid meta shape for "${namespaceKey}"`);
    }

    const parts: string[] = [];
    for (let i = 0; i < meta.chunks; i++) {
      const part = this.backend.get(`${namespaceKey}:${i}`);
      if (part === undefined) {
        throw new ChunkedStorageCorruptionError(
          `Missing chunk ${i} of ${meta.chunks} for "${namespaceKey}"`
        );
      }
      parts.push(part);
    }

    const combined = parts.join("");
    if (fnv1a32(combined) !== meta.checksum) {
      throw new ChunkedStorageCorruptionError(`Checksum mismatch for "${namespaceKey}"`);
    }

    try {
      return JSON.parse(combined) as T;
    } catch (err) {
      throw new ChunkedStorageCorruptionError(
        `Corrupt payload JSON for "${namespaceKey}": ${String(err)}`
      );
    }
  }

  delete(namespaceKey: string): void {
    const previousMeta = this.readMetaSafe(namespaceKey);
    const maxScan = previousMeta ? previousMeta.chunks : 0;
    this.backend.set(`${namespaceKey}:meta`, undefined);
    for (let i = 0; i < maxScan; i++) {
      this.backend.set(`${namespaceKey}:${i}`, undefined);
    }
    let idx = maxScan;
    while (this.backend.get(`${namespaceKey}:${idx}`) !== undefined) {
      this.backend.set(`${namespaceKey}:${idx}`, undefined);
      idx += 1;
    }
  }

  private readMetaSafe(namespaceKey: string): ChunkMeta | undefined {
    const raw = this.backend.get(`${namespaceKey}:meta`);
    if (!raw) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(raw) as ChunkMeta;
      if (typeof parsed?.chunks === "number" && parsed.chunks >= 0) {
        return parsed;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }
}

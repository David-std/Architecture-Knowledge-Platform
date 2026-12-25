import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { ObjectStore, RawObjectRef } from "@akp/object-store";

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Raw files kept in memory, so a suite needs no object storage. */
export class MemoryObjectStore implements ObjectStore {
  readonly objects = new Map<string, Buffer>();
  async putImmutable(input: {
    stream: Readable;
    mediaType?: string;
  }): Promise<RawObjectRef> {
    const chunks: Buffer[] = [];
    for await (const chunk of input.stream) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    const hash = sha(bytes);
    this.objects.set(hash, bytes);
    return this.ref(hash, bytes.length, input.mediaType);
  }
  async get(ref: RawObjectRef): Promise<Readable> {
    return Readable.from(this.objects.get(ref.sha256) ?? Buffer.alloc(0));
  }
  async exists(hash: string): Promise<RawObjectRef | null> {
    const bytes = this.objects.get(hash);
    return bytes ? this.ref(hash, bytes.length) : null;
  }
  private ref(hash: string, bytes: number, mediaType?: string): RawObjectRef {
    return {
      bucket: "memory",
      key: `sha256/${hash.slice(0, 2)}/${hash}`,
      sha256: hash,
      bytes,
      ...(mediaType ? { mediaType } : {}),
    };
  }
}

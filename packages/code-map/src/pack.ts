import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import type { CodeMap } from "./model.js";
import { readCodeMap } from "./validate.js";

const unzip = promisify(gunzip);
const LARGEST_MAP = 256 * 1024 * 1024;

/** Reads a map as it travels and is kept: gzipped JSON, checked. */
export async function unpackCodeMap(
  content: Buffer,
): Promise<CodeMap | { refused: string }> {
  let sent: unknown;
  try {
    sent = JSON.parse(
      (await unzip(content, { maxOutputLength: LARGEST_MAP })).toString(),
    );
  } catch {
    throw new Error("CODE_MAP_UNREADABLE");
  }
  return readCodeMap(sent);
}

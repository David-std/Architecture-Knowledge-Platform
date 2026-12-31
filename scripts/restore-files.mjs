/** What scripts/restore.mjs does with the files of a backup. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";

/** Read in pieces: Node does not load a file of more than 2 GiB at once. */
export async function sha256File(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** The approved knowledge, with the proposals that wait for a review. */
export function cloneManagedRepository(bundle, repository) {
  const git = (...args) =>
    execFileSync("git", args, { stdio: ["ignore", "ignore", "inherit"] });
  git("clone", "-q", bundle, repository);
  git(
    "-C",
    repository,
    "fetch",
    "-q",
    "origin",
    "refs/heads/draft/*:refs/heads/draft/*",
  );
  git("-C", repository, "remote", "remove", "origin");
}

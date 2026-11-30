import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  utimesSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkRuntimePackage } from "./assert-dist-fresh.mjs";

function fakePackage(t, main) {
  const root = mkdtempSync(join(tmpdir(), "akp-s2-dist-contract-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = join(root, "packages", "example");
  const src = join(pkg, "src", "index.ts");
  const output = join(pkg, main);
  mkdirSync(join(pkg, "src"), { recursive: true });
  mkdirSync(join(output, ".."), { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({ name: "@akp/example", main }),
  );
  writeFileSync(src, "export const sentinel = true;");
  writeFileSync(output, '"use strict"; exports.sentinel=true;');
  const newer = new Date(Date.now() - 20000);
  const older = new Date(Date.now() - 60000);
  utimesSync(src, older, older);
  utimesSync(output, newer, newer);
  return { root, src, output };
}

test("fresh real-runtime dist passes", (t) => {
  const fixture = fakePackage(t, "dist/index.js");
  const result = checkRuntimePackage(fixture.root, "packages/example");
  assert.equal(result.status, "PASS_FRESH_RUNTIME_DIST");
  assert.equal(result.sourceModules, 1);
});

test("nested emitted dist layout is checked", (t) => {
  const fixture = fakePackage(t, "dist/retrieval/src/index.js");
  const result = checkRuntimePackage(fixture.root, "packages/example");
  assert.equal(result.status, "PASS_FRESH_RUNTIME_DIST");
});

test("changed source after build fails closed", (t) => {
  const fixture = fakePackage(t, "dist/index.js");
  const newer = new Date(Date.now() + 10000);
  utimesSync(fixture.src, newer, newer);
  const result = checkRuntimePackage(fixture.root, "packages/example");
  assert.equal(result.status, "FAIL_REBUILD_REQUIRED");
  assert.deepEqual(result.errors, ["STALE_OUTPUT:index.ts"]);
});

test("missing emitted module fails closed", (t) => {
  const fixture = fakePackage(t, "dist/index.js");
  writeFileSync(
    join(fixture.root, "packages", "example", "src", "additional.ts"),
    "export const additional = true;",
  );
  const result = checkRuntimePackage(fixture.root, "packages/example");
  assert.equal(result.status, "FAIL_REBUILD_REQUIRED");
  assert(result.errors.includes("MISSING_OUTPUT:additional.ts"));
});

// Fast, conservative build-freshness guard for the actual runtime package exports.
// This is not a typecheck and cannot establish semantic quality.
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { resolve, join, relative, extname, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";

const fail = (code) => {
  throw new Error(code);
};
const relevantSource = (file) =>
  /\.(?:ts|tsx)$/u.test(file) &&
  !/\.d\.ts$|(?:\.test|\.spec)\.tsx?$/u.test(file);

function walk(folder) {
  if (!existsSync(folder)) fail("PACKAGE_SOURCE_MISSING");
  const files = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const f = join(folder, entry.name);
    if (entry.isDirectory()) files.push(...walk(f));
    else if (entry.isFile() && relevantSource(entry.name)) files.push(f);
  }
  return files;
}

export function checkRuntimePackage(root, dir) {
  const base = resolve(root, dir);
  const manifestPath = join(base, "package.json");
  if (!existsSync(manifestPath)) fail("PACKAGE_MANIFEST_MISSING");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (
    typeof manifest.main !== "string" ||
    !manifest.main.startsWith("dist/") ||
    !manifest.main.endsWith("/index.js")
  )
    fail("PACKAGE_MAIN_NOT_DIST_INDEX");
  const main = resolve(base, manifest.main);
  const srcDir = join(base, "src");
  const distDir = dirname(main);
  const failures = [];
  let examined = 0;
  let newestSourceMs = 0;
  let oldestOutputMs = Number.POSITIVE_INFINITY;

  if (!existsSync(main)) failures.push("MISSING_RUNTIME_ENTRYPOINT");
  for (const src of walk(srcDir)) {
    const subpath = relative(srcDir, src);
    const js = subpath.replace(/\.(?:ts|tsx)$/u, ".js");
    const target = resolve(distDir, js);
    examined++;
    const st = statSync(src);
    newestSourceMs = Math.max(newestSourceMs, st.mtimeMs);
    if (!existsSync(target)) {
      failures.push("MISSING_OUTPUT:" + subpath.replaceAll("\\", "/"));
      continue;
    }
    const dst = statSync(target);
    oldestOutputMs = Math.min(oldestOutputMs, dst.mtimeMs);
    // 2s tolerance for filesystem timestamp precision, but fail stale runtime builds.
    if (dst.mtimeMs + 2000 < st.mtimeMs)
      failures.push("STALE_OUTPUT:" + subpath.replaceAll("\\", "/"));
  }
  if (!examined) failures.push("NO_SOURCE_MODULES");
  return {
    package: typeof manifest.name === "string" ? manifest.name : dir,
    entrypoint: manifest.main,
    sourceModules: examined,
    errors: failures,
    missing: failures.filter((x) => x.startsWith("MISSING")).length,
    stale: failures.filter((x) => x.startsWith("STALE")).length,
    newestSourceUtc: Number.isFinite(newestSourceMs)
      ? new Date(newestSourceMs).toISOString()
      : null,
    oldestOutputUtc: Number.isFinite(oldestOutputMs)
      ? new Date(oldestOutputMs).toISOString()
      : null,
    status:
      failures.length === 0
        ? "PASS_FRESH_RUNTIME_DIST"
        : "FAIL_REBUILD_REQUIRED",
  };
}

export function checkRuntimePackages(root) {
  const checks = ["packages/evaluation", "packages/retrieval"].map((dir) =>
    checkRuntimePackage(root, dir),
  );
  return {
    schema: "akp.s2.esa.dist-freshness.v1",
    status: checks.every((x) => x.status === "PASS_FRESH_RUNTIME_DIST")
      ? "PASS"
      : "FAIL",
    checks,
  };
}

function main() {
  const argv = process.argv.slice(2);
  let root = process.cwd();
  let out = null;
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i]?.startsWith("--") || !argv[i + 1]) fail("BAD_CLI_ARGUMENT");
    if (argv[i] === "--root") root = argv[i + 1];
    else if (argv[i] === "--out") out = argv[i + 1];
    else fail("UNKNOWN_CLI_ARGUMENT");
  }
  const report = checkRuntimePackages(root);
  if (out) {
    const target = resolve(out),
      parent = resolve(root, "reports", "local");
    if (!target.startsWith(parent + sep))
      fail("OUTPUT_MUST_BE_IN_IGNORED_REPORTS_LOCAL");
    if (existsSync(target)) fail("NO_OVERWRITE");
    if (!existsSync(dirname(target))) fail("OUTPUT_PARENT_MISSING");
    writeFileSync(target, JSON.stringify(report, null, 2) + "\n", {
      flag: "wx",
    });
  }
  process.stdout.write(
    JSON.stringify({
      status: report.status,
      modules: report.checks.map((p) => ({
        name: p.package,
        sourceModules: p.sourceModules,
        missing: p.missing,
        stale: p.stale,
        sampleErrors: p.errors.slice(0, 6),
      })),
    }) + "\n",
  );
  if (report.status !== "PASS") process.exitCode = 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  try {
    main();
  } catch (e) {
    process.stderr.write(
      "ESA_DIST_PRECHECK: " +
        (e instanceof Error ? e.message : "UNKNOWN") +
        "\n",
    );
    process.exitCode = 1;
  }

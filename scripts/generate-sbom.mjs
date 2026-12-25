#!/usr/bin/env node
/**
 * CycloneDX 1.5 SBOMs for the Node workspace (pnpm-lock.yaml) and the Python
 * extractor (apps/extractor/uv.lock).
 *
 * Output is reproducible: components come only from the lockfiles, sorted by
 * purl, with no timestamp; the serial number is derived from the content.
 * Licenses are read from installed package metadata when it is present
 * (node_modules after `pnpm install`, apps/extractor/.venv after `uv sync`)
 * and omitted otherwise. Nothing is fetched from the network.
 *
 *   node scripts/generate-sbom.mjs [--out <dir>] [--check-audit]
 *
 * --check-audit fails when a package version recorded in the third-party
 * license audit is not the version locked in the corresponding lockfile.
 * The SBOM is a build artifact (default `.work/sbom/`), never committed.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const outDir = path.resolve(
  root,
  outIndex >= 0 ? (args[outIndex + 1] ?? "") : ".work/sbom",
);
const auditPath = "docs/architecture/third-party-license-audit.md";

const sortByPurl = (left, right) =>
  left.purl < right.purl ? -1 : left.purl > right.purl ? 1 : 0;

function bom(name, version, components) {
  const body = {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    metadata: {
      component: {
        type: "application",
        "bom-ref": `akp:${name}`,
        name,
        version,
      },
      tools: {
        components: [
          { type: "application", name: "akp-generate-sbom", version: "1" },
        ],
      },
    },
    components: components.sort(sortByPurl),
  };
  const digest = createHash("sha256")
    .update(JSON.stringify(body))
    .digest("hex");
  const serial = `urn:uuid:${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-${((parseInt(digest[16], 16) & 3) | 8).toString(16)}${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  return { ...body, serialNumber: serial };
}

function scopeOf(kinds) {
  if (kinds.has("production") || kinds.has("default")) return "required";
  if ([...kinds].some((kind) => kind.startsWith("extra:"))) return "optional";
  return "excluded";
}

// ---------------------------------------------------------------- Node (pnpm)

function npmPurl(name, version) {
  const encoded = name.startsWith("@") ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${encoded}@${encodeURIComponent(version)}`;
}

function splitPackageKey(key) {
  const bare = key.replace(/\(.*$/u, "");
  const at = bare.lastIndexOf("@");
  return { name: bare.slice(0, at), version: bare.slice(at + 1) };
}

function installedNpmLicense(name, version) {
  const store = path.join(root, "node_modules", ".pnpm");
  if (!existsSync(store)) return undefined;
  const prefix = `${name.replace("/", "+")}@${version}`;
  const directory = readdirSync(store).find(
    (entry) => entry === prefix || entry.startsWith(`${prefix}_`),
  );
  if (!directory) return undefined;
  const manifest = path.join(
    store,
    directory,
    "node_modules",
    name,
    "package.json",
  );
  if (!existsSync(manifest)) return undefined;
  const license = JSON.parse(readFileSync(manifest, "utf8")).license;
  return typeof license === "string" ? license : license?.type;
}

function nodeComponents() {
  const lock = parseYaml(
    readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8"),
  );
  const kinds = new Map();
  const mark = (snapshotKey, kind) => {
    const stack = [snapshotKey];
    while (stack.length) {
      const key = stack.pop();
      const { name, version } = splitPackageKey(key);
      const id = `${name}@${version}`;
      if (!lock.packages[id]) continue;
      const seen = kinds.get(id) ?? new Set();
      if (seen.has(kind)) continue;
      seen.add(kind);
      kinds.set(id, seen);
      const snapshot = lock.snapshots?.[key] ?? {};
      for (const group of [
        snapshot.dependencies,
        snapshot.optionalDependencies,
      ])
        for (const [dependency, resolved] of Object.entries(group ?? {}))
          stack.push(`${dependency}@${resolved}`);
    }
  };
  for (const importer of Object.values(lock.importers)) {
    const groups = [
      ["production", importer.dependencies],
      ["production", importer.optionalDependencies],
      ["development", importer.devDependencies],
    ];
    for (const [kind, group] of groups)
      for (const [name, spec] of Object.entries(group ?? {}))
        if (!String(spec.version).startsWith("link:"))
          mark(`${name}@${spec.version}`, kind);
  }
  return Object.entries(lock.packages).map(([id, entry]) => {
    const { name, version } = splitPackageKey(id);
    const seen = kinds.get(id) ?? new Set(["development"]);
    const component = {
      type: "library",
      "bom-ref": npmPurl(name, version),
      name,
      version,
      purl: npmPurl(name, version),
      scope: scopeOf(seen),
      properties: [
        { name: "akp:dependency-kind", value: [...seen].sort().join(",") },
      ],
    };
    const integrity = entry.resolution?.integrity;
    if (integrity?.startsWith("sha512-"))
      component.hashes = [
        {
          alg: "SHA-512",
          content: Buffer.from(integrity.slice(7), "base64").toString("hex"),
        },
      ];
    const license = installedNpmLicense(name, version);
    if (license) component.licenses = [{ expression: license }];
    return component;
  });
}

// --------------------------------------------------------- Python (uv.lock)

const normalize = (name) => name.toLowerCase().replace(/[-_.]+/gu, "-");
const field = (line, key) =>
  line.match(new RegExp(`(?:^|[{,]\\s*)${key} = "([^"]*)"`, "u"))?.[1];

/** Reads the subset of uv.lock that an SBOM needs. */
function readUvLock(text) {
  const packages = [];
  let current;
  let table = "package";
  let array;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trimEnd();
    if (line === "[[package]]") {
      current = { dependencies: [], extras: {}, groups: {} };
      packages.push(current);
      table = "package";
      array = undefined;
      continue;
    }
    if (/^\[/u.test(line)) {
      table = line.slice(1, -1);
      array = undefined;
      continue;
    }
    if (!current) continue;
    if (array) {
      if (line === "]") {
        array = undefined;
        continue;
      }
      const name = field(line, "name");
      if (name)
        array.push({
          name: normalize(name),
          version: field(line, "version"),
          extras: [
            ...(line.match(/extra = \[([^\]]*)\]/u)?.[1] ?? "").matchAll(
              /"([^"]+)"/gu,
            ),
          ].map((m) => m[1]),
        });
      continue;
    }
    const opening = line.match(/^([A-Za-z0-9_-]+) = \[$/u);
    if (table === "package") {
      if (line.startsWith("name = "))
        current.name = normalize(field(line, "name"));
      else if (line.startsWith("version = "))
        current.version = field(line, "version");
      else if (line.startsWith("source = ")) current.source = line;
      else if (line.startsWith("sdist = "))
        current.sdistHash = field(line, "hash");
      else if (opening?.[1] === "dependencies") array = current.dependencies;
      else if (opening?.[1] === "wheels") array = [];
    } else if (table === "package.optional-dependencies" && opening) {
      array = current.extras[opening[1]] = [];
    } else if (table === "package.dev-dependencies" && opening) {
      array = current.groups[opening[1]] = [];
    } else if (opening) {
      array = [];
    }
    if (!current.wheelHash && line.includes("hash = ") && table === "package")
      current.wheelHash = field(line, "hash");
  }
  return packages;
}

function installedPythonLicenses() {
  const venv = path.join(root, "apps", "extractor", ".venv");
  const candidates = [path.join(venv, "Lib", "site-packages")];
  const lib = path.join(venv, "lib");
  if (existsSync(lib))
    for (const entry of readdirSync(lib))
      candidates.push(path.join(lib, entry, "site-packages"));
  const licenses = new Map();
  for (const site of candidates.filter((candidate) => existsSync(candidate)))
    for (const entry of readdirSync(site).filter((name) =>
      name.endsWith(".dist-info"),
    )) {
      const metadataPath = path.join(site, entry, "METADATA");
      if (!existsSync(metadataPath)) continue;
      const metadata = readFileSync(metadataPath, "utf8").split(
        /\r?\n\r?\n/u,
        1,
      )[0];
      const header = (key) =>
        metadata.match(new RegExp(`^${key}: (.+)$`, "mu"))?.[1]?.trim();
      const name = header("Name");
      const version = header("Version");
      if (!name || !version) continue;
      const classifiers = [
        ...metadata.matchAll(
          /^Classifier: License :: (?:OSI Approved :: )?(.+)$/gmu,
        ),
      ].map((match) => match[1].trim());
      const license =
        header("License-Expression") ??
        (header("License") && header("License").length <= 80
          ? header("License")
          : undefined);
      const value = license
        ? { expression: license }
        : classifiers.length
          ? { license: { name: classifiers.join("; ") } }
          : undefined;
      if (value) licenses.set(`${normalize(name)}@${version}`, value);
    }
  return licenses;
}

function pythonComponents() {
  const packages = readUvLock(
    readFileSync(path.join(root, "apps", "extractor", "uv.lock"), "utf8"),
  );
  const project = packages.find((entry) =>
    entry.source?.includes("editable = "),
  );
  if (!project) throw new Error("SBOM_UV_LOCK_PROJECT_NOT_FOUND");
  const byName = new Map();
  for (const entry of packages) {
    const list = byName.get(entry.name) ?? [];
    list.push(entry);
    byName.set(entry.name, list);
  }
  const kinds = new Map();
  const mark = (references, kind) => {
    const stack = [...references];
    while (stack.length) {
      const reference = stack.pop();
      const matches = (byName.get(reference.name) ?? []).filter(
        (entry) => !reference.version || entry.version === reference.version,
      );
      for (const entry of matches) {
        const id = `${entry.name}@${entry.version}`;
        const seen = kinds.get(id) ?? new Set();
        const extrasKey = `${kind}|${reference.extras.join(",")}`;
        if (seen.has(extrasKey)) continue;
        seen.add(extrasKey);
        kinds.set(id, seen);
        stack.push(...entry.dependencies);
        for (const extra of reference.extras)
          stack.push(...(entry.extras[extra] ?? []));
      }
    }
  };
  mark(project.dependencies, "default");
  for (const [extra, references] of Object.entries(project.extras))
    mark(references, `extra:${extra}`);
  for (const [group, references] of Object.entries(project.groups))
    mark(references, `group:${group}`);
  const licenses = installedPythonLicenses();
  const components = packages
    .filter((entry) => entry !== project)
    .map((entry) => {
      const id = `${entry.name}@${entry.version}`;
      const seen = new Set(
        [...(kinds.get(id) ?? new Set(["unreachable"]))].map(
          (key) => key.split("|")[0],
        ),
      );
      const purl = `pkg:pypi/${entry.name}@${encodeURIComponent(entry.version)}`;
      const component = {
        type: "library",
        "bom-ref": purl,
        name: entry.name,
        version: entry.version,
        purl,
        scope: scopeOf(seen),
        properties: [
          { name: "akp:install-scope", value: [...seen].sort().join(",") },
        ],
      };
      const hash = entry.sdistHash ?? entry.wheelHash;
      if (hash?.startsWith("sha256:"))
        component.hashes = [{ alg: "SHA-256", content: hash.slice(7) }];
      const license = licenses.get(id);
      if (license) component.licenses = [license];
      return component;
    });
  return { project, components };
}

// ------------------------------------------------------ license audit check

/** Release segment without a local label or trailing zeros (13.0.3.0 = 13.0.3). */
const pep440Release = (version) =>
  version.replace(/\+.*$/u, "").replace(/(?:\.0)+$/u, "");

function auditVersionMismatches(node, python) {
  const text = readFileSync(path.join(root, auditPath), "utf8");
  const nodeVersions = new Map();
  for (const component of node)
    nodeVersions.set(component.name, [
      ...(nodeVersions.get(component.name) ?? []),
      component.version,
    ]);
  const pythonVersions = new Map();
  for (const component of python)
    pythonVersions.set(component.name, [
      ...(pythonVersions.get(component.name) ?? []),
      pep440Release(component.version),
    ]);
  const checks = [];
  let section = "";
  const versionToken = /^\d+(?:\.\d+)+$/u;
  for (const line of text.split(/\r?\n/u)) {
    const heading = line.match(/^#{2,3} (.+)$/u);
    if (heading) {
      section =
        /Default install|Optional extra `docling`|Optional extra `visual`|Development group/u.test(
          heading[1],
        )
          ? "python"
          : /^Node runtime packages/u.test(heading[1])
            ? "node"
            : "";
      continue;
    }
    if (!section) continue;
    if (line.startsWith("|") && !/^\|\s*-/u.test(line)) {
      const [names, versions] = line
        .split("|")
        .slice(1, 3)
        .map((cell) => cell.trim());
      if (/^Package$/u.test(names)) continue;
      const pairs = [...names.matchAll(/([a-z][a-z0-9-]*) (\d+(?:\.\d+)+)/gu)];
      if (names.startsWith("**") && pairs.length) {
        for (const [, name, version] of pairs)
          checks.push([section, name, version]);
        continue;
      }
      const nameList = names
        .replace(/\([^)]*\)/gu, "")
        .split(/\s+\/\s+|\s*,\s*/u)
        .map((name) => name.replaceAll("`", "").trim())
        .filter(Boolean);
      if (nameList.some((name) => /\s/u.test(name))) continue;
      const versionList = versions
        .replace(/\([^)]*\)/gu, "")
        .split(/\s*[/,]\s*/u)
        .map((version) => version.trim())
        .filter((version) => versionToken.test(version));
      if (!versionList.length) continue;
      if (versionList.length === nameList.length)
        nameList.forEach((name, index) =>
          checks.push([section, name, versionList[index]]),
        );
      else if (nameList.length === 1)
        for (const version of versionList)
          checks.push([section, nameList[0], version]);
      else if (versionList.length === 1)
        for (const name of nameList)
          checks.push([section, name, versionList[0]]);
    } else if (section === "python" && !line.startsWith("|")) {
      for (const [, name, version] of line.matchAll(
        /(?:^|[\s,])([a-z][a-z0-9-]*) (\d+(?:\.\d+)+)/gu,
      ))
        checks.push([section, name, version]);
    }
  }
  const mismatches = [];
  for (const [kind, name, version] of checks) {
    const locked =
      kind === "node"
        ? nodeVersions.get(name)
        : pythonVersions.get(normalize(name));
    const expected = kind === "node" ? version : pep440Release(version);
    if (!locked?.includes(expected))
      mismatches.push(
        `${kind} ${name} ${version} (locked: ${locked?.join(", ") ?? "absent"})`,
      );
  }
  return { checked: checks.length, mismatches };
}

// --------------------------------------------------------------------- main

const rootManifest = JSON.parse(
  readFileSync(path.join(root, "package.json"), "utf8"),
);
const node = nodeComponents();
const { project, components: python } = pythonComponents();
mkdirSync(outDir, { recursive: true });
const files = [
  [
    "akp-node.cdx.json",
    bom(rootManifest.name ?? "akp", rootManifest.version ?? "0.0.0", node),
  ],
  ["akp-extractor.cdx.json", bom(project.name, project.version, python)],
];
for (const [name, document] of files)
  writeFileSync(
    path.join(outDir, name),
    `${JSON.stringify(document, null, 2)}\n`,
  );
const summary = {
  status: "PASSED",
  outDir: path.relative(root, outDir).replaceAll("\\", "/"),
  node: {
    components: node.length,
    production: node.filter((component) => component.scope === "required")
      .length,
    withLicense: node.filter((component) => component.licenses).length,
  },
  extractor: {
    components: python.length,
    defaultInstall: python.filter((component) => component.scope === "required")
      .length,
    withLicense: python.filter((component) => component.licenses).length,
  },
};
if (args.includes("--check-audit")) {
  const audit = auditVersionMismatches(node, python);
  summary.audit = {
    versionsChecked: audit.checked,
    mismatches: audit.mismatches,
  };
  if (audit.checked === 0 || audit.mismatches.length) {
    summary.status = "FAILED";
    process.exitCode = 1;
  }
}
console.log(JSON.stringify(summary, null, 2));

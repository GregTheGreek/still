// Writes dist/licenses.json: every npm package and Rust crate bundled into
// Writer, with its license (ARCHITECTURE.md section 16). Settings › About
// shows the list. Runs after `vite build`.
//
// The Rust list needs `cargo`. Without it the script warns and writes an
// empty Rust list marked `rustMissing`, so frontend builds work on machines
// without Rust; in CI (`CI` set) a missing cargo is an error.
//
// npm: production packages from package-lock.json (dev tools aren't shipped).
// Rust: crates reachable from the `writer` crate through normal dependencies
// on macOS (build scripts and tests aren't shipped), from `cargo metadata`.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** "MIT/Apache-2.0" and "Apache-2.0 OR MIT" both become "Apache-2.0 OR MIT". */
function normalize(license) {
  if (/[()]|\bAND\b|\bWITH\b/.test(license)) return license;
  return license
    .split(/\s+OR\s+|\//)
    .map((s) => s.trim())
    .sort()
    .join(" OR ");
}

const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
const npm = Object.entries(lock.packages)
  .filter(([path, p]) => path.startsWith("node_modules/") && !p.dev)
  .map(([path, p]) => ({
    name: path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length),
    version: p.version,
    license: normalize(p.license ?? "unknown"),
  }));

/** `cargo metadata` for one target, or null when cargo isn't installed. */
function cargoMetadata(target) {
  try {
    return JSON.parse(
      execFileSync(
        "cargo",
        ["metadata", "--format-version", "1", "--locked", "--filter-platform", target],
        { cwd: join(root, "src-tauri"), maxBuffer: 256 * 1024 * 1024, encoding: "utf8" },
      ),
    );
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    if (process.env.CI) {
      throw new Error("licenses.mjs: cargo is not on PATH; CI needs it to list the Rust crates.");
    }
    return null;
  }
}

const rust = new Map();
let rustMissing = false;
for (const target of ["aarch64-apple-darwin", "x86_64-apple-darwin"]) {
  const meta = cargoMetadata(target);
  if (!meta) {
    rustMissing = true;
    console.warn("licenses.mjs: cargo not found; the Rust crates are left out of licenses.json.");
    break;
  }
  const packages = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const app = meta.packages.find((p) => p.name === "writer" && p.source === null);
  const seen = new Set();
  const stack = [app.id];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const dep of nodes.get(id)?.deps ?? []) {
      if (dep.dep_kinds.some((k) => k.kind === null)) stack.push(dep.pkg);
    }
  }
  for (const id of seen) {
    const p = packages.get(id);
    if (p.source === null) continue; // Writer's own crates
    rust.set(`${p.name}@${p.version}`, {
      name: p.name,
      version: p.version,
      license: p.license ? normalize(p.license) : p.license_file ? "see license file" : "unknown",
    });
  }
}

const byName = (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version);
const out = { npm: npm.sort(byName), rust: [...rust.values()].sort(byName), rustMissing };
const file = join(root, "dist", "licenses.json");
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify(out));
console.log(
  `licenses.json: ${out.npm.length} npm packages, ${rustMissing ? "no" : out.rust.length} Rust crates`,
);

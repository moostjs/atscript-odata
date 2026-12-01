import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { globSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;

// Find all workspace packages (the docs package is private and never published)
const packageDirs = globSync("packages/*/package.json", { cwd: root })
  .toSorted()
  .map((p) => join(root, p));

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const bumpType = args.find((a) => !a.startsWith("--")) || "patch";
if (!["patch", "minor", "major"].includes(bumpType)) {
  console.error(`Usage: node scripts/release.js [patch|minor|major] [--dry-run]`);
  process.exit(1);
}

function exec(cmd, opts = {}) {
  console.log(`\x1b[36m$ ${cmd}\x1b[0m`);
  return execSync(cmd, { stdio: "inherit", cwd: root, ...opts });
}

function readPkg(path) {
  return JSON.parse(readFileSync(path, "utf-8"));
}

function writePkg(path, data) {
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}

function bumpVersion(version, type) {
  const [major, minor, patch] = version.split(".").map(Number);
  switch (type) {
    case "major":
      return `${major + 1}.0.0`;
    case "minor":
      return `${major}.${minor + 1}.0`;
    case "patch":
      return `${major}.${minor}.${patch + 1}`;
  }
}

// 0. Preconditions: the release commit is `git add .`, so the tree must hold nothing else;
//    the packages are released together, so they must share one version.
const dirty = execSync("git status --porcelain", { cwd: root, encoding: "utf-8" }).trim();
if (dirty && !dryRun) {
  console.error(`Working tree is not clean; commit or stash first:\n${dirty}`);
  process.exit(1);
}
/** @type {Set<string>} */
const versions = new Set(packageDirs.map((p) => String(readPkg(p).version)));
if (versions.size !== 1) {
  console.error(
    `Packages disagree on the version (${[...versions].join(", ")}); align them first.`,
  );
  process.exit(1);
}

// 1. Next version
const [currentVersion] = versions;
const newVersion = bumpVersion(currentVersion, bumpType);

console.log(
  `\nReleasing: ${currentVersion} → ${newVersion} (${bumpType})${dryRun ? " [dry run]" : ""}\n`,
);

// 2. Bump version in all package.json files
const originalContents = new Map();

for (const pkgPath of packageDirs) {
  originalContents.set(pkgPath, readFileSync(pkgPath, "utf-8"));
  const pkg = readPkg(pkgPath);
  pkg.version = newVersion;
  writePkg(pkgPath, pkg);
  console.log(`  bumped ${pkg.name} → ${newVersion}`);
}

function rollback() {
  for (const [pkgPath, content] of originalContents) {
    writeFileSync(pkgPath, content);
  }
}

let published = false;
try {
  // 3. Format, lint, build, test
  console.log("\nRunning ready (fmt + lint + build + test)...\n");
  exec("pnpm run ready");

  // 4. Publish. pnpm publishes in dependency order, skips private packages and versions already
  //    on the registry, and rewrites `workspace:` and `catalog:` ranges to real versions.
  console.log("\nPublishing...\n");
  exec(`pnpm -r publish --access public --no-git-checks${dryRun ? " --dry-run" : ""}`);

  if (dryRun) {
    rollback();
    console.log(`\n\x1b[32mDry run of v${newVersion} passed; versions restored.\x1b[0m`);
    process.exit(0);
  }
  published = true;

  // 5. Commit + tag
  console.log("\nCommitting...\n");
  exec("git add .");
  exec(`git commit -m "${newVersion}"`);
  exec(`git tag v${newVersion}`);

  console.log(`\n\x1b[32mReleased v${newVersion}\x1b[0m`);
  console.log(`\nDon't forget: git push && git push --tags`);
} catch (error) {
  if (published) {
    // The packages are on npm: keep the bumped versions so the repo matches the registry.
    console.error(
      `\n\x1b[31mPublished v${newVersion}, but the commit or tag failed.\x1b[0m Commit the bumped package.json files as "${newVersion}" and tag v${newVersion} by hand.\n`,
      error,
    );
    process.exit(1);
  }
  // If publish failed part-way, the packages pnpm already published stay on npm; re-running the
  // release bumps to the same version and skips them.
  console.error("\n\x1b[31mRelease failed, rolling back version bumps...\x1b[0m\n", error);
  rollback();
  process.exit(1);
}

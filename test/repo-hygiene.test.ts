import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

/** Tracked files, or null outside a git checkout (an unpacked tarball), where the check does not apply. */
function tracked(...paths: string[]): string[] | null {
  try {
    return execFileSync("git", ["ls-files", "--", ...paths], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    return null;
  }
}

/** A git command's output, or null when it fails (for --is-ancestor and --verify: "no"). */
function git(...args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

test("no local dependency setup is tracked: node_modules (directory or symlink) is never committed", (t) => {
  const files = tracked("node_modules");
  if (files === null) return t.skip("not a git checkout");
  assert.deepEqual(files, [], "node_modules is a local artifact: install from package-lock.json in each checkout");
});

test("the ignore rule covers node_modules as a symlink, not only as a directory", (t) => {
  let ignored: boolean;
  try {
    execFileSync("git", ["check-ignore", "-q", "--no-index", "node_modules"], { cwd: root });
    ignored = true;
  } catch (err) {
    if ((err as { status?: number }).status === 1) ignored = false;
    else return t.skip("git check-ignore unavailable");
  }
  assert.equal(ignored, true, ".gitignore must say node_modules (no trailing slash): node_modules/ does not match a symlink");
});

test("plugin/gma3_mcp_bridge.xml Version matches plugin/gma3_mcp_bridge.lua VERSION", () => {
  const xml = fs.readFileSync(path.join(root, "plugin", "gma3_mcp_bridge.xml"), "utf8");
  const lua = fs.readFileSync(path.join(root, "plugin", "gma3_mcp_bridge.lua"), "utf8");
  const xmlVersion = xml.match(/<UserPlugin\b[^>]*\bVersion="([^"]+)"/)?.[1];
  const luaVersion = lua.match(/^local\s+VERSION\s*=\s*"([^"]+)"/m)?.[1];
  assert.ok(xmlVersion, "UserPlugin Version attribute missing in plugin/gma3_mcp_bridge.xml");
  assert.ok(luaVersion, "local VERSION missing in plugin/gma3_mcp_bridge.lua");
  assert.equal(xmlVersion, luaVersion, "bridge XML Version must match bridge Lua VERSION");
});

test("plugin/modules.lock.json matches the module bytes and versions at its pinned revision", (t) => {
  const lock = JSON.parse(fs.readFileSync(path.join(root, "plugin", "modules.lock.json"), "utf8")) as {
    revision: string;
    modules: Array<{ name: string; path: string; version: string; apiVersion: number; sha256: string }>;
  };
  assert.match(lock.revision, /^[0-9a-f]{40}$/, "modules.lock.json revision must be a full 40-char git SHA");
  assert.ok(Array.isArray(lock.modules) && lock.modules.length > 0, "modules.lock.json must list modules");
  try {
    execFileSync("git", ["cat-file", "-e", `${lock.revision}^{commit}`], { cwd: root, stdio: "ignore" });
  } catch {
    // CI checks out the whole history, so there the commit must be found: skipping would check nothing.
    assert.ok(!process.env.CI, `pinned revision ${lock.revision} is not in this checkout: it was never pushed, or the checkout is shallow (fetch-depth: 0)`);
    return t.skip(`pinned revision ${lock.revision} is not in this git checkout (shallow clone or tarball)`);
  }
  // A commit of a rebased or squashed branch can still be in someone's clone; only one on main can be fetched later.
  const main = ["origin/main", "main"].find((ref) => git("rev-parse", "-q", "--verify", `${ref}^{commit}`) !== null);
  if (main) assert.notEqual(git("merge-base", "--is-ancestor", lock.revision, main), null, `pinned revision ${lock.revision} is not on ${main}`);
  else assert.ok(!process.env.CI, "neither origin/main nor main is in this checkout, so whether the pin is on main cannot be checked");
  for (const mod of lock.modules) {
    const bytes = execFileSync("git", ["show", `${lock.revision}:${mod.path}`], { cwd: root });
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    assert.equal(sha256, mod.sha256, `${mod.name}: sha256 mismatch at ${lock.revision}`);
    const text = bytes.toString("utf8");
    const ver = text.match(/^local\s+VERSION\s*=\s*"([^"]+)"/m)?.[1];
    const api = text.match(/^local\s+API_VERSION\s*=\s*(\d+)/m)?.[1];
    assert.equal(ver, mod.version, `${mod.name}: VERSION mismatch at ${lock.revision}`);
    assert.equal(Number(api), mod.apiVersion, `${mod.name}: API_VERSION mismatch at ${lock.revision}`);
  }
  // Newer modules here than at the pin are reported, not failed: a change can be pinned only once it is on main.
  const stale = lock.modules.filter((mod) => createHash("sha256").update(fs.readFileSync(path.join(root, mod.path))).digest("hex") !== mod.sha256);
  if (stale.length) {
    const message = `plugin/modules.lock.json is behind this checkout: ${stale.map((m) => m.name).join(", ")} changed since ${lock.revision.slice(0, 7)}; pin a revision on main that has the change`;
    t.diagnostic(message);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `⚠️ ${message}\n`);
  }
});

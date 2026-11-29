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
    return t.skip(`pinned revision ${lock.revision} is not in this git checkout (shallow clone or tarball)`);
  }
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
});

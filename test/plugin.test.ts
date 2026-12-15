import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Runs every Lua harness in test/lua/*_test.lua under a stock Lua 5.4+ interpreter.
 * Skipped locally when no interpreter is on PATH; fails when CI or GMA3_REQUIRE_LUA is set
 * so CI cannot silently pass with the Lua suites skipped.
 */

const root = path.resolve(import.meta.dirname, "..");
const luaDir = path.join(root, "test", "lua");

function findLua(): string | null {
  for (const bin of ["lua5.4", "lua54", "lua"]) {
    const r = spawnSync(bin, ["-v"], { encoding: "utf8" });
    if (r.error) continue;
    const banner = `${r.stdout}${r.stderr}`;
    const m = banner.match(/Lua (\d+)\.(\d+)/);
    if (m && (Number(m[1]) > 5 || (Number(m[1]) === 5 && Number(m[2]) >= 4))) return bin;
  }
  return null;
}

const lua = findLua();
const requireLua = /^(1|true|yes)$/i.test((process.env.GMA3_REQUIRE_LUA ?? process.env.CI ?? "").trim());

const harnesses = fs
  .readdirSync(luaDir)
  .filter((f) => f.endsWith("_test.lua"))
  .sort();

test("Lua harness discovery finds the plugin test suites", () => {
  assert.ok(harnesses.length > 0, `no *_test.lua files found in ${luaDir}`);
  if (requireLua) {
    assert.ok(lua, "no Lua 5.4+ interpreter on PATH (required because CI or GMA3_REQUIRE_LUA is set)");
  }
});

for (const file of harnesses) {
  const rel = path.join("test", "lua", file);
  test(`Lua harness: ${file}`, { skip: !lua && !requireLua ? "no Lua 5.4+ interpreter on PATH (install lua to run the plugin tests)" : false }, () => {
    assert.ok(lua, "no Lua 5.4+ interpreter on PATH");
    const r = spawnSync(lua, [rel], { cwd: root, encoding: "utf8" });
    const output = `${r.stdout}${r.stderr}`;
    assert.equal(r.status, 0, `${file} failed:\n${output}`);
    assert.match(output, /\b[1-9]\d* passed, 0 failed\b/, output);
    assert.match(output, /ALL PASSED/, output);
    assert.doesNotMatch(output, /^FAIL /m, output);
  });
}

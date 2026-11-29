/** requestWhenFree: only a `[busy]` refusal is sent again, bounded, and only into the expected configuration. */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { BridgeError, BridgeUnreachableError } from "../src/bridge.ts";
import { BUSY_RETRY, isBusyRefusal, requestWhenFree, sameRows } from "../src/busy.ts";

const busy = () => new BridgeError("[busy] refused", "osc.set", false, "busy", { reason: "hold" });
/** A bridge that answers with each outcome in turn, the last one for good. */
function bridge(...outcomes: unknown[]) {
  const sent: string[] = [];
  return { sent, request: async (op: string) => { sent.push(op); const o = outcomes[Math.min(sent.length, outcomes.length) - 1]; if (o instanceof Error) throw o; return o; } };
}
const defaults = { ...BUSY_RETRY };
beforeEach(() => Object.assign(BUSY_RETRY, { waitMs: 200, pollMs: 5 }));
afterEach(() => Object.assign(BUSY_RETRY, defaults));

test("requestWhenFree: a busy refusal is sent again until it is admitted", async () => {
  const b = bridge(busy(), busy(), { value: "Yes" });
  assert.deepEqual(await requestWhenFree(b as never, "osc.set", {}), { value: "Yes" });
  assert.equal(b.sent.length, 3);
});

test("requestWhenFree: no other error is sent again, least of all a lost reply", async () => {
  for (const err of [
    new BridgeError("timeout after 5 ms waiting for 'osc.set'", "osc.set", true),
    new BridgeError("[busy] reply lost", "osc.set", true, "busy"),
    new BridgeError("[modal-open] a dialog is open", "osc.set", false, "modal-open"),
    new BridgeUnreachableError("connection refused", "osc.set"),
    new Error("[busy] not a bridge reply"),
  ]) {
    assert.equal(isBusyRefusal(err), false, err.message);
    const b = bridge(err);
    await assert.rejects(requestWhenFree(b as never, "osc.set", {}), (e) => e === err);
    assert.equal(b.sent.length, 1, err.message);
    // Also after a refusal: the second request's error is the result.
    const c = bridge(busy(), err);
    await assert.rejects(requestWhenFree(c as never, "osc.set", {}), (e) => e === err);
    assert.equal(c.sent.length, 2, err.message);
  }
});

test("requestWhenFree: gives up after waitMs with the refusal, its code and detail", async () => {
  const b = bridge(busy());
  const t0 = Date.now();
  await assert.rejects(requestWhenFree(b as never, "osc.set", {}), (e: unknown) => isBusyRefusal(e) && /refused for/.test((e as Error).message) && (e as BridgeError).detail?.reason === "hold");
  assert.ok(Date.now() - t0 < 2000);
  assert.ok(b.sent.length > 2);
});

test("requestWhenFree: a configuration that changed or cannot be read during the wait stops it, nothing is sent again", async () => {
  const b = bridge(busy(), { value: "Yes" });
  await assert.rejects(requestWhenFree(b as never, "osc.set", {}, undefined, async () => false), /changed elsewhere/);
  assert.equal(b.sent.length, 1);
  const c = bridge(busy(), { value: "Yes" });
  await assert.rejects(requestWhenFree(c as never, "osc.set", {}, undefined, async () => { throw new Error("no answer"); }), /could not be read \(no answer\)/);
  assert.equal(c.sent.length, 1);
  // An admitted request needs no read at all.
  let reads = 0;
  await requestWhenFree(bridge({ ok: true }) as never, "osc.set", {}, undefined, async () => ++reads > 0);
  assert.deepEqual(await requestWhenFree(bridge(busy(), { ok: true }) as never, "osc.set", {}, undefined, async () => ++reads > 0), { ok: true });
  assert.equal(reads, 1, "read only right before the resend");
});

test("sameRows: count, order and every expected value; a property the caller did not write is not compared", () => {
  const a = { Port: "8000", Send: "No" };
  const b = { Port: "9000", Send: "No" };
  assert.equal(sameRows([a, b], [{ ...a }, { ...b }]), true);
  assert.equal(sameRows([a, b], [b, a]), false, "swapped rows");
  assert.equal(sameRows([a], [{ ...a, Send: "Yes" }]), false, "one value");
  assert.equal(sameRows([a], [a, b]), false, "a row more");
  assert.equal(sameRows([a, b], [a]), false, "a row less");
  assert.equal(sameRows([{ Port: "8000" }], [a]), true);
  assert.equal(sameRows([a], [{ Port: "8000" }]), false, "an unreadable value is not the expected one");
});

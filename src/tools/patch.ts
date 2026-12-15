/**
 * KB-26 patch tools: inspect and change the fixture patch without dialogs (DIALOG.md "KB-26").
 *
 * Reads: gma3_patch_types, gma3_patch_list, gma3_patch_library (the bridge's patch.types / patch.list /
 * patch.library; SU-03).
 * Changes: gma3_patch_add, gma3_patch_set, gma3_patch_remove, and since SU-03 gma3_patch_import and
 * gma3_patch_remove_type (a type in the copy's fixture-type pool, with a settle step that waits for the
 * import and its own isolation options). Each runs one patch session through the
 * patch edit copy (ShowData.Patch), the way KB-25 established live on onPC 2.5.1:
 *
 *   1. read   check_state      the command line is at Root, the copy is closed (nobody is in the Patch
 *                              menu) and no modal is open
 *   2. read   check_*          the tool's pre-flight (patch.check): FIDs and DMX ranges free, fixtures exist
 *   3. mut.   enter            patch.enter queues ChangeDestination into the copy (CmdIndirect)
 *   4. read   wait_copy        poll patch.state until the copy is open at the stage's Fixtures (from bridge 0.45.0
 *                              the stage is compared by the destination object's address, not its text: #98)
 *   5. mut.   add|set|remove   the edit, in the copy only (the bridge re-checks and undoes its own change
 *                              on any problem)
 *   6. read   isolation_check  fingerprints of the copy and the live patch, per collection (in parts of about
 *                              2 s since bridge 0.51.0), leaving out the FIDs this call touches: anything
 *                              else that differs means someone else changed the show, and nothing is committed
 *   7. mut.   commit           patch.commit queues ChangeDestination Root, which commits the copy
 *   8. read   wait_commit      poll patch.state until the destination is Root and the copy closed
 *   then read-back (patch.list) of the touched FIDs.
 *
 * A committed patch edit has no undo. The isolation check is best-effort detection, not exclusion (it is
 * read over several seconds), so every change tool requires exclusive: true: the client confirms that
 * nobody else uses the console while it runs. When a session cannot be finished, it is closed again only
 * when the copy provably holds no change (fingerprints equal with nothing left out); otherwise the copy is
 * left open, the result says so (copyLeftOpen), and the operator decides at the console (LEFT_OPEN_HELP).
 * A request without a reply is never resent: the session waits (bounded) until the bridge answers again, reads what
 * the copy holds, and only then decides and reports.
 */
import { z } from "zod";
import { BridgeError, type Gma3Bridge } from "../bridge.js";
import {
  asRead,
  buildResult,
  compactItems,
  isNoReply,
  notRequested,
  stepFromError,
  unavailable,
  validationFailure,
  type ExecutionOutcome,
  type OperationResult,
  type StepResult,
  type Verification,
} from "../results.js";
import { Validator, ValidationError, describe, finiteNumber, objectName } from "../validate.js";
import { json, operation, type RegisterTools, type ToolContext } from "./context.js";
import { registerPatchLibraryAddTool } from "./patchlibrary.js";

// ---------------------------------------------------------------------------
// Shapes the bridge returns
// ---------------------------------------------------------------------------

export interface PatchState {
  destination: string | null;
  copyOpen: boolean;
  atRoot: boolean;
  modal: false | { name?: string; class?: string; display?: number };
  stages: string[];
  lastCommand?: string;
  /**
   * Bridge 0.45.0: the copy's stage whose Fixtures the command line is at (index: its position in Stages), found by the
   * destination object's address (by "text" only when that cannot be read). Absent when it is at none.
   */
  destinationStage?: { index: number; no?: number; name?: string; text?: string; by?: string } | null;
}

export interface FixtureRow {
  fid: number | string;
  cid?: string;
  idType?: string;
  name: string;
  type?: string;
  mode?: string;
  patch?: string;
  breaks?: Array<{ break: number; address: string }>;
  stage?: string;
  depth?: number;
  parentFid?: number | string;
  subfixtures?: number;
}

interface Fingerprint {
  objects: number;
  hash: number | string;
  complete: boolean;
  reason?: string;
}

/**
 * A row's patch text. A multi-break fixture with no break patched displays "," (onPC 2.5.1, live 2026-10-21); bridge
 * 0.51.0 reports it as "", and an older bridge's "," is read the same way here.
 */
export function patchText(row: { patch?: string } | undefined): string {
  const p = row?.patch ?? "";
  return /^[\s,]*$/.test(p) ? "" : p;
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const MAX_COUNT = 256;
const MAX_FID = 99_999_999;

/** "U.AAA" (universe 1-1024, address 1-512), normalised to "U.AAA" with three address digits. */
export function dmxAddress(field: string, value: unknown, opts: { optional?: boolean } = {}): string | undefined {
  if (value === undefined || value === null) {
    if (opts.optional) return undefined;
    throw new ValidationError(`${field} is required`, field);
  }
  const m = typeof value === "string" ? value.trim().match(/^(\d+)\.(\d+)$/) : null;
  const u = m ? Number(m[1]) : NaN;
  const a = m ? Number(m[2]) : NaN;
  if (!m || u < 1 || u > 1024 || a < 1 || a > 512) throw new ValidationError(`${field} must be a DMX address "U.AAA" (universe 1-1024, address 1-512; got ${describe(value)})`, field);
  return `${u}.${String(a).padStart(3, "0")}`;
}

export function fidNumber(field: string, value: unknown): number | undefined {
  return finiteNumber(field, value, { integer: true, min: 1, max: MAX_FID });
}

/** A fixture type or mode given by number or by name. */
function numberOrName(field: string, value: unknown): number | string | undefined {
  if (typeof value === "number") return finiteNumber(field, value, { integer: true, min: 1 });
  if (typeof value === "string" && value.trim() !== "" && !/["\u0000-\u001f]/.test(value)) return value.trim();
  throw new ValidationError(`${field} must be a number or a name without quotes (got ${describe(value)})`, field);
}

/** A pre-flight refusal for occupancy that could not be established (never treated as free space). */
function occupancyMessage(unknown: Array<{ fid: number | string; reason: string }>): string {
  const first = unknown[0];
  return `the DMX occupancy of ${unknown.length} patched fixture(s) cannot be established (FID ${first.fid}: ${first.reason}), so free addresses cannot be proven`;
}

export function requireExclusive(v: Validator, exclusive: unknown): void {
  if (exclusive !== true) {
    v.fail(
      "exclusive must be true: patch changes need exclusive use of the console (nobody else editing the show while the tool runs). The tool's isolation check only detects other changes on a best-effort basis and cannot prevent them, and a committed patch change has no undo.",
    );
  }
}

// ---------------------------------------------------------------------------
// Session machinery
// ---------------------------------------------------------------------------

/**
 * What the operator can do about an open copy (live 2026-10-21). A session enters the copy from the command line,
 * never through the Patch menu, so no Patch window is open, and Menu > Patch only answers "Already in edit patch!".
 * ChangeDestination Root typed at the console commits the copy without a question; discarding needs the Patch menu's
 * exit dialog (KB-25), and no form without the menu is known.
 */
export const LEFT_OPEN_HELP =
  'the command line is inside the edit patch and no Patch window is open (Menu > Patch answers "Already in edit patch!"). ' +
  "To keep everything in the copy, type ChangeDestination Root at the console: it commits without a question. " +
  "No way to discard the copy without the Patch menu is known";
/** The pre-check's version: the copy may also be open because someone is in the Patch menu. */
export const COPY_OPEN_HELP =
  "if the Patch menu is open on a display, close it there (Save and Exit or Discard and Exit); otherwise an earlier session left it open: " +
  LEFT_OPEN_HELP;

const POLL_TRIES = 30;
const POLL_MS = 100;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Reply budget of an edit per console call it may make (a Set, an AddFixtures, a Delete), on top of the request
 * timeout. A patch_set of 22 readdresses on a large show (44 Sets with bridge 0.38.0, which unpatched every
 * readdressed fixture first) failed on 2026-10-21, probably because the edit outlived the 15 s request timeout
 * (not established: the per-Set time was not measured).
 */
export const EDIT_MS_PER_CALL = 500;

/** Ping timeouts while waiting for a busy bridge: short first, so a bridge that is back is seen quickly. */
const WAIT_PING_MS = [1_000, 2_000, 4_000, 8_000, 15_000];

/** How long to wait for the bridge after a request got no reply: four request timeouts, or the request's own budget. */
export const bridgeWaitMs = (t: number, requestMs = 0) => Math.max(4 * t, requestMs);

/**
 * After a request got no reply: wait, at most budgetMs, until the bridge answers a ping again. The bridge runs one request
 * at a time and cannot be interrupted, so while it answers nothing the console may still be working on that request.
 * Once a ping is answered nothing of this call is running any more: on one connection the bridge answers in order, and
 * a new connection is served only between requests. Pings are reads; nothing is resent.
 */
export async function waitForBridge(bridge: Gma3Bridge, budgetMs: number): Promise<StepResult> {
  const started = Date.now();
  let pings = 0;
  let last = "";
  for (;;) {
    const left = budgetMs - (Date.now() - started);
    if (left <= 0) break;
    const wait = Math.min(WAIT_PING_MS[Math.min(pings, WAIT_PING_MS.length - 1)], left);
    pings += 1;
    const sent = Date.now();
    try {
      await bridge.request("ping", {}, wait);
      return asRead({ name: "wait_bridge", status: "succeeded", op: "ping", detail: { answeredAfterMs: Date.now() - started, pings } });
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
      // Refused or dropped at once (no ping is waiting in the bridge): pause before the next one.
      const spent = Date.now() - sent;
      if (spent < wait) await sleep(Math.min(wait - spent, Math.max(0, budgetMs - (Date.now() - started))));
    }
  }
  return asRead({
    name: "wait_bridge",
    status: "unknown",
    op: "ping",
    error: `the bridge did not answer for ${Math.round(budgetMs / 1000)} s (last: ${last}); it may still be working on the request that got no reply (a bridge request cannot be interrupted)`,
    detail: { waitedMs: Date.now() - started, pings },
  });
}

async function readState(bridge: Gma3Bridge, t: number): Promise<PatchState> {
  return (await bridge.request("patch.state", {}, t)) as PatchState;
}

/** check_state: Root, copy closed, no modal. */
export async function checkStateStep(bridge: Gma3Bridge, t: number): Promise<StepResult> {
  try {
    const s = await readState(bridge, t);
    const problems: string[] = [];
    if (s.copyOpen) problems.push(`the patch copy is open: ${COPY_OPEN_HELP}`);
    else if (s.destination !== "Root") problems.push(`the command line destination is ${JSON.stringify(s.destination)}, not Root: ChangeDestination Root at the console first`);
    if (s.modal) problems.push(`a modal is open (${s.modal.name ?? s.modal.class ?? "unknown"}): close it at the console first`);
    if (problems.length) return asRead({ name: "check_state", status: "failed", op: "patch.state", error: problems.join("; "), detail: s });
    return asRead({ name: "check_state", status: "succeeded", op: "patch.state", detail: { destination: s.destination, stages: s.stages } });
  } catch (err) {
    return asRead(stepFromError("check_state", err, { op: "patch.state" }));
  }
}

/**
 * Poll patch.state until `pred` holds. `settled` explains a last state that will not change by waiting longer (the copy
 * open at another destination): the step then fails with that message instead of the timing one.
 */
async function waitStep(bridge: Gma3Bridge, name: string, t: number, pred: (s: PatchState) => boolean, what: string, settled?: (s: PatchState) => string | undefined): Promise<StepResult> {
  let last: PatchState | undefined;
  for (let i = 0; i < POLL_TRIES; i++) {
    try {
      last = await readState(bridge, t);
    } catch (err) {
      return asRead(stepFromError(name, err, { op: "patch.state" }));
    }
    if (pred(last)) return asRead({ name, status: "succeeded", op: "patch.state", detail: { destination: last.destination, copyOpen: last.copyOpen, polls: i + 1 } });
    await sleep(POLL_MS);
  }
  const why = last && settled?.(last);
  if (why) return asRead({ name, status: "failed", op: "patch.state", error: why, detail: last });
  return asRead({ name, status: "unknown", op: "patch.state", error: `${what} did not happen within ${(POLL_TRIES * POLL_MS) / 1000} s (CmdIndirect lands on a later frame)`, detail: last });
}

/**
 * What wait_copy waits for, from patch.enter's reply. A bridge from 0.45.0 names the stage's position (stageIndex), and
 * patch.state the stage whose Fixtures the command line is at, compared by address: a named stage's Fixtures reads
 * "Stage 1 'Main Floor'.Fixtures", never the "<name>.Fixtures" an older bridge expected (#98). An older bridge, and the
 * fixture-type pool (SU-03), are still compared by the exact destination text.
 */
export function copyArrival(entered: { expectDestination?: string; stageIndex?: number } | undefined): { at: (s: PatchState) => boolean; settled: (s: PatchState) => string | undefined } {
  const expectDest = entered?.expectDestination;
  const index = typeof entered?.stageIndex === "number" ? entered.stageIndex : undefined;
  const there = (s: PatchState) => (index !== undefined ? s.destinationStage?.index === index : expectDest === undefined || s.destination === expectDest);
  const expected = index !== undefined ? `${expectDest !== undefined ? JSON.stringify(expectDest) : "the Fixtures"} (stage ${index})` : JSON.stringify(expectDest);
  // An older bridge at a named stage's Fixtures: say why its text can never match.
  const oldBridge = (s: PatchState) => (index === undefined && expectDest?.endsWith(".Fixtures") && /^Stage \d+ '.*'\.Fixtures$/.test(s.destination ?? "") ? ` (a bridge before 0.45.0 expects "<name>.Fixtures", which a named stage never shows: install bridge 0.45.0)` : "");
  return {
    at: (s) => s.copyOpen && there(s),
    settled: (s) => (s.copyOpen && !there(s) ? `the patch copy is open, but the command line destination is ${JSON.stringify(s.destination)}, expected ${expected}${oldBridge(s)}` : undefined),
  };
}

/**
 * What a session's isolation check leaves out. excludeFids: the fixtures the call touches (both sides).
 * prefixOfLive: in FixtureTypes and AttributeDefinitions the copy's appended types, attributes and features (what an
 * import adds, SU-03) are left out; the bridge compares every other container and collection in full, so an
 * unrelated addition still differs. excludeGuidsLive: fixture types left
 * out of the live side, the type a removal deletes (fixture types are compared by identity, so the renumbering
 * that follows is not a difference). excludeTypesLive: the same type by its position and GUID; a bridge from 0.43.0
 * uses it instead, so another import of the same GDTF (same GUID) is still compared.
 */
interface IsolationSpec {
  excludeFids: number[];
  prefixOfLive?: boolean;
  excludeGuidsLive?: string[];
  excludeTypesLive?: Array<{ index: number; guid: string }>;
  /** false: fixtures are compared without their position in their list (a move renumbers the fixtures after the moved ones). */
  fixturePositions?: false;
  /**
   * Stage sessions (#97, bridge 0.48.0), by stage position per side: excludeStages leaves a stage out with its content
   * (one the session appended, copy side, or removed, live side); bareStages hashes a stage without its number and Name
   * but its content in full (a renamed stage, and the stages after a removed one, which move up a place).
   */
  stages?: { excludeLive?: number[]; excludeCopy?: number[]; bareLive?: number[]; bareCopy?: number[] };
}

/** Collections an import appends to (the bridge applies prefixOfLive only there either way). */
const PREFIX_COLLECTIONS = new Set(["FixtureTypes", "AttributeDefinitions"]);

/** Hashing time per fingerprint request on the console (bridge 0.51.0); the next request continues where it stopped. */
export const FP_PART_MS = 2_000;
/** Requests per collection and side before the check gives up as incomplete (about 30 min of hashing). */
const FP_MAX_PARTS = 900;
/** Reply timeout of one fingerprint part: the request timeout plus the part's hashing time. */
const fpPartTimeout = (t: number) => t + FP_PART_MS;

/**
 * One side of one collection. Since bridge 0.51.0 the bridge hashes for about FP_PART_MS per request and answers
 * done: false with a resume object until the collection is finished, so no request outlives the timeout on a large
 * show (an import's isolation check timed out after 15 s, presumably on FixtureTypes with 61 types, and the bridge
 * then did not answer for minutes, live 2026-10-21). An older bridge ignores budgetMs and answers in one request,
 * without `done`.
 */
async function fingerprintSide(bridge: Gma3Bridge, args: Record<string, unknown>, t: number): Promise<Fingerprint & { parts: number }> {
  let resume: unknown;
  for (let part = 1; part <= FP_MAX_PARTS; part++) {
    const res = (await bridge.request("patch.fingerprint", { ...args, budgetMs: FP_PART_MS, ...(resume !== undefined ? { resume } : {}) }, t)) as Fingerprint & { done?: boolean; resume?: unknown };
    if (res.done !== false) return { objects: res.objects, hash: res.hash, complete: res.complete, ...(res.reason ? { reason: res.reason } : {}), parts: part };
    if (res.resume === undefined || res.resume === null) return { objects: res.objects, hash: res.hash, complete: false, reason: "a part ended without a point to resume from", parts: part };
    resume = res.resume;
  }
  return { objects: 0, hash: 0, complete: false, reason: `not finished after ${FP_MAX_PARTS} requests`, parts: FP_MAX_PARTS };
}

async function fingerprints(bridge: Gma3Bridge, iso: IsolationSpec, t: number): Promise<{ equal: boolean; complete: boolean; mismatched: string[]; detail: Record<string, unknown> }> {
  const { excludeFids } = iso;
  const cols = (await bridge.request("patch.collections", {}, t)) as { copyOpen: boolean; live: string[]; copy: string[] | false };
  if (!cols.copyOpen || !Array.isArray(cols.copy)) return { equal: false, complete: false, mismatched: ["the copy is not open"], detail: { collections: cols } };
  // A part hashes for about FP_PART_MS. An older bridge hashes a whole collection in one request and gets the same
  // timeout: on a large show it needs bridge 0.51.0.
  const ft = fpPartTimeout(t);
  const mismatched: string[] = [];
  let complete = true;
  const reasons: string[] = [];
  const parts: Record<string, number> = {};
  if (JSON.stringify(cols.live) !== JSON.stringify(cols.copy)) mismatched.push(`collections differ: live ${cols.live.join(", ")} / copy ${cols.copy.join(", ")}`);
  const st = iso.stages;
  const stageArgs = (exclude: number[] | undefined, bare: number[] | undefined) => ({ ...(exclude?.length ? { excludeStages: exclude } : {}), ...(bare?.length ? { bareStages: bare } : {}) });
  for (const collection of cols.live) {
    const positions = iso.fixturePositions === false ? { fixturePositions: false } : {};
    const stagesLive = st && collection === "Stages" ? stageArgs(st.excludeLive, st.bareLive) : {};
    const stagesCopy = st && collection === "Stages" ? stageArgs(st.excludeCopy, st.bareCopy) : {};
    // Every part of a side resends the same arguments (fingerprintSide adds only budgetMs and resume).
    const live = await fingerprintSide(bridge, { side: "live", collection, excludeFids, ...positions, ...stagesLive, ...(iso.excludeGuidsLive?.length ? { excludeGuids: iso.excludeGuidsLive } : {}), ...(iso.excludeTypesLive?.length ? { excludeTypes: iso.excludeTypesLive } : {}) }, ft);
    const prefix = iso.prefixOfLive && PREFIX_COLLECTIONS.has(collection);
    const copy = await fingerprintSide(bridge, { side: "copy", collection, excludeFids, ...positions, ...stagesCopy, ...(prefix ? { prefixOfLive: true } : {}) }, ft);
    if (live.parts + copy.parts > 2) parts[collection] = live.parts + copy.parts;
    if (!live.complete || !copy.complete) {
      complete = false;
      reasons.push(`${collection}: ${live.reason ?? copy.reason ?? "incomplete"}`);
    } else if (live.objects !== copy.objects || live.hash !== copy.hash) mismatched.push(collection);
  }
  const leftOut = { ...(st ? { stages: st } : {}), ...(iso.prefixOfLive ? { prefixOfLive: true } : {}), ...(iso.excludeGuidsLive?.length ? { excludeGuidsLive: iso.excludeGuidsLive } : {}), ...(iso.excludeTypesLive?.length ? { excludeTypesLive: iso.excludeTypesLive } : {}), ...(iso.fixturePositions === false ? { fixturePositions: false } : {}) };
  return { equal: complete && mismatched.length === 0, complete, mismatched, detail: { collections: cols.live, excludeFids, ...leftOut, ...(Object.keys(parts).length ? { requests: parts } : {}), ...(reasons.length ? { incomplete: reasons } : {}) } };
}

async function isolationStep(bridge: Gma3Bridge, iso: IsolationSpec, t: number): Promise<StepResult> {
  try {
    const f = await fingerprints(bridge, iso, t);
    if (f.equal) return asRead({ name: "isolation_check", status: "succeeded", op: "patch.fingerprint", detail: f.detail });
    const why = !f.complete
      ? "the copy and the live patch could not be fingerprinted completely, so other changes cannot be ruled out"
      : `the copy differs from the live patch outside what this call changed (${f.mismatched.join(", ")}): someone else changed the show during the session`;
    return asRead({ name: "isolation_check", status: "failed", op: "patch.fingerprint", error: `${why}; nothing was committed`, detail: { ...f.detail, mismatched: f.mismatched } });
  } catch (err) {
    return asRead(stepFromError("isolation_check", err, { op: "patch.fingerprint" }));
  }
}

/**
 * After a session could not be finished: commit (leave) only when the copy provably equals the live patch
 * with nothing left out, i.e. holds no change at all. Otherwise leave it open for the operator.
 */
async function closeSession(bridge: Gma3Bridge, t: number): Promise<{ steps: StepResult[]; closed: boolean; leftOpen: boolean; verifiedUnchanged?: boolean; bridgeBusy?: boolean }> {
  const steps: StepResult[] = [];
  // A check that got no reply: wait until the bridge answers again, so the report says whether it is still busy.
  const waitIfNoReply = async (s: StepResult, requestMs: number): Promise<boolean> => {
    if (!isNoReply(s)) return true;
    const w = await waitForBridge(bridge, bridgeWaitMs(t, requestMs));
    steps.push(w);
    return w.status === "succeeded";
  };
  let state: PatchState;
  try {
    state = await readState(bridge, t);
  } catch (err) {
    const s = asRead(stepFromError("close_check", err, { op: "patch.state" }));
    steps.push(s);
    const answered = await waitIfNoReply(s, t);
    return { steps, closed: false, leftOpen: true, ...(answered ? {} : { bridgeBusy: true }) };
  }
  if (!state.copyOpen) {
    steps.push(asRead({ name: "close_check", status: "succeeded", op: "patch.state", detail: "the copy is not open; nothing to close" }));
    return { steps, closed: true, leftOpen: false };
  }
  let unchanged = false;
  try {
    const f = await fingerprints(bridge, { excludeFids: [] }, t);
    unchanged = f.equal;
    steps.push(asRead({ name: "close_check", status: unchanged ? "succeeded" : "failed", op: "patch.fingerprint", ...(unchanged ? {} : { error: "the copy holds changes (or could not be fingerprinted completely); it is left open for the operator" }), detail: { ...f.detail, mismatched: f.mismatched } }));
  } catch (err) {
    const s = asRead(stepFromError("close_check", err, { op: "patch.fingerprint" }));
    steps.push(s);
    if (!(await waitIfNoReply(s, fpPartTimeout(t)))) return { steps, closed: false, leftOpen: true, bridgeBusy: true };
  }
  if (!unchanged) return { steps, closed: false, leftOpen: true };
  try {
    await bridge.request("patch.commit", { exclusive: true }, t);
    steps.push({ name: "close", status: "succeeded", op: "patch.commit", detail: "the unchanged copy was closed (ChangeDestination Root)" });
  } catch (err) {
    steps.push(stepFromError("close", err, { op: "patch.commit" }));
    return { steps, closed: false, leftOpen: true };
  }
  const w = await waitStep(bridge, "wait_close", t, (s) => s.atRoot, "closing the copy");
  steps.push(w);
  return { steps, closed: w.status === "succeeded", leftOpen: w.status !== "succeeded", verifiedUnchanged: true };
}

export interface SessionSpec {
  operation: string;
  target: Record<string, unknown>;
  /** FIDs the call touches; left out of the isolation check. */
  touchedFids: number[];
  stage?: string;
  /** The tool's read-only pre-flight; a non-succeeded step stops the call before anything is sent. */
  preflight: () => Promise<StepResult>;
  /** Step name of the edit ("add", "set", "remove"). */
  editName: string;
  /** Extra patch.enter arguments (target "fixturetypes" for an import, SU-03). */
  enterArgs?: Record<string, unknown>;
  /** After a successful edit: wait until it has landed (an import lands a frame later). Not succeeded stops the session. */
  settle?: { name: string; run: (editDetail: unknown) => Promise<StepResult> };
  /** Receives the edit's reply when it succeeded. */
  onEdit?: (editDetail: unknown) => void;
  /** Isolation options beyond the touched FIDs, read after the edit (and settle) succeeded. */
  isolation?: () => Omit<IsolationSpec, "excludeFids">;
  /**
   * The edit inside the copy (patch.add / patch.set / patch.remove), built once the copy is open; `stage` is the stage
   * patch.enter entered. timeoutMs: how long to wait for its reply (default the request timeout); scale it with the
   * console calls the edit makes (EDIT_MS_PER_CALL).
   */
  edit?: (stage: string | undefined) => { op: string; args: Record<string, unknown>; timeoutMs?: number };
  /**
   * An edit of several steps instead of `edit` (gma3_patch_move: queued commands and a dialog, each step polled). Its
   * steps are reported in order; the first one that did not succeed stops the session, which then closes the copy only
   * when it provably holds no change. It cleans up its own leftovers (an open dialog) before returning.
   */
  runEdit?: (stage: string | undefined) => Promise<{ steps: StepResult[]; detail?: unknown; leaveOpen?: string }>;
  /** The edit step's detail as reported (the full reply still goes to onEdit and settle): leave out what the result repeats. */
  editDetail?: (detail: unknown) => unknown;
  /**
   * After an edit that got no reply, once the bridge answers again: read the copy (read-only) and say what it holds,
   * so the result tells the operator what is left in it. Never resends the edit.
   */
  inspectCopy?: () => Promise<{ step: StepResult; note?: string }>;
  /** Read-back after a commit. */
  readBack?: () => Promise<{ steps: StepResult[]; verification: Verification; extra?: Record<string, unknown> }>;
  verify: boolean;
  extra?: () => Record<string, unknown>;
}

const SESSION_STEPS = ["enter", "wait_copy", "<edit>", "<settle>", "isolation_check", "commit", "wait_commit"];
const sessionSteps = (editName: string, settleName: string | undefined, from: number) =>
  SESSION_STEPS.slice(from)
    .filter((n) => n !== "<settle>" || settleName !== undefined)
    .map((n) => (n === "<edit>" ? editName : n === "<settle>" ? (settleName as string) : n));

function skippedSteps(names: string[], because: string): StepResult[] {
  return names.map((name) => ({ name, status: "skipped" as const, error: `not attempted: ${because}` }));
}

export async function runSession(ctx: ToolContext, spec: SessionSpec): Promise<OperationResult> {
  return ctx.mutations.run(() => runSessionLocked(ctx, spec));
}

/**
 * runSession for a caller that already holds the mutation lock (the lock is not reentrant): a workflow that reads,
 * runs a session and writes again in one lock span (SU-08).
 */
export async function runSessionLocked(ctx: ToolContext, spec: SessionSpec): Promise<OperationResult> {
  const t = ctx.requestTimeoutMs;
  const bridge = ctx.bridge;
  return (async () => {
    const steps: StepResult[] = [];
    const finish = (outcome: ExecutionOutcome, summary: string, verification: Verification, extra: Record<string, unknown> = {}, readBackSteps: StepResult[] = []): OperationResult => {
      const r = buildResult({ operation: spec.operation, target: spec.target, steps, verification, summary, extra: { ...(spec.extra?.() ?? {}), ...extra } });
      r.outcome = outcome;
      r.steps.push(...readBackSteps);
      return r;
    };
    // Positions in SESSION_STEPS: 0 enter, 1 wait_copy, 2 edit, 3 settle, 4 isolation_check, 5 commit, 6 wait_commit.
    const planned = (from: number) => sessionSteps(spec.editName, spec.settle?.name, from);

    // Phase 1: read-only checks. Nothing is sent if any fails.
    const st = await checkStateStep(bridge, t);
    steps.push(st);
    if (st.status === "succeeded") steps.push(await spec.preflight());
    const badPre = steps.find((s) => s.status !== "succeeded");
    if (badPre) {
      steps.push(...skippedSteps(planned(0), "the request was refused before anything was sent"));
      return finish("failed", `${spec.operation} was not performed; nothing was sent to the console: ${badPre.error ?? badPre.name}.`, spec.verify ? unavailable("the request stopped before anything was sent") : notRequested(), { committed: false, copyLeftOpen: false });
    }

    // Phase 2: the session.
    let enter: StepResult;
    try {
      const res = await bridge.request("patch.enter", { exclusive: true, ...(spec.stage ? { stage: spec.stage } : {}), ...(spec.enterArgs ?? {}) }, t);
      enter = { name: "enter", status: "succeeded", op: "patch.enter", detail: res };
    } catch (err) {
      enter = stepFromError("enter", err, { op: "patch.enter" });
      if (err instanceof BridgeError && err.code && !err.dispatched) enter.error = `${enter.error} (code ${err.code})`;
    }
    steps.push(enter);
    if (enter.status === "failed") {
      steps.push(...skippedSteps(planned(1), "entering the patch copy was refused"));
      return finish("failed", `${spec.operation} was not performed: entering the patch copy was refused: ${enter.error}. The show is unchanged.`, spec.verify ? unavailable("nothing was changed") : notRequested(), { committed: false, copyLeftOpen: false });
    }
    const entered = enter.detail as { expectDestination?: string; stageIndex?: number; stage?: string } | undefined;
    const arrival = copyArrival(entered);
    const wc = enter.status === "succeeded"
      ? await waitStep(bridge, "wait_copy", t, arrival.at, "opening the patch copy", arrival.settled)
      : asRead({ name: "wait_copy", status: "unknown", op: "patch.state", error: "the enter request got no reply" } as StepResult);
    steps.push(wc);

    const notCommitted = () => (spec.verify ? unavailable("nothing was committed") : notRequested());

    // A request that got no reply: the bridge runs one request at a time and cannot interrupt it, so the console may
    // still be working on it. Wait (bounded) until the bridge answers again before deciding or reporting anything.
    const waitAfterNoReply = async (step: StepResult, requestMs: number): Promise<StepResult | undefined> => {
      if (!isNoReply(step)) return undefined;
      const w = await waitForBridge(bridge, bridgeWaitMs(t, requestMs));
      steps.push(w);
      return w;
    };
    const answeredAfter = (w: StepResult | undefined) =>
      w?.status === "succeeded" ? `; the bridge answered again after ${Math.round(((w.detail as { answeredAfterMs: number }).answeredAfterMs ?? 0) / 1000)} s` : "";
    // The bridge did not answer again: nothing more is sent (the copy cannot be checked or closed).
    const stillBusy = (what: string, remaining: string[], copyOpen: true | "unknown"): OperationResult => {
      steps.push(...skippedSteps(remaining, "the bridge did not answer again"));
      const copy = copyOpen === true ? "THE PATCH COPY IS STILL OPEN and may hold part of this call's change" : "The patch copy may be open";
      return finish("unknown", `${spec.operation} was not completed: ${what} got no reply and the bridge has not answered since (it runs one request at a time and cannot be interrupted, so the console is probably still working on it). Nothing was committed. ${copy}. Once gma3_status answers again, check the patch state; if the copy is open: ${LEFT_OPEN_HELP}.`, notCommitted(), { committed: false, copyLeftOpen: copyOpen });
    };

    // Abort path: close the copy only if it provably holds no change. unchangedIsFailure: the outcome is "failed"
    // when the copy was verified unchanged and closed (the call provably changed nothing).
    const abort = async (outcome: ExecutionOutcome, reason: string, remaining: string[], unchangedIsFailure = false): Promise<OperationResult> => {
      steps.push(...skippedSteps(remaining, reason));
      const c = await closeSession(bridge, t);
      steps.push(...c.steps);
      const state = c.closed
        ? "the patch copy was closed again without changes; the show is unchanged"
        : c.bridgeBusy
          ? `the bridge stopped answering while the copy was checked, so THE PATCH COPY WAS LEFT OPEN (it may hold this call's change). Once gma3_status answers again: ${LEFT_OPEN_HELP}`
          : `THE PATCH COPY WAS LEFT OPEN (it may hold this call's change): ${LEFT_OPEN_HELP}`;
      const out = unchangedIsFailure && c.closed && c.verifiedUnchanged ? "failed" : outcome;
      return finish(out, `${spec.operation} was not completed: ${reason}. ${state}.`, notCommitted(), { committed: false, copyLeftOpen: c.leftOpen });
    };

    if (wc.status !== "succeeded") {
      if (wc.status === "failed") return abort("failed", `${wc.error}`, planned(2));
      const w = await waitAfterNoReply(enter.status === "unknown" ? enter : wc, t);
      if (w && w.status !== "succeeded") return stillBusy(enter.status === "unknown" ? "entering the patch copy" : "reading the patch state", planned(2), "unknown");
      return abort("unknown", `the patch copy did not open as expected (${wc.error ?? wc.status})${answeredAfter(w)}`, planned(2));
    }

    let editReply: unknown;
    if (spec.runEdit) {
      const r = await spec.runEdit(entered?.stage);
      steps.push(...r.steps);
      editReply = r.detail;
      const badEdit = r.steps.find((s) => s.status !== "succeeded");
      if (r.leaveOpen) {
        // The edit says the copy must not be closed (a dialog may still be open): leave it, and say so.
        steps.push(...skippedSteps(planned(3), r.leaveOpen));
        return finish("unknown", `${spec.operation} was not completed: ${r.leaveOpen}. THE PATCH COPY WAS LEFT OPEN: ${LEFT_OPEN_HELP}.`, notCommitted(), { committed: false, copyLeftOpen: true });
      }
      if (badEdit || r.steps.length === 0) {
        const status = badEdit?.status ?? "failed";
        return abort(status === "unknown" ? "unknown" : "failed", `the ${badEdit?.name ?? spec.editName} step ${status === "unknown" ? "got no reply or did not finish" : status === "skipped" ? "was not attempted" : "was refused"}: ${badEdit?.error ?? "no step ran"}`, planned(3));
      }
    } else {
      if (!spec.edit) throw new Error(`${spec.operation}: a session needs edit or runEdit`);
      const edit = spec.edit(entered?.stage);
      const editMs = edit.timeoutMs ?? t;
      let editStep: StepResult;
      try {
        const res = await bridge.request(edit.op, { exclusive: true, ...edit.args }, editMs);
        editStep = { name: spec.editName, status: "succeeded", op: edit.op, detail: res };
      } catch (err) {
        editStep = stepFromError(spec.editName, err, { op: edit.op });
        if (err instanceof BridgeError && err.detail !== undefined) editStep.detail = err.detail;
      }
      editReply = editStep.detail;
      if (spec.editDetail && editStep.status === "succeeded") editStep.detail = spec.editDetail(editReply);
      steps.push(editStep);
      if (editStep.status !== "succeeded") {
        if (editStep.status !== "unknown") return abort("failed", `the ${spec.editName} step was refused: ${editStep.error}`, planned(3));
        const w = await waitAfterNoReply(editStep, editMs);
        if (w && w.status !== "succeeded") return stillBusy(`the ${spec.editName} step (allowed ${Math.round(editMs / 1000)} s)`, planned(3), true);
        let note = "";
        if (w && spec.inspectCopy) {
          const ins = await spec.inspectCopy();
          steps.push(ins.step);
          if (ins.note) note = `. ${ins.note}`;
        }
        // Without a settle step the edit is synchronous: once the bridge answers it is over, and an unchanged copy
        // proves it changed nothing. An import lands a frame later, so its copy is not proof.
        return abort("unknown", `the ${spec.editName} step got no reply within ${Math.round(editMs / 1000)} s (it was not resent)${answeredAfter(w)}${note}`, planned(3), w !== undefined && !spec.settle);
      }
    }
    spec.onEdit?.(editReply);
    if (spec.settle) {
      const st = await spec.settle.run(editReply);
      steps.push(st);
      if (st.status !== "succeeded") {
        const w = await waitAfterNoReply(st, t);
        if (w && w.status !== "succeeded") return stillBusy(`the ${spec.settle.name} step`, planned(4), true);
        return abort(st.status === "unknown" ? "unknown" : "failed", `the ${spec.settle.name} step ${st.status}: ${st.error ?? ""}${answeredAfter(w)}`, planned(4));
      }
    }

    const iso = await isolationStep(bridge, { excludeFids: spec.touchedFids, ...(spec.isolation?.() ?? {}) }, t);
    steps.push(iso);
    if (iso.status !== "succeeded") {
      // A fingerprint request is a read: its edit is done. Wait for the bridge only so the report is accurate and
      // nothing more is queued behind a busy console; the check is not repeated and nothing is committed.
      const w = await waitAfterNoReply(iso, fpPartTimeout(t));
      steps.push(...skippedSteps(["commit", "wait_commit"], "the isolation check did not pass"));
      const busy = w && w.status !== "succeeded" ? "; the bridge has not answered since (the console is probably still reading the patch; once gma3_status answers again, resolve the copy)" : answeredAfter(w);
      const what = isNoReply(iso) ? `the isolation check got no reply (${iso.error})${busy}; nothing was committed` : iso.error;
      return finish("failed", `${spec.operation} was not committed: ${what}. THE PATCH COPY WAS LEFT OPEN with this call's change in it: ${LEFT_OPEN_HELP}.`, notCommitted(), { committed: false, copyLeftOpen: true });
    }

    let commit: StepResult;
    try {
      const res = await bridge.request("patch.commit", { exclusive: true }, t);
      commit = { name: "commit", status: "succeeded", op: "patch.commit", detail: res };
    } catch (err) {
      commit = stepFromError("commit", err, { op: "patch.commit" });
    }
    steps.push(commit);
    if (commit.status !== "succeeded") {
      steps.push(...skippedSteps(["wait_commit"], "the commit was not confirmed"));
      return finish(commit.status === "unknown" ? "unknown" : "failed", `${spec.operation}: the commit ${commit.status === "unknown" ? "got no reply; whether the change is live is unknown" : `was refused: ${commit.error}`}. The patch copy may still be open: check patch.state / the console.`, spec.verify ? unavailable("the commit was not confirmed") : notRequested(), { committed: commit.status === "unknown" ? "unknown" : false, copyLeftOpen: true });
    }
    const wcm = await waitStep(bridge, "wait_commit", t, (s) => s.atRoot, "the commit (ChangeDestination Root)");
    steps.push(wcm);
    if (wcm.status !== "succeeded") {
      return finish("unknown", `${spec.operation}: the commit was queued but the console did not report the copy closed; whether the change is live is unknown. Check gma3_patch_list and the console.`, spec.verify ? unavailable("the commit was not confirmed") : notRequested(), { committed: "unknown", copyLeftOpen: "unknown" });
    }

    // Phase 3: read-back.
    let verification: Verification = notRequested();
    const rbSteps: StepResult[] = [];
    let rbExtra: Record<string, unknown> = {};
    if (spec.verify && spec.readBack) {
      const rb = await spec.readBack();
      rbSteps.push(...rb.steps);
      verification = rb.verification;
      rbExtra = rb.extra ?? {};
    }
    const verified = verification.status === "matched" ? " Read-back matched." : verification.status === "mismatched" ? ` Read-back MISMATCHED: ${verification.detail}` : verification.status === "unavailable" ? ` Read-back unavailable: ${verification.detail}` : "";
    return finish("succeeded", `${spec.operation} succeeded and was committed (a committed patch change has no undo).${verified}`, verification, { committed: true, copyLeftOpen: false, ...rbExtra }, rbSteps);
  })();
}

/**
 * The rows of the requested FIDs, reading every page of patch.list over their FID range. Throws when the
 * listing ends before its reported total, so a fixture is never reported absent from an incomplete read.
 */
export async function listFids(bridge: Gma3Bridge, fids: number[], t: number, side?: "copy"): Promise<Map<number, FixtureRow>> {
  const want = new Set(fids);
  const found = new Map<number, FixtureRow>();
  const from = Math.min(...fids);
  const to = Math.max(...fids);
  let offset = 0;
  let total = Number.POSITIVE_INFINITY;
  while (offset < total) {
    const res = (await bridge.request("patch.list", { fromFid: from, toFid: to, limit: 2000, offset, ...(side ? { side } : {}) }, t)) as { total?: number; fixtures?: FixtureRow[] };
    const rows = res.fixtures ?? [];
    if (typeof res.total !== "number") throw new Error("patch.list answered without a total; the read-back cannot tell a missing fixture from an incomplete listing");
    total = res.total;
    for (const r of rows) if (typeof r.fid === "number" && want.has(r.fid)) found.set(r.fid, r);
    if (rows.length === 0) break;
    offset += rows.length;
  }
  if (offset < total) throw new Error(`patch.list stopped after ${offset} of ${total} fixtures; the read-back is incomplete`);
  return found;
}

// ---------------------------------------------------------------------------
// gma3_patch_add
// ---------------------------------------------------------------------------

interface AddArgs {
  type: number | string;
  mode: number | string;
  fid: number;
  count?: number;
  name?: string;
  address?: string;
  findFreeFrom?: string;
  stage?: string;
  exclusive?: boolean;
  verify?: boolean;
  detail?: boolean;
}

/** Address of fixture i of a consecutive block. */
export function blockAddress(start: string, footprint: number, i: number): string {
  const [u, a] = start.split(".").map(Number);
  const abs = (u - 1) * 512 + (a - 1) + i * footprint;
  return `${Math.floor(abs / 512) + 1}.${String((abs % 512) + 1).padStart(3, "0")}`;
}

/** Fixture types whose cells are commonly laid out per install (string lights, tapes, pixel strands; SU-08). */
export const FREE_LAYOUT_HINT = /festoon|string|strand|tape|strip|garland|bulb|pixel ?(rope|line|dot)|dot ?string/i;

export async function patchAdd(ctx: ToolContext, raw: AddArgs): Promise<OperationResult> {
  const op = "patch_add";
  const v = new Validator();
  const type = v.check(() => numberOrName("type", raw.type));
  const mode = v.check(() => numberOrName("mode", raw.mode));
  const fid = v.check(() => fidNumber("fid", raw.fid));
  const count = v.check(() => finiteNumber("count", raw.count ?? 1, { integer: true, min: 1, max: MAX_COUNT })) ?? 1;
  const name = v.check(() => objectName("name", raw.name, { optional: true }));
  const address = v.check(() => dmxAddress("address", raw.address, { optional: true }));
  const findFreeFrom = v.check(() => dmxAddress("findFreeFrom", raw.findFreeFrom, { optional: true }));
  if (address !== undefined && findFreeFrom !== undefined) v.fail("give address or findFreeFrom, not both");
  const stage = v.check(() => objectName("stage", raw.stage, { optional: true }));
  requireExclusive(v, raw.exclusive);
  const verify = raw.verify !== false;
  const target: Record<string, unknown> = { type: raw.type, mode: raw.mode, fid: raw.fid, count: raw.count ?? 1 };
  if (!v.ok || type === undefined || mode === undefined || fid === undefined) return validationFailure(op, target, v.errors);
  const t = ctx.requestTimeoutMs;
  let resolvedAddress: string | undefined = address;
  let footprint = 0;
  let modeName: string | undefined;
  let checkDetail: unknown;
  const fids = Array.from({ length: count }, (_, i) => fid + i);

  const result = await runSession(ctx, {
    operation: op,
    target,
    touchedFids: fids,
    stage,
    verify,
    preflight: async () => {
      try {
        const add: Record<string, unknown> = { type, mode, fid, count };
        if (address) add.address = address;
        if (findFreeFrom) add.findFreeFrom = findFreeFrom;
        const c = (await ctx.bridge.request("patch.check", { add }, t)) as {
          fidFree: boolean;
          singleBreak: boolean;
          dmxFree?: boolean;
          conflicts?: unknown[];
          occupancyUnknown?: Array<{ fid: number | string; reason: string }>;
          suggested?: string | false;
          suggestedFree?: boolean;
          mode: { name: string; footprint?: number };
          type: { no: number; name: string };
        };
        checkDetail = c;
        footprint = c.mode.footprint ?? 0;
        modeName = c.mode.name;
        const problems: string[] = [];
        if (!c.singleBreak) problems.push(`DMX mode ${c.mode.name} has more than one DMX break; multi-break modes are not supported`);
        if (!c.fidFree) problems.push(`FID ${fid}${count > 1 ? `..${fid + count - 1}` : ""} is not free`);
        if ((address || findFreeFrom) && c.occupancyUnknown?.length) problems.push(occupancyMessage(c.occupancyUnknown));
        else if (address && !c.dmxFree) problems.push(`${address} for ${count} fixture(s) of ${footprint} channels is not free: ${JSON.stringify(c.conflicts ?? [])}`);
        if (findFreeFrom) {
          if (!c.suggested || !c.suggestedFree) problems.push(`no free block of ${count} x ${footprint} channels was found from ${findFreeFrom} inside one universe`);
          else resolvedAddress = c.suggested;
        }
        if (problems.length) return asRead({ name: "check_add", status: "failed", op: "patch.check", error: problems.join("; "), detail: c });
        return asRead({ name: "check_add", status: "succeeded", op: "patch.check", detail: { ...c, address: resolvedAddress ?? null } });
      } catch (err) {
        const s = asRead(stepFromError("check_add", err, { op: "patch.check" }));
        if (err instanceof BridgeError && /unknown op/.test(err.message)) s.error = `${s.error}: the console runs an older bridge plugin without the patch ops (bridge 0.19.0); update the plugin`;
        return s;
      }
    },
    editName: "add",
    // AddFixtures, then a check and possibly a Delete per fixture.
    edit: (entered) => ({ op: "patch.add", args: { stage: entered ?? stage, type, mode, fid, count, ...(name ? { name } : {}), ...(resolvedAddress ? { address: resolvedAddress } : {}) }, timeoutMs: t + EDIT_MS_PER_CALL * 3 * count }),
    inspectCopy: async () => {
      try {
        const rows = await listFids(ctx.bridge, fids, t, "copy");
        const present = fids.filter((f) => rows.has(f));
        const note = present.length === 0 ? "Read in the copy afterwards: none of the fixtures is in it" : `Read in the copy afterwards: ${present.length} of ${count} fixture(s) are in it (FIDs ${present.join(", ")})`;
        return { step: asRead({ name: "inspect_copy", status: "succeeded", op: "patch.list", detail: { side: "copy", present } }), note };
      } catch (err) {
        return { step: asRead(stepFromError("inspect_copy", err, { op: "patch.list" })) };
      }
    },
    extra: () => ({ address: resolvedAddress ?? null, footprint, check: checkDetail }),
    readBack: async () => {
      try {
        const byFid = await listFids(ctx.bridge, fids, t);
        const rows = fids.map((f) => byFid.get(f)).filter((r): r is FixtureRow => r !== undefined);
        // The rows are in the result once (fixtures); the step and the verification carry what was compared.
        const step: StepResult = asRead({ name: "read_back", status: "succeeded", op: "patch.list", detail: { found: rows.length } });
        const actual = rows.map((r) => ({ fid: r.fid, patch: patchText(r), name: r.name, mode: r.mode }));
        const mismatches: string[] = [];
        const expected = fids.map((f, i) => ({ fid: f, patch: resolvedAddress ? blockAddress(resolvedAddress, footprint, i) : "", ...(name ? { name } : {}) }));
        for (const e of expected) {
          const r = byFid.get(e.fid);
          if (!r) {
            mismatches.push(`FID ${e.fid} is not in the patch`);
            continue;
          }
          if (patchText(r) !== e.patch) mismatches.push(`FID ${e.fid}: patch ${JSON.stringify(patchText(r))}, expected ${JSON.stringify(e.patch)}`);
          if (e.name !== undefined && r.name !== e.name) mismatches.push(`FID ${e.fid}: name ${JSON.stringify(r.name)}, expected ${JSON.stringify(e.name)}`);
          if (modeName && r.mode && !String(r.mode).endsWith(modeName)) mismatches.push(`FID ${e.fid}: mode ${JSON.stringify(r.mode)}, expected ${JSON.stringify(modeName)}`);
        }
        const checked = `FIDs ${fid}..${fid + count - 1}: present, patch addresses${name ? ", names" : ""} and mode`;
        return {
          steps: [step],
          verification: mismatches.length ? { status: "mismatched", checked, expected, actual, detail: mismatches.join("; ") } : { status: "matched", checked, expected, actual },
          extra: { fixtures: rows },
        };
      } catch (err) {
        return { steps: [asRead(stepFromError("read_back", err, { op: "patch.list" }))], verification: unavailable("the patch could not be read back") };
      }
    },
  });
  // SU-08: fixtures with cells share their type's cell layout. For string lights and similar, ask at insert time.
  const rows = (result as unknown as { fixtures?: FixtureRow[] }).fixtures ?? [];
  const cells = rows.find((r) => typeof (r as { cells?: unknown }).cells === "number" && ((r as { cells?: number }).cells ?? 0) > 0) as (FixtureRow & { cells?: number }) | undefined;
  if (cells) {
    const typeName = String(cells.type ?? "");
    const flexible = FREE_LAYOUT_HINT.test(typeName);
    (result as unknown as Record<string, unknown>).cellLayout = {
      cells: cells.cells,
      shared: `the ${cells.cells} cells' positions come from the fixture type ${typeName} / ${modeName ?? cells.mode}: every fixture of that type and mode shares one cell layout (each fixture can still be placed, rotated and mirrored as a whole with gma3_place_fixtures)`,
      ...(flexible
        ? { ask: `${typeName} looks like a fixture whose cells are laid out per install (string lights, tape, pixel strands). Ask the user: should these fixtures share one cell layout, or should each (or some) get its own? A shared layout is set with gma3_layout_cells scope "shared"; an own layout with scope "own" (a copy of the type for those fixtures).` }
        : {}),
    };
  }
  // #100: a block of fixtures on a clean success: per fixture its FID, name and address instead of every row.
  if (count === 1) return result;
  const c = checkDetail as { type?: unknown; mode?: unknown } | undefined;
  // Without a read-back (verify: false): the name asked for (the bridge gives each fixture of the block that same
  // name), else the console's own name from patch.add's reply (`created`, read in the copy right after AddFixtures),
  // and the block address, which the bridge verified exactly in the copy before replying.
  const created = new Map((((result.steps.find((st) => st.name === "add")?.detail as { created?: FixtureRow[] } | undefined)?.created) ?? []).map((r) => [r.fid, r]));
  return compactItems(result, raw.detail === true, {
    set: { check: { type: c?.type, mode: c?.mode } },
    drop: ["fixtures"],
    items: rows.length
      ? rows.map((r) => ({ fid: r.fid, name: r.name, address: r.patch ?? "" }))
      : fids.map((f, i) => {
          const n = name ?? created.get(f)?.name;
          return { fid: f, ...(n !== undefined ? { name: n } : {}), address: resolvedAddress ? blockAddress(resolvedAddress, footprint, i) : "" };
        }),
    hint: "detail: true returns every step's detail, the pre-check and the read-back rows",
  });
}

// ---------------------------------------------------------------------------
// gma3_patch_set
// ---------------------------------------------------------------------------

interface EditArg {
  fid: number;
  address?: string;
  unpatch?: boolean;
  name?: string;
}

interface SetArgs {
  edits: EditArg[];
  exclusive?: boolean;
  verify?: boolean;
  detail?: boolean;
}

export async function patchSet(ctx: ToolContext, raw: SetArgs): Promise<OperationResult> {
  const op = "patch_set";
  const v = new Validator();
  const edits: Array<{ fid: number; address?: string; name?: string }> = [];
  if (!Array.isArray(raw.edits) || raw.edits.length === 0) v.fail("edits must be a non-empty list");
  else if (raw.edits.length > MAX_COUNT) v.fail(`at most ${MAX_COUNT} edits per call`);
  else {
    const seen = new Set<number>();
    raw.edits.forEach((e, i) => {
      const fid = v.check(() => fidNumber(`edits[${i}].fid`, e?.fid));
      if (fid !== undefined && seen.has(fid)) v.fail(`FID ${fid} appears twice in edits`);
      if (fid !== undefined) seen.add(fid);
      if (e?.address !== undefined && e?.unpatch === true) v.fail(`edits[${i}]: give address or unpatch, not both`);
      const address = e?.unpatch === true ? "" : v.check(() => dmxAddress(`edits[${i}].address`, e?.address, { optional: true }));
      const name = v.check(() => objectName(`edits[${i}].name`, e?.name, { optional: true }));
      if (address === undefined && name === undefined) v.fail(`edits[${i}] changes nothing: give address, unpatch: true and/or name`);
      if (fid !== undefined) edits.push({ fid, ...(address !== undefined ? { address } : {}), ...(name !== undefined ? { name } : {}) });
    });
  }
  requireExclusive(v, raw.exclusive);
  const verify = raw.verify !== false;
  const target: Record<string, unknown> = { edits: raw.edits };
  if (!v.ok) return validationFailure(op, target, v.errors);
  const t = ctx.requestTimeoutMs;
  let before: FixtureRow[] | Array<{ fid: number; exists: false }> | undefined;
  const breaksOf = new Map<number, number>();

  const result = await runSession(ctx, {
    operation: op,
    target,
    touchedFids: edits.map((e) => e.fid),
    verify,
    preflight: async () => {
      try {
        const c = (await ctx.bridge.request("patch.check", { edits }, t)) as { edits: Array<{ fid: number; exists: boolean; singleBreak?: boolean; current?: FixtureRow }>; conflicts: unknown[]; occupancyUnknown?: Array<{ fid: number | string; reason: string }> };
        before = c.edits.map((e) => e.current ?? { fid: e.fid, exists: false as const }) as typeof before;
        for (const e of c.edits) breaksOf.set(e.fid, e.current?.breaks?.length ?? 1);
        const problems: string[] = [];
        for (const e of c.edits) {
          if (!e.exists) problems.push(`no fixture with FID ${e.fid}`);
          // singleBreak is reported for a new address only: unpatching and renaming a multi-break fixture are supported.
          else if (e.singleBreak === false) problems.push(`FID ${e.fid} uses a multi-break mode; readdressing it is not supported (unpatch: true and name are)`);
        }
        if (c.conflicts.length) problems.push(`the new addresses overlap patched fixtures: ${JSON.stringify(c.conflicts)}`);
        if (edits.some((e) => e.address !== undefined && e.address !== "") && c.occupancyUnknown?.length) problems.push(occupancyMessage(c.occupancyUnknown));
        // The current rows are in the result once, as `before`.
        const detail = { ...c, edits: c.edits.map(({ current: _current, ...rest }) => rest) };
        if (problems.length) return asRead({ name: "check_edits", status: "failed", op: "patch.check", error: problems.join("; "), detail });
        return asRead({ name: "check_edits", status: "succeeded", op: "patch.check", detail });
      } catch (err) {
        return asRead(stepFromError("check_edits", err, { op: "patch.check" }));
      }
    },
    editName: "set",
    // Per edit: unpatching (one Set per patched break) and patching; one Set for a name. Doubled: on a problem the
    // bridge restores every change of the call.
    edit: () => {
      const calls = edits.reduce((n, e) => n + (e.address !== undefined ? 1 + Math.max(1, breaksOf.get(e.fid) ?? 1) : 0) + (e.name !== undefined ? 1 : 0), 0);
      return { op: "patch.set", args: { edits }, timeoutMs: t + EDIT_MS_PER_CALL * 2 * calls };
    },
    editDetail: (detail) => {
      const d = detail as { edits?: Array<{ fid: number; before?: unknown; after?: FixtureRow }> } | undefined;
      if (!d || !Array.isArray(d.edits)) return detail;
      return { ...d, edits: d.edits.map((e) => ({ fid: e.fid, before: e.before, after: e.after ? { patch: patchText(e.after), name: e.after.name } : undefined })) };
    },
    inspectCopy: async () => {
      try {
        const rows = await listFids(ctx.bridge, edits.map((e) => e.fid), t, "copy");
        const prev = new Map(((before ?? []) as FixtureRow[]).map((r) => [r.fid, r]));
        const done: number[] = [];
        const previous: number[] = [];
        const other: Array<{ fid: number; patch?: string; name?: string }> = [];
        for (const e of edits) {
          const r = rows.get(e.fid);
          const p = prev.get(e.fid);
          const is = (x: FixtureRow | undefined) => x !== undefined && (e.address === undefined || patchText(x) === e.address) && (e.name === undefined || x.name === e.name);
          const was = r !== undefined && p !== undefined && patchText(r) === patchText(p) && r.name === p.name;
          if (is(r)) done.push(e.fid);
          else if (was) previous.push(e.fid);
          else other.push({ fid: e.fid, ...(r ? { patch: patchText(r), name: r.name } : {}) });
        }
        const parts = [
          done.length ? `as requested: FID ${done.join(", ")}` : "",
          previous.length ? `as before the call: FID ${previous.join(", ")}` : "",
          other.length ? `neither: ${other.map((o) => `FID ${o.fid}${o.patch !== undefined ? ` at ${JSON.stringify(o.patch)}` : " missing"}`).join(", ")}` : "",
        ].filter(Boolean);
        return { step: asRead({ name: "inspect_copy", status: "succeeded", op: "patch.list", detail: { side: "copy", requested: done, previous, other } }), note: `Read in the copy afterwards: ${parts.join("; ")}` };
      } catch (err) {
        return { step: asRead(stepFromError("inspect_copy", err, { op: "patch.list" })) };
      }
    },
    extra: () => ({ before }),
    readBack: async () => {
      try {
        const byFid = await listFids(ctx.bridge, edits.map((e) => e.fid), t);
        const mismatches: string[] = [];
        const after: FixtureRow[] = [];
        for (const e of edits) {
          const r = byFid.get(e.fid);
          if (!r) {
            mismatches.push(`FID ${e.fid} is not in the patch`);
            continue;
          }
          after.push(r);
          if (e.address !== undefined && patchText(r) !== e.address) mismatches.push(`FID ${e.fid}: patch ${JSON.stringify(patchText(r))}, expected ${JSON.stringify(e.address)}`);
          if (e.name !== undefined && r.name !== e.name) mismatches.push(`FID ${e.fid}: name ${JSON.stringify(r.name)}, expected ${JSON.stringify(e.name)}`);
        }
        const checked = "each edited fixture's patch address and/or name";
        // The full rows are in the result once (after); the verification carries what was compared.
        const actual = after.map((r) => ({ fid: r.fid, patch: patchText(r), name: r.name }));
        return {
          steps: [asRead({ name: "read_back", status: "succeeded", op: "patch.list", detail: { found: after.length } })],
          verification: mismatches.length ? { status: "mismatched", checked, expected: edits, actual, detail: mismatches.join("; ") } : { status: "matched", checked, expected: edits, actual },
          extra: { after },
        };
      } catch (err) {
        return { steps: [asRead(stepFromError("read_back", err, { op: "patch.list" }))], verification: unavailable("the patch could not be read back") };
      }
    },
  });
  // #100: on a clean success, per edit the FID and [before, after] of what it changed instead of every fixture's rows.
  const was = new Map(((before as FixtureRow[] | undefined) ?? []).map((r) => [r.fid, r]));
  const now = new Map(((result.after as FixtureRow[] | undefined) ?? []).map((r) => [r.fid, r]));
  return compactItems(result, raw.detail === true, {
    set: { target: { edits: edits.length } },
    drop: ["before", "after"],
    items: edits.map((e) => {
      const b = was.get(e.fid);
      const a = now.get(e.fid);
      return {
        fid: e.fid,
        ...(e.address !== undefined ? { address: [b?.patch ?? "", a ? (a.patch ?? "") : e.address] } : {}),
        ...(e.name !== undefined ? { name: [b?.name ?? null, a ? a.name : e.name] } : {}),
      };
    }),
    hint: "detail: true returns the edits, every step's detail, the fixtures before and the read-back rows",
  });
}

// ---------------------------------------------------------------------------
// gma3_patch_remove
// ---------------------------------------------------------------------------

interface RemoveArgs {
  fids: number[];
  exclusive?: boolean;
  verify?: boolean;
}

export async function patchRemove(ctx: ToolContext, raw: RemoveArgs): Promise<OperationResult> {
  const op = "patch_remove";
  const v = new Validator();
  const fids: number[] = [];
  if (!Array.isArray(raw.fids) || raw.fids.length === 0) v.fail("fids must be a non-empty list");
  else if (raw.fids.length > MAX_COUNT) v.fail(`at most ${MAX_COUNT} fixtures per call`);
  else
    raw.fids.forEach((f, i) => {
      const fid = v.check(() => fidNumber(`fids[${i}]`, f));
      if (fid !== undefined && fids.includes(fid)) v.fail(`FID ${fid} appears twice`);
      else if (fid !== undefined) fids.push(fid);
    });
  requireExclusive(v, raw.exclusive);
  const verify = raw.verify !== false;
  const target: Record<string, unknown> = { fids: raw.fids };
  if (!v.ok) return validationFailure(op, target, v.errors);
  const t = ctx.requestTimeoutMs;
  let removed: unknown;

  return runSession(ctx, {
    operation: op,
    target,
    touchedFids: fids,
    verify,
    preflight: async () => {
      try {
        const c = (await ctx.bridge.request("patch.check", { fids }, t)) as { fixtures: Array<{ fid: number; exists: boolean; current?: FixtureRow }> };
        removed = c.fixtures.map((f) => f.current ?? { fid: f.fid, exists: false });
        const problems: string[] = [];
        for (const f of c.fixtures) {
          if (!f.exists) problems.push(`no fixture with FID ${f.fid}`);
          else if ((f.current?.subfixtures ?? 0) > 0) problems.push(`FID ${f.fid} has ${f.current?.subfixtures} sub-fixture(s); removing it is not supported`);
        }
        // The current rows are in the result once, as `removed`.
        const detail = { fixtures: c.fixtures.map((f) => ({ fid: f.fid, exists: f.exists })) };
        if (problems.length) return asRead({ name: "check_fixtures", status: "failed", op: "patch.check", error: problems.join("; "), detail });
        return asRead({ name: "check_fixtures", status: "succeeded", op: "patch.check", detail });
      } catch (err) {
        return asRead(stepFromError("check_fixtures", err, { op: "patch.check" }));
      }
    },
    editName: "remove",
    // One Delete per fixture.
    edit: () => ({ op: "patch.remove", args: { fids }, timeoutMs: t + EDIT_MS_PER_CALL * fids.length }),
    inspectCopy: async () => {
      try {
        const rows = await listFids(ctx.bridge, fids, t, "copy");
        const still = fids.filter((f) => rows.has(f));
        const note = still.length === 0 ? "Read in the copy afterwards: every fixture is gone from it" : `Read in the copy afterwards: FID ${still.join(", ")} still in it`;
        return { step: asRead({ name: "inspect_copy", status: "succeeded", op: "patch.list", detail: { side: "copy", stillPresent: still } }), note };
      } catch (err) {
        return { step: asRead(stepFromError("inspect_copy", err, { op: "patch.list" })) };
      }
    },
    extra: () => ({ removed }),
    readBack: async () => {
      try {
        const still = [...(await listFids(ctx.bridge, fids, t)).values()];
        const checked = "the removed FIDs are absent from the patch";
        return {
          steps: [asRead({ name: "read_back", status: "succeeded", op: "patch.list", detail: { stillPresent: still.map((r) => r.fid) } })],
          verification: still.length ? { status: "mismatched", checked, expected: [], actual: still, detail: `still present: ${still.map((r) => r.fid).join(", ")}` } : { status: "matched", checked, expected: [], actual: [] },
        };
      } catch (err) {
        return { steps: [asRead(stepFromError("read_back", err, { op: "patch.list" }))], verification: unavailable("the patch could not be read back") };
      }
    },
  });
}

// ---------------------------------------------------------------------------
// SU-03: fixture-type library, import and removal (bridge 0.26.0)
// ---------------------------------------------------------------------------

export const LIBRARY_SOURCES = ["grandma3", "grandma2", "user", "worldserver"] as const;
type LibrarySource = (typeof LIBRARY_SOURCES)[number];

export interface LibraryEntry {
  source: LibrarySource;
  file: string;
  format: string;
  manufacturer?: string;
  model?: string;
  name?: string;
  guid?: string;
  modes?: string[];
  modesKnown: boolean;
  verified: boolean;
  set: boolean;
  inShow: Array<{ no: number; name: string; manufacturer?: string; guid?: string }>;
}

/** One page of patch.library as the bridge answers it. */
export interface LibraryPage {
  total: number;
  offset: number;
  count: number;
  entries: LibraryEntry[];
  scanned?: number;
  paths?: unknown;
}

/**
 * Characters a gma3_patch_library result may take. MCP clients cut off long tool results (Claude Code at about 25 000
 * tokens): the Halloween build's 500-entry pages for "adj" and "chauvet" were 95 and 145 KB and arrived as files.
 */
export const LIBRARY_MAX_CHARS = 40_000;

/**
 * Shape a library page for the client: full entries, or compact (file names per library, plus the files the show
 * already has a type for and the unverified ones). Either way the page is cut to LIBRARY_MAX_CHARS, and nextOffset says
 * where the next page starts.
 */
export function shapeLibraryPage(page: LibraryPage, compact: boolean, maxChars = LIBRARY_MAX_CHARS): Record<string, unknown> {
  // An entry too large on its own (an .xml header's description or mode list) is listed in a bounded form: its
  // identifying fields cut to 200 characters, at most 5 inShow types, no modes or description. The page still holds
  // that one entry and nextOffset moves on.
  let oversized = false;
  const cut = (v: unknown) => (typeof v === "string" && v.length > 200 ? `${v.slice(0, 200)}...` : v);
  const shrink = (e: LibraryEntry): LibraryEntry => {
    const inShow = (e.inShow ?? []).slice(0, 5).map((x) => ({ no: x.no, name: cut(x.name) as string }));
    return {
      source: e.source, file: cut(e.file) as string, format: cut(e.format) as string, manufacturer: cut(e.manufacturer) as string, model: cut(e.model) as string, name: cut(e.name) as string,
      verified: e.verified, set: e.set, modesKnown: false, inShow,
      ...((e.inShow?.length ?? 0) > 5 ? { inShowCount: e.inShow.length } : {}),
      oversized: `the full entry is over ${maxChars} characters; listed without its modes${e.modes ? ` (${e.modes.length})` : ""}, description and other header fields`,
    } as LibraryEntry;
  };
  const render = (n: number): Record<string, unknown> => {
    const entries = oversized ? [shrink(page.entries[0])] : page.entries.slice(0, n);
    const head = { total: page.total, offset: page.offset, count: entries.length, ...(page.scanned !== undefined ? { scanned: page.scanned } : {}) };
    const nextOffset = page.offset + entries.length < page.total ? { nextOffset: page.offset + entries.length } : {};
    // The note is part of the page, so it counts towards the size.
    const truncated = entries.length < page.entries.length ? { truncated: `cut from ${page.entries.length} to ${entries.length} entries to stay under ${maxChars} characters (clients cut off longer results); ask again with offset ${page.offset + entries.length}${compact ? "" : ", or compact: true for file names only"}` } : {};
    if (!compact) return { ...head, ...nextOffset, ...truncated, entries, ...(page.paths !== undefined ? { paths: page.paths } : {}) };
    // Per library, like files: the same file name can be in two libraries with different headers.
    const files: Record<string, string[]> = {};
    const inShow: Record<string, Record<string, Array<{ no: number; name: string }>>> = {};
    const notVerified: Record<string, string[]> = {};
    // An entry listed in its bounded form keeps saying so: how many show types match in all, and why it was cut.
    const inShowCount: Record<string, Record<string, number>> = {};
    const oversizedFiles: Record<string, Record<string, string>> = {};
    for (const e of entries) {
      (files[e.source] ??= []).push(e.file);
      if (e.inShow?.length) (inShow[e.source] ??= {})[e.file] = e.inShow.map((x) => ({ no: x.no, name: x.name }));
      if (e.verified === false) (notVerified[e.source] ??= []).push(e.file);
      const cut = e as LibraryEntry & { inShowCount?: number; oversized?: string };
      if (typeof cut.inShowCount === "number") (inShowCount[e.source] ??= {})[e.file] = cut.inShowCount;
      if (typeof cut.oversized === "string") (oversizedFiles[e.source] ??= {})[e.file] = cut.oversized;
    }
    return { ...head, ...nextOffset, ...truncated, compact: true, files, ...(Object.keys(inShow).length ? { inShow } : {}), ...(Object.keys(inShowCount).length ? { inShowCount } : {}), ...(Object.keys(oversizedFiles).length ? { oversized: oversizedFiles } : {}), ...(Object.keys(notVerified).length ? { notVerified } : {}) };
  };
  const size = (v: unknown) => JSON.stringify(v).length;
  let keep = page.entries.length;
  let out = render(keep);
  for (let len = size(out); keep > 1 && len > maxChars; len = size(out)) {
    keep = Math.max(1, Math.min(keep - 1, Math.floor((keep * maxChars) / len)));
    out = render(keep);
  }
  if (page.entries.length > 0 && size(out) > maxChars) {
    oversized = true;
    out = render(1);
  }
  return out;
}

export interface TypeRow {
  no: number;
  name: string;
  manufacturer?: string;
  shortName?: string;
  source?: string;
  guid?: string;
  modes: Array<{ no: number; name: string; footprint?: number; breaks?: number; breakChannels?: number[] }>;
}

interface ImportArgs {
  file: string;
  source?: string;
  allow_duplicate?: boolean;
  exclusive?: boolean;
  verify?: boolean;
}

const IMPORT_POLL_TRIES = 50;
/** Library file names spell spaces as underscores (Chauvet_DJ@Sentinel_Spot_Q60_ILS@...gdtf), so names compare
 * ignoring case, underscores and repeated spaces, as the bridge's inShow match does (bridge 0.38.1). */
export const sameName = (a: unknown, b: unknown): boolean => {
  const norm = (v: unknown) => (typeof v === "string" ? v.toLowerCase().replace(/_/g, " ").replace(/\s+/g, " ").trim() : undefined);
  const x = norm(a);
  return x !== undefined && x !== "" && x === norm(b);
};

/** Compare two GUIDs ignoring hyphens, braces, whitespace and case; empty or all-zero GUIDs never match (#151). */
export const sameGuid = (a: unknown, b: unknown): boolean => {
  const norm = (v: unknown) => {
    if (typeof v !== "string") return undefined;
    const h = v.replace(/[^0-9a-f]/gi, "").toUpperCase();
    return h === "" || /^0+$/.test(h) ? undefined : h;
  };
  const x = norm(a);
  return x !== undefined && x === norm(b);
};

/**
 * Show types an import of the entry would duplicate (#151): same GUID (GDTF FixtureTypeID / XML Guid) when present,
 * or same FixtureType name (falling back to the file-name model when the header gave no name) and manufacturer.
 */
export function matchingTypes(types: TypeRow[], entry: Pick<LibraryEntry, "manufacturer" | "model" | "name" | "guid">): TypeRow[] {
  const name = entry.name ?? entry.model;
  return types.filter(
    (x) =>
      sameGuid(x.guid, entry.guid) ||
      (name !== undefined && sameName(x.name, name) && (entry.manufacturer === undefined || sameName(x.manufacturer, entry.manufacturer))),
  );
}

export async function patchImport(ctx: ToolContext, raw: ImportArgs): Promise<OperationResult> {
  const op = "patch_import";
  const v = new Validator();
  const file = typeof raw.file === "string" && raw.file.trim() !== "" ? raw.file : undefined;
  if (!file) v.fail("file is required: a library file name, as gma3_patch_library lists it");
  else if (/["\u0000-\u001f]/.test(file)) v.fail("file must not contain a quote or a control character (it is sent as Import /File \"<file>\")");
  if (raw.source !== undefined && !LIBRARY_SOURCES.includes(raw.source as LibrarySource)) v.fail(`source must be one of ${LIBRARY_SOURCES.join(", ")}`);
  requireExclusive(v, raw.exclusive);
  const verify = raw.verify !== false;
  const target: Record<string, unknown> = { file: raw.file, ...(raw.source ? { source: raw.source } : {}) };
  if (!v.ok) return validationFailure(op, target, v.errors);
  const t = ctx.requestTimeoutMs;
  let entry: LibraryEntry | undefined;
  let queued: { typesBefore: number; attributesBefore?: number; verified?: boolean; command?: string } | undefined;
  let imported: TypeRow | undefined;
  let attributesAfter: number | undefined;
  let typesBefore: TypeRow[] | undefined;

  return runSession(ctx, {
    operation: op,
    target,
    touchedFids: [],
    verify,
    preflight: async () => {
      try {
        const lib = (await ctx.bridge.request("patch.library", { file, ...(raw.source ? { sources: [raw.source] } : {}) }, t)) as { entries: LibraryEntry[] };
        const all = (await ctx.bridge.request("patch.library", { file }, t)) as { entries: LibraryEntry[] };
        const detail = { entries: lib.entries };
        if (lib.entries.length === 0) return asRead({ name: "check_library", status: "failed", op: "patch.library", error: `${file} is not in the ${raw.source ?? "fixture-type"} library (gma3_patch_library searches it)`, detail });
        if (all.entries.length > 1) return asRead({ name: "check_library", status: "failed", op: "patch.library", error: `${file} is in more than one library (${all.entries.map((e) => e.source).join(", ")}); Import Library names the file only and cannot choose between them`, detail: { entries: all.entries } });
        entry = lib.entries[0];
        // The live types, for the duplicate check and to tell the new type apart on read-back. A bridge before
        // 0.38.1 compared the file name's model with underscores (180W_Beam) to the type name (180W Beam), so inShow
        // missed a type a GDTF had already imported; the names are compared here too.
        typesBefore = ((await ctx.bridge.request("patch.types", {}, t)) as { types: TypeRow[] }).types;
        const inShow = [...entry.inShow];
        for (const x of matchingTypes(typesBefore, entry)) if (!inShow.some((y) => y.no === x.no)) inShow.push({ no: x.no, name: x.name, manufacturer: x.manufacturer, guid: x.guid });
        if (inShow.length && raw.allow_duplicate !== true) {
          return asRead({ name: "check_library", status: "failed", op: "patch.library", error: `the show already has ${inShow.map((x) => `type ${x.no} "${x.name}"`).join(", ")} matching ${file}; the console would add a second type with the same name. Use that type, or pass allow_duplicate: true`, detail: { ...detail, inShow } });
        }
        return asRead({ name: "check_library", status: "succeeded", op: "patch.library", detail });
      } catch (err) {
        return asRead(stepFromError("check_library", err, { op: "patch.library" }));
      }
    },
    enterArgs: { target: "fixturetypes" },
    editName: "import",
    edit: () => ({ op: "patch.import", args: { file, ...(raw.source ? { source: raw.source } : {}) } }),
    settle: {
      name: "wait_import",
      run: async (detail) => {
        queued = detail as typeof queued;
        const before = queued?.typesBefore;
        if (typeof before !== "number") return asRead({ name: "wait_import", status: "unknown", op: "patch.importState", error: "patch.import did not report the type count before the import" });
        let last: { added: TypeRow[]; lastCommand?: string; attributes?: number; modal?: { name?: string } | false } | undefined;
        // The command the bridge sent: Import <no> /File "<file>" /Path "<folder>" since bridge 0.41.0, Import Library
        // "<file>" before; the console's answer quotes it.
        const sent = typeof queued?.command === "string" ? queued.command : `Import Library "${file}"`;
        for (let i = 0; i < IMPORT_POLL_TRIES; i++) {
          try {
            last = (await ctx.bridge.request("patch.importState", { typesBefore: before }, t)) as typeof last;
          } catch (err) {
            return asRead(stepFromError("wait_import", err, { op: "patch.importState" }));
          }
          const answered = typeof last?.lastCommand === "string" && last.lastCommand.includes(sent);
          if (last && last.added.length > 1) {
            return asRead({ name: "wait_import", status: "failed", op: "patch.importState", error: `${last.added.length} types appeared instead of one (${last.added.map((x) => x.name).join(", ")}); the import cannot be told apart from another change`, detail: last });
          }
          if (last && last.added.length === 1) {
            const got = last.added[0];
            const expectName = entry?.name ?? entry?.model;
            const expectMan = entry?.manufacturer;
            if (!sameGuid(got.guid, entry?.guid) && expectName && !sameName(got.name, expectName) && expectMan && !sameName(got.manufacturer, expectMan)) {
              return asRead({ name: "wait_import", status: "failed", op: "patch.importState", error: `the new type "${got.name}" by ${got.manufacturer ?? "?"} matches neither the name nor the manufacturer of ${file}; it is not claimed as this import`, detail: last });
            }
            imported = got;
            attributesAfter = last.attributes;
            return asRead({ name: "wait_import", status: "succeeded", op: "patch.importState", detail: { added: got, polls: i + 1, lastCommand: last.lastCommand } });
          }
          if (last?.modal && last.added.length === 0) {
            return asRead({ name: "wait_import", status: "failed", op: "patch.importState", error: `a dialog (${last.modal.name ?? "?"}) is open on the console and no type was added; the import may be asking to overwrite an existing type. Press Cancel there`, detail: last });
          }
          if (answered && !String(last?.lastCommand).startsWith("OK")) {
            return asRead({ name: "wait_import", status: "failed", op: "patch.importState", error: `the console answered "${last?.lastCommand}" and added no type`, detail: last });
          }
          await sleep(POLL_MS);
        }
        return asRead({ name: "wait_import", status: "unknown", op: "patch.importState", error: `no new type appeared within ${(IMPORT_POLL_TRIES * POLL_MS) / 1000} s`, detail: last });
      },
    },
    isolation: () => ({ prefixOfLive: true }),
    extra: () => ({
      ...(imported ? { type: imported } : {}),
      ...(entry ? { library: { source: entry.source, file: entry.file, verified: entry.verified } } : {}),
      ...(entry && !entry.verified ? { warning: `imports from the ${entry.source} library (${entry.format}) are not verified on the console yet; check the new type's modes` } : {}),
      ...(queued?.attributesBefore !== undefined && attributesAfter !== undefined ? { attributesAdded: attributesAfter - queued.attributesBefore } : {}),
    }),
    readBack: async () => {
      try {
        const res = (await ctx.bridge.request("patch.types", {}, t)) as { types: TypeRow[] };
        // By number, not GUID: a rebuilt GDTF imported with allow_duplicate shares its GUID with the older import,
        // and a GUID lookup found that one (live 2026-10-22: type 16 instead of 19). The import appends one type, at
        // the number the copy gave it.
        const live = imported ? res.types.find((x) => x.no === imported?.no) : undefined;
        const checked = "the imported type is in the live patch at its number, with the same name, GUID and modes, and is the only type added";
        const expected = imported ? { no: imported.no, name: imported.name, guid: imported.guid, modes: imported.modes.map((m) => m.name) } : null;
        const added = typesBefore ? res.types.length - typesBefore.length : undefined;
        if (added !== undefined && added !== 1) return { steps: [asRead({ name: "read_back", status: "succeeded", op: "patch.types", detail: { before: typesBefore?.length, after: res.types.length } })], verification: { status: "mismatched", checked, expected, actual: live ?? null, detail: `the live patch has ${added} type(s) more than before the session, not 1` } };
        if (!live) return { steps: [asRead({ name: "read_back", status: "succeeded", op: "patch.types", detail: { found: false } })], verification: { status: "mismatched", checked, expected, actual: null, detail: "the imported type is not in the live patch" } };
        const actual = { no: live.no, name: live.name, guid: live.guid, modes: live.modes.map((m) => m.name) };
        const same = JSON.stringify(actual) === JSON.stringify(expected);
        return {
          steps: [asRead({ name: "read_back", status: "succeeded", op: "patch.types", detail: live })],
          verification: same ? { status: "matched", checked, expected, actual } : { status: "mismatched", checked, expected, actual, detail: "the live type differs from the one imported in the copy" },
          extra: { type: live },
        };
      } catch (err) {
        return { steps: [asRead(stepFromError("read_back", err, { op: "patch.types" }))], verification: unavailable("the fixture types could not be read back") };
      }
    },
  });
}

interface RemoveTypeArgs {
  type: number | string;
  exclusive?: boolean;
  verify?: boolean;
}

export async function patchRemoveType(ctx: ToolContext, raw: RemoveTypeArgs): Promise<OperationResult> {
  const op = "patch_remove_type";
  const v = new Validator();
  const type = v.check(() => numberOrName("type", raw.type));
  requireExclusive(v, raw.exclusive);
  const verify = raw.verify !== false;
  const target: Record<string, unknown> = { type: raw.type };
  if (!v.ok) return validationFailure(op, target, v.errors);
  const t = ctx.requestTimeoutMs;
  let info: (TypeRow & { usedBy: Array<number | string>; realUsed?: number; index?: number }) | undefined;
  let typesBefore: TypeRow[] | undefined;
  let removed: { removed: TypeRow; renumbered: Array<{ name: string; from: number; to: number }> } | undefined;

  return runSession(ctx, {
    operation: op,
    target,
    touchedFids: [],
    verify,
    preflight: async () => {
      try {
        const res = (await ctx.bridge.request("patch.typeInfo", { type }, t)) as { type: typeof info };
        info = res.type;
        if (!info?.guid) return asRead({ name: "check_type", status: "failed", op: "patch.typeInfo", error: "the type has no readable GUID, so it cannot be removed safely", detail: res });
        // The bridge counts the fixtures whose type is this object (0.43.0), not every type with its GUID: after a
        // retype to a newer import of the same GDTF the older one is unused (live 2026-10-22).
        if (info.usedBy.length > 0 || (info.realUsed ?? 0) > 0) {
          const n = info.usedBy.length || info.realUsed;
          return asRead({ name: "check_type", status: "failed", op: "patch.typeInfo", error: `fixture type ${info.no} "${info.name}" is used by ${n} fixture(s)${info.usedBy.length ? ` (${info.usedBy.slice(0, 10).join(", ")}${info.usedBy.length > 10 ? ", ..." : ""})` : ""}; remove or repatch them first`, detail: res });
        }
        typesBefore = ((await ctx.bridge.request("patch.types", {}, t)) as { types: TypeRow[] }).types;
        return asRead({ name: "check_type", status: "succeeded", op: "patch.typeInfo", detail: res });
      } catch (err) {
        return asRead(stepFromError("check_type", err, { op: "patch.typeInfo" }));
      }
    },
    editName: "remove_type",
    edit: () => ({ op: "patch.removeType", args: { type: info?.no ?? type, guid: info?.guid } }),
    onEdit: (detail) => {
      removed = detail as typeof removed;
    },
    isolation: () => ({ excludeGuidsLive: info?.guid ? [info.guid] : [], ...(info?.guid && typeof info.index === "number" ? { excludeTypesLive: [{ index: info.index, guid: info.guid }] } : {}) }),
    extra: () => ({
      ...(info ? { type: { no: info.no, name: info.name, manufacturer: info.manufacturer, guid: info.guid } } : {}),
      ...(removed ? { renumbered: removed.renumbered } : {}),
      note: "Attributes the type brought into the show stay there, unused (the console keeps them; they cannot be told apart from its own unused attributes). Types after the removed one move down by one number.",
    }),
    readBack: async () => {
      try {
        const res = (await ctx.bridge.request("patch.types", {}, t)) as { types: TypeRow[] };
        // Counted, not looked up by GUID: another import of the same GDTF shares it and stays.
        const sameGuid = (list: TypeRow[]) => list.filter((x) => x.guid === info?.guid);
        const before = typesBefore ?? [];
        const left = sameGuid(res.types);
        const gone = res.types.length === before.length - 1 && left.length === sameGuid(before).length - 1;
        const checked = left.length ? "the live patch has one type fewer, and one fewer with the removed type's GUID (another import of the same GDTF stays)" : "the type is gone from the live patch (by GUID)";
        const still = left.find((x) => x.no === info?.no && x.name === info?.name);
        return {
          steps: [asRead({ name: "read_back", status: "succeeded", op: "patch.types", detail: { count: res.types.length, countBefore: before.length, sameGuid: left.map((x) => x.no) } })],
          verification: gone
            ? { status: "matched", checked, expected: null, actual: null }
            : { status: "mismatched", checked, expected: null, actual: still ?? { count: res.types.length, countBefore: before.length, sameGuid: left.map((x) => x.no) }, detail: still ? `type ${still.no} "${still.name}" is still in the live patch` : `the live patch has ${res.types.length} type(s) (${before.length} before) and ${left.length} with the GUID` },
        };
      } catch (err) {
        return { steps: [asRead(stepFromError("read_back", err, { op: "patch.types" }))], verification: unavailable("the fixture types could not be read back") };
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export const SESSION_DESC =
  "Runs one patch session through the patch edit copy, never a dialog: read-only pre-checks (command line at Root, the copy closed, so nobody is in the Patch menu, no modal open, plus the tool's own checks), then enter the copy, apply the change there, an isolation check, commit, and read back. " +
  "Requires exclusive: true. Patch changes need exclusive use of the console: the isolation check compares fingerprints of the copy and the live patch, left out the touched FIDs, over several seconds. It is best-effort detection of someone else's changes, not a guarantee, and on a mismatch nothing is committed and the copy is left open for the operator. " +
  "A committed patch change has NO UNDO (Oops does not revert it). Takes about 10 s (mostly the isolation check; longer on a large show, where bridge 0.51.0 reads it in parts of about 2 s). " +
  "When a session cannot be finished, the copy is closed again only if it provably holds no change; otherwise the result says copyLeftOpen: true and the command line stays inside the edit patch with no Patch window open: the operator keeps the copy by typing ChangeDestination Root at the console (no way to discard it without the Patch menu is known). " +
  "A request that gets no reply is never resent: the call waits until the bridge answers again (step wait_bridge), reads what the copy holds, and only then reports. Needs bridge 0.19.0; a session in a stage with a Name needs bridge 0.45.0.";
export const EXCLUSIVE_DESC = "Required, must be true: confirms nobody else uses the console while this runs (see the description). Without it the call is refused and nothing is sent.";
export const VERIFY_DESC = "Read the patch back after the commit and compare (default true).";
export const DETAIL_DESC =
  "Return the full result on a success too: every step's detail and each fixture's state before and after (default false: a clean success, committed and read back matched or not requested, lists one entry per fixture in items; anything else is always returned in full).";

export const registerPatchTools: RegisterTools = (server, ctx) => {
  server.registerTool(
    "gma3_patch_types",
    {
      title: "List fixture types and DMX modes in the show",
      description:
        "Read-only. Lists the fixture types imported into the show with their DMX modes: number, name, manufacturer, short name, source, and per mode the DMX footprint, the number of DMX breaks, the channels per break and the number of cells (bridge 0.28.0; null on older plugins; a mode with cells patches fixtures whose cells are selectable sub-fixtures). " +
        "gma3_patch_type_structure lists a mode's channels, cells and geometry. Use the type and mode numbers or names with gma3_patch_add. Only the show's own types are listed: find a fixture in the console's library with gma3_patch_library and add it to the show with gma3_patch_import.",
      inputSchema: {
        search: z.string().optional().describe("Optional case-insensitive substring filter on type name, short name or manufacturer."),
      },
    },
    async (args) => {
      const res = (await ctx.bridge.request("patch.types", {}, ctx.requestTimeoutMs)) as { types: Array<Record<string, unknown>> };
      const q = typeof args.search === "string" ? args.search.toLowerCase() : "";
      const types = q ? res.types.filter((tp) => ["name", "shortName", "manufacturer"].some((k) => String(tp[k] ?? "").toLowerCase().includes(q))) : res.types;
      return json({ count: types.length, types });
    },
  );

  server.registerTool(
    "gma3_patch_list",
    {
      title: "List patched fixtures",
      description:
        "Read-only. Lists the show's fixtures from the live patch, every stage, sub-fixtures included, in patch order. Each fixture has FID, CID, ID type, name, fixture type, mode, patch address, DMX breaks, stage, depth, parent FID, subfixtures (child fixtures of a grouping fixture) and cells (the fixture's own cells, e.g. 12 on a 12-cell wall washer; bridge 0.28.0). " +
        "Filter by FID range (fromFid/toFid; fixtures without a numeric FID are omitted when a range is given); paginated (limit default 200, max 2000).",
      inputSchema: {
        fromFid: z.number().optional().describe("Lowest FID to include."),
        toFid: z.number().optional().describe("Highest FID to include."),
        limit: z.number().optional().describe("Maximum rows (default 200, max 2000)."),
        offset: z.number().optional().describe("Rows to skip (default 0)."),
      },
    },
    async (args) => json(await ctx.bridge.request("patch.list", { ...args }, ctx.requestTimeoutMs)),
  );

  server.registerTool(
    "gma3_patch_add",
    {
      title: "Add fixtures to the patch",
      description:
        "Add count fixtures of one fixture type and DMX mode at consecutive FIDs from fid, patched consecutively from a DMX address (address, or the first free block found from findFreeFrom), or unpatched when neither is given. " +
        "Pre-checks (nothing sent on failure): the FIDs are free, the whole block is free and fits inside one universe, the mode has a single DMX break. Fixtures are added at the top level of a stage (default: the first stage). " +
        SESSION_DESC +
        " verify reads the new FIDs back: present, patch addresses, name (when given) and mode. With count above 1 a clean success lists each new fixture as {fid, name, address} in items (detail: true for the full rows).",
      inputSchema: {
        type: z.union([z.number(), z.string()]).describe("Fixture type number or name, as gma3_patch_types lists it."),
        mode: z.union([z.number(), z.string()]).describe("DMX mode number or name within that type."),
        fid: z.number().describe("First fixture ID; the block uses fid .. fid+count-1, all of which must be free."),
        count: z.number().optional().describe(`Number of fixtures (1-${MAX_COUNT}, default 1).`),
        name: z.string().optional().describe("Optional name for the new fixtures (default: the console's naming)."),
        address: z.string().optional().describe('DMX start address "U.AAA" (e.g. "2.001"); the block must be free and inside one universe.'),
        findFreeFrom: z.string().optional().describe('Instead of address: use the first free block from this "U.AAA".'),
        stage: z.string().optional().describe("Stage name (default: the first stage). A stage with a Name needs bridge 0.45.0."),
        exclusive: z.boolean().optional().describe(EXCLUSIVE_DESC),
        verify: z.boolean().optional().describe(VERIFY_DESC),
        detail: z.boolean().optional().describe(DETAIL_DESC),
      },
    },
    async (args) => operation(() => patchAdd(ctx, args as AddArgs)),
  );

  server.registerTool(
    "gma3_patch_set",
    {
      title: "Readdress, unpatch or rename fixtures",
      description:
        "Change existing fixtures: per edit, a new DMX address (address), unpatch: true, and/or a new name. Addresses are applied together, so fixtures can swap addresses or move across their own current range. " +
        "Pre-checks (nothing sent on failure): every FID exists, a new address only for single-break modes (a multi-break fixture can be unpatched, every break, and renamed since bridge 0.51.0), and the new ranges overlap no other patched fixture. In the copy the bridge re-checks and restores every change of the call on any problem. " +
        SESSION_DESC +
        " verify reads each edited fixture back (address and/or name). A clean success lists per edit {fid, address?: [before, after], name?: [before, after]} in items (detail: true for the full rows).",
      inputSchema: {
        edits: z
          .array(
            z.object({
              fid: z.number().describe("Fixture ID to change."),
              address: z.string().optional().describe('New DMX address "U.AAA".'),
              unpatch: z.boolean().optional().describe("Remove the fixture's DMX address (it stays in the show)."),
              name: z.string().optional().describe("New fixture name."),
            }),
          )
          .describe(`Edits (1-${MAX_COUNT}); each FID at most once.`),
        exclusive: z.boolean().optional().describe(EXCLUSIVE_DESC),
        verify: z.boolean().optional().describe(VERIFY_DESC),
        detail: z.boolean().optional().describe(DETAIL_DESC),
      },
    },
    async (args) => operation(() => patchSet(ctx, args as SetArgs)),
  );

  server.registerTool(
    "gma3_patch_remove",
    {
      title: "Delete fixtures from the show",
      description:
        "Delete fixtures by FID from the patch, removing them from the show (with everything that refers to them, e.g. their values in cues and groups: the console handles references). Fixtures with sub-fixtures are refused. " +
        "Pre-check (nothing sent on failure): every FID exists and has no sub-fixtures. " +
        SESSION_DESC +
        " verify reads the FIDs back and checks they are gone.",
      inputSchema: {
        fids: z.array(z.number()).describe(`Fixture IDs to delete (1-${MAX_COUNT}).`),
        exclusive: z.boolean().optional().describe(EXCLUSIVE_DESC),
        verify: z.boolean().optional().describe(VERIFY_DESC),
      },
    },
    async (args) => operation(() => patchRemove(ctx, args as RemoveArgs)),
  );

  server.registerTool(
    "gma3_patch_library",
    {
      title: "Search the fixture-type library",
      description:
        "Read-only. Searches the fixture types the console can import: its grandMA3 library (a few fixtures plus scenery), its grandMA2 library (about 11 500 fixtures, the main one), the user library and WorldServer downloads (.xml and .gdtf). " +
        "Every word of query must occur in the manufacturer, model or file name (case-insensitive), e.g. \"chauvet festoon\" or \"mega hex\". Each entry has the source, the file name to pass to gma3_patch_import, manufacturer and model, " +
        "the mode names when the file is readable (grandMA3 and user .xml; grandMA2 .pxml files are encrypted, so their modes are known only after the import: gma3_patch_types then lists them), " +
        "verified (false for user-library .xml and WorldServer files, whose import is not verified on the console yet; user-library .gdtf is verified) and inShow: show types already matching it by FixtureType GUID, name and manufacturer (read from .xml and .gdtf headers since bridge 0.60.0, falling back to the file name; importing again would add a duplicate). " +
        "Scenery (set@ files) is left out unless include_sets. Paginated (limit default 50, max 500; nextOffset is where the next page starts). " +
        "compact: true lists file names only, per library, with inShow and notVerified (also per library) for the files that have them (default limit 500): use it for a broad query (a manufacturer) and ask for the full entries of the files you need. " +
        `Every page is cut to about ${LIBRARY_MAX_CHARS / 1000}000 characters so it fits the client; the result says truncated when it was. gma3_patch_library_add puts a .gdtf or .xml file into the user library. Needs bridge 0.26.0.`,
      inputSchema: {
        query: z.string().optional().describe("Words to match, e.g. \"oppsk wall washer\". Omit to list everything."),
        sources: z.array(z.enum(LIBRARY_SOURCES)).optional().describe("Libraries to search (default all)."),
        include_sets: z.boolean().optional().describe("Include scenery (set@ files: trusses, buildings, markers)."),
        limit: z.number().optional().describe("Maximum entries (default 50, or 500 with compact; max 500)."),
        offset: z.number().optional().describe("Entries to skip (default 0)."),
        compact: z.boolean().optional().describe("File names only, grouped by library, plus inShow and notVerified (per library) where they apply (default false)."),
      },
    },
    async (args) => {
      const limit = args.limit ?? (args.compact ? 500 : undefined);
      const page = (await ctx.bridge.request(
        "patch.library",
        // compact: no .xml header data from the bridge (0.43.0; an older one sends it and it is dropped here).
        { ...(args.query !== undefined ? { query: args.query } : {}), ...(args.sources ? { sources: args.sources } : {}), ...(args.include_sets ? { includeSets: true } : {}), ...(limit !== undefined ? { limit } : {}), ...(args.offset !== undefined ? { offset: args.offset } : {}), ...(args.compact ? { headers: false } : {}) },
        ctx.requestTimeoutMs,
      )) as LibraryPage;
      return json(shapeLibraryPage(page, args.compact === true));
    },
  );

  server.registerTool(
    "gma3_patch_import",
    {
      title: "Import a fixture type from the library",
      description:
        "Import one fixture type from the console's library into the show, so gma3_patch_add can patch it. file is a file name exactly as gma3_patch_library lists it. " +
        "Pre-checks (nothing sent on failure): the file is in exactly one library, and the show has no type with the same manufacturer and name (the console would silently add a second one) unless allow_duplicate. " +
        "Runs one patch session at the copy's fixture-type pool: Import <next type number> /File \"<file>\" /Path \"<its library folder>\" (no dialog; it reads the file from its folder, where Import Library looked the name up in a cached listing that could lack the user library), then waits for exactly one new type and claims it only when its name or manufacturer matches the file. " +
        "The isolation check compares everything the live patch already has; the new type and the attributes it brings are appended and left out. Then commit and read back: the result has the new type's number, name, GUID and DMX modes with footprints, and attributesAdded. " +
        "Imports of user-library .xml and WorldServer files are not verified on the console yet (the result warns); user-library .gdtf is (bridge 0.38.0). " +
        "Requires exclusive: true (see gma3_patch_add for what the patch session means). A committed import has NO UNDO; gma3_patch_remove_type removes an unused type again, but the attributes it brought stay. Needs bridge 0.26.0.",
      inputSchema: {
        file: z.string().describe("Library file name, e.g. \"oppsk@36pcs 4in1 led wall washer.pxml\"."),
        source: z.enum(LIBRARY_SOURCES).optional().describe("Library the file is in (optional; the file must be in only one library either way)."),
        allow_duplicate: z.boolean().optional().describe("Import even though the show has a type with the same manufacturer and name."),
        exclusive: z.boolean().optional().describe(EXCLUSIVE_DESC),
        verify: z.boolean().optional().describe(VERIFY_DESC),
      },
    },
    async (args) => operation(() => patchImport(ctx, args as ImportArgs)),
  );

  server.registerTool(
    "gma3_patch_remove_type",
    {
      title: "Remove an unused fixture type from the show",
      description:
        "Delete a fixture type no fixture uses, e.g. one imported by mistake. Pre-check (nothing sent on failure): the type exists and no fixture uses it. " +
        "Runs one patch session; the type is deleted by its number, checked against its GUID. A type counts as used only by the fixtures whose type is that object (bridge 0.43.0; an older bridge also counts fixtures on another import of the same GDTF, which shares the GUID). Every type after it moves down one number (fixtures keep their type; only the number changes), and the result lists the renumbered types. " +
        "The attributes the type brought into the show stay, unused: the console keeps them and they cannot be told apart from its own unused attributes. " +
        "Requires exclusive: true. NO UNDO. Needs bridge 0.26.0.",
      inputSchema: {
        type: z.union([z.number(), z.string()]).describe("Fixture type number or name, as gma3_patch_types lists it (a number when two types share a name)."),
        exclusive: z.boolean().optional().describe(EXCLUSIVE_DESC),
        verify: z.boolean().optional().describe(VERIFY_DESC),
      },
    },
    async (args) => operation(() => patchRemoveType(ctx, args as RemoveTypeArgs)),
  );

  // SU-22: a file into the user library, for gma3_patch_import (src/tools/patchlibrary.ts).
  registerPatchLibraryAddTool(server, ctx);
};

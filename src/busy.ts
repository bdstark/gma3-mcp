/**
 * Finishing a tool call through the bridge's `[busy]` guard (KB-05; every mutating op since bridge 0.59.0).
 *
 * The bridge checks the guard before it runs the op, so a `[busy]` refusal proves that nothing ran: sending the same
 * request again is safe, unlike one whose reply was lost (which is never resent). A call that has already changed
 * something (switched an input off, opened a dialog) must not stop half way because somebody presses a key on a
 * surface, so its remaining steps wait, bounded, for the owner to finish. The first write of a call does not wait:
 * refused there, the call has changed nothing and says so.
 */
import { BridgeError, type Gma3Bridge } from "./bridge.js";

/** How long one request waits for the input owner (the default interaction lease), and how often it is sent again. */
export const BUSY_RETRY = { waitMs: 15_000, pollMs: 100 };

/** Refused by the guard: an answered `[busy]`, so the op did not run. */
export const isBusyRefusal = (err: unknown): boolean => err instanceof BridgeError && !err.dispatched && err.code === "busy";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Send a request; while the bridge refuses it with `[busy]`, send it again for at most BUSY_RETRY.waitMs. Any other
 * answer, an error included, is the result. `asExpected` (a read, which the guard never refuses) is for requests that
 * address something by position: it must hold right before each resend, so a write never lands in a configuration that
 * someone changed. It compares with what the call knows (the state it read first, with its own writes), not with a
 * read made after the refusal: by then the change may already be in it (Codex review of #167).
 */
export async function requestWhenFree(
  bridge: Pick<Gma3Bridge, "request">,
  op: string,
  args: Record<string, unknown>,
  timeoutMs?: number,
  asExpected?: () => Promise<boolean>,
): Promise<unknown> {
  try {
    return await bridge.request(op, args, timeoutMs);
  } catch (err) {
    if (!isBusyRefusal(err)) throw err;
    let refusal = err as BridgeError;
    const started = Date.now();
    const giveUp = (why: string) => new BridgeError(`${refusal.message} (${why})`, op, false, refusal.code, refusal.detail);
    const check = async (): Promise<boolean> => {
      try {
        return asExpected ? await asExpected() : true;
      } catch (e) {
        throw giveUp(`not sent again: the configuration could not be read (${e instanceof Error ? e.message : String(e)})`);
      }
    };
    while (Date.now() - started < BUSY_RETRY.waitMs) {
      await sleep(BUSY_RETRY.pollMs);
      if (!(await check())) throw giveUp("not sent again: the configuration was changed elsewhere");
      try {
        return await bridge.request(op, args, timeoutMs);
      } catch (e) {
        if (!isBusyRefusal(e)) throw e;
        refusal = e as BridgeError;
      }
    }
    throw giveUp(`refused for ${Math.round((Date.now() - started) / 100) / 10} s`);
  }
}

/** One addressed row (an OSC line, a DMX entry) or a switch: property to its value as the console displays it. */
export type Row = Record<string, string>;
/** The same rows in the same places. Only the properties `expected` holds count (a new row's are those written). */
export const sameRows = (expected: Row[], actual: Row[]): boolean =>
  expected.length === actual.length && expected.every((row, i) => Object.entries(row).every(([k, v]) => actual[i][k] === v));

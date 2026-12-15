/** The bridge's `[busy]` guard (KB-05) in a FakeBridge: matching requests are refused before their handler runs. */
import { BridgeReplyError, type BridgeRequest, type FakeBridge } from "./fake-bridge.ts";

/**
 * Refuse the requests of `op` that match, `times` times (Infinity: for good). `onRefuse` runs at each refusal, for what
 * somebody else does at the console meanwhile. Returns the refused requests.
 */
export function refuseBusy(fake: FakeBridge, op: string, times: number, match: (args: Record<string, unknown>) => boolean = () => true, onRefuse: (n: number) => void = () => {}): BridgeRequest[] {
  const real = fake.handlerFor(op);
  if (!real) throw new Error(`no handler for ${op}`);
  const refused: BridgeRequest[] = [];
  fake.on(op, (args, req) => {
    if (refused.length >= times || !match(args)) return real(args, req);
    refused.push(req);
    onRefuse(refused.length);
    throw new BridgeReplyError("[busy] it is refused while input ownership is active: a surface gesture", "busy", { reason: "motion" });
  });
  return refused;
}

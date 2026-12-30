import { Shell } from "../../src/engine/shell";
import type { Trace } from "../../src/engine/types";

export const T0 = Date.UTC(2026, 0, 15, 10, 0, 0);
export function mk(): Shell {
  let t = T0;
  return new Shell({ clock: () => (t += 1000) });
}
export interface R {
  out: string;
  err: string;
  code: number;
  trace: Trace;
}
export function run(sh: Shell, line: string): R {
  const trace = sh.run(line);
  return { out: trace.result.stdout, err: trace.result.stderr, code: trace.result.exitCode, trace };
}
/** run a fresh shell */
export function once(line: string): R {
  return run(mk(), line);
}
export const ops = (r: R) => r.trace.result.events.map((e) => e.operation);

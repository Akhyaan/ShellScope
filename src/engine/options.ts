// Declarative command-line option parsing shared by all commands (GNU-style short/long options).

export interface OptSpec {
  key: string;
  short?: string;
  long?: string;
  /** name of the option's value, if it takes one */
  arg?: string;
  desc: string;
}

export interface Parsed {
  flags: Set<string>;
  values: Map<string, string[]>;
  operands: string[];
}

export type ParseOutcome = { ok: true; parsed: Parsed } | { ok: false; error: string };

export function parseArgs(args: string[], opts: OptSpec[], cfg: { numeric?: string } = {}): ParseOutcome {
  const flags = new Set<string>();
  const values = new Map<string, string[]>();
  const operands: string[] = [];
  const addValue = (key: string, v: string) => values.set(key, [...(values.get(key) ?? []), v]);
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (a === "--") {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
      const opt = opts.find((o) => o.long === name);
      if (!opt) return { ok: false, error: `unrecognized option '--${name}'` };
      if (opt.arg) {
        if (eq !== -1) addValue(opt.key, a.slice(eq + 1));
        else if (i + 1 < args.length) addValue(opt.key, args[++i]);
        else return { ok: false, error: `option '--${name}' requires an argument` };
        flags.add(opt.key);
      } else {
        if (eq !== -1) return { ok: false, error: `option '--${name}' doesn't allow an argument` };
        flags.add(opt.key);
      }
      i++;
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      let j = 1;
      while (j < a.length) {
        const ch = a[j];
        const opt = opts.find((o) => o.short === ch);
        if (!opt) {
          if (cfg.numeric && /[0-9]/.test(ch)) {
            const digits = a.slice(j);
            if (!/^[0-9]+$/.test(digits)) return { ok: false, error: `invalid option -- '${ch}'` };
            addValue(cfg.numeric, digits);
            flags.add(cfg.numeric);
            j = a.length;
            break;
          }
          return { ok: false, error: `invalid option -- '${ch}'` };
        }
        flags.add(opt.key);
        if (opt.arg) {
          const rest = a.slice(j + 1);
          if (rest !== "") addValue(opt.key, rest);
          else if (i + 1 < args.length) addValue(opt.key, args[++i]);
          else return { ok: false, error: `option requires an argument -- '${ch}'` };
          j = a.length;
          break;
        }
        j++;
      }
      i++;
      continue;
    }
    operands.push(a);
    i++;
  }
  return { ok: true, parsed: { flags, values, operands } };
}

export const lastValue = (p: Parsed, key: string): string | undefined => {
  const v = p.values.get(key);
  return v ? v[v.length - 1] : undefined;
};

/** Parse a non-negative decimal integer option value. */
export function parseCount(s: string, what: string): { ok: true; n: number } | { ok: false; error: string } {
  if (!/^[0-9]+$/.test(s)) return { ok: false, error: `invalid ${what}: '${s}'` };
  const n = Number(s);
  if (!Number.isSafeInteger(n)) return { ok: false, error: `invalid ${what}: '${s}'` };
  return { ok: true, n };
}

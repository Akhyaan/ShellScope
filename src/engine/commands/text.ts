import { type Result } from "../errors";
import { compileRegex } from "../regex";
import { lastValue, parseCount } from "../options";
import { byteLength, codePointCount, takeBytes, takeLastBytes } from "../utf8";
import { joinPath } from "../vfs";
import { type CmdSpec, type Ctx, joinDisplay, linesOf, listAbs, statAbs } from "./core";

const stdinWanted = (ops: string[]) => ops.length === 0 || ops.includes("-");

/** Read each operand (or stdin) in turn and hand the text to `fn`. Returns 1 if any input failed. */
function eachInput(c: Ctx, ops: string[], errFmt: (arg: string, msg: string) => string, fn: (name: string, text: string, multiple: boolean) => boolean | void): number {
  const list = ops.length ? ops : ["-"];
  let status = 0;
  for (const arg of list) {
    c.tick();
    const r = c.readFile(arg);
    if (!r.ok) {
      c.errln(errFmt(arg, r.error.message));
      status = 1;
      continue;
    }
    if (fn(arg === "-" ? "standard input" : arg, r.value, list.length > 1) === false) break;
  }
  return status;
}
const plainErr = (a: string, m: string) => `${a}: ${m}`;

// ================================================================================================ echo
function unescape(s: string): { text: string; stop: boolean } {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch !== "\\" || i === s.length - 1) {
      out += ch;
      continue;
    }
    const n = s[++i];
    switch (n) {
      case "n": out += "\n"; break;
      case "t": out += "\t"; break;
      case "r": out += "\r"; break;
      case "a": out += "\x07"; break;
      case "b": out += "\b"; break;
      case "e": out += "\x1b"; break;
      case "\\": out += "\\"; break;
      case "c": return { text: out, stop: true };
      case "0": {
        let j = i + 1;
        let d = "";
        while (j < s.length && d.length < 3 && /[0-7]/.test(s[j])) d += s[j++];
        out += String.fromCharCode(d === "" ? 0 : parseInt(d, 8));
        i = j - 1;
        break;
      }
      case "x": {
        const m = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 1));
        if (m) {
          out += String.fromCharCode(parseInt(m[0], 16));
          i += m[0].length;
        } else out += "\\x";
        break;
      }
      default: out += "\\" + n;
    }
  }
  return { text: out, stop: false };
}

const echo: CmdSpec = {
  name: "echo",
  usage: "echo [-neE] [string...]",
  summary: "Print arguments separated by spaces.",
  category: "text",
  builtin: true,
  opts: [
    { key: "n", short: "n", desc: "no trailing newline" },
    { key: "e", short: "e", desc: "interpret backslash escapes (\\n \\t \\\\ ...)" },
    { key: "E", short: "E", desc: "do not interpret escapes (default)" },
  ],
  raw: true,
  min: 0,
  max: Infinity,
  concepts: ["argv", "quoting", "streams"],
  native: "Shell built-in (also /bin/echo): joins argv[1..] with spaces and calls write(1, ...).",
  examples: ["echo hello world", "echo -e 'a\\tb'", "echo \"$HOME\""],
  run(c) {
    let i = 0;
    let nl = true;
    let esc = false;
    while (i < c.argv.length && /^-[neE]+$/.test(c.argv[i])) {
      for (const f of c.argv[i].slice(1)) {
        if (f === "n") nl = false;
        else if (f === "e") esc = true;
        else esc = false;
      }
      i++;
    }
    let text = c.argv.slice(i).join(" ");
    if (esc) {
      const u = unescape(text);
      text = u.text;
      if (u.stop) nl = false;
    }
    c.out(text + (nl ? "\n" : ""));
    return 0;
  },
};

// ================================================================================================ printf
const printf: CmdSpec = {
  name: "printf",
  usage: "printf FORMAT [argument...]",
  summary: "Format and print data (%s %d %i %u %x %X %o %c %b %%, widths, flags).",
  category: "text",
  builtin: true,
  opts: [],
  raw: true,
  min: 1,
  max: Infinity,
  concepts: ["argv", "quoting", "streams"],
  native: "Shell built-in (also /usr/bin/printf): interprets the format string and calls write(1, ...).",
  examples: ["printf '%s is %d\\n' age 42", "printf '%-8s|%5d|\\n' ab 7", "printf '%05.1f\\n' 3.14159"],
  run(c) {
    if (c.argv.length === 0) {
      c.errln("usage: printf FORMAT [ARGUMENT]...");
      return 2;
    }
    const fmt = c.argv[0];
    const args = c.argv.slice(1);
    let ai = 0;
    let status = 0;
    const num = (s: string | undefined): number => {
      if (s === undefined || s === "") return 0;
      if (/^[+-]?[0-9]+$/.test(s)) return Number(s);
      if (/^[+-]?0[xX][0-9a-fA-F]+$/.test(s)) return parseInt(s, 16);
      if (/^[+-]?[0-9]*\.?[0-9]+([eE][+-]?[0-9]+)?$/.test(s)) return Number(s);
      if (/^['"]./u.test(s)) return s.codePointAt(1)!;
      c.errln(`${s}: invalid number`);
      status = 1;
      return 0;
    };
    const pass = (): { text: string; used: number; stop: boolean } => {
      let out = "";
      let used = 0;
      for (let i = 0; i < fmt.length; i++) {
        c.tick();
        const ch = fmt[i];
        if (ch === "\\") {
          const u = unescape(fmt.slice(i, i + 5));
          // consume only one escape sequence
          const m = /^\\(c|x[0-9a-fA-F]{1,2}|0[0-7]{0,3}|.)/s.exec(fmt.slice(i));
          if (m) {
            const one = unescape(m[0]);
            out += one.text;
            if (one.stop) return { text: out, used, stop: true };
            i += m[0].length - 1;
          } else out += "\\";
          void u;
          continue;
        }
        if (ch !== "%") {
          out += ch;
          continue;
        }
        const m = /^%([-+ 0#]*)([0-9]*)(?:\.([0-9]*))?([a-zA-Z%])/.exec(fmt.slice(i));
        if (!m) {
          c.errln(`${fmt.slice(i, i + 2)}: invalid conversion specification`);
          status = 1;
          out += "%";
          continue;
        }
        i += m[0].length - 1;
        const [, flags, w, p, conv] = m;
        if (conv === "%") {
          out += "%";
          continue;
        }
        const width = w === "" ? 0 : Number(w);
        const left = flags.includes("-");
        const zero = flags.includes("0") && !left;
        const arg = ai < args.length ? args[ai] : undefined;
        if (arg !== undefined) ai++;
        used++;
        let body: string;
        switch (conv) {
          case "s": body = arg ?? ""; if (p !== undefined) body = [...body].slice(0, p === "" ? 0 : Number(p)).join(""); break;
          case "b": { const u = unescape(arg ?? ""); body = u.text; break; }
          case "c": body = arg === undefined || arg === "" ? "" : [...arg][0]; break;
          case "d":
          case "i": { const n = Math.trunc(num(arg)); body = (flags.includes("+") && n >= 0 ? "+" : flags.includes(" ") && n >= 0 ? " " : "") + String(n); break; }
          case "u": body = String(Math.max(0, Math.trunc(num(arg)))); break;
          case "x": body = (flags.includes("#") ? "0x" : "") + Math.trunc(num(arg)).toString(16); break;
          case "X": body = (flags.includes("#") ? "0X" : "") + Math.trunc(num(arg)).toString(16).toUpperCase(); break;
          case "o": body = (flags.includes("#") ? "0" : "") + Math.trunc(num(arg)).toString(8); break;
          case "f": case "F": body = num(arg).toFixed(p === undefined ? 6 : p === "" ? 0 : Number(p)); if (flags.includes("+") && !body.startsWith("-")) body = "+" + body; break;
          case "e": body = num(arg).toExponential(p === undefined ? 6 : p === "" ? 0 : Number(p)).replace(/e([+-])(\d)$/, "e$10$2"); break;
          default:
            c.errln(`%${conv}: invalid conversion specification`);
            status = 1;
            body = "";
        }
        const len = [...body].length;
        if (len < width) {
          if (left) body += " ".repeat(width - len);
          else if (zero && "diuxXofFe".includes(conv)) {
            const sign = /^[+-]/.test(body) ? body[0] : "";
            body = sign + "0".repeat(width - len) + body.slice(sign.length);
          } else body = " ".repeat(width - len) + body;
        }
        out += body;
      }
      return { text: out, used, stop: false };
    };
    for (let round = 0; round < 10000; round++) {
      const r = pass();
      c.out(r.text);
      if (r.stop || r.used === 0 || ai >= args.length) break;
    }
    return status;
  },
};

// ================================================================================================ head / tail
function parseSigned(s: string, what: string): { ok: true; n: number; plus: boolean; minus: boolean } | { ok: false; error: string } {
  const m = /^([+-]?)([0-9]+)$/.exec(s);
  if (!m) return { ok: false, error: `invalid number of ${what}: '${s}'` };
  const n = Number(m[2]);
  if (!Number.isSafeInteger(n)) return { ok: false, error: `invalid number of ${what}: '${s}'` };
  return { ok: true, n, plus: m[1] === "+", minus: m[1] === "-" };
}

function headTailCommon(c: Ctx, tail: boolean): number {
  const bytesArg = lastValue(c.p, "c");
  const linesArg = lastValue(c.p, "n") ?? lastValue(c.p, "num");
  const what = bytesArg !== undefined && linesArg === undefined ? "bytes" : "lines";
  const spec = parseSigned(bytesArg !== undefined && (linesArg === undefined || c.p.flags.has("c")) ? bytesArg : (linesArg ?? "10"), what);
  if (!spec.ok) {
    c.errln(spec.error);
    return 1;
  }
  const byBytes = what === "bytes";
  const quiet = c.p.flags.has("q");
  const verbose = c.p.flags.has("v");
  const ops = c.operands;
  let first = true;
  const out = (name: string, text: string, multiple: boolean) => {
    if (verbose || (multiple && !quiet)) {
      c.out(`${first ? "" : "\n"}==> ${name} <==\n`);
    }
    first = false;
    if (byBytes) {
      if (!tail) c.out(spec.minus ? takeBytes(text, Math.max(0, byteLength(text) - spec.n)) : takeBytes(text, spec.n));
      else if (spec.plus) c.out(takeLastBytes(text, Math.max(0, byteLength(text) - Math.max(0, spec.n - 1))));
      else c.out(spec.n === 0 ? "" : takeLastBytes(text, spec.n));
      return;
    }
    const lines = text === "" ? [] : text.split("\n");
    const endsNl = text.endsWith("\n");
    if (endsNl) lines.pop();
    let sel: string[];
    if (!tail) sel = spec.minus ? lines.slice(0, Math.max(0, lines.length - spec.n)) : lines.slice(0, spec.n);
    else if (spec.plus) sel = lines.slice(Math.max(0, spec.n - 1));
    else sel = spec.n === 0 ? [] : lines.slice(-spec.n);
    if (sel.length === 0) return;
    const lastIsFinal = sel.length > 0 && lines.length > 0 && sel[sel.length - 1] === lines[lines.length - 1] && (tail || sel.length === lines.length);
    c.out(sel.join("\n") + (lastIsFinal && !endsNl ? "" : "\n"));
  };
  // head reads standard input incrementally and stops as soon as it has enough, like the real tool
  if (!tail && stdinWanted(ops) && ops.length === 0 && !byBytes && !spec.minus) {
    let buf = "";
    for (;;) {
      c.tick();
      const r = c.sys.read(0, 4096);
      if (!r.ok) {
        c.errln(`error reading 'standard input': ${r.error.message}`);
        return 1;
      }
      if (r.value === "") break;
      buf += r.value;
      let nl = 0;
      for (const ch of buf) if (ch === "\n") nl++;
      if (nl >= spec.n) break;
    }
    out("standard input", buf, false);
    return 0;
  }
  return eachInput(c, ops, (a, m) => `cannot open '${a}' for reading: ${m}`, out);
}

const headTailOpts = [
  { key: "n", short: "n", long: "lines", arg: "N", desc: "number of lines" },
  { key: "c", short: "c", long: "bytes", arg: "N", desc: "number of bytes" },
  { key: "q", short: "q", long: "quiet", desc: "never print file name headers" },
  { key: "v", short: "v", long: "verbose", desc: "always print file name headers" },
];

const head: CmdSpec = {
  name: "head",
  usage: "head [-n N | -N] [-c N] [-qv] [file...]",
  summary: "Print the first lines (default 10) of each file.",
  category: "text",
  builtin: false,
  opts: headTailOpts,
  numeric: "n",
  min: 0,
  max: Infinity,
  readsStdin: (ops) => stdinWanted(ops),
  concepts: ["pipes", "streams", "file-descriptors"],
  native: "External program: reads the input with read() and stops (then exits) as soon as it has enough lines.",
  examples: ["head -n 3 data/words.txt", "head -5 big.txt", "cat big.txt | head -2"],
  run: (c) => headTailCommon(c, false),
};

const tail: CmdSpec = {
  name: "tail",
  usage: "tail [-n N | -n +N | -N] [-c N] [-qv] [file...]",
  summary: "Print the last lines (default 10) of each file.",
  category: "text",
  builtin: false,
  opts: headTailOpts,
  numeric: "n",
  min: 0,
  max: Infinity,
  readsStdin: (ops) => stdinWanted(ops),
  concepts: ["pipes", "streams", "file-descriptors"],
  native: "External program: reads to the end of the input and prints the last part (tail -f, which follows a growing file, is not supported here).",
  examples: ["tail -n 2 notes.txt", "tail -n +5 data/words.txt", "ls | tail -3"],
  run: (c) => headTailCommon(c, true),
};

// ================================================================================================ wc
const wc: CmdSpec = {
  name: "wc",
  usage: "wc [-lwcmL] [file...]",
  summary: "Count lines, words and bytes.",
  category: "text",
  builtin: false,
  opts: [
    { key: "l", short: "l", long: "lines", desc: "count newline characters" },
    { key: "w", short: "w", long: "words", desc: "count words" },
    { key: "c", short: "c", long: "bytes", desc: "count bytes (UTF-8)" },
    { key: "m", short: "m", long: "chars", desc: "count characters (code points)" },
    { key: "L", short: "L", long: "max-line-length", desc: "longest line length" },
  ],
  min: 0,
  max: Infinity,
  readsStdin: (ops) => stdinWanted(ops),
  concepts: ["pipes", "streams"],
  native: "External program: read() loop counting newlines, word boundaries and bytes.",
  examples: ["wc -l notes.txt", "wc unicode.txt", "ls | wc -l"],
  run(c) {
    const any = ["l", "w", "c", "m", "L"].some((k) => c.p.flags.has(k));
    const cols = any ? ["l", "w", "m", "c", "L"].filter((k) => c.p.flags.has(k)) : ["l", "w", "c"];
    const rows: { name: string | null; vals: number[] }[] = [];
    const tot = cols.map(() => 0);
    const named = c.operands.length > 0;
    const status = eachInput(c, c.operands, plainErr, (name, text) => {
      const vals = cols.map((k) => {
        switch (k) {
          case "l": return text.split("\n").length - 1;
          case "w": return text.split(/\s+/).filter(Boolean).length;
          case "c": return byteLength(text);
          case "m": return codePointCount(text);
          default: return Math.max(0, ...text.split("\n").map((l) => [...l].length));
        }
      });
      vals.forEach((v, i) => (tot[i] = cols[i] === "L" ? Math.max(tot[i], v) : tot[i] + v));
      rows.push({ name: named ? name : null, vals });
    });
    if (rows.length > 1) rows.push({ name: "total", vals: tot });
    const w = rows.length === 1 && cols.length === 1 ? 0 : Math.max(1, ...rows.flatMap((r) => r.vals.map((v) => String(v).length)));
    for (const r of rows) c.out(r.vals.map((v) => String(v).padStart(w)).join(" ") + (r.name ? ` ${r.name}` : "") + "\n");
    return status;
  },
};

// ================================================================================================ grep
const grep: CmdSpec = {
  name: "grep",
  usage: "grep [-ivncloqsEFwxHhrbm N] [-e PATTERN]... [PATTERN] [file...]",
  summary: "Print lines matching a pattern (basic regex by default).",
  category: "text",
  builtin: false,
  opts: [
    { key: "i", short: "i", long: "ignore-case", desc: "ignore case" },
    { key: "v", short: "v", long: "invert-match", desc: "select non-matching lines" },
    { key: "n", short: "n", long: "line-number", desc: "prefix lines with their number" },
    { key: "c", short: "c", long: "count", desc: "print only a count of matching lines" },
    { key: "l", short: "l", long: "files-with-matches", desc: "print only names of files with matches" },
    { key: "L", short: "L", long: "files-without-match", desc: "print only names of files without matches" },
    { key: "o", short: "o", long: "only-matching", desc: "print only the matched parts" },
    { key: "q", short: "q", long: "quiet", desc: "no output; exit 0 as soon as a line matches" },
    { key: "s", short: "s", long: "no-messages", desc: "suppress file error messages" },
    { key: "E", short: "E", long: "extended-regexp", desc: "extended regular expressions" },
    { key: "G", short: "G", long: "basic-regexp", desc: "basic regular expressions (default)" },
    { key: "F", short: "F", long: "fixed-strings", desc: "patterns are plain strings" },
    { key: "w", short: "w", long: "word-regexp", desc: "match whole words" },
    { key: "x", short: "x", long: "line-regexp", desc: "match whole lines" },
    { key: "H", short: "H", long: "with-filename", desc: "always print the file name" },
    { key: "h", short: "h", long: "no-filename", desc: "never print the file name" },
    { key: "r", short: "r", long: "recursive", desc: "search directories recursively" },
    { key: "e", short: "e", long: "regexp", arg: "PATTERN", desc: "use PATTERN (may repeat)" },
    { key: "m", short: "m", long: "max-count", arg: "N", desc: "stop after N matching lines per file" },
  ],
  min: 0,
  max: Infinity,
  readsStdin: (ops, p) => {
    const rest = p.values.has("e") ? ops : ops.slice(1);
    return (rest.length === 0 && !p.flags.has("r")) || rest.includes("-");
  },
  concepts: ["pipes", "streams", "exit-status"],
  native: "External program: reads each input and matches lines with the regex library; exit status 0 = a line matched, 1 = none, 2 = error.",
  examples: ["grep -n hello notes.txt", "grep -ci error data/scores.csv", "ls -l | grep '^d'", "grep -rn main projects"],
  run(c) {
    let patterns = c.p.values.get("e") ?? [];
    let ops = c.operands;
    if (patterns.length === 0) {
      if (ops.length === 0) {
        c.err("Usage: grep [OPTION]... PATTERNS [FILE]...\n");
        return 2;
      }
      patterns = [ops[0]];
      ops = ops.slice(1);
    }
    patterns = patterns.flatMap((p) => p.split("\n"));
    let maxCount = Infinity;
    const mv = lastValue(c.p, "m");
    if (mv !== undefined) {
      const n = parseCount(mv, "max count");
      if (!n.ok) {
        c.errln(n.error);
        return 2;
      }
      maxCount = n.n;
    }
    const re = compileRegex(patterns, { extended: c.p.flags.has("E"), fixed: c.p.flags.has("F"), icase: c.p.flags.has("i"), word: c.p.flags.has("w"), line: c.p.flags.has("x") }, { use: (n) => c.tick(n) });
    if (!re.ok) {
      c.errln(re.error);
      return 2;
    }
    const recursive = c.p.flags.has("r");
    if (recursive && ops.length === 0) ops = ["."];
    const inputs: { arg: string; abs?: string }[] = [];
    let status = 0;
    let hadError = false;
    const quiet = c.p.flags.has("q");
    const complain = (msg: string) => {
      if (!c.p.flags.has("s")) c.errln(msg);
      hadError = true;
    };
    const gather = (abs: string, disp: string, depth: number): void => {
      c.tick();
      const st = statAbs(c, abs);
      if (!st.ok) return complain(`${disp}: ${st.error.message}`);
      if (st.value.type === "file") {
        inputs.push({ arg: disp, abs });
        return;
      }
      if (!recursive) return complain(`${disp}: Is a directory`);
      if (depth > 32) return;
      const l = listAbs(c, abs);
      if (!l.ok) return complain(`${disp}: ${l.error.message}`);
      for (const e of l.value) gather(joinPath(abs, e.name), joinDisplay(disp, e.name), depth + 1);
    };
    if (ops.length === 0) inputs.push({ arg: "-" });
    for (const a of ops) {
      if (a === "-") {
        inputs.push({ arg: "-" });
        continue;
      }
      const abs = c.resolve(a);
      if (!abs.ok) {
        complain(`${a}: ${abs.error.message}`);
        continue;
      }
      gather(abs.value, a, 0);
    }
    const showName = c.p.flags.has("H") || (!c.p.flags.has("h") && (inputs.length > 1 || recursive));
    let matchedAny = false;
    for (const inp of inputs) {
      const r: Result<string> = c.readFile(inp.arg);
      if (!r.ok) {
        complain(`${inp.arg}: ${r.error.message}`);
        continue;
      }
      const name = inp.arg === "-" ? "(standard input)" : inp.arg;
      const prefix = showName ? `${name}:` : "";
      let count = 0;
      let n = 0;
      for (const line of linesOf(r.value)) {
        c.tick();
        n++;
        const hit = re.re.test(line) !== c.p.flags.has("v");
        if (!hit) continue;
        count++;
        matchedAny = true;
        if (quiet) {
          c.out("");
          return 0;
        }
        if (!c.p.flags.has("c") && !c.p.flags.has("l") && !c.p.flags.has("L")) {
          const ln = c.p.flags.has("n") ? `${n}:` : "";
          if (c.p.flags.has("o") && !c.p.flags.has("v")) {
            let from = 0;
            for (;;) {
              const m = re.re.find(line, from);
              if (!m) break;
              if (m.end > m.start) c.out(`${prefix}${ln}${line.slice(m.start, m.end)}\n`);
              from = m.end > m.start ? m.end : m.end + 1;
              if (from > line.length) break;
            }
          } else c.out(`${prefix}${ln}${line}\n`);
        }
        if (count >= maxCount) break;
      }
      if (c.p.flags.has("c")) c.out(`${prefix}${count}\n`);
      if (c.p.flags.has("l") && count > 0) c.out(name + "\n");
      if (c.p.flags.has("L") && count === 0) c.out(name + "\n");
    }
    status = hadError ? 2 : matchedAny || c.p.flags.has("L") ? 0 : 1;
    if (quiet && matchedAny) status = 0;
    return status;
  },
};

// ================================================================================================ sort
const cmpStr = (a: string, b: string): number => {
  if (a === b) return 0;
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done && y.done) return 0;
    if (x.done) return -1;
    if (y.done) return 1;
    const d = x.value.codePointAt(0)! - y.value.codePointAt(0)!;
    if (d !== 0) return d;
  }
};

function leadingNumber(s: string): number {
  const m = /^\s*([+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+))/.exec(s);
  return m ? Number(m[1]) : 0;
}

interface KeyDef {
  from: number;
  to: number | null;
  n: boolean;
  r: boolean;
  f: boolean;
}

function parseKey(s: string): KeyDef | null {
  const m = /^([0-9]+)(?:,([0-9]+))?([nrf]*)$/.exec(s);
  if (!m || Number(m[1]) < 1) return null;
  return { from: Number(m[1]), to: m[2] ? Number(m[2]) : null, n: m[3].includes("n"), r: m[3].includes("r"), f: m[3].includes("f") };
}

const sort: CmdSpec = {
  name: "sort",
  usage: "sort [-rnufsc] [-t SEP] [-k KEY] [-o FILE] [file...]",
  summary: "Sort lines of text (byte order, like LC_ALL=C).",
  category: "text",
  builtin: false,
  opts: [
    { key: "r", short: "r", long: "reverse", desc: "reverse the result" },
    { key: "n", short: "n", long: "numeric-sort", desc: "compare by leading number" },
    { key: "u", short: "u", long: "unique", desc: "output only the first of equal lines" },
    { key: "f", short: "f", long: "ignore-case", desc: "fold lower case to upper case" },
    { key: "s", short: "s", long: "stable", desc: "stable sort: no last-resort comparison" },
    { key: "c", short: "c", long: "check", desc: "check whether the input is sorted; do not sort" },
    { key: "t", short: "t", long: "field-separator", arg: "SEP", desc: "field separator for -k (default: blank runs)" },
    { key: "k", short: "k", long: "key", arg: "KEY", desc: "sort by field: N, N,M with n/r/f suffixes" },
    { key: "o", short: "o", long: "output", arg: "FILE", desc: "write the result to FILE" },
  ],
  min: 0,
  max: Infinity,
  readsStdin: (ops) => stdinWanted(ops),
  concepts: ["pipes", "streams"],
  native: "External program: reads all input into memory, sorts it, then writes it out (so it cannot start output before input ends).",
  examples: ["sort data/words.txt", "sort -rn data/numbers.txt", "sort -t, -k2 -n data/scores.csv", "sort -u names.txt"],
  run(c) {
    const keys: KeyDef[] = [];
    for (const k of c.p.values.get("k") ?? []) {
      const kd = parseKey(k);
      if (!kd) {
        c.errln(`invalid number at field start: invalid count at start of '${k}'`);
        return 2;
      }
      keys.push(kd);
    }
    const sepArg = lastValue(c.p, "t");
    if (sepArg !== undefined && [...sepArg].length !== 1) {
      c.errln(`multi-character tab '${sepArg}'`);
      return 2;
    }
    const lines: string[] = [];
    const status = eachInput(c, c.operands, plainErr, (_n, text) => {
      for (const l of linesOf(text)) lines.push(l);
      c.tick(lines.length);
    });
    if (status) return 2;
    const gk = { n: c.p.flags.has("n"), r: c.p.flags.has("r"), f: c.p.flags.has("f") };
    const fieldsOf = (line: string): string[] => (sepArg !== undefined ? line.split(sepArg) : line.split(/(?<=\S)(?=\s)|(?<=\s)(?=\S)/).reduce<string[]>((acc, part) => (acc.length && /^\s+$/.test(part) ? ((acc[acc.length - 1] += part), acc) : (acc.push(part), acc)), []));
    const keyText = (line: string, k: KeyDef): string => {
      const f = fieldsOf(line);
      const from = k.from - 1;
      const to = k.to === null ? f.length : k.to;
      return f.slice(from, to).join(sepArg ?? "");
    };
    const cmpKey = (a: string, b: string, o: { n: boolean; r: boolean; f: boolean }, ka?: KeyDef): number => {
      const x = ka ? keyText(a, ka) : a;
      const y = ka ? keyText(b, ka) : b;
      let d: number;
      if (o.n) d = leadingNumber(x) - leadingNumber(y);
      else d = cmpStr(o.f ? x.toUpperCase() : x, o.f ? y.toUpperCase() : y);
      return o.r ? -d : d;
    };
    const cmp = (a: string, b: string): number => {
      c.tick();
      if (keys.length === 0) return cmpKey(a, b, gk);
      for (const k of keys) {
        const d = cmpKey(a, b, { n: k.n || (gk.n && !k.r && !k.f && false), r: k.r || (k.n || k.f ? false : gk.r), f: k.f }, k);
        if (d !== 0) return d;
      }
      return 0;
    };
    const last = (a: string, b: string) => (c.p.flags.has("s") || c.p.flags.has("u") ? 0 : gk.r ? -cmpStr(a, b) : cmpStr(a, b));
    if (c.p.flags.has("c")) {
      for (let i = 1; i < lines.length; i++) {
        const d = cmp(lines[i - 1], lines[i]) || last(lines[i - 1], lines[i]);
        if (d > 0 || (c.p.flags.has("u") && cmp(lines[i - 1], lines[i]) === 0)) {
          c.errln(`${c.operands[0] ?? "-"}:${i + 1}: disorder: ${lines[i]}`);
          return 1;
        }
      }
      return 0;
    }
    const indexed = lines.map((l, i) => ({ l, i }));
    indexed.sort((a, b) => cmp(a.l, b.l) || last(a.l, b.l) || a.i - b.i);
    let result = indexed.map((x) => x.l);
    if (c.p.flags.has("u")) result = result.filter((l, i) => i === 0 || cmp(result[i - 1], l) !== 0);
    const text = result.length ? result.join("\n") + "\n" : "";
    const o = lastValue(c.p, "o");
    if (o !== undefined) {
      const abs = c.resolve(o);
      if (!abs.ok) {
        c.errln(`open failed: ${o}: ${abs.error.message}`);
        return 2;
      }
      const w = c.writeFile(abs.value, text, {});
      if (!w.ok) {
        c.errln(`open failed: ${o}: ${w.error.message}`);
        return 2;
      }
      return 0;
    }
    c.out(text);
    return 0;
  },
};

// ================================================================================================ uniq
const uniq: CmdSpec = {
  name: "uniq",
  usage: "uniq [-cduiu] [file]",
  summary: "Filter adjacent duplicate lines (sort first to group them).",
  category: "text",
  builtin: false,
  opts: [
    { key: "c", short: "c", long: "count", desc: "prefix lines by the number of occurrences" },
    { key: "d", short: "d", long: "repeated", desc: "only print duplicated lines (one per group)" },
    { key: "u", short: "u", long: "unique", desc: "only print lines that are not repeated" },
    { key: "i", short: "i", long: "ignore-case", desc: "ignore case when comparing" },
  ],
  min: 0,
  max: 1,
  readsStdin: (ops) => stdinWanted(ops),
  concepts: ["pipes", "streams"],
  native: "External program: compares each line with the previous one while streaming.",
  examples: ["sort data/words.txt | uniq -c", "uniq -d list.txt"],
  run(c) {
    const lines: string[] = [];
    const status = eachInput(c, c.operands, plainErr, (_n, t) => void lines.push(...linesOf(t)));
    if (status) return 1;
    const norm = (s: string) => (c.p.flags.has("i") ? s.toLowerCase() : s);
    let i = 0;
    while (i < lines.length) {
      c.tick();
      let j = i + 1;
      while (j < lines.length && norm(lines[j]) === norm(lines[i])) j++;
      const n = j - i;
      const show = c.p.flags.has("d") ? n > 1 : c.p.flags.has("u") ? n === 1 : true;
      if (show) c.out(`${c.p.flags.has("c") ? String(n).padStart(7) + " " : ""}${lines[i]}\n`);
      i = j;
    }
    return 0;
  },
};

// ================================================================================================ cut
function parseList(s: string): { ok: true; ranges: [number, number][] } | { ok: false } {
  const ranges: [number, number][] = [];
  for (const part of s.split(",")) {
    const m = /^([0-9]*)(-?)([0-9]*)$/.exec(part);
    if (!m || part === "" || part === "-") return { ok: false };
    const a = m[1] === "" ? 1 : Number(m[1]);
    const b = m[2] === "" ? a : m[3] === "" ? Infinity : Number(m[3]);
    if (a < 1 || b < a) return { ok: false };
    ranges.push([a, b]);
  }
  return { ok: true, ranges };
}

const cut: CmdSpec = {
  name: "cut",
  usage: "cut (-f LIST | -c LIST) [-d DELIM] [-s] [file...]",
  summary: "Select fields or characters from each line.",
  category: "text",
  builtin: false,
  opts: [
    { key: "f", short: "f", long: "fields", arg: "LIST", desc: "select fields (1-based: 1,3  2-4  3-)" },
    { key: "c", short: "c", long: "characters", arg: "LIST", desc: "select characters" },
    { key: "d", short: "d", long: "delimiter", arg: "DELIM", desc: "field delimiter (one character, default tab)" },
    { key: "s", short: "s", long: "only-delimited", desc: "skip lines without the delimiter" },
  ],
  min: 0,
  max: Infinity,
  readsStdin: (ops) => stdinWanted(ops),
  concepts: ["pipes", "streams"],
  native: "External program: splits each line and prints the selected parts (-b, byte selection, is not supported here).",
  examples: ["cut -d, -f1,3 data/scores.csv", "cut -c1-5 notes.txt", "echo a:b:c | cut -d: -f2"],
  run(c) {
    const f = lastValue(c.p, "f");
    const ch = lastValue(c.p, "c");
    if (f === undefined && ch === undefined) {
      c.errln("you must specify a list of bytes, characters, or fields");
      return 1;
    }
    if (f !== undefined && ch !== undefined) {
      c.errln("only one type of list may be specified");
      return 1;
    }
    const delim = lastValue(c.p, "d") ?? "\t";
    if ([...delim].length !== 1) {
      c.errln("the delimiter must be a single character");
      return 1;
    }
    if (ch !== undefined && c.p.values.has("d")) {
      c.errln("an input delimiter may be specified only when operating on fields");
      return 1;
    }
    const list = parseList((f ?? ch)!);
    if (!list.ok) {
      c.errln(`invalid ${f !== undefined ? "field" : "byte/character position"} list: '${(f ?? ch)!}'`);
      return 1;
    }
    const inRanges = (i: number) => list.ranges.some(([a, b]) => i >= a && i <= b);
    return eachInput(c, c.operands, plainErr, (_n, text) => {
      for (const line of linesOf(text)) {
        c.tick();
        if (ch !== undefined) c.out([...line].filter((_, i) => inRanges(i + 1)).join("") + "\n");
        else if (!line.includes(delim)) {
          if (!c.p.flags.has("s")) c.out(line + "\n");
        } else c.out(line.split(delim).filter((_, i) => inRanges(i + 1)).join(delim) + "\n");
      }
    });
  },
};

// ================================================================================================ tr
const CLASSES: Record<string, (ch: string) => boolean> = {
  lower: (c) => /[a-z]/.test(c),
  upper: (c) => /[A-Z]/.test(c),
  digit: (c) => /[0-9]/.test(c),
  alpha: (c) => /[A-Za-z]/.test(c),
  alnum: (c) => /[A-Za-z0-9]/.test(c),
  space: (c) => /[ \t\n\r\f\v]/.test(c),
  punct: (c) => /[!-/:-@[-`{-~]/.test(c),
  blank: (c) => c === " " || c === "\t",
};

function expandSet(s: string): { ok: true; chars: string[] } | { ok: false; error: string } {
  const out: string[] = [];
  const src = [...s];
  const unesc = (i: number): [string, number] => {
    if (src[i] !== "\\" || i + 1 >= src.length) return [src[i], 1];
    const n = src[i + 1];
    const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", a: "\x07", b: "\b", f: "\f", v: "\v" };
    return [map[n] ?? n, 2];
  };
  for (let i = 0; i < src.length; ) {
    if (src[i] === "[" && src[i + 1] === ":") {
      const end = src.indexOf(":", i + 2);
      if (end !== -1 && src[end + 1] === "]") {
        const name = src.slice(i + 2, end).join("");
        const pred = CLASSES[name];
        if (!pred) return { ok: false, error: `invalid character class '${name}'` };
        for (let cp = 0; cp < 128; cp++) if (pred(String.fromCharCode(cp))) out.push(String.fromCharCode(cp));
        i = end + 2;
        continue;
      }
    }
    const [a, la] = unesc(i);
    if (src[i + la] === "-" && i + la + 1 < src.length) {
      const [b, lb] = unesc(i + la + 1);
      const x = a.codePointAt(0)!;
      const y = b.codePointAt(0)!;
      if (x > y) return { ok: false, error: `range-endpoints of '${a}-${b}' are in reverse collating sequence order` };
      if (y - x > 70000) return { ok: false, error: "range too large" };
      for (let cp = x; cp <= y; cp++) out.push(String.fromCodePoint(cp));
      i += la + 1 + lb;
      continue;
    }
    out.push(a);
    i += la;
  }
  return { ok: true, chars: out };
}

const tr: CmdSpec = {
  name: "tr",
  usage: "tr [-cds] SET1 [SET2]",
  summary: "Translate, squeeze or delete characters from standard input.",
  category: "text",
  builtin: false,
  opts: [
    { key: "c", short: "c", long: "complement", desc: "use the complement of SET1" },
    { key: "d", short: "d", long: "delete", desc: "delete characters in SET1" },
    { key: "s", short: "s", long: "squeeze-repeats", desc: "squeeze repeated output characters" },
  ],
  min: 1,
  max: 2,
  readsStdin: () => true,
  concepts: ["pipes", "streams"],
  native: "External program: reads standard input only (never files) and maps every character through a table.",
  examples: ["echo hello | tr a-z A-Z", "echo 'a  b' | tr -s ' '", "echo abc123 | tr -d 0-9"],
  run(c) {
    const del = c.p.flags.has("d");
    const squeeze = c.p.flags.has("s");
    const comp = c.p.flags.has("c");
    const [s1a, s2a] = c.operands;
    if (del && !squeeze && s2a !== undefined) {
      c.errln(`extra operand '${s2a}'\nOnly one string may be given when deleting without squeezing repeats.`);
      return 1;
    }
    if (!del && !squeeze && s2a === undefined) {
      c.errln(`missing operand after '${s1a}'\nTwo strings must be given when translating.`);
      return 1;
    }
    const e1 = expandSet(s1a);
    if (!e1.ok) {
      c.errln(e1.error);
      return 1;
    }
    const e2 = s2a === undefined ? null : expandSet(s2a);
    if (e2 && !e2.ok) {
      c.errln(e2.error);
      return 1;
    }
    const set1 = new Set(e1.chars);
    const in1 = (ch: string) => set1.has(ch) !== comp;
    const set2 = e2 && e2.ok ? e2.chars : [];
    const translating = !del && set2.length > 0;
    if (translating && set2.length === 0) {
      c.errln("when not truncating set1, string2 must be non-empty");
      return 1;
    }
    const map = new Map<string, string>();
    if (translating && !comp) e1.chars.forEach((ch, i) => map.has(ch) || map.set(ch, set2[Math.min(i, set2.length - 1)]));
    const lastOf2 = set2[set2.length - 1];
    const squeezeSet = new Set(translating || (squeeze && del) ? set2 : e1.chars);
    const inSq = (ch: string) => (translating || (squeeze && del) ? squeezeSet.has(ch) : squeezeSet.has(ch) !== comp);
    const input = c.readStdin();
    if (!input.ok) {
      c.errln(`read error: ${input.error.message}`);
      return 1;
    }
    let out = "";
    let prev: string | null = null;
    for (const ch of input.value) {
      c.tick();
      let o: string | null = ch;
      if (del) {
        if (in1(ch)) o = null;
      } else if (translating) {
        if (comp) {
          if (in1(ch)) o = lastOf2;
        } else o = map.get(ch) ?? ch;
      }
      if (o === null) continue;
      if (squeeze && inSq(o) && prev === o) continue;
      out += o;
      prev = o;
    }
    c.out(out);
    return 0;
  },
};

// ================================================================================================ diff
type Op = { t: "=" | "-" | "+"; a: number; b: number; line: string };

function diffOps(a: string[], b: string[], tick: (n: number) => void): Op[] | null {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const n = am.length;
  const m = bm.length;
  if ((n + 1) * (m + 1) > 4_000_000) return null;
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) dp[i * w + j] = am[i] === bm[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    tick(m);
  }
  const ops: Op[] = [];
  for (let i = 0; i < pre; i++) ops.push({ t: "=", a: i, b: i, line: a[i] });
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && am[i] === bm[j]) {
      ops.push({ t: "=", a: pre + i, b: pre + j, line: am[i] });
      i++;
      j++;
    } else if (j >= m || (i < n && dp[(i + 1) * w + j] >= dp[i * w + j + 1])) {
      ops.push({ t: "-", a: pre + i, b: pre + j, line: am[i] });
      i++;
    } else {
      ops.push({ t: "+", a: pre + i, b: pre + j, line: bm[j] });
      j++;
    }
  }
  for (let k = 0; k < suf; k++) ops.push({ t: "=", a: a.length - suf + k, b: b.length - suf + k, line: a[a.length - suf + k] });
  return ops;
}

const rng = (from: number, to: number) => (to === from ? `${from}` : `${from},${to}`);

const diff: CmdSpec = {
  name: "diff",
  usage: "diff [-uq] file1 file2",
  summary: "Compare two files line by line (exit 0 same, 1 different, 2 error).",
  category: "text",
  builtin: false,
  opts: [
    { key: "u", short: "u", long: "unified", desc: "unified format with 3 lines of context" },
    { key: "q", short: "q", long: "brief", desc: "only report whether files differ" },
  ],
  min: 2,
  max: 2,
  readsStdin: (ops) => ops.includes("-"),
  concepts: ["streams", "exit-status"],
  native: "External program: reads both files and computes a longest-common-subsequence edit script.",
  examples: ["diff a.txt b.txt", "diff -u old.txt new.txt"],
  run(c) {
    const [pa, pb] = c.operands;
    const ra = c.readFile(pa);
    if (!ra.ok) {
      c.errln(`${pa}: ${ra.error.message}`);
      return 2;
    }
    const rb = c.readFile(pb);
    if (!rb.ok) {
      c.errln(`${pb}: ${rb.error.message}`);
      return 2;
    }
    if (ra.value === rb.value) return 0;
    const a = linesOf(ra.value);
    const b = linesOf(rb.value);
    if (c.p.flags.has("q")) {
      c.out(`Files ${pa} and ${pb} differ\n`);
      return 1;
    }
    const ops = diffOps(a, b, (n) => c.tick(n));
    if (!ops) {
      c.errln("files are too large to compare in the simulator");
      return 2;
    }
    if (c.p.flags.has("u")) {
      c.out(`--- ${pa}\n+++ ${pb}\n`);
      const ctx = 3;
      let i = 0;
      while (i < ops.length) {
        while (i < ops.length && ops[i].t === "=") i++;
        if (i >= ops.length) break;
        let start = Math.max(0, i - ctx);
        let end = i;
        // extend the hunk while changes are within 2*ctx of each other
        let lastChange = i;
        for (let k = i; k < ops.length; k++) {
          if (ops[k].t !== "=") lastChange = k;
          else if (k - lastChange > 2 * ctx) break;
          end = k;
        }
        end = Math.min(ops.length, lastChange + ctx + 1);
        if (start < 0) start = 0;
        const hunk = ops.slice(start, end);
        const aN = hunk.filter((o) => o.t !== "+").length;
        const bN = hunk.filter((o) => o.t !== "-").length;
        const aStart = hunk.find((o) => o.t !== "+")?.a ?? (hunk[0].a);
        const bStart = hunk.find((o) => o.t !== "-")?.b ?? (hunk[0].b);
        const fmt = (s: number, n: number) => (n === 0 ? `${s},0` : n === 1 ? `${s + 1}` : `${s + 1},${n}`);
        c.out(`@@ -${fmt(aN === 0 ? aStart : aStart, aN)} +${fmt(bN === 0 ? bStart : bStart, bN)} @@\n`);
        for (const o of hunk) c.out(`${o.t === "=" ? " " : o.t}${o.line}\n`);
        i = end;
      }
      return 1;
    }
    let i = 0;
    while (i < ops.length) {
      if (ops[i].t === "=") {
        i++;
        continue;
      }
      let j = i;
      while (j < ops.length && ops[j].t !== "=") j++;
      const seg = ops.slice(i, j);
      const dels = seg.filter((o) => o.t === "-");
      const adds = seg.filter((o) => o.t === "+");
      const aFirst = seg[0].a;
      const bFirst = seg[0].b;
      if (dels.length && adds.length) c.out(`${rng(aFirst + 1, aFirst + dels.length)}c${rng(bFirst + 1, bFirst + adds.length)}\n`);
      else if (dels.length) c.out(`${rng(aFirst + 1, aFirst + dels.length)}d${bFirst}\n`);
      else c.out(`${aFirst}a${rng(bFirst + 1, bFirst + adds.length)}\n`);
      for (const d of dels) c.out(`< ${d.line}\n`);
      if (dels.length && adds.length) c.out("---\n");
      for (const d of adds) c.out(`> ${d.line}\n`);
      i = j;
    }
    return 1;
  },
};

// ================================================================================================ tee
const tee: CmdSpec = {
  name: "tee",
  usage: "tee [-a] [file...]",
  summary: "Copy standard input to standard output and to files.",
  category: "text",
  builtin: false,
  opts: [{ key: "a", short: "a", long: "append", desc: "append to the files instead of truncating them" }],
  min: 0,
  max: Infinity,
  readsStdin: () => true,
  concepts: ["pipes", "file-descriptors", "streams"],
  native: "External program: a read() loop that write()s every chunk to fd 1 and to each file it opened.",
  examples: ["echo hi | tee out.txt", "ls | tee -a list.txt | wc -l"],
  run(c) {
    let status = 0;
    const fds: { fd: number; name: string; dead: boolean }[] = [];
    for (const arg of c.operands) {
      const abs = c.resolve(arg);
      if (!abs.ok) {
        c.errln(`${arg}: ${abs.error.message}`);
        status = 1;
        continue;
      }
      const fd = c.sys.open(abs.value, c.p.flags.has("a") ? { write: true, create: true, append: true } : { write: true, create: true, trunc: true });
      if (!fd.ok) {
        c.errln(`${arg}: ${fd.error.message}`);
        status = 1;
        continue;
      }
      fds.push({ fd: fd.value, name: arg, dead: false });
    }
    for (;;) {
      c.tick();
      const r = c.sys.read(0, 4096);
      if (!r.ok) {
        c.errln(`standard input: ${r.error.message}`);
        status = 1;
        break;
      }
      if (r.value === "") break;
      c.out(r.value);
      for (const f of fds) {
        if (f.dead) continue;
        let rest = r.value;
        while (rest !== "") {
          const w = c.sys.write(f.fd, rest);
          if (!w.ok || w.value <= 0) {
            c.errln(`${f.name}: ${w.ok ? "write made no progress" : w.error.message}`);
            f.dead = true;
            status = 1;
            break;
          }
          rest = takeBytes(rest, byteLength(rest)).slice(takeBytes(rest, w.value).length);
        }
      }
    }
    for (const f of fds) {
      const cl = f.dead ? c.sys.close(f.fd, { abort: true }) : c.sys.close(f.fd);
      if (!cl.ok) {
        c.errln(`${f.name}: ${cl.error.message}`);
        status = 1;
      }
    }
    return status;
  },
};

export const TEXT_COMMANDS: CmdSpec[] = [echo, printf, head, tail, wc, grep, sort, uniq, cut, tr, diff, tee];

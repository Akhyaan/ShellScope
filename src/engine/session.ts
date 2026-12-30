import { HOME } from "./vfs";

export interface Variable {
  value: string;
  exported: boolean;
}

export const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const MAX_VARS = 128;
export const MAX_VALUE = 4096;

/** Per-process shell state: working directory and environment variables. */
export class SessionState {
  cwd: string;
  vars: Map<string, Variable>;
  lastStatus = 0;

  constructor(cwd: string = HOME, vars?: Map<string, Variable>) {
    this.cwd = cwd;
    this.vars = vars ?? new Map();
  }

  static initial(): SessionState {
    const s = new SessionState(HOME);
    const defaults: [string, string][] = [
      ["HOME", HOME],
      ["USER", "student"],
      ["LOGNAME", "student"],
      ["SHELL", "/bin/shellscope"],
      ["PATH", "/usr/bin:/bin"],
      ["PWD", HOME],
      ["LANG", "C.UTF-8"],
      ["HOSTNAME", "shellscope"],
      ["TERM", "xterm-256color"],
    ];
    for (const [k, v] of defaults) s.vars.set(k, { value: v, exported: true });
    return s;
  }

  clone(): SessionState {
    const c = new SessionState(this.cwd, new Map([...this.vars].map(([k, v]) => [k, { ...v }])));
    c.lastStatus = this.lastStatus;
    return c;
  }

  get(name: string): string | undefined {
    return this.vars.get(name)?.value;
  }

  set(name: string, value: string, exported?: boolean): boolean {
    if (!VAR_NAME.test(name) || value.length > MAX_VALUE) return false;
    const cur = this.vars.get(name);
    if (!cur && this.vars.size >= MAX_VARS) return false;
    this.vars.set(name, { value, exported: exported ?? cur?.exported ?? false });
    return true;
  }

  unset(name: string): void {
    this.vars.delete(name);
  }

  exported(): [string, string][] {
    return [...this.vars].filter(([, v]) => v.exported).map(([k, v]) => [k, v.value] as [string, string]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  }

  serialize(): { cwd: string; vars: [string, string, boolean][]; lastStatus: number } {
    return { cwd: this.cwd, vars: [...this.vars].map(([k, v]) => [k, v.value, v.exported]), lastStatus: this.lastStatus };
  }

  static fromJSON(data: unknown): SessionState | null {
    if (typeof data !== "object" || data === null) return null;
    const d = data as { cwd?: unknown; vars?: unknown; lastStatus?: unknown };
    if (typeof d.cwd !== "string" || !Array.isArray(d.vars) || d.vars.length > MAX_VARS) return null;
    const s = new SessionState(d.cwd);
    for (const e of d.vars) {
      if (!Array.isArray(e) || typeof e[0] !== "string" || typeof e[1] !== "string" || typeof e[2] !== "boolean") return null;
      if (!VAR_NAME.test(e[0]) || e[1].length > MAX_VALUE) return null;
      s.vars.set(e[0], { value: e[1], exported: e[2] });
    }
    if (typeof d.lastStatus === "number" && Number.isInteger(d.lastStatus)) s.lastStatus = d.lastStatus & 0xff;
    return s;
  }
}

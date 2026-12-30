import { ALL_COMMANDS } from "../engine/commands";
import { MAX_FDS, MAX_OUTPUT, PIPE_CAPACITY } from "../engine/kernel";
import { BLOCK, DISK_BYTES, MAX_DEPTH, MAX_FILE_BYTES, MAX_NAME_BYTES, MAX_NODES, MAX_PATH_BYTES } from "../engine/vfs";
import { MAX_LINE, MAX_PIPELINES, MAX_STAGES, MAX_WORD, MAX_WORDS } from "../engine/parser";
import { Panel } from "./bits";

const CATS: [string, string][] = [
  ["files", "Files and directories"],
  ["text", "Text processing"],
  ["system", "System information"],
  ["shell", "Shell built-ins"],
  ["lab", "Lab fixtures"],
];

export function Reference() {
  return (
    <div className="page">
      <Panel title="Shell syntax">
        <table className="grid wide">
          <tbody>
            <tr><th><code>cmd arg …</code></th><td>Words are separated by spaces and tabs.</td></tr>
            <tr><th><code>'…'</code> <code>"…"</code> <code>\x</code></th><td>Single quotes are literal; double quotes allow $VAR; a backslash escapes one character.</td></tr>
            <tr><th><code>a ; b</code></th><td>Run a, then b, whatever a's status was. A newline also separates commands.</td></tr>
            <tr><th><code>a | b</code></th><td>Connect a's standard output to b's standard input (up to {MAX_STAGES} stages).</td></tr>
            <tr><th><code>&gt; f</code> <code>&gt;&gt; f</code> <code>&lt; f</code></th><td>Redirect standard output (truncate / append) or input.</td></tr>
            <tr><th><code>2&gt; f</code> <code>2&gt;&gt; f</code> <code>N&gt;&amp;M</code></th><td>Redirect another descriptor, or duplicate one (<code>2&gt;&amp;1</code>). Applied left to right.</td></tr>
            <tr><th><code>$NAME</code> <code>${"{NAME}"}</code> <code>$?</code> <code>$$</code> <code>~</code></th><td>Variable, last exit status, shell pid, home directory. No word splitting.</td></tr>
            <tr><th><code>NAME=value cmd</code></th><td>Assignment alone sets a shell variable; before a command it applies to that command only.</td></tr>
            <tr><th><code># …</code></th><td>Comment to end of line.</td></tr>
          </tbody>
        </table>
        <h3>Exit statuses</h3>
        <p><code>0</code> success · <code>1</code> failure · <code>2</code> usage or syntax error · <code>126</code> cannot execute · <code>127</code> command not found · <code>141</code> killed by SIGPIPE.</p>
      </Panel>
      {CATS.map(([cat, title]) => (
        <Panel key={cat} title={title}>
          {ALL_COMMANDS.filter((c) => c.category === cat).map((c) => (
            <article key={c.name} className="cmd-ref" id={`cmd-${c.name}`}>
              <h3><code>{c.name}</code> <span className={`badge ${c.builtin ? "info" : ""}`}>{c.builtin ? "built-in" : "external"}</span></h3>
              <p><code>{c.usage}</code></p>
              <p>{c.summary}</p>
              {c.opts.length > 0 && (
                <table className="grid">
                  <tbody>
                    {c.opts.map((o) => (
                      <tr key={o.key}>
                        <th><code>{[o.short ? `-${o.short}` : "", o.long ? `--${o.long}` : ""].filter(Boolean).join(", ")}{o.arg ? ` ${o.arg}` : ""}</code></th>
                        <td>{o.desc}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {c.examples && <p className="small">Examples: {c.examples.map((e) => <code key={e}>{e}</code>)}</p>}
              <p className="muted small">Natively: {c.native}</p>
            </article>
          ))}
        </Panel>
      ))}
      <Panel title="Limits">
        <table className="grid wide">
          <tbody>
            {([
              ["File size", `${MAX_FILE_BYTES / 1024} KiB`],
              ["Virtual disk", `${DISK_BYTES / 1024} KiB in ${BLOCK}-byte blocks (a directory uses one block)`],
              ["Nodes (files + directories)", String(MAX_NODES)],
              ["Directory depth", String(MAX_DEPTH)],
              ["Name / path length", `${MAX_NAME_BYTES} / ${MAX_PATH_BYTES} bytes`],
              ["Terminal output per command line", `${MAX_OUTPUT / 1024} KiB`],
              ["Descriptors per process", String(MAX_FDS)],
              ["Pipe capacity", `${PIPE_CAPACITY / 1024} KiB`],
              ["Pipeline stages / commands per line", `${MAX_STAGES} / ${MAX_PIPELINES}`],
              ["Line / word length, words per command", `${MAX_LINE} / ${MAX_WORD} / ${MAX_WORDS}`],
              ["Trace events per command line", "1500 (then truncated with a notice)"],
            ] as [string, string][]).map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}
          </tbody>
        </table>
      </Panel>
      <Panel title="Not supported (documented)">
        <ul>
          <li>Symbolic links and hard links: the filesystem is a plain tree, so there is no <code>ln</code> and link counts are those of directories.</li>
          <li>Wildcards (<code>*.txt</code>): rejected with a message; use <code>find -name</code> or <code>grep -r</code>. Only <code>find -name</code> and <code>case</code>-style matching use glob patterns.</li>
          <li><code>&amp;&amp;</code>, <code>||</code>, <code>&amp;</code>, subshells, here-documents, command substitution, arithmetic: rejected at parse time, nothing runs.</li>
          <li><code>tail -f</code>, <code>cut -b</code>, grep back-references and context options (<code>-A -B -C</code>), <code>find -exec</code>/<code>-delete</code>, <code>sudo</code>, <code>chown</code>.</li>
          <li>Real concurrency or signals other than the modelled SIGPIPE; processes run one at a time to completion.</li>
        </ul>
      </Panel>
    </div>
  );
}

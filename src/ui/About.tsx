import { Panel } from "./bits";

export function About() {
  return (
    <div className="page">
      <Panel title="What ShellScope is">
        <p>ShellScope is an interactive operating-systems laboratory that runs entirely in your browser. A small simulated machine, with a virtual filesystem, per-process descriptor tables, pipes and a process table, executes a Unix-like shell and about 40 commands. Every step is recorded as an event so you can see exactly how a command line becomes system-level operations.</p>
      </Panel>
      <Panel title="Real, modelled and conceptual">
        <table className="grid wide">
          <tbody>
            <tr><th><span className="badge kind-virtual">REAL · virtual kernel</span></th><td>The filesystem, permission checks, descriptor tables, pipes, buffering and process table are real code. An event with this label records an operation that actually ran and the result it actually returned. Failed operations are always shown as failures.</td></tr>
            <tr><th><span className="badge kind-engine">REAL · interpreter</span></th><td>Parsing, expansion, validation, dispatch and exit handling performed by the ShellScope interpreter.</td></tr>
            <tr><th><span className="badge kind-conceptual">CONCEPTUAL</span></th><td>fork(), execve() and waitpid() as they happen on a real OS. They are explained, never observed: commands are JavaScript functions called inside a process record.</td></tr>
            <tr><th>Modelled</th><td>Scheduling: processes run one at a time to completion, and a pipeline stage that never reads its input runs first so the broken-pipe outcome is deterministic.</td></tr>
          </tbody>
        </table>
      </Panel>
      <Panel title="Safety">
        <ul>
          <li>Nothing runs on your computer. There is no access to your real files, network or processes.</li>
          <li>No <code>eval</code>, <code>Function</code> or dynamic code execution; user text is never interpreted as code, and patterns are matched by ShellScope's own engine rather than <code>RegExp</code>.</li>
          <li>Terminal output is rendered as plain text, never as HTML.</li>
          <li>All resources are bounded (see Reference → Limits) and cleaned up after every command.</li>
          <li>Your session (files, history, progress) is saved only in this browser's local storage. “Reset session” erases it.</li>
        </ul>
      </Panel>
    </div>
  );
}

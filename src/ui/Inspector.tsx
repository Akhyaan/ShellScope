import { useEffect } from "react";
import type { KeyboardEvent } from "react";
import type { InspectorTab } from "../store";
import { useStore } from "../store";
import { LessonLink, KindBadge, StatusMark } from "./bits";
import { eventChanges } from "./explain";
import { buildModel, type FdRow, type ProcView } from "./model";

const TABS: { id: InspectorTab; label: string }[] = [
  { id: "event", label: "Event" },
  { id: "processes", label: "Processes" },
  { id: "pipeline", label: "Pipeline" },
  { id: "descriptors", label: "Descriptors" },
];

const FD_NAME: Record<number, string> = { 0: "stdin", 1: "stdout", 2: "stderr" };

function FdTable({ rows, leaked }: { rows: FdRow[]; leaked: number[] }) {
  const advanced = useStore((s) => s.advanced);
  if (rows.length === 0 && leaked.length === 0) return <p className="muted small">no descriptors open</p>;
  return (
    <table className="grid">
      <thead><tr><th>fd</th><th>refers to</th>{advanced && <th>flags</th>}</tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.fd} className={r.fd >= 3 ? "open" : ""}>
            <td><code>{r.fd}</code>{FD_NAME[r.fd] ? <span className="muted small"> {FD_NAME[r.fd]}</span> : null}</td>
            <td>{r.target}</td>
            {advanced && <td className="muted">{r.flags || "—"}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const STATE_HELP: Record<string, string> = {
  READY: "created, not yet scheduled",
  RUNNING: "executing",
  WAITING: "blocked in waitpid() until a child ends",
  ZOMBIE: "has exited; its status waits to be collected",
  REAPED: "status collected; the process is gone",
};

function ProcCard({ p }: { p: ProcView }) {
  return (
    <li className={`proc state-${p.state}`}>
      <div className="proc-head">
        <strong>pid {p.pid}</strong> <code>{p.argv.join(" ")}</code>
        <span className={`badge state`} title={STATE_HELP[p.state]}>{p.state}</span>
      </div>
      <div className="muted small">
        {p.kind === "shell" ? "the shell" : `child of ${p.ppid}`} · {STATE_HELP[p.state]}
        {p.exitCode !== null ? ` · exit ${p.exitCode}` : ""}
        {p.signal ? ` · killed by ${p.signal}` : ""}
      </div>
    </li>
  );
}

export function Inspector() {
  const traces = useStore((s) => s.traces);
  const selectedId = useStore((s) => s.selectedTraceId);
  const playhead = useStore((s) => s.playhead);
  const tab = useStore((s) => s.tab);
  const advanced = useStore((s) => s.advanced);
  const setTab = useStore((s) => s.setTab);
  const trace = traces.find((t) => t.id === selectedId) ?? null;
  const events = trace?.result.events ?? [];
  const ev = playhead >= 0 ? events[playhead] : undefined;
  const model = trace ? buildModel(events, playhead) : null;

  useEffect(() => {
    if (tab === "concept") setTab("event");
  }, [tab, setTab]);

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = TABS.findIndex((t) => t.id === tab);
    if (e.key === "ArrowRight") setTab(TABS[(i + 1) % TABS.length].id);
    else if (e.key === "ArrowLeft") setTab(TABS[(i + TABS.length - 1) % TABS.length].id);
    else return;
    e.preventDefault();
  };

  return (
    <div className="inspector">
      <div className="tabs" role="tablist" aria-label="Inspector views" onKeyDown={onTabKey}>
        {TABS.map((t) => (
          <button key={t.id} role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls="inspector-panel" tabIndex={tab === t.id ? 0 : -1} className={`tab ${tab === t.id ? "on" : ""}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="inspector-panel" aria-labelledby={`tab-${tab}`}>
        {!trace || !model ? (
          <p className="empty">Select an event in the timeline to inspect it.</p>
        ) : tab === "event" ? (
          !ev ? (
            <p className="empty">Playhead is before the first event. Step forward to inspect an event.</p>
          ) : (
            <div className="fade-in" key={ev.id}>
              <h3 className="ev-title">
                {ev.operation} <KindBadge kind={ev.kind} /> <StatusMark status={ev.status} />
              </h3>
              <p className={ev.status === "error" ? "err" : ""}><strong>Result:</strong> {ev.result}</p>
              {eventChanges(ev, playhead).length > 0 && (
                <ul className="changes" aria-label="What changed">
                  {eventChanges(ev, playhead).map((c, i) => <li key={i} className={`chg-${c.kind}`}><span className="chg-kind">{c.kind}</span> {c.text}</li>)}
                </ul>
              )}
              {ev.concept && <p className="small"><LessonLink concept={ev.concept} /></p>}
              <details open={advanced} key={`d-${advanced}`}>
                <summary>Details: what happens, input, native equivalent</summary>
                <table className="kv">
                  <tbody>
                    <tr><th>What happens</th><td>{ev.explanation}</td></tr>
                    <tr><th>Input</th><td><code>{ev.input}</code></td></tr>
                    {ev.pid !== undefined && <tr><th>Process</th><td>pid {ev.pid}</td></tr>}
                    <tr><th>Stage</th><td>{ev.stage}</td></tr>
                    <tr><th>Native equivalent</th><td><code>{ev.nativeInterface}</code> {ev.kind === "conceptual" ? <span className="muted">(explained, not executed here)</span> : <span className="muted">(ShellScope performs the equivalent on its virtual machine)</span>}</td></tr>
                    <tr><th>If it fails</th><td>{ev.failureCase}</td></tr>
                  </tbody>
                </table>
                <pre className="raw">{JSON.stringify({ id: ev.id, sequence: ev.sequence, kind: ev.kind, status: ev.status, details: ev.details }, null, 2)}</pre>
              </details>
            </div>
          )
        ) : tab === "processes" ? (
          <div>
            <p className="note small">Process states and exits are real operations on the simulated process table. <strong>fork(), execve() and waitpid() are conceptual</strong>: they explain what a native shell does, but the simulator calls the command directly.</p>
            {model.incomplete && <p className="note small">The trace hit its size limit, so this view may be incomplete.</p>}
            <ul className="procs">{model.procs.map((p) => <ProcCard key={p.pid} p={p} />)}</ul>
            <p className="muted small">State at event {playhead + 1} of {events.length}.</p>
          </div>
        ) : tab === "pipeline" ? (
          <div>
            {model.pipes.length === 0 && model.procs.length <= 1 ? (
              <p className="empty">This command ran inside the shell, so there are no stages. External commands and pipelines appear here.</p>
            ) : (
              <>
                <ol className="chain" aria-label="Pipeline stages">
                  {model.procs.filter((p) => p.pid !== 100).map((p, i, all) => (
                    <li key={p.pid}>
                      <div className="stage-box"><strong>{p.argv[0]}</strong><span className="muted small">pid {p.pid} · {p.state}</span></div>
                      {i < all.length - 1 && (
                        <div className="link-arrow" aria-label="connected by pipe">
                          {(() => {
                            const pp = model.pipes.find((x) => x.writer === p.pid);
                            return pp ? `→ pipe#${pp.id} →` : "→";
                          })()}
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
                <h3>Pipes</h3>
                {model.pipes.length === 0 ? <p className="muted small">no pipes</p> : (
                  <table className="grid">
                    <thead><tr><th>pipe</th><th>writer</th><th>reader</th><th>state</th></tr></thead>
                    <tbody>
                      {model.pipes.map((p) => (
                        <tr key={p.id} className={p.status === "broken" ? "bad" : ""}>
                          <td>pipe#{p.id}</td>
                          <td>{p.writer ? `pid ${p.writer} (fd 1)` : "not yet connected"}</td>
                          <td>{p.reader ? `pid ${p.reader} (fd 0)` : "not yet connected"}</td>
                          <td>{p.status}: <span className="muted">{p.note}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <h3>Redirections</h3>
                {model.redirections.length === 0 ? <p className="muted small">none</p> : (
                  <ul>{model.redirections.map((r, i) => <li key={i}>pid {r.pid}: fd {r.fd} → <code>{r.target}</code></li>)}</ul>
                )}
              </>
            )}
          </div>
        ) : (
          <div>
            <p className="note small">Each process has its own descriptor table. Descriptors ≥ 3 that are still open when a process exits are leaks; the kernel closes them and the leak is reported.</p>
            {model.incomplete && <p className="note small">The trace hit its size limit, so this view may be incomplete.</p>}
            {model.procs.filter((p) => p.state !== "REAPED" || p.leaked.length > 0 || p.pid === 100).map((p) => (
              <div key={p.pid} className="fd-proc">
                <h3>pid {p.pid} · {p.argv[0]} <span className="badge state">{p.state}</span></h3>
                <FdTable rows={p.fds} leaked={p.leaked} />
                {p.leaked.length > 0 && <p className="err small" role="alert">Leaked descriptors at exit: {p.leaked.join(", ")} (closed by the kernel)</p>}
              </div>
            ))}
            {model.procs.every((p) => p.state === "REAPED" || p.pid === 100) && model.procs.length > 1 && <p className="muted small">All children have been reaped and their tables are gone; step back through the timeline to see them while open.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

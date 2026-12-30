import { useMemo, useState } from "react";
import { SCENARIOS, runRecovery, runScenario, type RecoveryRun, type Scenario, type ScenarioRun } from "../data/scenarios";
import { useStore } from "../store";
import { Panel } from "./bits";
import { lessonById } from "../data/lessons";

interface Result {
  run: ScenarioRun;
  recovery?: RecoveryRun;
}

export function ErrorLab() {
  const done = useStore((s) => s.scenarios);
  const markScenario = useStore((s) => s.markScenario);
  const addTrace = useStore((s) => s.addTrace);
  const [selected, setSelected] = useState<string>(SCENARIOS[0].id);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [summary, setSummary] = useState<string | null>(null);
  const sc = SCENARIOS.find((s) => s.id === selected)!;
  const res = results[sc.id];
  const groups = useMemo(() => {
    const m = new Map<string, Scenario[]>();
    for (const s of SCENARIOS) m.set(s.category, [...(m.get(s.category) ?? []), s]);
    return [...m];
  }, []);

  const doRun = (s: Scenario) => {
    const run = runScenario(s);
    setResults((r) => ({ ...r, [s.id]: { run } }));
    if (run.passed) markScenario(s.id);
    return run;
  };
  const doRecover = (s: Scenario) => {
    const cur = results[s.id];
    if (!cur) return;
    const recovery = runRecovery(s, cur.run.shell);
    setResults((r) => ({ ...r, [s.id]: { ...cur, recovery } }));
  };
  const runAll = () => {
    let pass = 0;
    for (const s of SCENARIOS) if (doRun(s).passed) pass++;
    setSummary(`${pass} of ${SCENARIOS.length} scenarios verified against the live interpreter.`);
  };

  return (
    <div className="page errorlab">
      <Panel title="Error Lab" actions={<button className="btn" onClick={runAll}>Verify all scenarios</button>}>
        <p>Each scenario runs <strong>for real</strong> through the same interpreter as the terminal, on a throw-away copy of the filesystem, and is then checked against documented expectations: exit status, output, trace events and filesystem state. A badge turns green only when every check passes. Your own files are never touched.</p>
        {summary && <p className="banner ok" role="status">{summary}</p>}
        <p className="muted small">{done.length} of {SCENARIOS.length} scenarios verified in this browser.</p>
      </Panel>
      <div className="lab-split">
        <Panel title="Scenarios" className="lab-list">
          {groups.map(([cat, list]) => (
            <div key={cat}>
              <h3>{cat}</h3>
              <ul className="challenge-list">
                {list.map((s) => (
                  <li key={s.id}>
                    <button className={`challenge ${selected === s.id ? "sel" : ""}`} aria-current={selected === s.id ? "true" : undefined} onClick={() => setSelected(s.id)}>
                      <span className={done.includes(s.id) ? "ok" : results[s.id] && !results[s.id].run.passed ? "err" : "muted"} aria-hidden="true">{done.includes(s.id) ? "✓" : results[s.id] && !results[s.id].run.passed ? "✕" : "○"}</span>
                      <span>{s.title}</span>
                      <span className="sr-only">{done.includes(s.id) ? "verified" : "not verified"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </Panel>
        <Panel title={sc.title} label="Scenario detail">
          {sc.setup.length > 0 && (
            <p className="small muted">Setup: {sc.setup.map((c) => <code key={c}>{c}</code>)}</p>
          )}
          <p><span className="muted">Command:</span> <code className="cmdline">{sc.command}</code></p>
          {sc.faults && <p className="note small">Fault injection: {JSON.stringify(sc.faults)}</p>}
          {sc.stepLimit && <p className="note small">Step budget lowered to {sc.stepLimit} for this demonstration.</p>}
          <p>{sc.explanation}</p>
          <p className="small">Documented expectation: exit status <strong>{sc.expect.exit}</strong>{sc.expect.stderr || sc.expect.stderrIncludes ? <>, stderr <code>{(sc.expect.stderr ?? sc.expect.stderrIncludes ?? "").trim()}</code></> : null}.</p>
          <div className="row">
            <button className="btn primary" onClick={() => doRun(sc)}>{res ? "Run again" : "Run scenario"}</button>
            {res && <button className="btn" onClick={() => addTrace(res.run.trace)}>Open trace in Lab</button>}
          </div>
          <p className="small"><button className="link" onClick={() => { window.location.hash = `/learn/${sc.lesson}`; useStore.getState().setRoute("learn"); }}>Lesson: {lessonById(sc.lesson)?.title}</button></p>
          {!res && <p className="empty">Not run yet. Press “Run scenario” to execute it and verify the result.</p>}
          {res && (
            <div aria-live="polite">
              <h3>Result</h3>
              <pre className="raw">
                {res.run.trace.result.output.map((c, i) => (
                  <span key={i} className={c.stream === "err" ? "err" : ""}>{c.text}</span>
                ))}
                {res.run.trace.result.output.length === 0 && <span className="muted">(no output)</span>}
              </pre>
              <p className="small">Exit status <strong>{res.run.trace.result.exitCode}</strong> · {res.run.trace.result.events.length} events recorded · first failing event: {res.run.trace.failedSeq ?? "none"}</p>
              <ul className="checks">
                {res.run.checks.map((c, i) => (
                  <li key={i} className={c.ok ? "ok" : "err"}>
                    <span aria-hidden="true">{c.ok ? "✓" : "✕"}</span> {c.label}
                    {!c.ok && c.detail ? <span className="muted"> ({c.detail})</span> : null}
                  </li>
                ))}
              </ul>
              <p className={res.run.passed ? "banner ok" : "banner warn"} role="status">{res.run.passed ? "Verified: every check passed." : "Not verified: some checks failed."}</p>
              <h3>Recovery: {sc.recovery.title}</h3>
              <p>{sc.recovery.explanation}</p>
              <p className="small">{sc.recovery.commands.map((c) => <code key={c} className="cmdline">{c}</code>)}</p>
              <div className="row"><button className="btn" onClick={() => doRecover(sc)}>Run recovery</button></div>
              {res.recovery && (
                <div>
                  <pre className="raw">
                    {res.recovery.traces.map((t, i) => (
                      <span key={i}><span className="muted">$ {t.line}</span>{"\n"}{t.result.output.map((c, j) => <span key={j} className={c.stream === "err" ? "err" : ""}>{c.text}</span>)}</span>
                    ))}
                  </pre>
                  <p className={res.recovery.ok ? "banner ok" : "banner warn"} role="status">{res.recovery.ok ? `Recovered: exit status ${res.recovery.exit}.` : `Recovery did not finish as documented (exit ${res.recovery.exit}).`}</p>
                </div>
              )}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}

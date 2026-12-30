import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { LEARNING_PATH, lessonById } from "../data/lessons";
import { promptFor, useStore } from "../store";
import { StarterChips } from "./Timeline";

/** A gentle nudge toward the next unfinished lesson, with a runnable example. */
function Coach() {
  const traces = useStore((s) => s.traces.length);
  const done = useStore((s) => s.lessons);
  const run = useStore((s) => s.run);
  const running = useStore((s) => s.running);
  const open = useStore((s) => s.openLesson);
  const setRoute = useStore((s) => s.setRoute);
  if (traces === 0) return <StarterChips />;
  const nextId = LEARNING_PATH.flatMap((p) => p.lessons).find((id) => !done.includes(id));
  const l = nextId ? lessonById(nextId) : undefined;
  if (!l) return <div className="coach"><span className="muted small">You have finished every lesson. Break things on purpose in the Error Lab, or try your own pipelines.</span></div>;
  return (
    <div className="coach">
      <span className="muted small">Next idea · {l.title}</span>
      <button className="chip" disabled={running} onClick={() => void run(l.tryIt[0].cmd)} title={l.tryIt[0].note}><code>{l.tryIt[0].cmd}</code></button>
      <button className="link small" onClick={() => { window.location.hash = `/learn/${l.id}`; open(l.id); setRoute("learn"); }}>Open lesson</button>
    </div>
  );
}

export function Terminal() {
  const entries = useStore((s) => s.entries);
  const shell = useStore((s) => s.shell);
  useStore((s) => s.fsVersion);
  const running = useStore((s) => s.running);
  const run = useStore((s) => s.run);
  const restart = useStore((s) => s.restartShell);
  const clearScreen = useStore((s) => s.clearScreen);
  const selectTrace = useStore((s) => s.selectTrace);
  const announcement = useStore((s) => s.announcement);

  const [value, setValue] = useState("");
  const histIdx = useRef<number | null>(null);
  const draft = useRef("");
  const inputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const ended = shell.exited;

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries, running]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  useEffect(() => {
    if (!running && !ended) inputRef.current?.focus();
  }, [running, ended]);

  const prompt = promptFor(shell);

  const submit = async () => {
    const line = value;
    setValue("");
    histIdx.current = null;
    await run(line);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const hist = shell.history();
    if (e.key === "Enter") {
      e.preventDefault();
      void submit();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (hist.length === 0) return;
      if (histIdx.current === null) {
        draft.current = value;
        histIdx.current = hist.length - 1;
      } else if (histIdx.current > 0) histIdx.current--;
      setValue(hist[histIdx.current].text);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (histIdx.current === null) return;
      if (histIdx.current < hist.length - 1) {
        histIdx.current++;
        setValue(hist[histIdx.current].text);
      } else {
        histIdx.current = null;
        setValue(draft.current);
      }
    } else if (e.key === "l" && e.ctrlKey) {
      e.preventDefault();
      clearScreen();
    } else if (e.key === "c" && e.ctrlKey) {
      e.preventDefault();
      setValue("");
      histIdx.current = null;
    } else if (e.key === "Escape") {
      setValue("");
      histIdx.current = null;
    }
  };

  return (
    <div className="terminal" onClick={() => !window.getSelection()?.toString() && inputRef.current?.focus()}>
      <div className="term-log" ref={logRef} role="log" aria-label="Terminal output" aria-live="off" tabIndex={0}>
        {entries.length === 0 && <div className="t-sys">Screen cleared. History and files are unchanged.</div>}
        {entries.map((e) => {
          if (e.kind === "cmd") {
            return (
              <div key={e.id} className="t-line">
                <span className="t-prompt">{e.prompt}</span>{" "}
                {e.traceId ? (
                  <button className="t-cmd link" onClick={(ev) => { ev.stopPropagation(); selectTrace(e.traceId!); }} title="Show this command's execution trace">
                    {e.text}
                  </button>
                ) : (
                  <span>{e.text}</span>
                )}
              </div>
            );
          }
          return (
            <pre key={e.id} className={`t-${e.kind} ${e.kind === "status" ? (e.ok ? "ok" : "err") : ""}`}>
              {e.kind === "status" ? `${e.ok ? "✓" : "✕"} ${e.text}` : e.text}
            </pre>
          );
        })}
        {running && <div className="t-sys" role="status">running…</div>}
      </div>
      {!ended && <Coach />}
      {ended ? (
        <div className="term-input ended">
          <span className="t-sys">Session ended.</span>
          <button className="btn primary" onClick={restart}>Restart shell</button>
        </div>
      ) : (
        <div className="term-input">
          <label htmlFor="term-input" className="t-prompt">{prompt}</label>
          <input
            id="term-input"
            ref={inputRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onKeyDown}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            aria-label="Command input"
            disabled={running}
            maxLength={2048}
          />
        </div>
      )}
      <div className="sr-only" role="status" aria-live="polite">{announcement}</div>
    </div>
  );
}

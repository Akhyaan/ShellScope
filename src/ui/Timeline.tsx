import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { LESSONS } from "../data/lessons";
import type { ExecutionEvent } from "../engine/types";
import { useStore } from "../store";
import { KindBadge, LessonLink, StatusMark } from "./bits";
import { chaptersOf, eventChanges, narrate } from "./explain";
import { PipelineFlow } from "./flow";
import { STAGES, stageStates } from "./model";

type Filter = "all" | "real" | "errors";

export function StarterChips({ label = "Try one:" }: { label?: string }) {
  const run = useStore((s) => s.run);
  const running = useStore((s) => s.running);
  const STARTERS = [
    { cmd: "ls -l | grep txt", why: "two commands joined by a pipe" },
    { cmd: "echo hello > hi.txt; cat hi.txt", why: "write a file, then read it" },
    { cmd: "cat nope.txt", why: "see how a failure is traced" },
    { cmd: "mkdir demo; cd demo; pwd", why: "built-ins change the shell itself" },
  ];
  return (
    <div className="starters">
      <span className="muted small">{label}</span>
      <ul>
        {STARTERS.map((s) => (
          <li key={s.cmd}>
            <button className="chip" disabled={running} onClick={() => void run(s.cmd)} title={s.why}>
              <code>{s.cmd}</code>
              <small>{s.why}</small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function EventDetail({ e, index }: { e: ExecutionEvent; index: number }) {
  const advanced = useStore((s) => s.advanced);
  const changes = eventChanges(e, index);
  return (
    <div className={`ev-detail ${e.status}`}>
      <p>{e.explanation}</p>
      {e.status === "error" && <p className="err"><strong>Why it failed:</strong> {e.result}</p>}
      {changes.length > 0 && (
        <ul className="changes" aria-label="What changed">
          {changes.map((c, i) => <li key={i} className={`chg-${c.kind}`}><span className="chg-kind">{c.kind}</span> {c.text}</li>)}
        </ul>
      )}
      {e.kind === "conceptual" && <p className="note alt small">This explains what a native operating system does here. ShellScope did <strong>not</strong> run it.</p>}
      {advanced && e.status === "error" && <p className="small muted">Other ways this operation can fail: {e.failureCase}</p>}
      {advanced && (
        <p className="small muted">Native equivalent: <code>{e.nativeInterface}</code>{e.kind !== "conceptual" ? " (the simulator performs the equivalent operation on its virtual machine, not this real call)" : ""}</p>
      )}
      {e.concept && <p className="small"><LessonLink concept={e.concept} /></p>}
    </div>
  );
}

export function Timeline() {
  const traces = useStore((s) => s.traces);
  const selectedId = useStore((s) => s.selectedTraceId);
  const playhead = useStore((s) => s.playhead);
  const selectTrace = useStore((s) => s.selectTrace);
  const setPlayhead = useStore((s) => s.setPlayhead);
  const step = useStore((s) => s.step);
  const [playing, setPlaying] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const listRef = useRef<HTMLOListElement>(null);

  const trace = traces.find((t) => t.id === selectedId) ?? null;
  const events: ExecutionEvent[] = trace?.result.events ?? [];

  useEffect(() => {
    if (!playing) return;
    if (!trace || playhead >= events.length - 1) {
      setPlaying(false);
      return;
    }
    const id = window.setTimeout(() => step(1), 450);
    return () => window.clearTimeout(id);
  }, [playing, playhead, trace, events.length, step]);

  useEffect(() => setPlaying(false), [selectedId]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[aria-current="step"]');
    el?.scrollIntoView?.({ block: "nearest" });
  }, [playhead, selectedId]);

  if (!trace) {
    return (
      <div className="empty-state" role="status">
        <p className="empty-title">Every command tells a story.</p>
        <p>Run a command in the terminal and its story appears here: how it was read, which processes ran, what it did to files, and how it ended. You can replay it one step at a time.</p>
        <StarterChips />
      </div>
    );
  }

  const story = narrate(trace);
  const states = stageStates(events, playhead);
  const chapters = chaptersOf(events);
  const code = trace.result.exitCode;
  const visible = (e: ExecutionEvent) => (filter === "all" ? true : filter === "real" ? e.kind !== "conceptual" : e.status === "error");
  const anyVisible = events.some(visible);

  const onKey = (ev: KeyboardEvent<HTMLOListElement>) => {
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      step(1);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      step(-1);
    } else if (ev.key === "Home") {
      ev.preventDefault();
      setPlayhead(-1);
    } else if (ev.key === "End") {
      ev.preventDefault();
      setPlayhead(events.length - 1);
    }
  };
  const lessonNote = LESSONS.flatMap((l) => l.tryIt.map((t) => ({ l, t }))).find((x) => x.t.cmd === trace.line.trim());

  return (
    <div className="timeline">
      <section className={`story ${story.ok ? "ok" : "bad"}`} aria-label="What happened">
        <div className="story-line"><code>{trace.line || "(empty)"}</code></div>
        <p className="story-head" role="status">
          <span aria-hidden="true">{story.ok ? "✓" : "✕"}</span> {story.headline} <span className="muted small">exit status <strong>{code}</strong></span>
        </p>
        <ul className="story-points">
          {story.points.map((p, i) => <li key={i} style={{ ["--i" as string]: i }}>{p}</li>)}
        </ul>
        {trace.result.eventsDropped > 0 && <p className="note small">{trace.result.eventsDropped} further events were not recorded (trace size limit).</p>}
        {lessonNote && <p className="notice-learn small"><strong>What to notice:</strong> {lessonNote.t.note}</p>}
        <PipelineFlow events={events} playhead={events.length - 1} />
      </section>

      <div className="tl-controls">
        <label className="sr-only" htmlFor="trace-select">Select command trace</label>
        <select id="trace-select" value={trace.id} onChange={(e) => selectTrace(e.target.value)}>
          {[...traces].reverse().map((t) => (
            <option key={t.id} value={t.id}>{t.line.length > 40 ? t.line.slice(0, 40) + "…" : t.line || "(empty)"}</option>
          ))}
        </select>
        <div className="transport" role="group" aria-label="Replay">
          <button className="btn icon" onClick={() => setPlayhead(-1)} disabled={playhead < 0} aria-label="Back to start">⏮</button>
          <button className="btn icon" onClick={() => step(-1)} disabled={playhead < 0} aria-label="Previous event">◀</button>
          <button className="btn icon primary" onClick={() => (playhead >= events.length - 1 ? (setPlayhead(-1), setPlaying(true)) : setPlaying(!playing))} aria-pressed={playing} aria-label={playing ? "Pause playback" : "Play events"}>{playing ? "⏸" : "▶"}</button>
          <button className="btn icon" onClick={() => step(1)} disabled={playhead >= events.length - 1} aria-label="Next event">▶|</button>
          <button className="btn icon" onClick={() => setPlayhead(events.length - 1)} disabled={playhead >= events.length - 1} aria-label="Jump to end">⏭</button>
        </div>
        <label className="sr-only" htmlFor="ev-filter">Filter events</label>
        <select id="ev-filter" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
          <option value="all">All events</option>
          <option value="real">Real only</option>
          <option value="errors">Errors only</option>
        </select>
      </div>
      <p className="muted small">Replay only <em>inspects the recorded events</em>; it never runs the command again. {playhead + 1} of {events.length} shown.</p>
      <ol className="stages" aria-label="Pipeline stages">
        {STAGES.map((s) => (
          <li key={s.id} className={`stage ${states[s.id]}`}>
            <span>{s.label}</span>
            <span className="sr-only">: {states[s.id]}</span>
            <span aria-hidden="true">{states[s.id] === "ok" ? " ✓" : states[s.id] === "error" ? " ✕" : ""}</span>
          </li>
        ))}
      </ol>
      {!anyVisible ? (
        <p className="empty">No events match this filter.</p>
      ) : (
        <ol className="events" ref={listRef} aria-label="Execution events" onKeyDown={onKey}>
          {chapters.map((ch, ci) => {
            const idx = ch.indices.filter((i) => visible(events[i]));
            if (idx.length === 0) return null;
            const reached = ch.indices[0] <= playhead;
            return (
              <li key={`${ch.id}-${ci}`} className={`chapter ${reached ? "reached" : ""}`}>
                <div className="chapter-head">
                  <span className="chapter-dot" aria-hidden="true" />
                  <h3>{ch.title}</h3>
                  <span className="muted small">{ch.gist}</span>
                </div>
                <ol>
                  {idx.map((i) => {
                    const e = events[i];
                    return (
                      <li key={e.id}>
                        <button className={`event ${e.status} ${i === playhead ? "sel" : ""} ${i > playhead ? "future" : ""}`} aria-current={i === playhead ? "step" : undefined} onClick={() => setPlayhead(i)}>
                          <span className="ev-seq">{e.sequence}</span>
                          <span className="ev-mark" aria-hidden="true">{e.status === "success" ? "✓" : "✕"}</span>
                          <span className="ev-op">{e.operation}</span>
                          <KindBadge kind={e.kind} />
                          <span className="ev-res">{e.pid !== undefined ? `pid ${e.pid}: ` : ""}{e.result}</span>
                          <span className="sr-only"><StatusMark status={e.status} /></span>
                        </button>
                        {i === playhead && <EventDetail e={e} index={i} />}
                      </li>
                    );
                  })}
                </ol>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

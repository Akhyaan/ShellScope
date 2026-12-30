import { useEffect, useState } from "react";
import { CHALLENGES, explainMiss } from "../data/challenges";
import { LEARNING_PATH, LESSONS, lessonById } from "../data/lessons";
import { useStore } from "../store";
import { Panel } from "./bits";
import { changeVerb, fsChanges } from "./explain";
import { PipelineFlow } from "./flow";

const ORDER = LEARNING_PATH.flatMap((p) => p.lessons);
const lessonStage = (id: string) => LEARNING_PATH.find((p) => p.lessons.includes(id));

/** What the last run of an example really did: output, file changes and the process flow. */
function ExampleResult({ cmd, lessonId }: { cmd: string; lessonId: string }) {
  const traces = useStore((s) => s.traces);
  const selectTrace = useStore((s) => s.selectTrace);
  const goToLab = useStore((s) => s.goToLab);
  const t = [...traces].reverse().find((x) => x.line.trim() === cmd);
  if (!t) return null;
  const ev = t.result.events;
  const changes = fsChanges(ev, ev.length - 1);
  const out = t.result.output.map((c) => ({ ...c, text: c.text.replace(/\n$/, "") }));
  const shown = out.slice(0, 8);
  const ok = t.result.exitCode === 0;
  return (
    <div className={`result-card ${ok ? "ok" : "bad"}`} aria-live="polite">
      <div className="result-head">
        <span className={ok ? "ok" : "err"}><span aria-hidden="true">{ok ? "✓" : "✕"}</span> exit status {t.result.exitCode}</span>
        <button className="btn small" onClick={() => { selectTrace(t.id); goToLab({ kind: "lesson", id: lessonId }); }}>Watch it in the Lab</button>
      </div>
      <pre className="raw">
        {shown.length === 0 ? <span className="muted">(no output)</span> : shown.map((c, i) => <span key={i} className={c.stream === "err" ? "err" : ""}>{c.text}{"\n"}</span>)}
        {out.length > shown.length && <span className="muted">… {out.length - shown.length} more lines</span>}
      </pre>
      {changes.length > 0 && (
        <ul className="changes" aria-label="Filesystem changes">
          {changes.map((c) => <li key={c.path} className={`chg-${c.kind}`}><span className="chg-kind">{c.kind === "removed" ? "−" : "+"}</span> <code>{c.path}</code> {changeVerb[c.kind]}</li>)}
        </ul>
      )}
      <PipelineFlow events={ev} playhead={ev.length - 1} />
    </div>
  );
}

function LessonView() {
  const lessonId = useStore((s) => s.lessonId);
  const done = useStore((s) => s.lessons);
  const run = useStore((s) => s.run);
  const running = useStore((s) => s.running);
  const openLesson = useStore((s) => s.openLesson);
  const goToLab = useStore((s) => s.goToLab);
  const openChallenge = useStore((s) => s.openChallenge);
  const challengesDone = useStore((s) => s.challenges);
  const lesson = lessonById(lessonId)!;
  const idx = ORDER.indexOf(lesson.id);
  const next = ORDER[idx + 1];
  const prev = ORDER[idx - 1];
  const isDone = done.includes(lesson.id);
  const practice = CHALLENGES.filter((c) => c.lesson === lesson.id);
  return (
    <Panel title={lesson.title} label="Lesson">
      <div className="lesson fade-in" key={lesson.id}>
        <p className="lesson-meta muted small">
          Step {idx + 1} of {ORDER.length} · {lessonStage(lesson.id)?.title.replace(/^\d · /, "")}
          {isDone && <span className="done-pill"><span aria-hidden="true">✓</span> Complete</span>}
        </p>
        <section aria-labelledby="l-idea">
          <h3 id="l-idea">The idea</h3>
          <p className="lead">{lesson.summary}</p>
          <p>{lesson.body[0]}</p>
        </section>
        <section aria-labelledby="l-try">
          <h3 id="l-try">Try it</h3>
          <p className="muted small">Run an example here. It executes in the same shell as the Lab, so its files and trace carry over.{!isDone && " Run any example to complete this lesson."}</p>
          <ul className="tryit">
            {lesson.tryIt.map((t, i) => (
              <li key={t.cmd} className="example">
                <div className="example-head">
                  <code className="example-cmd">{t.cmd}</code>
                  <button className="btn primary small" disabled={running} onClick={() => void run(t.cmd)} aria-label={`Run ${t.cmd} in the terminal`}>Run ▸</button>
                </div>
                <p className="small"><strong>{i === 0 ? "Start here. " : ""}What to notice:</strong> <span className="muted-text">{t.note}</span></p>
                <ExampleResult cmd={t.cmd} lessonId={lesson.id} />
              </li>
            ))}
          </ul>
          <div className="row">
            <button className="btn" onClick={() => goToLab({ kind: "lesson", id: lesson.id })}>Experiment freely in the Lab</button>
          </div>
        </section>
        <details className="deeper">
          <summary>Go deeper: the full explanation and what is simulated</summary>
          {lesson.body.slice(1).map((p, i) => <p key={i}>{p}</p>)}
          <div className="split-note">
            <div className="note"><strong>Real in ShellScope.</strong> {lesson.simulated}</div>
            <div className="note alt"><strong>On a real system.</strong> {lesson.native}</div>
          </div>
        </details>
        {practice.length > 0 && (
          <p className="small practice">Practice: {practice.map((c) => (
            <button key={c.id} className="link" onClick={() => openChallenge(c.id)}>{challengesDone.includes(c.id) ? "✓ " : ""}{c.title}</button>
          ))}</p>
        )}
        {lesson.related.length > 0 && <p className="small">Related: {lesson.related.map((r) => <button key={r} className="link rel" onClick={() => openLesson(r)}>{lessonById(r)?.title}</button>)}</p>}
        <div className="lesson-nav">
          <button className="btn" disabled={!prev} onClick={() => prev && openLesson(prev)}>← {prev ? lessonById(prev)?.title : "Start"}</button>
          <button className={`btn ${isDone ? "primary" : ""}`} disabled={!next} onClick={() => next && openLesson(next)}>{next ? `Next: ${lessonById(next)?.title} →` : "Last lesson"}</button>
        </div>
      </div>
    </Panel>
  );
}

function ChallengeView() {
  const challengeId = useStore((s) => s.challengeId);
  const completed = useStore((s) => s.challenges);
  const answers = useStore((s) => s.answers);
  const answer = useStore((s) => s.answer);
  const traces = useStore((s) => s.traces);
  const shell = useStore((s) => s.shell);
  const inspected = useStore((s) => s.inspected);
  const openLesson = useStore((s) => s.openLesson);
  const openChallenge = useStore((s) => s.openChallenge);
  const goToLab = useStore((s) => s.goToLab);
  const [showHint, setShowHint] = useState(false);
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    setShowHint(false);
    setChecked(false);
  }, [challengeId]);
  const ch = CHALLENGES.find((c) => c.id === challengeId)!;
  const q = ch.question;
  const picked = q ? answers[ch.id] : undefined;
  const isDone = completed.includes(ch.id);
  const nextCh = CHALLENGES.find((c) => !completed.includes(c.id) && c.id !== ch.id);
  return (
    <Panel title={ch.title} label="Challenge">
      <div className="fade-in" key={ch.id}>
        <p className="lead">{ch.objective}</p>
        {ch.kind === "command" && <p className="muted small">Completion is checked against the real execution trace and filesystem, not against the text you typed.</p>}
        {q && (
          <fieldset className="quiz">
            <legend>{q.prompt}</legend>
            {q.options.map((o) => (
              <label key={o.id} className={`opt ${picked === o.id ? (o.id === q.correct ? "right" : "wrong") : ""}`}>
                <input type="radio" name={ch.id} checked={picked === o.id} onChange={() => answer(ch.id, o.id)} />
                <span>{o.text}</span>
              </label>
            ))}
            {picked && (
              <p className={picked === q.correct ? "banner ok" : "banner warn"} role="status">
                {picked === q.correct ? <><strong>Correct.</strong> {q.why}</> : <><strong>Not quite.</strong> {q.wrong?.[picked] ?? "Think it through again."} <span className="muted">Hint: {ch.hint}</span></>}
              </p>
            )}
          </fieldset>
        )}
        <div className="row">
          {ch.kind !== "question" && <button className="btn primary" onClick={() => goToLab({ kind: "challenge", id: ch.id })}>Open the Lab</button>}
          {ch.kind !== "question" && !isDone && <button className="btn" onClick={() => setChecked(true)}>Check my work</button>}
          <button className="btn" onClick={() => setShowHint(!showHint)} aria-expanded={showHint}>{showHint ? "Hide hint" : "Need a hint?"}</button>
          <button className="link" onClick={() => openLesson(ch.lesson)}>Read the lesson</button>
        </div>
        {showHint && <p className="hint fade-in">{ch.hint}</p>}
        {checked && !isDone && <p className="banner warn fade-in" role="status">{explainMiss(ch, { traces, shell, inspected, answers })}</p>}
        <p className={isDone ? "banner ok done-banner" : "banner"} role="status">
          {isDone ? <><span aria-hidden="true">✓</span> Completed. {nextCh && <button className="link" onClick={() => openChallenge(nextCh.id)}>Next challenge: {nextCh.title} →</button>}</> : "Not completed yet"}
        </p>
      </div>
    </Panel>
  );
}

function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <div className="progress" role="img" aria-label={`${label}: ${value} of ${max}`}>
      <div className="progress-bar"><div style={{ width: `${(value / max) * 100}%` }} /></div>
      <span className="muted small">{label} {value}/{max}</span>
    </div>
  );
}

export function Learn() {
  const mode = useStore((s) => s.learnMode);
  const setMode = useStore((s) => s.setLearnMode);
  const lessonId = useStore((s) => s.lessonId);
  const challengeId = useStore((s) => s.challengeId);
  const openLesson = useStore((s) => s.openLesson);
  const openChallenge = useStore((s) => s.openChallenge);
  const done = useStore((s) => s.lessons);
  const completed = useStore((s) => s.challenges);
  const resetProgress = useStore((s) => s.resetProgress);

  useEffect(() => {
    const m = /^#\/learn\/([\w-]+)/.exec(window.location.hash);
    if (m && lessonById(m[1])) openLesson(m[1]);
  }, [openLesson]);

  const sortedChallenges = [...CHALLENGES].sort((a, b) => ORDER.indexOf(a.lesson) - ORDER.indexOf(b.lesson));

  return (
    <div className="page learn-page">
      <div className="learn-top">
        <div className="mode-tabs" role="tablist" aria-label="Learn sections">
          <button role="tab" aria-selected={mode === "lessons"} className={`tab ${mode === "lessons" ? "on" : ""}`} onClick={() => setMode("lessons")}>Lessons ({LESSONS.length})</button>
          <button role="tab" aria-selected={mode === "challenges"} className={`tab ${mode === "challenges" ? "on" : ""}`} onClick={() => setMode("challenges")}>Challenges ({completed.length}/{CHALLENGES.length})</button>
        </div>
        <div className="progress-row">
          <Bar value={done.length} max={LESSONS.length} label="Lessons" />
          <Bar value={completed.length} max={CHALLENGES.length} label="Challenges" />
        </div>
      </div>
      {mode === "lessons" ? (
        <div className="learn">
          <Panel title="Learning path">
            {LEARNING_PATH.map((p) => (
              <div key={p.id} className="path-stage">
                <h3>{p.title}</h3>
                <p className="muted small">{p.blurb}</p>
                <ul className="challenge-list">
                  {p.lessons.map((id) => {
                    const l = lessonById(id)!;
                    const d = done.includes(id);
                    return (
                      <li key={id}>
                        <button className={`challenge ${id === lessonId ? "sel" : ""} ${d ? "done" : ""}`} aria-current={id === lessonId ? "true" : undefined} aria-describedby={`ls-${id}`} onClick={() => openLesson(id)}>
                          <span className={`mark ${d ? "ok" : "muted"}`} aria-hidden="true">{d ? "✓" : "○"}</span>
                          {l.title}
                        </button>
                        <span id={`ls-${id}`} className="sr-only">{d ? "completed" : "not completed"}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </Panel>
          <LessonView />
        </div>
      ) : (
        <div className="learn">
          <Panel title="Challenges" actions={<button className="btn small" onClick={resetProgress}>Reset progress</button>}>
            <ul className="challenge-list">
              {sortedChallenges.map((c) => (
                <li key={c.id}>
                  <button className={`challenge ${c.id === challengeId ? "sel" : ""} ${completed.includes(c.id) ? "done" : ""}`} aria-current={c.id === challengeId ? "true" : undefined} onClick={() => openChallenge(c.id)}>
                    <span className={`mark ${completed.includes(c.id) ? "ok" : "muted"}`} aria-hidden="true">{completed.includes(c.id) ? "✓" : "○"}</span>
                    <span>{c.title}</span>
                    <span className="sr-only">{completed.includes(c.id) ? "completed" : "not completed"}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Panel>
          <ChallengeView />
        </div>
      )}
    </div>
  );
}

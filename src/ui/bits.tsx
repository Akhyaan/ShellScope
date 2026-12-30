import type { ReactNode } from "react";
import { lessonById } from "../data/lessons";
import { lessonForConcept } from "../engine/concepts";
import type { EventKind, EventStatus } from "../engine/types";
import { useStore } from "../store";

export function Panel(props: { title: string; actions?: ReactNode; children: ReactNode; className?: string; label?: string; id?: string }) {
  return (
    <section className={`panel ${props.className ?? ""}`} aria-label={props.label ?? props.title} id={props.id}>
      <header className="panel-head">
        <h2>{props.title}</h2>
        <div className="panel-actions">{props.actions}</div>
      </header>
      <div className="panel-body">{props.children}</div>
    </section>
  );
}

const KIND_LABEL: Record<EventKind, string> = { engine: "REAL · interpreter", virtual: "REAL · virtual kernel", conceptual: "CONCEPTUAL" };
const KIND_TITLE: Record<EventKind, string> = {
  engine: "A real step performed by the ShellScope interpreter in this browser.",
  virtual: "A real operation on the simulated machine (filesystem, descriptors, pipes, processes). It happened and returned the result shown.",
  conceptual: "Explains what a native OS would do here. It was NOT executed or observed.",
};

export function KindBadge({ kind }: { kind: EventKind }) {
  return (
    <span className={`badge kind-${kind}`} title={KIND_TITLE[kind]}>
      {KIND_LABEL[kind]}
    </span>
  );
}

export function StatusMark({ status }: { status: EventStatus }) {
  return status === "success" ? <span className="status ok">✓ ok</span> : <span className="status err">✕ error</span>;
}

export function LessonLink({ concept }: { concept: string | undefined }) {
  const setRoute = useStore((s) => s.setRoute);
  const openLesson = useStore((s) => s.openLesson);
  const id = lessonForConcept(concept);
  const l = id ? lessonById(id) : undefined;
  if (!l) return null;
  return (
    <button
      className="link"
      onClick={() => {
        window.location.hash = `/learn/${l.id}`;
        openLesson(l.id);
        setRoute("learn");
      }}
    >
      Lesson: {l.title}
    </button>
  );
}

import { useState } from "react";
import { lessonById } from "../data/lessons";
import { CHALLENGES } from "../data/challenges";
import { useStore } from "../store";
import { Explorer } from "./Explorer";
import { Inspector } from "./Inspector";
import { Terminal } from "./Terminal";
import { Timeline } from "./Timeline";
import { Panel } from "./bits";

type Pane = "terminal" | "files" | "timeline" | "inspector";
const PANES: { id: Pane; label: string }[] = [
  { id: "terminal", label: "Terminal" },
  { id: "files", label: "Files" },
  { id: "timeline", label: "Trace" },
  { id: "inspector", label: "Inspect" },
];

function ReturnBar() {
  const from = useStore((s) => s.from);
  const back = useStore((s) => s.backToLearn);
  if (!from) return null;
  const title = from.kind === "lesson" ? lessonById(from.id)?.title : CHALLENGES.find((c) => c.id === from.id)?.title;
  return (
    <div className="return-bar" role="region" aria-label="Return to learning">
      <span>You are practising <strong>{title}</strong>. Run the command, then watch the trace and the file changes.</span>
      <button className="btn small primary" onClick={back}>← Back to {from.kind}</button>
    </div>
  );
}

export function Lab() {
  const [pane, setPane] = useState<Pane>("terminal");
  const [filesOpen, setFilesOpen] = useState(true);
  const advanced = useStore((s) => s.advanced);
  const toggleAdvanced = useStore((s) => s.toggleAdvanced);
  return (
    <div className="lab-wrap">
      <ReturnBar />
      <div className="pane-tabs" role="tablist" aria-label="Lab panels (small screens)">
        {PANES.map((p) => (
          <button key={p.id} role="tab" aria-selected={pane === p.id} className={`tab ${pane === p.id ? "on" : ""}`} onClick={() => setPane(p.id)}>{p.label}</button>
        ))}
      </div>
      <div className={`lab show-${pane}`}>
        <div className="col col-main">
          <Panel title="Terminal" className="grow-terminal pane-terminal" label="Terminal"><Terminal /></Panel>
          <Panel
            title="Virtual filesystem"
            className={`grow-explorer pane-files ${filesOpen ? "" : "shut"}`}
            actions={<button className="btn small" aria-expanded={filesOpen} onClick={() => setFilesOpen(!filesOpen)}>{filesOpen ? "Hide" : "Show"}</button>}
          >
            {filesOpen ? <Explorer /> : <p className="muted small">Hidden. Files changed by a command are highlighted here when shown.</p>}
          </Panel>
        </div>
        <div className="col col-side">
          <Panel title="Execution timeline" className="grow-timeline pane-timeline"><Timeline /></Panel>
          <Panel
            title="Inspector"
            className="grow-inspector pane-inspector"
            actions={<button className="btn small" aria-pressed={advanced} onClick={toggleAdvanced} title="Show syscall names, descriptor flags and raw event data">Technical details: {advanced ? "on" : "off"}</button>}
          >
            <Inspector />
          </Panel>
        </div>
      </div>
    </div>
  );
}

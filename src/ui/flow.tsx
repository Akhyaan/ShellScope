import { buildModel } from "./model";
import type { ExecutionEvent } from "../engine/types";

/** Data flowing between the simulated processes of one command, drawn from recorded events only. */
export function PipelineFlow({ events, playhead }: { events: ExecutionEvent[]; playhead: number }) {
  const m = buildModel(events, playhead);
  const kids = m.procs.filter((p) => p.pid !== 100);
  if (kids.length === 0) return null;
  const first = kids[0];
  const last = kids[kids.length - 1];
  const inRedir = m.redirections.find((r) => r.pid === first.pid && r.fd === 0);
  const outRedir = m.redirections.find((r) => r.pid === last.pid && r.fd === 1);
  const errRedir = m.redirections.filter((r) => r.fd === 2);
  const summary = `${kids.map((k) => k.argv[0]).join(" then ")}${outRedir ? `, output to ${outRedir.target}` : ""}`;
  return (
    <figure className="flow" aria-label={`Data flow: ${summary}`}>
      <ol>
        <li className="flow-end" style={{ ["--i" as string]: 0 }}>
          <span className="flow-label">{inRedir ? inRedir.target.split("/").pop() : "input"}</span>
        </li>
        {kids.map((k, i) => {
          const pipe = m.pipes.find((x) => x.writer === k.pid);
          return (
            <li key={k.pid} className="flow-seg" style={{ ["--i" as string]: i + 1 }}>
              <span className="flow-arrow" aria-hidden="true">{i === 0 && !inRedir ? "" : "→"}</span>
              <span className={`flow-proc state-${k.state}`}>
                <strong>{k.argv[0]}</strong>
                <small>pid {k.pid} · {k.state.toLowerCase()}{k.exitCode !== null ? ` · exit ${k.exitCode}` : ""}</small>
              </span>
              {pipe && <span className={`flow-pipe ${pipe.status}`} title={pipe.note}>pipe#{pipe.id}</span>}
            </li>
          );
        })}
        <li className="flow-end" style={{ ["--i" as string]: kids.length + 1 }}>
          <span className="flow-arrow" aria-hidden="true">→</span>
          <span className="flow-label">{outRedir ? outRedir.target.split("/").pop() : "terminal"}</span>
        </li>
      </ol>
      {errRedir.length > 0 && <figcaption className="muted small">stderr redirected to {errRedir.map((r) => r.target.split("/").pop()).join(", ")}</figcaption>}
    </figure>
  );
}

import { useEffect, useState } from "react";
import type { TreeEntry } from "../engine/vfs";
import { useStore } from "../store";
import { type FsChange, changeVerb, fsChanges } from "./explain";

const BADGE: Record<string, string> = { created: "new", modified: "edited", moved: "moved", mode: "perms", touched: "touched", "made-dir": "new" };

function Node({ e, cwd, depth, open, toggle, onOpen, selected, changed }: { e: TreeEntry; cwd: string; depth: number; open: Set<string>; toggle: (p: string) => void; onOpen: (e: TreeEntry) => void; selected: string | null; changed: Map<string, FsChange> }) {
  const isDir = e.type === "directory";
  const expanded = open.has(e.path);
  const isCwd = isDir && e.path === cwd;
  const ch = changed.get(e.path);
  return (
    <li>
      <div className={`tree-row ${isCwd ? "cwd" : ""} ${selected === e.path ? "sel" : ""} ${ch ? `changed chg-${ch.kind}` : ""}`} style={{ paddingLeft: 8 + depth * 14 }}>
        {isDir ? (
          <button className="link" aria-expanded={expanded} onClick={() => toggle(e.path)} aria-label={`${e.name || "root"} directory`}>
            <span aria-hidden="true">{expanded ? "▾" : "▸"} </span>
            {e.path === "/" ? "/" : e.name + "/"}
          </button>
        ) : (
          <button className="link" onClick={() => onOpen(e)} aria-label={`Preview file ${e.name}`}>
            <span aria-hidden="true">· </span>
            {e.name}
          </button>
        )}
        <span className="muted small tree-meta">
          <code title={`${e.owner}:${e.group}`}>{e.modeStr}</code> {e.type === "file" ? `${e.size} B` : ""}
          {ch && BADGE[ch.kind] ? <span className={`badge chg ${ch.kind}`} title={`${changeVerb[ch.kind]}${ch.detail ? ` (${ch.detail})` : ""} by the selected command`}>{BADGE[ch.kind]}</span> : null}
          {isCwd ? <span className="badge info">cwd</span> : null}
        </span>
      </div>
      {isDir && expanded && e.children && e.children.length > 0 && (
        <ul>
          {e.children.map((c) => (
            <Node key={c.path} e={c} cwd={cwd} depth={depth + 1} open={open} toggle={toggle} onOpen={onOpen} selected={selected} changed={changed} />
          ))}
        </ul>
      )}
    </li>
  );
}

const find = (t: TreeEntry, p: string): TreeEntry | null => (t.path === p ? t : (t.children ?? []).map((c) => find(c, p)).find(Boolean) ?? null);

export function Explorer() {
  const shell = useStore((s) => s.shell);
  useStore((s) => s.fsVersion);
  const [open, setOpen] = useState<Set<string>>(new Set(["/", "/home", "/home/student"]));
  const [preview, setPreview] = useState<string | null>(null);
  const traces = useStore((st) => st.traces);
  const selectedId = useStore((st) => st.selectedTraceId);
  const playhead = useStore((st) => st.playhead);
  const events = traces.find((t) => t.id === selectedId)?.result.events ?? [];
  const list = fsChanges(events, playhead);
  const changed = new Map(list.map((c) => [c.path, c]));
  const tree = shell.fs.tree();
  const gone = list.filter((c) => c.kind === "removed" && !find(tree, c.path));
  const key = list.map((c) => c.path + c.kind).join("|");
  // reveal changed items: open every directory that contains one
  useEffect(() => {
    if (!key) return;
    setOpen((o) => {
      const n = new Set(o);
      for (const c of list) {
        const parts = c.path.split("/").filter(Boolean);
        for (let i = 0; i < parts.length; i++) n.add("/" + parts.slice(0, i).join("/"));
      }
      n.add("/");
      return n.size === o.size ? o : n;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const live = preview ? find(tree, preview) : null;
  const u = shell.fs.usage();
  const pct = Math.round((u.usedBlocks / u.totalBlocks) * 100);
  const toggle = (p: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  return (
    <div className="explorer">
      <ul className="tree" aria-label="Virtual filesystem tree">
        <Node e={tree} cwd={shell.session.cwd} depth={0} open={open} toggle={toggle} onOpen={(e) => setPreview(e.path)} selected={live?.path ?? null} changed={changed} />
      </ul>
      {preview && !live && (
        <div className="preview">
          <div className="preview-head"><code>{preview}</code><button className="btn small" onClick={() => setPreview(null)}>Close</button></div>
          <pre className="muted">(this file no longer exists)</pre>
        </div>
      )}
      {live && live.type === "file" && (
        <div className="preview">
          <div className="preview-head">
            <code>{live.path}</code>
            <button className="btn small" onClick={() => setPreview(null)}>Close</button>
          </div>
          {live.readable ? <pre>{live.content === "" ? "(empty file)" : live.content}</pre> : <pre className="muted">(you have no read permission on this file: {live.modeStr} {live.owner}:{live.group})</pre>}
        </div>
      )}
      {gone.length > 0 && (
        <ul className="gone" aria-label="Removed by the selected command">
          {gone.map((c) => <li key={c.path}><span className="badge chg removed">removed</span> <s>{c.path}</s></li>)}
        </ul>
      )}
      {list.length > 0 && <p className="muted small hl-note">Highlights show what the selected command changed.</p>}
      <div className="usage" aria-label="Disk usage">
        <div className="meter" role="img" aria-label={`Disk ${pct}% used`}><div style={{ width: `${pct}%` }} /></div>
        <span className="muted small">{u.usedBlocks}/{u.totalBlocks} KiB used · {u.nodes}/500 nodes</span>
      </div>
    </div>
  );
}

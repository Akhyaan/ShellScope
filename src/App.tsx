import { useEffect } from "react";
import { type Route, useStore } from "./store";
import { About } from "./ui/About";
import { ErrorLab } from "./ui/ErrorLab";
import { Lab } from "./ui/Lab";
import { Learn } from "./ui/Learn";
import { Reference } from "./ui/Reference";

const NAV: { id: Route; label: string }[] = [
  { id: "lab", label: "Lab" },
  { id: "errorlab", label: "Error Lab" },
  { id: "learn", label: "Learn" },
  { id: "reference", label: "Reference" },
  { id: "about", label: "About" },
];

const fromHash = (): Route => {
  const h = window.location.hash.replace(/^#\/?/, "").split("/")[0];
  return (NAV.find((n) => n.id === h)?.id ?? "lab") as Route;
};

export default function App() {
  const route = useStore((s) => s.route);
  const setRoute = useStore((s) => s.setRoute);
  const resetSession = useStore((s) => s.resetSession);
  const hasActivity = useStore((s) => s.traces.length > 0);
  const notice = useStore((s) => s.notice);
  const dismiss = useStore((s) => s.dismissNotice);
  const storageWarning = useStore((s) => s.storageWarning);

  useEffect(() => {
    setRoute(fromHash());
    const onHash = () => setRoute(fromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [setRoute]);

  const go = (r: Route) => {
    window.location.hash = `/${r}`;
    setRoute(r);
  };

  const onReset = () => {
    if (hasActivity && !window.confirm("Reset the session? Files return to their initial state, and the terminal, traces and your saved progress are cleared.")) return;
    resetSession();
  };

  return (
    <div className="app">
      <a href="#main" className="skip" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}>Skip to content</a>
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden="true">▣</span>
          <strong>ShellScope</strong>
          <span className="muted small hide-sm">interactive OS laboratory</span>
        </div>
        <nav aria-label="Primary">
          {NAV.map((n) => (
            <button key={n.id} className={route === n.id ? "navbtn on" : "navbtn"} aria-current={route === n.id ? "page" : undefined} onClick={() => go(n.id)}>
              {n.label}
            </button>
          ))}
        </nav>
        <div className="top-right">
          <span className="badge kind-virtual" title="Commands run on an in-memory simulated machine. Nothing touches your computer.">SIMULATED machine</span>
          <button className="btn" onClick={onReset}>Reset session</button>
        </div>
      </header>
      {notice && (
        <div className="banner warn notice" role="alert">
          {notice} <button className="btn small" onClick={dismiss}>Dismiss</button>
        </div>
      )}
      {storageWarning && <div className="banner warn notice" role="status">{storageWarning}</div>}
      <main id="main" tabIndex={-1}>
        <div className="route" key={route}>
          {route === "lab" && <Lab />}
          {route === "errorlab" && <ErrorLab />}
          {route === "learn" && <Learn />}
          {route === "reference" && <Reference />}
          {route === "about" && <About />}
        </div>
      </main>
    </div>
  );
}

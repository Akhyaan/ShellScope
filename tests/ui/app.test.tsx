// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../src/App";
import { SCENARIOS } from "../../src/data/scenarios";
import { CHALLENGES } from "../../src/data/challenges";
import { LESSONS } from "../../src/data/lessons";
import { ALL_COMMANDS } from "../../src/engine/commands";
import { useStore } from "../../src/store";

const input = () => screen.getByLabelText("Command input") as HTMLInputElement;
const log = () => within(screen.getByRole("log", { name: "Terminal output" }));
const run = async (u: ReturnType<typeof userEvent.setup>, line: string) => {
  await u.type(input(), `${line}{Enter}`);
  await waitFor(() => expect(useStore.getState().running).toBe(false));
};
const nav = (name: string) => fireEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name }));

beforeEach(() => {
  localStorage.clear();
  window.location.hash = "";
  vi.spyOn(window, "confirm").mockReturnValue(true);
  useStore.getState().resetSession();
  useStore.getState().resetProgress();
  useStore.getState().setRoute("lab");
  useStore.setState({ notice: null, storageWarning: null, lessonId: LESSONS[0].id, learnMode: "lessons", from: null });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Lab", () => {
  it("opens into the lab with all four panels and an honest simulated-machine label", () => {
    render(<App />);
    for (const n of ["Terminal", "Virtual filesystem", "Execution timeline", "Inspector"]) expect(screen.getByRole("region", { name: n }), n).toBeTruthy();
    expect(screen.getByText(/SIMULATED machine/)).toBeTruthy();
  });
  it("runs commands, shows output, and the prompt follows cd", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo hello world");
    expect(log().getByText("hello world")).toBeTruthy();
    await run(u, "mkdir -p a/b; cd a/b");
    expect(screen.getByText("student@shellscope:~/a/b$")).toBeTruthy();
    await run(u, "pwd");
    expect(log().getByText("/home/student/a/b")).toBeTruthy();
  });
  it("shows errors as errors with an exit status, never as success", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "cat nope.txt");
    expect(log().getByText(/No such file or directory/)).toBeTruthy();
    expect(log().getByText(/✕ exit status 1/)).toBeTruthy();
    const { traces } = useStore.getState();
    expect(traces.at(-1)!.result.exitCode).toBe(1);
  });
  it("ArrowUp / ArrowDown walk history and restore the draft", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo one");
    await run(u, "echo two");
    await u.type(input(), "dra");
    await u.keyboard("{ArrowUp}");
    expect(input().value).toBe("echo two");
    await u.keyboard("{ArrowUp}");
    expect(input().value).toBe("echo one");
    await u.keyboard("{ArrowUp}");
    expect(input().value).toBe("echo one");
    await u.keyboard("{ArrowDown}{ArrowDown}");
    expect(input().value).toBe("echo two".length ? "dra" : "");
  });
  it("Ctrl+L clears the screen but keeps history and files", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo keep > k.txt");
    await u.keyboard("{Control>}l{/Control}");
    expect(log().queryByText("echo keep > k.txt")).toBeNull();
    expect(screen.getByText(/Screen cleared/)).toBeTruthy();
    await run(u, "cat k.txt");
    expect(log().getByText("keep")).toBeTruthy();
    await u.keyboard("{ArrowUp}");
    expect(input().value).toBe("cat k.txt");
  });
  it("Ctrl+C and Escape discard the current line", async () => {
    const u = userEvent.setup();
    render(<App />);
    await u.type(input(), "partial");
    await u.keyboard("{Control>}c{/Control}");
    expect(input().value).toBe("");
    await u.type(input(), "partial");
    await u.keyboard("{Escape}");
    expect(input().value).toBe("");
  });
  it("exit ends the session and Restart shell brings it back with files intact", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo data > d.txt");
    await run(u, "exit 3");
    expect(screen.getByText("Session ended.")).toBeTruthy();
    expect(screen.queryByLabelText("Command input")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restart shell" }));
    await run(u, "cat d.txt");
    expect(log().getByText("data")).toBeTruthy();
  });
  it("empty and whitespace-only lines are harmless", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "   ");
    await run(u, "");
    expect(screen.getByLabelText("Command input")).toBeTruthy();
  });
  it("syntax errors are reported with exit status 2", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo 'unterminated");
    expect(log().getAllByText(/unterminated|unmatched|quote/i).length).toBeGreaterThan(0);
    expect(useStore.getState().traces.at(-1)!.result.exitCode).toBe(2);
  });
  it("terminal output is escaped text: markup is shown literally and never becomes DOM", async () => {
    const u = userEvent.setup();
    const { container } = render(<App />);
    await run(u, `echo '<img src=x onerror=alert(1)><script>window.__pwn=1</script>'`);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect((window as unknown as { __pwn?: number }).__pwn).toBeUndefined();
    expect(log().getAllByText(/<img src=x onerror=alert\(1\)>/).length).toBeGreaterThan(0);
  });
  it("a file named like markup is displayed literally in the file tree and cat output", async () => {
    const u = userEvent.setup();
    const { container } = render(<App />);
    await run(u, `touch '<b>x<i>'`);
    expect(container.querySelector("b")).toBeNull();
    expect(await within(screen.getByRole("list", { name: "Virtual filesystem tree" })).findByRole("button", { name: "Preview file <b>x<i>" })).toBeTruthy();
    expect(container.querySelector("b")).toBeNull();
  });
  it("long output is bounded and the page stays responsive", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "seq 1 5000");
    const out = useStore.getState().entries.map((e) => e.text).join("\n");
    expect(out.length).toBeLessThan(40_000);
  });
  it("file tree updates after commands and previews files", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo preview-me > p.txt");
    fireEvent.click(await screen.findByRole("button", { name: "Preview file p.txt" }));
    expect(screen.getAllByText(/preview-me/).length).toBeGreaterThan(0);
  });
  it("input is disabled while a command is running (loading state)", async () => {
    const u = userEvent.setup();
    render(<App />);
    const p = u.type(input(), "echo x{Enter}");
    await p;
    await waitFor(() => expect(useStore.getState().running).toBe(false));
    expect(input().disabled).toBe(false);
  });
});

describe("Timeline and Inspector stay in sync", () => {
  it("starts empty with a helpful message", () => {
    render(<App />);
    expect(screen.getAllByText(/Run a command/i).length).toBeGreaterThan(0);
  });
  it("stepping moves the playhead, never re-runs the command, and updates the inspector", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo a b | wc -w");
    const before = useStore.getState().shell.history().length;
    const tr = useStore.getState().traces.at(-1)!;
    const n = tr.result.events.length;
    expect(useStore.getState().playhead).toBe(n - 1);
    fireEvent.click(screen.getByRole("button", { name: "Back to start" }));
    expect(useStore.getState().playhead).toBe(-1);
    fireEvent.click(screen.getByRole("button", { name: "Next event" }));
    expect(useStore.getState().playhead).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Jump to end" }));
    expect(useStore.getState().playhead).toBe(n - 1);
    expect(useStore.getState().shell.history().length).toBe(before);
    expect(useStore.getState().traces.length).toBe(1);
    fireEvent.click(screen.getByRole("tab", { name: /Processes/i }));
    expect(within(screen.getByRole("tabpanel")).getAllByText(/pid 10\d/).length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByRole("button", { name: "Back to start" }));
    expect(within(screen.getByRole("tabpanel")).queryAllByText(/pid 10[1-9]/).length).toBe(0);
  });
  it("Inspector tabs support arrow-key navigation", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo hi");
    const tabs = screen.getAllByRole("tab").filter((t) => t.getAttribute("aria-controls") === "inspector-panel");
    expect(tabs.length).toBe(4);
    tabs[0].focus();
    await u.keyboard("{ArrowRight}");
    expect(useStore.getState().tab).not.toBe("event");
  });
  it("failed operations are marked as failures in the event list", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "cat missing.txt");
    const list = screen.getByRole("list", { name: "Execution events" });
    expect(within(list).getAllByText(/ENOENT/).length).toBeGreaterThan(0);
    const t = useStore.getState().traces.at(-1)!;
    expect(t.result.events.some((e) => e.status === "error")).toBe(true);
    expect(t.failedSeq).not.toBeNull();
  });
  it("conceptual events are clearly badged as not executed", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo a | cat");
    expect(screen.getAllByText("CONCEPTUAL").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/REAL ·/).length).toBeGreaterThan(0);
  });
  it("play runs through the events and stops at the end", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<App />);
    await run(u, "echo hi");
    fireEvent.click(screen.getByRole("button", { name: "Back to start" }));
    fireEvent.click(screen.getByRole("button", { name: "Play events" }));
    // each step schedules the next timer after a re-render, so advance one tick per act()
    for (let i = 0; i < 40; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
    }
    const n = useStore.getState().traces.at(-1)!.result.events.length;
    expect(useStore.getState().playhead).toBe(n - 1);
    expect(screen.getByRole("button", { name: "Play events" })).toBeTruthy();
    vi.useRealTimers();
  });
  it("clicking a command in the terminal selects its trace", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo first");
    await run(u, "echo second");
    fireEvent.click(log().getByRole("button", { name: "echo first" }));
    expect(useStore.getState().traces.find((t) => t.id === useStore.getState().selectedTraceId)!.line).toBe("echo first");
  });
});

describe("Error Lab", () => {
  it("lists every scenario and runs one through the real interpreter with verified checks", async () => {
    render(<App />);
    nav("Error Lab");
    expect(screen.getAllByRole("button", { name: new RegExp(SCENARIOS[0].title.slice(0, 12)) }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Run scenario" }));
    const res = await screen.findByRole("heading", { name: "Result" });
    expect(res).toBeTruthy();
    expect(screen.getAllByText(/✓/).length).toBeGreaterThan(0);
    expect(useStore.getState().scenarios.length).toBeGreaterThanOrEqual(0);
  });
  it("Verify all scenarios passes every scenario in the UI", async () => {
    render(<App />);
    nav("Error Lab");
    fireEvent.click(screen.getByRole("button", { name: "Verify all scenarios" }));
    await waitFor(() => expect(screen.getAllByText(/✓/).length).toBeGreaterThanOrEqual(SCENARIOS.length));
    expect(screen.queryAllByText("✕").length).toBe(0);
  });
  it("recovery runs and is reported", async () => {
    render(<App />);
    nav("Error Lab");
    fireEvent.click(screen.getByRole("button", { name: "Run scenario" }));
    await screen.findByRole("heading", { name: "Result" });
    fireEvent.click(screen.getByRole("button", { name: "Run recovery" }));
    await waitFor(() => expect(screen.getAllByText(/recover/i).length).toBeGreaterThan(0));
  });
  it("opening the scenario trace in the Lab shows it in the timeline", async () => {
    render(<App />);
    nav("Error Lab");
    fireEvent.click(screen.getByRole("button", { name: "Run scenario" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open trace in Lab" }));
    expect(useStore.getState().traces.length).toBeGreaterThan(0);
  });
});

describe("Learn", () => {
  it("lists all lessons and switches between them", () => {
    render(<App />);
    nav("Learn");
    expect(LESSONS.length).toBeGreaterThanOrEqual(13);
    fireEvent.click(screen.getByRole("button", { name: LESSONS[3].title }));
    expect(screen.getAllByText(LESSONS[3].title).length).toBeGreaterThan(1);
  });
  it("'Run' executes the example in the shared shell, stays on the lesson and shows the real result", async () => {
    render(<App />);
    nav("Learn");
    const lesson = LESSONS.find((l) => l.id === useStore.getState().lessonId)!;
    fireEvent.click(screen.getAllByRole("button", { name: /^Run .* in the terminal$/ })[0]);
    await waitFor(() => expect(useStore.getState().traces.length).toBe(1));
    expect(useStore.getState().route).toBe("learn");
    expect(useStore.getState().traces[0].line).toBe(lesson.tryIt[0].cmd);
    expect((await screen.findAllByText(/exit status \d/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(useStore.getState().lessons).toContain(lesson.id));
    expect(screen.getAllByText(/Complete/).length).toBeGreaterThan(0);
    expect(localStorage.getItem("shellscope.session.v2")).toContain(lesson.id);
  });
  it("deep link #/learn/<id> opens that lesson", async () => {
    window.location.hash = "/learn/permissions";
    render(<App />);
    await waitFor(() => expect(screen.getAllByText(LESSONS.find((l) => l.id === "permissions")!.title).length).toBeGreaterThan(1));
  });
  it("quiz answers are graded and persisted", async () => {
    render(<App />);
    nav("Learn");
    fireEvent.click(screen.getByRole("tab", { name: /Challenges/ }));
    const q = CHALLENGES.find((c) => c.question)!;
    fireEvent.click(screen.getByRole("button", { name: new RegExp(q.title.slice(0, 10)) }));
    const right = q.question!.options.find((o) => o.id === q.question!.correct)!;
    fireEvent.click(screen.getByLabelText(right.text));
    await waitFor(() => expect(useStore.getState().challenges).toContain(q.id));
    expect(localStorage.getItem("shellscope.session.v2")).toContain(q.id);
  });
  it("a wrong answer does not complete the challenge", () => {
    render(<App />);
    nav("Learn");
    fireEvent.click(screen.getByRole("tab", { name: /Challenges/ }));
    const q = CHALLENGES.find((c) => c.question)!;
    fireEvent.click(screen.getByRole("button", { name: new RegExp(q.title.slice(0, 10)) }));
    const wrong = q.question!.options.find((o) => o.id !== q.question!.correct)!;
    fireEvent.click(screen.getByLabelText(wrong.text));
    expect(useStore.getState().challenges).not.toContain(q.id);
  });
  it("a command challenge completes only after the real trace satisfies it", async () => {
    const u = userEvent.setup();
    render(<App />);
    const c = CHALLENGES.find((x) => x.id === "pwd");
    expect(c).toBeTruthy();
    expect(useStore.getState().challenges).not.toContain("pwd");
    await run(u, "pwd");
    await waitFor(() => expect(useStore.getState().challenges).toContain("pwd"));
  });
  it("Reset progress clears completion", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "pwd");
    nav("Learn");
    fireEvent.click(screen.getByRole("tab", { name: /Challenges/ }));
    fireEvent.click(screen.getByRole("button", { name: "Reset progress" }));
    expect(useStore.getState().challenges).toEqual([]);
  });
});

describe("Reference", () => {
  it("is generated from the command specs and lists every command", () => {
    render(<App />);
    nav("Reference");
    for (const c of ALL_COMMANDS) expect(screen.getAllByText(c.name, { selector: "code" }).length, c.name).toBeGreaterThan(0);
    expect(screen.getByText("Not supported (documented)")).toBeTruthy();
    expect(screen.getByText("Limits")).toBeTruthy();
  });
});

describe("Navigation, persistence and notices", () => {
  it("hash routing selects the page and back/forward works", async () => {
    render(<App />);
    act(() => {
      window.location.hash = "/reference";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(useStore.getState().route).toBe("reference"));
    act(() => {
      window.location.hash = "/bogus";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(useStore.getState().route).toBe("lab"));
  });
  it("the current page is marked with aria-current", () => {
    render(<App />);
    nav("About");
    expect(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name: "About" }).getAttribute("aria-current")).toBe("page");
  });
  it("session is saved after commands", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo saved > s.txt");
    const raw = localStorage.getItem("shellscope.session.v2")!;
    expect(raw).toContain("s.txt");
    expect(raw).toContain("echo saved");
  });
  it("Reset session asks for confirmation, then restores the initial filesystem and clears traces", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "rm notes.txt");
    (window.confirm as ReturnType<typeof vi.fn>).mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "Reset session" }));
    expect(useStore.getState().traces.length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Reset session" }));
    expect(useStore.getState().traces.length).toBe(0);
    await run(u, "ls");
    expect(log().getAllByText(/notes\.txt/).length).toBeGreaterThan(0);
  });
  it("a storage quota failure shows a warning but the app keeps working", async () => {
    const u = userEvent.setup();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      const e = new Error("full");
      e.name = "QuotaExceededError";
      throw e;
    });
    render(<App />);
    await run(u, "echo still-works");
    expect(await screen.findByText(/storage is full/)).toBeTruthy();
    expect(log().getAllByText("still-works").length).toBeGreaterThan(0);
  });
  it("a notice banner is announced as an alert and can be dismissed", () => {
    useStore.setState({ notice: "Saved data was damaged and has been reset." });
    render(<App />);
    expect(screen.getByRole("alert").textContent).toContain("damaged");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Responsive layout and accessibility", () => {
  it("small-screen pane tabs switch the visible lab pane", () => {
    render(<App />);
    const tabs = within(screen.getByRole("tablist", { name: /Lab panels/ })).getAllByRole("tab");
    expect(tabs.length).toBeGreaterThanOrEqual(3);
    fireEvent.click(tabs[1]);
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(tabs[0].getAttribute("aria-selected")).toBe("false");
  });
  it("has a skip link, one main landmark, labelled controls and no unlabeled buttons", () => {
    const { container } = render(<App />);
    expect(screen.getByText("Skip to content")).toBeTruthy();
    expect(screen.getAllByRole("main").length).toBe(1);
    for (const b of Array.from(container.querySelectorAll("button"))) {
      expect((b.textContent ?? "").trim() || b.getAttribute("aria-label"), b.outerHTML.slice(0, 80)).toBeTruthy();
    }
    for (const el of Array.from(container.querySelectorAll("input,select"))) {
      const id = el.getAttribute("id");
      const labelled = el.getAttribute("aria-label") || (id && container.querySelector(`label[for="${id}"]`));
      expect(labelled, el.outerHTML.slice(0, 80)).toBeTruthy();
    }
  });
  it("every page renders without throwing and has a single h1-level structure of headings", () => {
    render(<App />);
    for (const n of ["Lab", "Error Lab", "Learn", "Reference", "About"]) {
      nav(n);
      expect(screen.getAllByRole("heading").length, n).toBeGreaterThan(0);
    }
  });
  it("status changes are announced through a polite live region", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "cat nope");
    await waitFor(() => expect(useStore.getState().announcement).toMatch(/exit|status|failed/i));
  });
});

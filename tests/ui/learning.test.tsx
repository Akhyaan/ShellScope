// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../src/App";
import { CHALLENGES } from "../../src/data/challenges";
import { LEARNING_PATH, LESSONS, completesLesson } from "../../src/data/lessons";
import { useStore } from "../../src/store";

const input = () => screen.getByLabelText("Command input") as HTMLInputElement;
const run = async (u: ReturnType<typeof userEvent.setup>, line: string) => {
  await u.type(input(), `${line}{Enter}`);
  await waitFor(() => expect(useStore.getState().running).toBe(false));
};
const nav = (name: string) => fireEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name: new RegExp(`^${name}$`) }));

beforeEach(() => {
  localStorage.clear();
  window.location.hash = "";
  vi.spyOn(window, "confirm").mockReturnValue(true);
  useStore.getState().resetSession();
  useStore.getState().resetProgress();
  useStore.getState().setRoute("lab");
  useStore.setState({ notice: null, storageWarning: null, advanced: false, from: null, learnMode: "lessons", lessonId: LEARNING_PATH[0].lessons[0], challengeId: CHALLENGES[0].id });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("learning path data", () => {
  it("covers every lesson exactly once, simple concepts before pipes before processes", () => {
    const ids = LEARNING_PATH.flatMap((p) => p.lessons);
    expect([...ids].sort()).toEqual(LESSONS.map((l) => l.id).sort());
    expect(new Set(ids).size).toBe(ids.length);
    const at = (id: string) => ids.indexOf(id);
    expect(at("parsing")).toBeLessThan(at("redirection"));
    expect(at("file-descriptors")).toBeLessThan(at("redirection"));
    expect(at("redirection")).toBeLessThan(at("pipes"));
    expect(at("pipes")).toBeLessThan(at("process-lifecycle"));
  });
  it("a lesson completes only when an example ends with its expected outcome", () => {
    const l = LESSONS.find((x) => x.tryIt.some((t) => t.fails))!;
    const bad = l.tryIt.find((t) => t.fails)!;
    const good = l.tryIt.find((t) => !t.fails);
    expect(completesLesson(l, bad.cmd, 2)).toBe(true);
    expect(completesLesson(l, bad.cmd, 0)).toBe(false);
    if (good) {
      expect(completesLesson(l, good.cmd, 0)).toBe(true);
      expect(completesLesson(l, good.cmd, 1)).toBe(false);
    }
    expect(completesLesson(l, "echo unrelated", 0)).toBe(false);
  });
});

describe("Lab: story, empty states and connected views", () => {
  it("starts with clickable starter commands that really run", async () => {
    render(<App />);
    const chip = screen.getAllByRole("button", { name: /ls -l \| grep txt/ })[0];
    fireEvent.click(chip);
    await waitFor(() => expect(useStore.getState().traces.length).toBe(1));
    expect(useStore.getState().traces[0].line).toBe("ls -l | grep txt");
    expect(screen.getByRole("region", { name: "What happened" })).toBeTruthy();
  });
  it("tells the story of a pipeline in plain language with a flow diagram", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo a b | wc -w");
    const story = within(screen.getByRole("region", { name: "What happened" }));
    expect(story.getByText(/It worked \(exit status 0\)/)).toBeTruthy();
    expect(story.getByText(/2 simulated processes ran, connected by pipe#/)).toBeTruthy();
    expect(story.getByRole("figure", { name: /Data flow: echo then wc/ })).toBeTruthy();
  });
  it("explains a failure plainly and marks the failing chapter", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "cat nope.txt");
    const story = within(screen.getByRole("region", { name: "What happened" }));
    expect(story.getByText(/It failed \(exit status 1\)/)).toBeTruthy();
    expect(story.getByText(/First failure: .*ENOENT|First failure: .*No such file/)).toBeTruthy();
  });
  it("a syntax error says nothing ran", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo 'oops");
    expect(within(screen.getByRole("region", { name: "What happened" })).getByText(/Nothing ran: the line has a syntax error/)).toBeTruthy();
  });
  it("events are grouped into story chapters", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo hi > out.txt");
    const list = screen.getByRole("list", { name: "Execution events" });
    expect(within(list).getByText("Reading your command")).toBeTruthy();
    expect(within(list).getByText("Doing the work")).toBeTruthy();
    expect(within(list).getByText("Reporting the result")).toBeTruthy();
  });
  it("selecting an event reveals its explanation and what changed, right beside it", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo hi > out.txt");
    const t = useStore.getState().traces[0];
    const i = t.result.events.findIndex((e) => e.operation === "VFS_OPEN" && e.details.created === true);
    expect(i).toBeGreaterThan(-1);
    act(() => useStore.getState().setPlayhead(i));
    const changes = await screen.findAllByRole("list", { name: "What changed" });
    expect(changes.some((c) => /out\.txt created/.test(c.textContent ?? ""))).toBe(true);
  });
  it("the file tree highlights what the selected command changed, and lists removals", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo x > fresh.txt");
    const tree = screen.getByRole("list", { name: "Virtual filesystem tree" });
    const row = (await within(tree).findByRole("button", { name: "Preview file fresh.txt" })).closest(".tree-row")!;
    expect(row.className).toContain("changed");
    expect(within(row as HTMLElement).getByText("new")).toBeTruthy();
    await run(u, "rm fresh.txt");
    const gone = await screen.findByRole("list", { name: "Removed by the selected command" });
    expect(gone.textContent).toContain("/home/student/fresh.txt");
  });
  it("scrubbing back before a change removes its highlight (it follows the playhead)", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo x > early.txt");
    fireEvent.click(screen.getByRole("button", { name: "Back to start" }));
    const row = (await screen.findByRole("button", { name: "Preview file early.txt" })).closest(".tree-row")!;
    expect(row.className).not.toContain("changed");
  });
  it("technical details are hidden by default and shown on request", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo hi");
    expect(screen.queryAllByText(/Native equivalent:/).length).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: /Technical details: off/ }));
    expect(useStore.getState().advanced).toBe(true);
    expect(localStorage.getItem("shellscope.ui.advanced")).toBe("1");
    expect(screen.getAllByText(/Native equivalent:/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Technical details: on/ }).getAttribute("aria-pressed")).toBe("true");
  });
  it("conceptual events are never described as real calls", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "echo a | cat");
    const t = useStore.getState().traces[0];
    const i = t.result.events.findIndex((e) => e.kind === "conceptual");
    expect(i).toBeGreaterThan(-1);
    act(() => useStore.getState().setPlayhead(i));
    expect((await screen.findAllByText(/explains what a native operating system does here/i)).length).toBeGreaterThan(0);
    expect(document.body.textContent).toMatch(/did\s*not\s*run it/);
  });
  it("after the first command the terminal suggests the next unfinished lesson", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "pwd");
    expect(screen.getByText(/Next idea · /)).toBeTruthy();
  });
});

describe("Learn: guided flow", () => {
  it("shows a progression with visible progress and a complete state", async () => {
    render(<App />);
    nav("Learn");
    expect(screen.getByRole("heading", { name: "1 · Your first commands" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Lessons: 0 of 14" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: /^Run .* in the terminal$/ })[0]);
    await waitFor(() => expect(screen.getByRole("img", { name: "Lessons: 1 of 14" })).toBeTruthy());
    expect(document.querySelector(".done-pill")?.textContent).toMatch(/Complete/);
  });
  it("each lesson has an idea, runnable examples with what-to-notice, and optional depth", () => {
    render(<App />);
    nav("Learn");
    expect(screen.getByRole("heading", { name: "The idea" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Try it" })).toBeTruthy();
    expect(screen.getAllByText(/What to notice:/).length).toBe(LESSONS[0].tryIt.length);
    const deeper = screen.getByText(/Go deeper/).closest("details")!;
    expect(deeper.open).toBe(false);
  });
  it("jumping into the Lab and back keeps the lesson and its progress", async () => {
    render(<App />);
    nav("Learn");
    fireEvent.click(screen.getByRole("button", { name: LESSONS.find((l) => l.id === "pipes")!.title }));
    fireEvent.click(screen.getAllByRole("button", { name: /^Run .* in the terminal$/ })[0]);
    await waitFor(() => expect(useStore.getState().lessons).toContain("pipes"));
    fireEvent.click(await screen.findByRole("button", { name: "Watch it in the Lab" }));
    expect(useStore.getState().route).toBe("lab");
    expect(screen.getByRole("region", { name: "Return to learning" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Back to lesson/ }));
    expect(useStore.getState().route).toBe("learn");
    expect(useStore.getState().lessonId).toBe("pipes");
    expect(useStore.getState().lessons).toContain("pipes");
    expect(screen.queryByRole("region", { name: "Return to learning" })).toBeNull();
  });
  it("a lesson example can be completed by typing it in the terminal", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, LESSONS.find((l) => l.id === "builtins")!.tryIt[0].cmd);
    expect(useStore.getState().lessons).toContain("builtins");
  });
  it("Next lesson follows the learning path order", () => {
    render(<App />);
    nav("Learn");
    fireEvent.click(screen.getByRole("button", { name: /^Next: / }));
    expect(useStore.getState().lessonId).toBe(LEARNING_PATH[0].lessons[1]);
  });
  it("a pipeline lesson result shows the data flowing between processes", async () => {
    render(<App />);
    nav("Learn");
    fireEvent.click(screen.getByRole("button", { name: LESSONS.find((l) => l.id === "pipes")!.title }));
    fireEvent.click(screen.getAllByRole("button", { name: /^Run .* in the terminal$/ })[0]);
    expect((await screen.findAllByRole("figure", { name: /Data flow:/ })).length).toBeGreaterThan(0);
  });
  it("file-changing examples list the filesystem changes", async () => {
    render(<App />);
    nav("Learn");
    fireEvent.click(screen.getByRole("button", { name: LESSONS.find((l) => l.id === "redirection")!.title }));
    const l = LESSONS.find((x) => x.id === "redirection")!;
    const idx = l.tryIt.findIndex((t) => />/.test(t.cmd) && !t.fails);
    expect(idx).toBeGreaterThan(-1);
    fireEvent.click(screen.getAllByRole("button", { name: /^Run .* in the terminal$/ })[idx]);
    const lists = await screen.findAllByRole("list", { name: "Filesystem changes" });
    expect(lists.length).toBeGreaterThan(0);
  });
});

describe("Challenges: feedback that teaches", () => {
  const open = (id: string) => {
    nav("Learn");
    fireEvent.click(screen.getByRole("tab", { name: /Challenges/ }));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(CHALLENGES.find((c) => c.id === id)!.title) }));
  };
  it("a wrong quiz answer explains why that specific answer is wrong", () => {
    render(<App />);
    open("q-builtin");
    fireEvent.click(screen.getByLabelText(/cd needs root privileges\./));
    expect(screen.getByText(/needs no special privilege/)).toBeTruthy();
    expect(useStore.getState().challenges).not.toContain("q-builtin");
  });
  it("every wrong option of every quiz has its own explanation", () => {
    for (const c of CHALLENGES.filter((x) => x.question)) {
      const q = c.question!;
      for (const o of q.options.filter((x) => x.id !== q.correct)) expect(q.wrong?.[o.id], `${c.id}/${o.id}`).toBeTruthy();
    }
  });
  it("'Check my work' says what is missing, based on what actually ran", async () => {
    render(<App />);
    open("pipe");
    fireEvent.click(screen.getByRole("button", { name: "Check my work" }));
    expect(screen.getByText(/Nothing has run yet/)).toBeTruthy();
    await act(async () => {
      await useStore.getState().run("cat nope.txt");
    });
    fireEvent.click(screen.getByRole("button", { name: "Check my work" }));
    expect(screen.getByText(/ended with exit status 1/)).toBeTruthy();
    await act(async () => {
      await useStore.getState().run("echo hi");
    });
    fireEvent.click(screen.getByRole("button", { name: "Check my work" }));
    expect(screen.getByText(/worked, but it doesn't do what this challenge asks/)).toBeTruthy();
  });
  it("completing a challenge shows a success state and offers the next one", async () => {
    const u = userEvent.setup();
    render(<App />);
    await run(u, "pwd");
    open("pwd");
    expect(screen.getByText(/Completed\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Next challenge:/ })).toBeTruthy();
  });
  it("hints are revealed on request only", () => {
    render(<App />);
    open("pwd");
    expect(screen.queryByText(CHALLENGES.find((c) => c.id === "pwd")!.hint)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Need a hint?" }));
    expect(screen.getByText(CHALLENGES.find((c) => c.id === "pwd")!.hint)).toBeTruthy();
  });
});

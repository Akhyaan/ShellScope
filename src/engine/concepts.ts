// Maps the concept ids attached to trace events onto lesson ids (see src/data/lessons.ts).

export const CONCEPT_TO_LESSON: Record<string, string> = {
  parsing: "parsing",
  quoting: "parsing",
  argv: "argv",
  "builtin-vs-external": "dispatch",
  cwd: "builtins",
  directories: "syscalls",
  "library-vs-syscall": "syscalls",
  "process-lifecycle": "process-lifecycle",
  "file-descriptors": "file-descriptors",
  permissions: "permissions",
  pipes: "pipes",
  streams: "pipes",
  redirection: "redirection",
  buffering: "buffering",
  "read-write": "buffering",
  "partial-io": "buffering",
  "exit-status": "exit-status",
  "error-handling": "exit-status",
  cleanup: "cleanup",
  "resource-limits": "limits",
};

export const lessonForConcept = (concept: string | undefined): string | undefined => (concept ? CONCEPT_TO_LESSON[concept] : undefined);

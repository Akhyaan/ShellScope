// Error codes, messages and the Result type shared by every engine layer.

export type Errno =
  | "ENOENT"
  | "ENOTDIR"
  | "EISDIR"
  | "EEXIST"
  | "EACCES"
  | "EPERM"
  | "EINVAL"
  | "ENOSPC"
  | "EFBIG"
  | "EIO"
  | "EBADF"
  | "ENOTEMPTY"
  | "EMFILE"
  | "EPIPE"
  | "EAGAIN"
  | "EBUSY"
  | "ENAMETOOLONG";

export const STRERROR: Record<Errno, string> = {
  ENOENT: "No such file or directory",
  ENOTDIR: "Not a directory",
  EISDIR: "Is a directory",
  EEXIST: "File exists",
  EACCES: "Permission denied",
  EPERM: "Operation not permitted",
  EINVAL: "Invalid argument",
  ENOSPC: "No space left on device",
  EFBIG: "File too large",
  EIO: "Input/output error",
  EBADF: "Bad file descriptor",
  ENOTEMPTY: "Directory not empty",
  EMFILE: "Too many open files",
  EPIPE: "Broken pipe",
  EAGAIN: "Resource temporarily unavailable",
  EBUSY: "Device or resource busy",
  ENAMETOOLONG: "File name too long",
};

export interface FsError {
  code: Errno;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: FsError };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });

export function fail(code: Errno, message?: string): { ok: false; error: FsError } {
  return { ok: false, error: { code, message: message ?? STRERROR[code] } };
}

/** Thrown when an execution limit (steps, regex budget, ...) is exceeded. Caught by the interpreter. */
export class LimitError extends Error {
  constructor(
    readonly limit: string,
    message: string,
  ) {
    super(message);
    this.name = "LimitError";
  }
}

/** Simulated SIGPIPE: thrown inside a process when it writes to a pipe whose reader is gone. */
export class SigPipe extends Error {
  constructor() {
    super("SIGPIPE");
    this.name = "SigPipe";
  }
}

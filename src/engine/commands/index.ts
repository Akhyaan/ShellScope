import type { CmdSpec } from "./core";
import { FILE_COMMANDS } from "./files";
import { SYSTEM_COMMANDS } from "./system";
import { TEXT_COMMANDS } from "./text";

export const ALL_COMMANDS: CmdSpec[] = [...SYSTEM_COMMANDS, ...FILE_COMMANDS, ...TEXT_COMMANDS].sort((a, b) => (a.name < b.name ? -1 : 1));
export const COMMAND_MAP: ReadonlyMap<string, CmdSpec> = new Map(ALL_COMMANDS.map((c) => [c.name, c]));
export type { CmdSpec } from "./core";

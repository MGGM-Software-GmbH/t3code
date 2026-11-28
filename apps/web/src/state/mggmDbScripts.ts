import { createMggmDbScriptCommands } from "@t3tools/client-runtime/state/mggmDbScripts";
import { connectionAtomRuntime } from "../connection/runtime";

export const mggmDbScripts = createMggmDbScriptCommands(connectionAtomRuntime);

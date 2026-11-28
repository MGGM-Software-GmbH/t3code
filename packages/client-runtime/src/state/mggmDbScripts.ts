import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

export function createMggmDbScriptCommands<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    context: createEnvironmentRpcCommand(runtime, {
      label: "mggm:db-context",
      tag: WS_METHODS.mggmDbContext,
    }),
    readSource: createEnvironmentRpcCommand(runtime, {
      label: "mggm:db-source",
      tag: WS_METHODS.mggmDbReadSource,
    }),
    preview: createEnvironmentRpcCommand(runtime, {
      label: "mggm:db-preview",
      tag: WS_METHODS.mggmDbPreview,
    }),
    create: createEnvironmentRpcCommand(runtime, {
      label: "mggm:db-create",
      tag: WS_METHODS.mggmDbCreate,
    }),
  };
}

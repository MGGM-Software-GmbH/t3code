import {
  ExternalLauncherEditorExitError,
  ExternalLauncherEditorTimeoutError,
} from "@t3tools/contracts/editor";
import { mSource } from "gt-react";
import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { assert, beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  allowed: new Set<string>(),
  run: vi.fn(),
  toast: vi.fn(() => "progress"),
  close: vi.fn(),
  getPreference: vi.fn(),
  setPreference: vi.fn(),
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  return { ...gt, useMessages: () => gt.mSource };
});
vi.mock("./components/ui/toast", () => ({
  toastManager: { add: state.toast, close: state.close },
  stackedThreadToast: (options: unknown) => options,
}));
vi.mock("./state/shell", () => ({ shellEnvironment: { openInEditor: "openInEditor" } }));
vi.mock("./state/use-atom-command", () => ({ useAtomCommand: () => state.run }));
vi.mock("./state/session", () => ({
  readEnvironmentScope: (environmentId: string, scope: string) =>
    scope === AuthOrchestrationOperateScope && state.allowed.has(environmentId),
}));
vi.mock("./hooks/useLocalStorage", () => ({
  getLocalStorageItem: state.getPreference,
  setLocalStorageItem: state.setPreference,
  useLocalStorage: vi.fn(),
}));

import { useOpenInPreferredEditor } from "./editorPreferences";
import { editorFailure } from "./editorFailure";

const primary = EnvironmentId.make("primary");
const secondary = EnvironmentId.make("secondary");

beforeEach(() => {
  state.allowed.clear();
  state.run.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.getPreference.mockReset().mockReturnValue(null);
  state.setPreference.mockReset();
});

it("shares progress across editor gestures and clears it on completion or interruption", async () => {
  state.allowed.add(secondary);
  state.toast.mockClear();
  state.close.mockClear();
  vi.useFakeTimers();
  try {
    const open = useOpenInPreferredEditor(secondary, ["vscode-insiders"]);
    await open("/fast");
    expect(state.toast).not.toHaveBeenCalled();
    const delayed = Promise.withResolvers<ReturnType<typeof AsyncResult.failure<void, never>>>();
    state.run.mockReturnValueOnce(delayed.promise);
    const first = open("/slow");
    await vi.advanceTimersByTimeAsync(999);
    expect(state.toast).not.toHaveBeenCalled();
    const duplicate = await open("/slow");
    assert(duplicate._tag === "Failure");
    expect(Cause.hasInterruptsOnly(duplicate.cause)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.toast).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: "Waiting for VS Code Insiders…" }),
    );
    await open("/different");
    expect(state.run).toHaveBeenCalledTimes(3);
    delayed.resolve(AsyncResult.failure(Cause.interrupt()));
    await first;
    expect(state.close).toHaveBeenCalledExactlyOnceWith("progress");
    await open("/slow");
    expect(state.run).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});

it("distinguishes an unavailable editor, other CLI exits and missing acknowledgements", () => {
  const editor = "vscode-insiders";
  expect(
    editorFailure(new ExternalLauncherEditorExitError({ editor, exitCode: 69 }), mSource),
  ).toContain("VS Code Insiders is unavailable");
  expect(
    editorFailure(new ExternalLauncherEditorExitError({ editor, exitCode: 2 }), mSource),
  ).toContain("VS Code Insiders returned exit code 2");
  expect(editorFailure(new ExternalLauncherEditorTimeoutError({ editor }), mSource)).toContain(
    "VS Code Insiders did not respond",
  );
});

it("does not use another environment's grant or change preferences when denied", async () => {
  state.allowed.add(primary);
  const open = useOpenInPreferredEditor(secondary, ["vscode"]);
  const result = await open("/work/readme.md");
  assert(result._tag === "Failure");
  const error = Cause.squash(result.cause);
  expect(error).toBeInstanceOf(EnvironmentAuthorizationError);
  expect(error).toMatchObject({ requiredScope: AuthOrchestrationOperateScope });
  expect(state.run).not.toHaveBeenCalled();
  expect(state.getPreference).not.toHaveBeenCalled();
  expect(state.setPreference).not.toHaveBeenCalled();
});

it.each([
  ["file:///work/read%20me.md", "/work/read me.md", {}],
  ["file:///work/report.txt:12#L5C3", "/work/report.txt:12", { line: 5, column: 3 }],
])(
  "sends a plain exact path for %s to compatible and older servers",
  async (uri, cwd, position) => {
    state.allowed.add(secondary);
    const open = useOpenInPreferredEditor(secondary, ["vscode"]);
    await open(uri);
    expect(state.run).toHaveBeenCalledExactlyOnceWith({
      environmentId: secondary,
      input: { cwd, position, editor: "vscode" },
    });
  },
);

it("keeps a numeric colon suffix in an exact plain path", async () => {
  state.allowed.add(secondary);
  const open = useOpenInPreferredEditor(secondary, ["vscode"]);
  await open("/work/report.txt:12", { exactPath: true });
  expect(state.run).toHaveBeenCalledExactlyOnceWith({
    environmentId: secondary,
    input: { cwd: "/work/report.txt:12", position: {}, editor: "vscode" },
  });
});

it("opens a saved Devin preference", async () => {
  state.allowed.add(secondary);
  state.getPreference.mockReturnValue("devin");
  const open = useOpenInPreferredEditor(secondary, ["devin", "vscode", "file-manager"]);
  expect(await open("/work")).toMatchObject({ _tag: "Success", value: "devin" });
  expect(state.run).toHaveBeenCalledExactlyOnceWith({
    environmentId: secondary,
    input: { cwd: "/work", editor: "devin" },
  });
});

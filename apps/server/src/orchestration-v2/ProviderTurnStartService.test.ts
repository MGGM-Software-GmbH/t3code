import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ComposerContextId, type ComposerContextRecord } from "@t3tools/contracts/composerContext";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";

import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as FogBugzCaseGit from "../fogbugz/FogBugzCaseGit.ts";
import { FogBugzService } from "../fogbugz/FogBugzService.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const runSelection = {
  instanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;

const makeTurnStartHarness = Effect.fn("makeTurnStartHarness")(function* (input: {
  readonly name: string;
  readonly cwd?: string;
  readonly openFailure?: ProviderAdapter.ProviderAdapterError;
  readonly fogbugzService?: Layer.Layer<FogBugzService>;
  readonly fogbugzCaseGit?: Layer.Layer<FogBugzCaseGit.FogBugzCaseGit>;
  readonly workspaceFileSystem?: Layer.Layer<WorkspaceFileSystem.WorkspaceFileSystem>;
  readonly fileSystem?: Layer.Layer<FileSystem.FileSystem>;
}) {
  const driver = ProviderDriverKind.make("codex");
  const cwd = input.cwd ?? (yield* checkpointWorkspace(input.name));
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
  const started: ProviderAdapter.ProviderAdapterTurnInput[] = [];
  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (openInput) =>
      input.openFailure !== undefined
        ? Effect.fail(input.openFailure)
        : Effect.gen(function* () {
            const now = yield* DateTime.now;
            return {
              instanceId,
              driver,
              providerSessionId: openInput.providerSessionId,
              providerSession: {
                id: openInput.providerSessionId,
                driver,
                providerInstanceId: instanceId,
                status: "ready",
                cwd,
                model: runSelection.model,
                capabilities: CodexProviderCapabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              events: Stream.fromQueue(events),
              ensureThread: ({ threadId }) =>
                Effect.succeed({
                  id: ProviderThreadId.make(`provider-thread:${threadId}`),
                  driver,
                  providerInstanceId: instanceId,
                  providerSessionId: openInput.providerSessionId,
                  appThreadId: threadId,
                  ownerNodeId: null,
                  nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                }),
              resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
              startTurn: (turn) =>
                Effect.gen(function* () {
                  started.push(turn);
                  yield* Queue.offer(events, {
                    type: "provider_turn.updated",
                    driver,
                    providerTurn: {
                      id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                      providerThreadId: turn.providerThread.id,
                      nodeId: turn.rootNodeId,
                      runAttemptId: turn.attemptId,
                      nativeTurnRef: {
                        driver,
                        nativeId: `native:${turn.attemptId}`,
                        strength: "strong",
                      },
                      ordinal: turn.providerTurnOrdinal,
                      status: "running",
                      startedAt: now,
                      completedAt: null,
                    },
                  });
                }),
              compactThread: () => Effect.void,
              steerTurn: () => Effect.void,
              interruptTurn: () => Effect.void,
              respondToRuntimeRequest: () => Effect.void,
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            };
          }),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name: input.name },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      runEffectWorker: false,
      ...(input.fogbugzService ? { fogbugzService: input.fogbugzService } : {}),
      ...(input.fogbugzCaseGit ? { fogbugzCaseGit: input.fogbugzCaseGit } : {}),
      ...(input.workspaceFileSystem ? { workspaceFileSystem: input.workspaceFileSystem } : {}),
      ...(input.fileSystem ? { fileSystem: input.fileSystem } : {}),
    },
  );
  return { cwd, started, layer };
});

it.effect(
  "reports an inaccessible workspace filesystem error instead of the session wrapper message",
  () =>
    Effect.gen(function* () {
      const inaccessibleCwd = "/mnt/d/Entwicklung/Anwendungen/plakatunion";
      const openFailureHarness = yield* makeTurnStartHarness({
        name: "inaccessible-open-failure",
        openFailure: new ProviderAdapter.ProviderAdapterOpenSessionError({
          driver: ProviderDriverKind.make("antigravity"),
          providerSessionId: ProviderSessionId.make("new-provider-session"),
          cause: {
            _tag: "AcpSpawnError",
            command: "/home/user/.local/bin/agy",
            cause: PlatformError.systemError({
              _tag: "Unknown",
              module: "FileSystem",
              method: "access",
              pathOrDescriptor: inaccessibleCwd,
              syscall: "access",
              cause: Object.assign(new Error(`EIO: i/o error, access '${inaccessibleCwd}'`), {
                errno: -5,
                code: "EIO",
                syscall: "access",
                path: inaccessibleCwd,
              }),
            }),
          },
        }),
      });
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make("thread:inaccessible-open-failure");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-open-failure"),
          threadId,
          projectId: ProjectId.make("project:inaccessible-open-failure"),
          title: "Open failure",
          modelSelection: runSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: openFailureHarness.cwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send-open-failure"),
          threadId,
          messageId: MessageId.make("msg-open-failure"),
          text: "Continue",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        for (let attempt = 0; attempt < 6; attempt += 1) {
          yield* worker.drain();
          if (
            (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status === "failed"
          ) {
            break;
          }
          yield* TestClock.adjust("1 minute");
        }
        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(projection.runs.at(-1)?.status, "failed");
        const errorItem = projection.turnItems.findLast((item) => item.type === "error");
        assert.equal(
          errorItem?.failure?.message,
          `The provider session could not be opened because '${inaccessibleCwd}' could not be accessed: I/O error (EIO). Check that the drive or mount is connected and try again.`,
        );
      }).pipe(Effect.provide(openFailureHarness.layer));

      const baseFs = yield* FileSystem.FileSystem;
      const preCheckFs = Layer.succeed(FileSystem.FileSystem, {
        ...baseFs,
        stat: (target) =>
          target === inaccessibleCwd
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "Unknown",
                  module: "FileSystem",
                  method: "stat",
                  pathOrDescriptor: inaccessibleCwd,
                  syscall: "stat",
                  cause: Object.assign(new Error(`EIO: i/o error, stat '${inaccessibleCwd}'`), {
                    errno: -5,
                    code: "EIO",
                    syscall: "stat",
                    path: inaccessibleCwd,
                  }),
                }),
              )
            : baseFs.stat(target),
      });
      const preCheckHarness = yield* makeTurnStartHarness({
        name: "inaccessible-pre-check",
        cwd: inaccessibleCwd,
        fileSystem: preCheckFs,
      });
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make("thread:inaccessible-pre-check");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-pre-check"),
          threadId,
          projectId: ProjectId.make("project:inaccessible-pre-check"),
          title: "Pre-check failure",
          modelSelection: runSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: inaccessibleCwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send-pre-check"),
          threadId,
          messageId: MessageId.make("msg-pre-check"),
          text: "Continue",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        for (let attempt = 0; attempt < 6; attempt += 1) {
          yield* worker.drain();
          if (
            (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status === "failed"
          ) {
            break;
          }
          yield* TestClock.adjust("1 minute");
        }
        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(projection.runs.at(-1)?.status, "failed");
        const errorItem = projection.turnItems.findLast((item) => item.type === "error");
        assert.equal(
          errorItem?.failure?.message,
          `Cannot access this thread's workspace folder (${inaccessibleCwd}): I/O error (EIO). Check that the drive or mount is connected and try again.`,
        );
      }).pipe(Effect.provide(preCheckHarness.layer));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "prepares FogBugz auto-linking before Case-Git checkout and injects link guidance without Case-Git",
  () =>
    Effect.gen(function* () {
      const order: Array<string> = [];
      const fogbugzService = Layer.succeed(FogBugzService, {
        prepareTurnLink: ({
          promptText,
          autoLink,
        }: {
          readonly promptText: string;
          readonly autoLink: boolean;
        }) =>
          Effect.sync(() => {
            order.push(`link:${promptText}:${String(autoLink)}`);
            return {
              authenticated: true,
              linkedCase: {
                threadId: ThreadId.make("thread:fogbugz-auto-link"),
                projectId: ProjectId.make("project:fogbugz-auto-link"),
                caseId: 42,
                title: "Case 42",
                url: "https://fogbugz.example/default.asp?42",
              },
              autoLink,
              suppressed: false,
            };
          }),
      } as unknown as FogBugzService["Service"]);
      const fogbugzCaseGit = Layer.succeed(FogBugzCaseGit.FogBugzCaseGit, {
        prepareTurn: () =>
          Effect.sync(() => {
            order.push("caseGit");
            return null;
          }),
        finishTurn: () => Effect.void,
      } as unknown as FogBugzCaseGit.FogBugzCaseGit["Service"]);
      const harness = yield* makeTurnStartHarness({
        name: "fogbugz-auto-link",
        fogbugzService,
        fogbugzCaseGit,
      });
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make("thread:fogbugz-auto-link");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-fogbugz"),
          threadId,
          projectId: ProjectId.make("project:fogbugz-auto-link"),
          title: "FogBugz auto-link",
          modelSelection: runSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: harness.cwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send-fogbugz"),
          threadId,
          messageId: MessageId.make("msg-fogbugz"),
          text: "Bitte Fall 42 zusammenfassen [Fall 43 importiert](t3-context://v1/terminal/term-1)",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        assert.deepEqual(order, ["link:Bitte Fall 42 zusammenfassen  :true", "caseGit"]);
        const sentText = harness.started[0]?.message.text ?? "";
        assert.include(
          sentText,
          "<fogbugz_thread_link>\nThis thread is linked to FogBugz case #42.",
        );
        assert.include(sentText, "replace: true");
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "refreshes queued file context in the dispatch workspace before starting the provider",
  () =>
    Effect.gen(function* () {
      const record: ComposerContextRecord = {
        version: 1,
        contextId: ComposerContextId.make("queued-review"),
        label: "source.ts:L5",
        kind: "review-comment",
        sectionId: "file:source.ts",
        sectionTitle: "File (current lines)",
        filePath: "source.ts",
        startIndex: 4,
        endIndex: 4,
        rangeLabel: "L5",
        text: "Check this value",
        diff: "const target = true;",
      };
      const refreshCalls: Array<{
        readonly cwd: string;
        readonly records: ReadonlyArray<ComposerContextRecord>;
      }> = [];
      const workspaceFileSystem = Layer.succeed(WorkspaceFileSystem.WorkspaceFileSystem, {
        refreshReviewComments: ({
          cwd,
          records,
        }: {
          readonly cwd: string;
          readonly records: ReadonlyArray<ComposerContextRecord>;
        }) =>
          Effect.sync(() => {
            refreshCalls.push({ cwd, records });
            return records.map((value: ComposerContextRecord) => ({ ...value, rangeLabel: "L6" }));
          }),
      } as unknown as WorkspaceFileSystem.WorkspaceFileSystem["Service"]);
      const harness = yield* makeTurnStartHarness({
        name: "queued-review-refresh",
        workspaceFileSystem,
      });
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make("thread:queued-review-refresh");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-review"),
          threadId,
          projectId: ProjectId.make("project:queued-review-refresh"),
          title: "Queued review refresh",
          modelSelection: runSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: harness.cwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send-review"),
          threadId,
          messageId: MessageId.make("msg-review"),
          text: "Review [source.ts:L5](t3-context://v1/review-comment/queued-review)",
          context: { version: 1, records: [record] },
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        assert.deepEqual(refreshCalls, [{ cwd: harness.cwd, records: [record] }]);
        const sentText = harness.started[0]?.message.text ?? "";
        assert.include(sentText, "L6");
        assert.include(sentText, record.diff);
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

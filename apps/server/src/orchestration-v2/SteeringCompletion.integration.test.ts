import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";

import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const runSelection = {
  instanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;

const nextTurnSelectionHarness = Effect.fn("nextTurnSelectionHarness")(function* (name: string) {
  const driver = ProviderDriverKind.make("codex");
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
  const started: ProviderAdapter.ProviderAdapterTurnInput[] = [];
  const steered: string[] = [];
  const capabilities = {
    ...CodexProviderCapabilities,
    turns: {
      ...CodexProviderCapabilities.turns,
      supportsActiveSteering: true,
      supportsSteeringByInterruptRestart: false,
      activeSteeringAcceptsAttachments: true,
    },
  };
  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const turnUpdated = (
          turn: ProviderAdapter.ProviderAdapterTurnInput,
          status: "running" | "interrupted",
        ) =>
          Queue.offer(events, {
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
              status,
              startedAt: now,
              completedAt: status === "running" ? null : now,
            },
          });
        const startTurn = (turn: ProviderAdapter.ProviderAdapterTurnInput) =>
          Effect.gen(function* () {
            started.push(turn);
            yield* turnUpdated(turn, "running");
          });
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: runSelection.model,
            capabilities,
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
              providerSessionId: input.providerSessionId,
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
          startTurn,
          compactThread: startTurn,
          steerTurn: (turn) =>
            Effect.sync(() => {
              steered.push(turn.message.text);
            }),
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { runEffectWorker: false },
  );
  const startFirstTurn = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make(`project:${name}`),
      title: "Steer with changed options",
      modelSelection: runSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    const running = yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("first"),
      threadId,
      messageId: MessageId.make("message:first"),
      text: "first",
      attachments: [],
      modelSelection: runSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    yield* Fiber.join(running);
    yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);
    return threadId;
  });
  return { started, steered, layer, startFirstTurn };
});

it.effect("only the same identified agent waits behind its earlier automatic send", () =>
  Effect.gen(function* () {
    const { started, steered, layer, startFirstTurn } =
      yield* nextTurnSelectionHarness("agent-send-order");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const linkedSender = {
        environmentId: EnvironmentId.make("environment:one"),
        threadId: ThreadId.make("thread:sender"),
        title: "Sender",
      };
      const send = (
        text: string,
        sender: Pick<OrchestrationV2ConversationMessage, "senderThreadId" | "linkedSender">,
        intent: "auto" | "steer" = "auto",
      ) =>
        orchestrator
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(text),
            threadId,
            messageId: MessageId.make(text),
            text,
            attachments: [],
            dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
            deliveryIntent: intent,
            createdBy: "agent",
            creationSource: "mcp",
            ...sender,
          })
          .pipe(Effect.andThen(worker.drain()));

      // Slash commands need their own turn even when sent automatically.
      yield* send("/context", { linkedSender });
      yield* send("other thread", {
        linkedSender: { ...linkedSender, threadId: ThreadId.make("thread:other") },
      });
      yield* send("other environment", {
        linkedSender: { ...linkedSender, environmentId: EnvironmentId.make("environment:two") },
      });
      yield* send("same linked", { linkedSender: { ...linkedSender, title: "Renamed" } });
      yield* send("explicit steer", { linkedSender }, "steer");
      const local = { senderThreadId: linkedSender.threadId };
      yield* send("local", local);
      yield* send("/compact", local);
      yield* send("same local", local);
      yield* send("other local", { senderThreadId: ThreadId.make("thread:other") });
      yield* send("/help", {});
      yield* send("unknown", {});

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        steered.map((text) => text.split("\n").at(-1)),
        ["other thread", "other environment", "explicit steer", "local", "other local", "unknown"],
      );
      assert.deepEqual(
        projection.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
        ["/context", "same linked", "/compact", "same local", "/help"],
      );
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("an agent's auto send steers past its own explicitly queued message", () =>
  Effect.gen(function* () {
    const name = "agent-auto-after-explicit-queue";
    const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(name);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const manager = yield* ThreadManagementService.ThreadManagementService;
      const threadId = yield* startFirstTurn;
      const send = (text: string, mode: "auto" | "queue") =>
        manager.sendToThread({
          projectId: ProjectId.make(`project:${name}`),
          threadId,
          commandId: CommandId.make(text),
          messageId: MessageId.make(text),
          text,
          attachments: [],
          mode,
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: ThreadId.make("thread:sender"),
        });
      const later = yield* send("later", "queue");
      const now = yield* send("now", "auto");
      yield* worker.drain();

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        {
          later: later.delivery,
          now: now.delivery,
          targetsRunningTurn: now.run.id === started[0]?.runId,
          adapterReceived: steered.map((text) => text.split("\n").at(-1)),
          queuedRunIds: projection.runs
            .filter((run) => run.status === "queued")
            .map((run) => run.id),
        },
        {
          later: "queued",
          now: "steered",
          targetsRunningTurn: true,
          adapterReceived: ["now"],
          queuedRunIds: [later.run.id],
        },
      );
    }).pipe(
      Effect.provide(
        ThreadManagementService.layer.pipe(
          Layer.provideMerge(layer),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(
            CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
          ),
        ),
      ),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

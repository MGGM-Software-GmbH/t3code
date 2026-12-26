import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import * as TestClock from "effect/testing/TestClock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import {
  ThreadLaunchService,
  type ThreadLaunchInput,
} from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import {
  buildFogBugzEventsUrl,
  createSseParser,
  parseFogBugzSseEvent,
  parseRetryAfterMs,
  type RawSseFrame,
} from "./FogBugzEvents.ts";
import { FogBugzService } from "./FogBugzService.ts";
import { FogBugzAutomation, analysisAssignment, layer } from "./FogBugzAutomation.ts";

const projectId = ProjectId.make("automation-project");
const threadId = ThreadId.make("linked-thread");
const eventAt = "2026-10-30T12:01:00.000Z";
const baselineAt = "2026-10-30T12:00:00.000Z";
const caseState = {
  id: 42,
  projectId: 12,
  areaId: 1,
  resolved: false,
  open: true,
  assignedTo: 7,
  eventId: 2,
  openedAt: eventAt,
};

function createTestSignal<Value>(initial: Value) {
  let current = initial;
  const listeners = new Set<(value: Value) => void>();
  return {
    get: () => Effect.sync(() => current),
    set: (next: Value) =>
      Effect.sync(() => {
        current = next;
        for (const listener of listeners) {
          listener(next);
        }
      }),
    update: (transform: (value: Value) => Value) =>
      Effect.sync(() => {
        current = transform(current);
        for (const listener of listeners) {
          listener(current);
        }
      }),
    changes: (emitInitial: boolean) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<Value>();
          const listener = (value: Value) => {
            Queue.offerUnsafe(queue, value);
          };
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              listeners.add(listener);
              if (emitInitial) {
                Queue.offerUnsafe(queue, current);
              }
            }),
            () =>
              Effect.sync(() => {
                listeners.delete(listener);
              }),
          );
          return Stream.fromQueue(queue);
        }),
      ),
  };
}

function fixture(mode: "initial" | "assigned" | "never" = "initial") {
  const state = {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
      fogbugzAutoAnalyze: mode,
    } as ServerSettings,
    connectionId: "test",
    baseUrl: "https://fogbugz.example/",
    personId: 7,
    authenticated: true,
    token: "secret-api-token",
    projectMapped: true,
    legacyProjectModel: null as ServerSettings["defaultModelSelection"],
    cases: [{ ...caseState }],
    linkedCases: undefined as Array<typeof caseState> | undefined,
    events: [
      { id: 1, verb: "Opened", assignedTo: 0, createdAt: eventAt },
      { id: 2, verb: "Assigned", assignedTo: 7, createdAt: eventAt },
    ],
    linked: false,
    linkedCaseId: 42,
    active: false,
    settled: false,
    failed: false,
    failCaseId: null as number | null,
    assignmentEventCalls: 0,
    invalidatedStatuses: 0,
    threadCaseNotifications: 0,
    xtTimerNotifications: 0,
    snapshotBatchCalls: 0,
    snapshotCalls: [] as Array<{ includeAssigned?: boolean; includeLinked?: boolean } | undefined>,
    launches: [] as ThreadLaunchInput[],
    settles: [] as string[],
    unsettles: [] as string[],
    unsettleReasons: [] as string[],
  };
  const settingsSignal = createTestSignal(0);
  const automationConfigSignal = createTestSignal(0);
  const connectionChangeSignal = createTestSignal(0);
  const threadCaseSubscribersSignal = createTestSignal(0);
  const xtTimerSubscribersSignal = createTestSignal(0);
  const currentConnection = () => ({
    id: state.connectionId,
    baseUrl: state.baseUrl,
    personId: state.personId,
    personName: "Tester",
    username: "tester",
    authenticated: state.authenticated,
  });
  const dependencies = Layer.mergeAll(
    Sqlite.layerMemory,
    Layer.mock(ServerSettingsService)({
      getSettings: Effect.sync(() => state.settings),
      subscribeChanges: Effect.succeed(
        settingsSignal.changes(false).pipe(Stream.map(() => state.settings)),
      ),
    }),
    Layer.mock(ProjectStoreV2)({
      getShell: (id) =>
        Effect.sync(() =>
          state.legacyProjectModel === null
            ? Option.none()
            : Option.some({
                id,
                defaultModelSelection: state.legacyProjectModel,
              } as never),
        ),
    }),
    Layer.mock(FogBugzService)({
      status: () =>
        Effect.sync(() => ({
          connection: currentConnection(),
          projects: state.projectMapped
            ? [{ projectId, fogbugzProjectId: 12, fogbugzProjectGroupId: null }]
            : [],
        })),
      automationProjectIds: () =>
        Effect.sync(() => (state.projectMapped || state.linked ? [projectId] : [])),
      automationSnapshots: (requests) =>
        Effect.sync(() => {
          state.snapshotBatchCalls += 1;
          const result = new Map();
          for (const request of requests) {
            state.snapshotCalls.push({
              includeAssigned: request.includeAssigned,
              includeLinked: request.includeLinked,
            });
            const linked = state.linked
              ? [
                  {
                    threadId,
                    projectId: request.projectId,
                    caseId: state.linkedCaseId,
                    title: "Test",
                    url: `${state.baseUrl}default.asp?${state.linkedCaseId}`,
                  },
                ]
              : [];
            result.set(request.projectId, {
              connection: currentConnection(),
              mapping: state.projectMapped ? "12" : "",
              cases: state.cases,
              linkedCases: state.linkedCases ?? (state.linked ? state.cases : []),
              threads: linked,
            });
          }
          return result;
        }),
      eventStreamCredentials: () =>
        Effect.sync(() =>
          state.authenticated
            ? {
                connectionId: state.connectionId,
                baseUrl: state.baseUrl,
                personId: state.personId,
                token: state.token,
              }
            : null,
        ),
      invalidateResolvedStatuses: () =>
        Effect.sync(() => {
          state.invalidatedStatuses += 1;
        }),
      threadCaseSubscriberCount: () => threadCaseSubscribersSignal.get(),
      notifyThreadCasesChanged: () =>
        Effect.sync(() => {
          state.threadCaseNotifications += 1;
        }),
      xtTimerSubscriberCount: () => xtTimerSubscribersSignal.get(),
      notifyXtTimerChanged: () =>
        Effect.sync(() => {
          state.xtTimerNotifications += 1;
        }),
      subscribeAutomationConfigChanges: automationConfigSignal.changes(false),
      subscribeConnectionChanges: connectionChangeSignal.changes(false),
      subscribeThreadCaseSubscriberCount: threadCaseSubscribersSignal.changes(true),
      subscribeXtTimerSubscriberCount: xtTimerSubscribersSignal.changes(true),
      assignmentEvents: () =>
        Effect.sync(() => {
          state.assignmentEventCalls += 1;
          return state.events;
        }),
      prepareThread: (_input) =>
        Effect.succeed({
          ...caseState,
          title: "New case",
          projectName: "OPS",
          status: "1 ToDo",
          assignedToName: "Tester",
          priority: "High",
          priorityId: 1,
          categoryId: 1,
          categoryName: "Bug",
          categoryIconType: 1,
          notifiedAt: null,
          updatedAt: null,
        }),
    }),
    Layer.mock(ThreadLaunchService)({
      launch: (input) =>
        Effect.suspend(() => {
          state.launches.push(input);
          if (
            state.failed ||
            (state.failCaseId !== null && input.title.startsWith(`#${state.failCaseId} `))
          ) {
            return Effect.fail({ _tag: "ThreadLaunchError" } as never);
          }
          return Effect.succeed({ threadId: input.threadId!, resumed: false } as never);
        }),
    }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: () =>
        Effect.sync(
          () =>
            ({
              activeRunId: state.active ? "run" : null,
              archivedAt: null,
              settledOverride: state.settled ? "settled" : null,
              settledAt: state.settled ? eventAt : null,
            }) as never,
        ),
      closeThread: (input) =>
        Effect.sync(() => {
          expect(input.action).toBe("settle");
          state.settled = true;
          state.settles.push(input.commandId);
          return { sequence: 1 };
        }),
      dispatch: (input) =>
        Effect.sync(() => {
          if (input.type === "thread.unsettle") {
            state.settled = false;
            state.unsettles.push(input.commandId);
            state.unsettleReasons.push(input.reason);
          }
          return { sequence: 1, storedEvents: [] };
        }),
    }),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
  return {
    state,
    dependencies,
    service: layer.pipe(Layer.provide(dependencies)),
    emitSettings: () => settingsSignal.update((value) => value + 1),
    emitConfigChange: () => automationConfigSignal.update((value) => value + 1),
    emitConnectionChange: () =>
      connectionChangeSignal
        .update((value) => value + 1)
        .pipe(Effect.andThen(automationConfigSignal.update((value) => value + 1))),
    setThreadCaseSubscribers: (count: number) => threadCaseSubscribersSignal.set(count),
    setXtTimerSubscribers: (count: number) => xtTimerSubscribersSignal.set(count),
  };
}

interface RecordedSseRequest {
  readonly url: string;
  readonly method: string | undefined;
  readonly headers: Headers;
  readonly signal: AbortSignal | null | undefined;
  readonly push: (text: string) => void;
  readonly close: () => void;
}

const flushMicrotasks = Effect.gen(function* () {
  for (let step = 0; step < 8; step += 1) {
    yield* Effect.promise(() => Promise.resolve());
    yield* Effect.yieldNow;
  }
});

const advanceWithKeepalives = (stream: RecordedSseRequest, totalSeconds: number) =>
  Effect.gen(function* () {
    let remaining = totalSeconds;
    while (remaining > 0) {
      const step = Math.min(25, remaining);
      yield* TestClock.adjust(`${step} seconds`);
      remaining -= step;
      if (remaining > 0) {
        stream.push(": keepalive\n\n");
      }
      yield* flushMicrotasks;
    }
  });

function createSseMockFetch(
  responder?: (attempt: number, request: RecordedSseRequest) => Response | undefined,
) {
  const encoder = new TextEncoder();
  const requests: RecordedSseRequest[] = [];
  const impl: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller;
      },
    });
    const recorded: RecordedSseRequest = {
      url,
      method: init?.method,
      headers,
      signal: init?.signal,
      push: (text) => {
        controllerRef?.enqueue(encoder.encode(text));
      },
      close: () => {
        try {
          controllerRef?.close();
        } catch {
          // Ignore closing an already cancelled stream in tests.
        }
      },
    };
    const attempt = requests.length;
    requests.push(recorded);
    const custom = responder?.(attempt, recorded);
    if (custom !== undefined) {
      return custom;
    }
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    });
  };
  return { requests, impl };
}

describe("FogBugz automation", () => {
  it("distinguishes initial assignment, reassignment and comment-only events", () => {
    const opened = { id: 1, verb: "Opened", assignedTo: 0, createdAt: eventAt };
    const directOpened = { id: 1, verb: "Opened", assignedTo: 7, createdAt: eventAt };
    const openedForOther = { id: 1, verb: "Opened", assignedTo: 8, createdAt: eventAt };
    const initial = { id: 2, verb: "Assigned", assignedTo: 8, createdAt: eventAt };
    const assignment = { id: 3, verb: "Assigned", assignedTo: 7, createdAt: eventAt };
    const events = [
      opened,
      initial,
      assignment,
      { id: 4, verb: "Edited", assignedTo: 0, createdAt: eventAt },
      { id: 5, verb: "Assigned", assignedTo: 7, createdAt: eventAt },
    ];
    expect(analysisAssignment(events, 7, "initial", baselineAt)).toBeUndefined();
    expect(analysisAssignment([directOpened], 7, "initial", baselineAt)).toBe(directOpened);
    expect(
      analysisAssignment([openedForOther, assignment], 7, "initial", baselineAt),
    ).toBeUndefined();
    expect(analysisAssignment(events, 7, "assigned", baselineAt)).toBe(assignment);
    expect(analysisAssignment(events, 7, "assigned", "2026-10-31T00:00:00.000Z")).toBeUndefined();
    expect(analysisAssignment([opened, assignment], 7, "initial", baselineAt)).toBe(assignment);
    expect(
      analysisAssignment([opened, events[3]!, assignment], 7, "initial", baselineAt),
    ).toBeUndefined();
    expect(analysisAssignment([opened, assignment], 7, "initial", eventAt)).toBeUndefined();
    expect(analysisAssignment([assignment], 7, "initial", baselineAt)).toBeUndefined();
    expect(
      analysisAssignment(
        [{ ...opened, createdAt: baselineAt }, assignment],
        7,
        "initial",
        baselineAt,
      ),
    ).toBeUndefined();
  });

  it.effect.each(["initial", "assigned"] as const)(
    "baselines existing cases and analyzes initial requirements in %s mode",
    (mode) => {
      const test = fixture(mode);
      return Effect.gen(function* () {
        const service = yield* FogBugzAutomation;
        yield* TestClock.setTime(Date.parse(baselineAt));
        yield* service.run();
        expect(test.state.launches).toHaveLength(0);
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{
          payload: string;
        }>`SELECT payload FROM fogbugz_automation WHERE project_id = ${projectId}`;
        const cursor = JSON.parse(rows[0]!.payload);
        // Persisted URL-based operation identities must survive an alias change.
        cursor.identity = "http://127.0.0.1:18080|7|12";
        yield* sql`UPDATE fogbugz_automation SET payload = ${JSON.stringify(cursor)} WHERE project_id = ${projectId}`;
        test.state.cases[0] = { ...caseState, id: 43 };
        yield* service.run();
        yield* service.run();
        expect(test.state.launches).toHaveLength(1);
        expect(test.state.launches[0]).toMatchObject({
          projectId,
          interactionMode: "plan",
          runtimeMode: "approval-required",
          modelSelection: test.state.settings.defaultModelSelection,
          reuseExistingThread: true,
        });
        expect(test.state.launches[0]!.initialMessage!.text).toContain("Do not implement changes");
        expect(test.state.launches[0]!.initialMessage!.text).toContain("FogBugz MCP");
        expect(test.state.launches[0]!.initialMessage!.text).toContain("Analyze the requirements");
        expect(test.state.launches[0]!.initialMessage!.text).not.toContain(
          "expected to contribute now",
        );
        // Reconstructing the service must use the same persisted cursor.
        yield* Effect.gen(function* () {
          yield* (yield* FogBugzAutomation).run();
        }).pipe(Effect.provide(layer));
        expect(test.state.launches).toHaveLength(1);
      }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(test.dependencies))));
    },
  );

  it.effect("retries an interrupted analysis with the same IDs and stops when disabled", () => {
    const test = fixture("assigned");
    return Effect.gen(function* () {
      const service = yield* FogBugzAutomation;
      yield* TestClock.setTime(Date.parse(baselineAt));
      yield* service.run();
      test.state.cases[0] = { ...caseState, eventId: 3 };
      test.state.events = [
        { id: 1, verb: "Assigned", assignedTo: 8, createdAt: baselineAt },
        { id: 3, verb: "Assigned", assignedTo: 7, createdAt: eventAt },
      ];
      test.state.failed = true;
      yield* service.run();
      test.state.failed = false;
      yield* service.run();
      yield* service.run();
      expect(test.state.launches).toHaveLength(2);
      expect(test.state.launches[0]!.commandId).toBe(test.state.launches[1]!.commandId);
      expect(test.state.launches[0]!.threadId).toBe(test.state.launches[1]!.threadId);
      expect(test.state.launches[0]!.initialMessage!.text).toContain("expected to contribute now");
      expect(test.state.launches[0]!.initialMessage!.text).toContain("assignment event #3");
      expect(test.state.launches[0]!.initialMessage!.text).toContain("FogBugz person #7");
      expect(test.state.launches[0]!.initialMessage!.text).toContain(
        "explicit requests from inferred expectations",
      );
      expect(test.state.launches[0]!.initialMessage!.text).toContain("Do not implement changes");
      test.state.settings = { ...test.state.settings, fogbugzAutoAnalyze: "never" };
      test.state.cases[0] = { ...caseState, id: 44 };
      yield* service.run();
      expect(test.state.launches).toHaveLength(2);
    }).pipe(Effect.provide(test.service));
  });

  it.effect("settles after active work ends and unsettles on reactivation", () => {
    const test = fixture("never");
    test.state.settings = {
      ...test.state.settings,
      fogbugzAutoSettle: "resolved",
      fogbugzAutoUnsettle: true,
    };
    test.state.linked = true;
    return Effect.gen(function* () {
      const service = yield* FogBugzAutomation;
      yield* service.run();
      expect(test.state.snapshotCalls).toEqual([{ includeAssigned: false, includeLinked: true }]);
      test.state.cases[0] = { ...caseState, resolved: true, eventId: 3 };
      test.state.active = true;
      yield* service.run();
      expect(test.state.settles).toHaveLength(0);
      test.state.active = false;
      yield* service.run();
      yield* service.run();
      expect(test.state.settles).toHaveLength(1);
      test.state.cases[0] = { ...caseState, eventId: 4 };
      yield* service.run();
      yield* service.run();
      expect(test.state.unsettles).toHaveLength(1);
      expect(test.state.unsettleReasons).toEqual(["fogbugz-reactivated"]);
      expect(test.state.launches).toHaveLength(0);
    }).pipe(Effect.provide(test.service));
  });

  it.effect(
    "baselines already resolved threads, avoids re-settling resolved-to-closed, and unsettles only settled threads",
    () => {
      const test = fixture("never");
      test.state.settings = {
        ...test.state.settings,
        fogbugzAutoSettle: "resolved",
        fogbugzAutoUnsettle: true,
      };
      test.state.linked = true;
      test.state.cases[0] = { ...caseState, resolved: true, open: true, eventId: 3 };
      return Effect.gen(function* () {
        const service = yield* FogBugzAutomation;
        // Initial observation of an already-resolved case records a baseline without settling.
        yield* service.run();
        expect(test.state.settles).toHaveLength(0);
        // Closing an already-resolved case under fogbugzAutoSettle="resolved" must not settle again.
        test.state.cases[0] = { ...caseState, resolved: true, open: false, eventId: 4 };
        yield* service.run();
        expect(test.state.settles).toHaveLength(0);
        // Reactivating a thread that was never settled must not pin or mark it reactivated.
        test.state.cases[0] = { ...caseState, resolved: false, open: true, eventId: 5 };
        yield* service.run();
        expect(test.state.unsettles).toHaveLength(0);
        // Resolving from open settles once; closing after manual unsettle does not settle again.
        test.state.cases[0] = { ...caseState, resolved: true, open: true, eventId: 6 };
        yield* service.run();
        expect(test.state.settles).toHaveLength(1);
        test.state.settled = false;
        test.state.cases[0] = { ...caseState, resolved: true, open: false, eventId: 7 };
        yield* service.run();
        expect(test.state.settles).toHaveLength(1);
      }).pipe(Effect.provide(test.service));
    },
  );

  it.effect("waits for closed status and respects project opt-outs", () => {
    const test = fixture("never");
    test.state.settings = { ...test.state.settings, fogbugzAutoSettle: "closed" };
    test.state.linked = true;
    return Effect.gen(function* () {
      const service = yield* FogBugzAutomation;
      yield* service.run();
      test.state.cases[0] = { ...caseState, resolved: true, eventId: 3 };
      yield* service.run();
      expect(test.state.settles).toHaveLength(0);
      test.state.settings = {
        ...test.state.settings,
        projectSettingsOverrides: { [projectId]: { fogbugzAutoSettle: "never" } },
      };
      test.state.cases[0] = { ...caseState, resolved: true, open: false, eventId: 4 };
      yield* service.run();
      expect(test.state.settles).toHaveLength(0);
      // Re-enabling baselines the closed state without settling retroactively, then settles on the next close.
      test.state.settings = { ...test.state.settings, projectSettingsOverrides: {} };
      yield* service.run();
      expect(test.state.settles).toHaveLength(0);
      test.state.cases[0] = { ...caseState, resolved: false, open: true, eventId: 5 };
      yield* service.run();
      test.state.cases[0] = { ...caseState, resolved: true, open: false, eventId: 6 };
      yield* service.run();
      yield* service.run();
      expect(test.state.settles).toHaveLength(1);
    }).pipe(Effect.provide(test.service));
  });

  it.effect(
    "isolates missing default model and auto-analyze launch failures from linked-thread settling",
    () => {
      const test = fixture("initial");
      test.state.settings = {
        ...test.state.settings,
        fogbugzAutoSettle: "resolved",
      };
      test.state.linked = true;
      test.state.linkedCaseId = 99;
      test.state.linkedCases = [{ ...caseState, id: 99, projectId: 77, eventId: 1 }];
      return Effect.gen(function* () {
        const service = yield* FogBugzAutomation;
        yield* TestClock.setTime(Date.parse(baselineAt));
        yield* service.run();
        const model = test.state.settings.defaultModelSelection;
        test.state.settings = { ...test.state.settings, defaultModelSelection: null };
        test.state.cases[0] = { ...caseState, id: 43 };
        test.state.linkedCases = [
          { ...caseState, id: 99, projectId: 77, resolved: true, eventId: 2 },
        ];
        yield* service.run();
        expect(test.state.launches).toHaveLength(0);
        // Cross-project linked thread still settles even though auto-analyze lacks a model.
        expect(test.state.settles).toHaveLength(1);
        test.state.settings = { ...test.state.settings, defaultModelSelection: model };
        test.state.cases = [
          { ...caseState, id: 43, eventId: 10 },
          { ...caseState, id: 44, eventId: 11 },
        ];
        test.state.failCaseId = 43;
        yield* service.run();
        expect(test.state.launches.map((entry) => entry.title)).toEqual([
          "#43 New case",
          "#44 New case",
        ]);
        test.state.failCaseId = null;
        yield* service.run();
        expect(test.state.launches.map((entry) => entry.title)).toEqual([
          "#43 New case",
          "#44 New case",
          "#43 New case",
        ]);
      }).pipe(Effect.provide(test.service));
    },
  );

  it.effect(
    "resolves legacy project default model and prunes removed threads plus excess case entries",
    () => {
      const test = fixture("initial");
      const legacyModel = { instanceId: ProviderInstanceId.make("codex"), model: "legacy-project" };
      test.state.settings = {
        ...test.state.settings,
        defaultModelSelection: null,
        projectSettingsFolded: false,
        fogbugzAutoSettle: "resolved",
      };
      test.state.legacyProjectModel = legacyModel;
      test.state.linked = true;
      return Effect.gen(function* () {
        const service = yield* FogBugzAutomation;
        yield* TestClock.setTime(Date.parse(baselineAt));
        test.state.cases = Array.from({ length: 1_005 }, (_, index) => ({
          ...caseState,
          id: index + 1,
          eventId: index + 1,
        }));
        yield* service.run();
        test.state.assignmentEventCalls = 0;
        yield* service.run();
        expect(test.state.assignmentEventCalls).toBe(0);
        test.state.linked = false;
        test.state.cases = [{ ...caseState, id: 2_000, eventId: 2_000 }];
        yield* service.run();
        expect(test.state.launches).toHaveLength(1);
        expect(test.state.launches[0]!.modelSelection).toEqual(legacyModel);
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{
          payload: string;
        }>`SELECT payload FROM fogbugz_automation WHERE project_id = ${projectId}`;
        const cursor = JSON.parse(rows[0]!.payload);
        expect(Object.keys(cursor.threads)).toEqual([]);
        expect(Object.keys(cursor.cases)).toHaveLength(1_001);
        expect(cursor.cases["2000"]).toBeDefined();
        expect(cursor.cases["1"]).toBeUndefined();
      }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(test.dependencies))));
    },
  );

  it.effect(
    "re-baselines a linked thread when switching cases or migrating a legacy cursor without caseId",
    () => {
      const test = fixture("never");
      test.state.settings = {
        ...test.state.settings,
        fogbugzAutoSettle: "resolved",
        fogbugzAutoUnsettle: true,
      };
      test.state.linked = true;
      test.state.linkedCaseId = 42;
      test.state.linkedCases = [{ ...caseState, id: 42, resolved: false, open: true, eventId: 1 }];
      return Effect.gen(function* () {
        const service = yield* FogBugzAutomation;
        const sql = yield* SqlClient.SqlClient;
        yield* TestClock.setTime(Date.parse(baselineAt));
        yield* service.run();

        // Switching from open case 42 to already-resolved case 99 records a fresh baseline.
        test.state.linkedCaseId = 99;
        test.state.linkedCases = [
          { ...caseState, id: 99, resolved: true, open: false, eventId: 2 },
        ];
        yield* service.run();
        expect(test.state.settles).toEqual([]);

        // Legacy thread cursors without caseId also re-baseline instead of firing a synthetic transition.
        const storedRows = yield* sql<{
          payload: string;
        }>`SELECT payload FROM fogbugz_automation WHERE project_id = ${projectId}`;
        const storedCursor = JSON.parse(storedRows[0]!.payload);
        expect(storedCursor.threads[threadId]).toEqual({
          caseId: 99,
          eventId: 2,
          resolved: true,
          open: false,
        });
        storedCursor.threads[threadId] = { eventId: 1, resolved: false, open: true };
        yield* sql`UPDATE fogbugz_automation SET payload = ${JSON.stringify(storedCursor)} WHERE project_id = ${projectId}`;
        yield* service.run();
        expect(test.state.settles).toEqual([]);

        // Switching a settled thread from resolved case 99 to open case 100 does not reactivate it.
        test.state.settled = true;
        test.state.linkedCaseId = 100;
        test.state.linkedCases = [
          { ...caseState, id: 100, resolved: false, open: true, eventId: 3 },
        ];
        yield* service.run();
        expect(test.state.unsettles).toEqual([]);
      }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(test.dependencies))));
    },
  );

  it.effect("retains an unprocessed assignment when a launch prerequisite is missing", () => {
    const test = fixture();
    return Effect.gen(function* () {
      const service = yield* FogBugzAutomation;
      yield* TestClock.setTime(Date.parse(baselineAt));
      yield* service.run();
      const model = test.state.settings.defaultModelSelection;
      test.state.settings = { ...test.state.settings, defaultModelSelection: null };
      test.state.cases[0] = { ...caseState, id: 43 };
      yield* service.run();
      expect(test.state.launches).toHaveLength(0);
      test.state.settings = { ...test.state.settings, defaultModelSelection: model };
      yield* service.run();
      expect(test.state.launches).toHaveLength(1);
    }).pipe(Effect.provide(test.service));
  });

  it("parses SSE contract v1 URLs, split UTF-8/CRLF frames, comments, events, and Retry-After", () => {
    expect(buildFogBugzEventsUrl("https://fogbugz.example/sub/", ["xt_timer", "cases"])).toBe(
      "https://fogbugz.example/sub/events/stream?topics=cases,xt_timer",
    );
    expect(buildFogBugzEventsUrl("https://fogbugz.example", ["cases", "cases"])).toBe(
      "https://fogbugz.example/events/stream?topics=cases",
    );

    const frames: RawSseFrame[] = [];
    const parser = createSseParser((frame) => frames.push(frame));
    const encoder = new TextEncoder();
    const umlautBytes = encoder.encode("Ü");
    expect(parser.push(encoder.encode("\uFEFF: keepalive\r\n\r\n"))).toBe(true);
    expect(parser.push(encoder.encode("id: srv-1:1\revent: ready\r"))).toBe(true);
    expect(
      parser.push(
        encoder.encode(
          '\ndata: {"serverInstanceId":"srv-1","personId":7,"topics":["cases"],"ts":"2026-12-11T12:30:00Z"}\r\n\r\n',
        ),
      ),
    ).toBe(true);
    expect(parser.push(encoder.encode("id: bad\0id\nevent: note\ndata: "))).toBe(true);
    expect(parser.push(umlautBytes.slice(0, 1))).toBe(true);
    expect(parser.push(umlautBytes.slice(1))).toBe(true);
    expect(parser.push(encoder.encode("\ndata: line2\n\n"))).toBe(true);
    // Unterminated trailing frame is discarded on flush.
    expect(parser.push(encoder.encode("id: srv-1:9\nevent: resync\ndata: {}"))).toBe(true);
    parser.flush();

    expect(frames).toEqual([
      {
        id: "srv-1:1",
        event: "ready",
        data: '{"serverInstanceId":"srv-1","personId":7,"topics":["cases"],"ts":"2026-12-11T12:30:00Z"}',
      },
      {
        event: "note",
        data: "Ü\nline2",
      },
    ]);
    expect(parseFogBugzSseEvent(frames[0]!)).toEqual({
      kind: "ok",
      event: {
        type: "ready",
        id: "srv-1:1",
        serverInstanceId: "srv-1",
        personId: 7,
        topics: ["cases"],
        ts: "2026-12-11T12:30:00Z",
      },
    });
    expect(
      parseFogBugzSseEvent({
        id: "srv-1:2",
        event: "cases_changed",
        data: '{"kind":"assigned","ts":"2026-12-11T12:30:01Z"}',
      }),
    ).toEqual({
      kind: "ok",
      event: { type: "cases_changed", id: "srv-1:2", kind: "assigned", ts: "2026-12-11T12:30:01Z" },
    });
    expect(
      parseFogBugzSseEvent({
        id: "srv-1:3",
        event: "resync",
        data: '{"reason":"pg_reconnected","topics":["cases"],"ts":"2026-12-11T12:30:02Z"}',
      }),
    ).toEqual({
      kind: "ok",
      event: {
        type: "resync",
        id: "srv-1:3",
        reason: "pg_reconnected",
        topics: ["cases"],
        ts: "2026-12-11T12:30:02Z",
      },
    });
    expect(
      parseFogBugzSseEvent({
        id: "srv-1:4",
        event: "xt_timer_changed",
        data: '{"ts":"2026-12-11T12:30:03Z"}',
      }),
    ).toEqual({
      kind: "ok",
      event: { type: "xt_timer_changed", id: "srv-1:4", ts: "2026-12-11T12:30:03Z" },
    });
    expect(parseFogBugzSseEvent({ event: "future_event", data: "{}" })).toEqual({ kind: "ignore" });
    expect(parseFogBugzSseEvent({ event: "cases_changed", data: '{"kind":"unknown"}' })).toEqual({
      kind: "invalid",
      eventType: "cases_changed",
    });

    const tinyParser = createSseParser(() => undefined, 16);
    expect(tinyParser.push(encoder.encode("data: 0123456789abcdef"))).toBe(false);

    const nowMs = Date.parse("2026-12-11T12:30:00Z");
    expect(parseRetryAfterMs("12", nowMs)).toBe(12_000);
    expect(parseRetryAfterMs("Fri, 11 Dec 2026 12:30:25 GMT", nowMs)).toBe(25_000);
    expect(parseRetryAfterMs("not-a-date", nowMs)).toBeNull();
  });

  it.effect(
    "streams FogBugz cases SSE with Bearer auth header, keepalive tolerance, debounced assigned/resync triggers, and thread-tracking gate for updated events",
    () => {
      const test = fixture("initial");
      const mock = createSseMockFetch();
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(mock.impl);
        const service = yield* FogBugzAutomation;
        const scope = yield* Scope.make();
        yield* service.start().pipe(Scope.provide(scope));
        yield* flushMicrotasks;

        expect(mock.requests).toHaveLength(1);
        const first = mock.requests[0]!;
        expect(first.method).toBe("GET");
        expect(first.url).toBe("https://fogbugz.example/events/stream?topics=cases");
        expect(first.url).not.toContain("secret-api-token");
        expect(first.headers.get("accept")).toBe("text/event-stream");
        expect(first.headers.get("authorization")).toBe("Bearer secret-api-token");
        expect(first.headers.get("last-event-id")).toBeNull();

        first.push(
          'id: inst-1:1\nevent: ready\ndata: {"serverInstanceId":"inst-1","personId":7,"topics":["cases"],"ts":"2026-12-11T12:30:00Z"}\n\n',
        );
        yield* flushMicrotasks;
        expect(test.state.snapshotBatchCalls).toBe(1);

        // Keepalive comments past the 70s stall window retain the stream without running a sync.
        for (let tick = 0; tick < 3; tick += 1) {
          yield* TestClock.adjust("25 seconds");
          first.push(": keepalive\n\n");
          yield* flushMicrotasks;
        }
        expect(mock.requests).toHaveLength(1);
        expect(test.state.snapshotBatchCalls).toBe(1);

        // updated events are ignored while no project has thread tracking active.
        first.push(
          'id: inst-1:2\nevent: cases_changed\ndata: {"kind":"updated","ts":"2026-12-11T12:31:15Z"}\n\n',
        );
        yield* flushMicrotasks;
        yield* TestClock.adjust("2 seconds");
        yield* flushMicrotasks;
        expect(test.state.snapshotBatchCalls).toBe(1);

        // Bursting assigned events collapses into a single debounced bundled run.
        first.push(
          'id: inst-1:3\nevent: cases_changed\ndata: {"kind":"assigned","ts":"2026-12-11T12:31:17Z"}\n\n',
        );
        yield* flushMicrotasks;
        yield* TestClock.adjust("500 millis");
        yield* flushMicrotasks;
        expect(test.state.snapshotBatchCalls).toBe(1);
        first.push(
          'id: inst-1:4\nevent: cases_changed\ndata: {"kind":"assigned","ts":"2026-12-11T12:31:18Z"}\n\n',
        );
        yield* flushMicrotasks;
        yield* TestClock.adjust("1 second");
        yield* flushMicrotasks;
        expect(test.state.snapshotBatchCalls).toBe(2);

        // Enabling thread tracking allows updated events without reopening the SSE stream.
        test.state.settings = { ...test.state.settings, fogbugzAutoSettle: "resolved" };
        yield* test.emitSettings();
        yield* flushMicrotasks;
        yield* TestClock.adjust("50 millis");
        yield* flushMicrotasks;
        yield* TestClock.adjust("300 millis");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(1);
        const countAfterEnable = test.state.snapshotBatchCalls;
        expect(countAfterEnable).toBe(3);

        first.push(
          'id: inst-1:5\nevent: cases_changed\ndata: {"kind":"updated","ts":"2026-12-11T12:31:20Z"}\n\n',
        );
        yield* flushMicrotasks;
        yield* TestClock.adjust("1 second");
        yield* flushMicrotasks;
        expect(test.state.snapshotBatchCalls).toBe(countAfterEnable + 1);

        // resync triggers on the shorter 300 ms debounce window.
        first.push(
          'id: inst-1:6\nevent: resync\ndata: {"reason":"gap","topics":["cases"],"ts":"2026-12-11T12:31:21Z"}\n\n',
        );
        yield* flushMicrotasks;
        yield* TestClock.adjust("300 millis");
        yield* flushMicrotasks;
        expect(test.state.snapshotBatchCalls).toBe(countAfterEnable + 2);

        yield* Scope.close(scope, Exit.void);
        expect(first.signal?.aborted).toBe(true);
      }).pipe(Effect.provide(test.service));
    },
  );

  it.effect(
    "reconnects with Last-Event-ID on stall timeout and EOF, skips redundant sync on gapless replay, and resets cursor on server restart or logout",
    () => {
      const test = fixture("initial");
      const mock = createSseMockFetch();
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(mock.impl);
        const service = yield* FogBugzAutomation;
        const scope = yield* Scope.make();
        yield* service.start().pipe(Scope.provide(scope));
        yield* flushMicrotasks;

        const first = mock.requests[0]!;
        first.push(
          'id: inst-1:10\nevent: ready\ndata: {"serverInstanceId":"inst-1","personId":7,"topics":["cases"],"ts":"2026-12-11T12:30:00Z"}\n\n',
        );
        yield* flushMicrotasks;
        expect(test.state.snapshotBatchCalls).toBe(1);

        // 70s of silence aborts the stalled stream and triggers backoff reconnect carrying Last-Event-ID.
        yield* TestClock.adjust("70 seconds");
        yield* flushMicrotasks;
        expect(first.signal?.aborted).toBe(true);
        yield* TestClock.adjust("2 seconds");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(2);
        const second = mock.requests[1]!;
        expect(second.headers.get("last-event-id")).toBe("inst-1:10");

        // Matching serverInstanceId indicates gapless replay with no extra full run.
        second.push(
          'id: inst-1:11\nevent: ready\ndata: {"serverInstanceId":"inst-1","personId":7,"topics":["cases"],"ts":"2026-12-11T12:31:12Z"}\n\n',
        );
        yield* flushMicrotasks;
        yield* TestClock.adjust("1 second");
        yield* flushMicrotasks;
        expect(test.state.snapshotBatchCalls).toBe(1);

        // EOF followed by a new serverInstanceId triggers a resync run.
        second.close();
        yield* flushMicrotasks;
        yield* TestClock.adjust("2 seconds");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(3);
        const third = mock.requests[2]!;
        expect(third.headers.get("last-event-id")).toBe("inst-1:11");
        third.push(
          'id: inst-2:1\nevent: ready\ndata: {"serverInstanceId":"inst-2","personId":7,"topics":["cases"],"ts":"2026-12-11T12:31:15Z"}\n\n',
        );
        yield* flushMicrotasks;
        yield* TestClock.adjust("300 millis");
        yield* flushMicrotasks;
        expect(test.state.snapshotBatchCalls).toBe(2);

        // Switching baseUrl closes the active stream and clears Last-Event-ID.
        test.state.baseUrl = "https://fogbugz-alt.example/";
        yield* test.emitConnectionChange();
        yield* flushMicrotasks;
        expect(third.signal?.aborted).toBe(true);
        expect(mock.requests).toHaveLength(4);
        const fourth = mock.requests[3]!;
        expect(fourth.url).toBe("https://fogbugz-alt.example/events/stream?topics=cases");
        expect(fourth.headers.get("last-event-id")).toBeNull();

        // Logout closes the stream and leaves no reconnection active.
        test.state.authenticated = false;
        yield* test.emitConnectionChange();
        yield* flushMicrotasks;
        expect(fourth.signal?.aborted).toBe(true);
        yield* TestClock.adjust("5 minutes");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(4);

        yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.provide(test.service));
    },
  );

  it.effect(
    "pauses SSE on HTTP 401 and 403 until connection state changes and invalidates cached resolved statuses",
    () => {
      const test = fixture("initial");
      let statusCode: number = 401;
      const mock = createSseMockFetch((_attempt) =>
        statusCode === 200 ? undefined : new Response(null, { status: statusCode }),
      );
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(mock.impl);
        const service = yield* FogBugzAutomation;
        const scope = yield* Scope.make();
        yield* service.start().pipe(Scope.provide(scope));
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(1);
        expect(test.state.invalidatedStatuses).toBe(1);

        yield* TestClock.adjust("10 minutes");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(1);

        statusCode = 403;
        yield* test.emitConnectionChange();
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(2);
        expect(test.state.invalidatedStatuses).toBe(2);

        yield* TestClock.adjust("10 minutes");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(2);

        statusCode = 200;
        yield* test.emitConnectionChange();
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(3);

        yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.provide(test.service));
    },
  );

  it.effect(
    "falls back to 120s bundled polling and 5-minute SSE re-probes on HTTP 404 transition mode",
    () => {
      const test = fixture("initial");
      const mock = createSseMockFetch(() => new Response("Not found", { status: 404 }));
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(mock.impl);
        const service = yield* FogBugzAutomation;
        const scope = yield* Scope.make();
        yield* service.start().pipe(Scope.provide(scope));
        yield* flushMicrotasks;

        expect(mock.requests).toHaveLength(1);
        expect(test.state.snapshotBatchCalls).toBe(1);

        // Before 120 seconds, no second poll or second SSE probe fires.
        yield* TestClock.adjust("119 seconds");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(1);
        expect(test.state.snapshotBatchCalls).toBe(1);

        // Within the 120s + 10s jitter window, the bundled transition poll fires while SSE stays quiet.
        yield* TestClock.adjust("11 seconds");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(1);
        expect(test.state.snapshotBatchCalls).toBe(2);

        // After 5 full minutes, SSE is probed a second time.
        yield* TestClock.adjust("170 seconds");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(2);

        yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.provide(test.service));
    },
  );

  it.effect(
    "stays closed when automation and XT timer are idle, subscribes to xt_timer only while observed, and forwards xt_timer_changed refreshes",
    () => {
      const test = fixture("never");
      const mock = createSseMockFetch();
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(mock.impl);
        const service = yield* FogBugzAutomation;
        const scope = yield* Scope.make();
        yield* service.start().pipe(Scope.provide(scope));
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(0);

        // Subscribing an active XT timer viewer opens topics=xt_timer alone.
        yield* test.setXtTimerSubscribers(1);
        yield* TestClock.adjust("60 millis");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(1);
        const timerOnly = mock.requests[0]!;
        expect(timerOnly.url).toBe("https://fogbugz.example/events/stream?topics=xt_timer");
        timerOnly.push(
          'id: inst-1:1\nevent: ready\ndata: {"serverInstanceId":"inst-1","personId":7,"topics":["xt_timer"],"ts":"2026-12-11T12:30:00Z"}\n\n',
        );
        timerOnly.push(
          'id: inst-1:2\nevent: xt_timer_changed\ndata: {"ts":"2026-12-11T12:30:01Z"}\n\n',
        );
        yield* TestClock.adjust("250 millis");
        yield* flushMicrotasks;
        expect(test.state.xtTimerNotifications).toBe(1);
        expect(test.state.snapshotBatchCalls).toBe(0);

        // Enabling automation expands the single stream to topics=cases,xt_timer.
        test.state.settings = { ...test.state.settings, fogbugzAutoAnalyze: "assigned" };
        yield* test.emitSettings();
        yield* TestClock.adjust("60 millis");
        yield* flushMicrotasks;
        expect(timerOnly.signal?.aborted).toBe(true);
        expect(mock.requests).toHaveLength(2);
        expect(mock.requests[1]!.url).toBe(
          "https://fogbugz.example/events/stream?topics=cases,xt_timer",
        );

        // Dropping the last XT timer viewer narrows the stream back to topics=cases.
        yield* test.setXtTimerSubscribers(0);
        yield* TestClock.adjust("60 millis");
        yield* flushMicrotasks;
        expect(mock.requests[1]!.signal?.aborted).toBe(true);
        expect(mock.requests).toHaveLength(3);
        expect(mock.requests[2]!.url).toBe("https://fogbugz.example/events/stream?topics=cases");

        yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.provide(test.service));
    },
  );

  it.effect(
    "downgrades topics=cases,xt_timer to topics=cases on HTTP 403 without invalidating cached statuses and keeps conservative XT timer refreshes until connection changes",
    () => {
      const test = fixture("initial");
      let denyXtTimer = true;
      let rejectCombinedWith401 = false;
      const mock = createSseMockFetch((_attempt, request) => {
        if (rejectCombinedWith401) {
          return new Response(null, { status: 401 });
        }
        if (denyXtTimer && request.url.includes("xt_timer")) {
          return new Response(null, { status: 403 });
        }
        return undefined;
      });
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(mock.impl);
        yield* test.setXtTimerSubscribers(1);
        const service = yield* FogBugzAutomation;
        const scope = yield* Scope.make();
        yield* service.start().pipe(Scope.provide(scope));
        yield* flushMicrotasks;

        expect(mock.requests.map((request) => request.url)).toEqual([
          "https://fogbugz.example/events/stream?topics=cases,xt_timer",
          "https://fogbugz.example/events/stream?topics=cases",
        ]);
        expect(test.state.invalidatedStatuses).toBe(0);

        const downgraded = mock.requests[1]!;
        downgraded.push(
          'id: inst-1:1\nevent: ready\ndata: {"serverInstanceId":"inst-1","personId":7,"topics":["cases"],"ts":"2026-12-11T12:30:00Z"}\n\n',
        );
        yield* flushMicrotasks;
        expect(test.state.snapshotBatchCalls).toBe(1);

        // cases automation remains active after dropping xt_timer.
        downgraded.push(
          'id: inst-1:2\nevent: cases_changed\ndata: {"kind":"assigned","ts":"2026-12-11T12:30:01Z"}\n\n',
        );
        yield* flushMicrotasks;
        yield* TestClock.adjust("1 second");
        yield* flushMicrotasks;
        expect(test.state.snapshotBatchCalls).toBe(2);

        // Active XT timer subscribers still receive the conservative 5-minute connected safety refresh.
        yield* advanceWithKeepalives(downgraded, 314);
        expect(mock.requests).toHaveLength(2);
        expect(test.state.xtTimerNotifications).toBe(1);

        // Bouncing the XT timer subscriber on the same connection does not re-probe xt_timer.
        yield* test.setXtTimerSubscribers(0);
        yield* TestClock.adjust("60 millis");
        yield* flushMicrotasks;
        yield* test.setXtTimerSubscribers(1);
        yield* TestClock.adjust("60 millis");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(2);

        // Re-verifying or replacing the connection clears the per-connection xt_timer 403 block.
        denyXtTimer = false;
        yield* test.emitConnectionChange();
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(3);
        expect(mock.requests[2]!.url).toBe(
          "https://fogbugz.example/events/stream?topics=cases,xt_timer",
        );

        // Countercheck: HTTP 401 on topics=cases,xt_timer pauses immediately and invalidates cached statuses.
        rejectCombinedWith401 = true;
        test.state.token = "revoked-token";
        yield* test.emitConnectionChange();
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(4);
        expect(mock.requests[3]!.url).toBe(
          "https://fogbugz.example/events/stream?topics=cases,xt_timer",
        );
        expect(test.state.invalidatedStatuses).toBe(1);
        yield* TestClock.adjust("10 minutes");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(4);

        yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.provide(test.service));
    },
  );

  it.effect(
    "pauses SSE and invalidates cached statuses when downgraded topics=cases also returns HTTP 403",
    () => {
      const test = fixture("initial");
      let denyAll = true;
      const mock = createSseMockFetch(() =>
        denyAll ? new Response(null, { status: 403 }) : undefined,
      );
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(mock.impl);
        yield* test.setXtTimerSubscribers(1);
        const service = yield* FogBugzAutomation;
        const scope = yield* Scope.make();
        yield* service.start().pipe(Scope.provide(scope));
        yield* flushMicrotasks;

        expect(mock.requests.map((request) => request.url)).toEqual([
          "https://fogbugz.example/events/stream?topics=cases,xt_timer",
          "https://fogbugz.example/events/stream?topics=cases",
        ]);
        expect(test.state.invalidatedStatuses).toBe(1);

        yield* TestClock.adjust("10 minutes");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(2);

        denyAll = false;
        yield* test.emitConnectionChange();
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(3);
        expect(mock.requests[2]!.url).toBe(
          "https://fogbugz.example/events/stream?topics=cases,xt_timer",
        );

        yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.provide(test.service));
    },
  );

  it.effect(
    "pauses xt_timer-only SSE on HTTP 403 without invalidating cached statuses until connection changes",
    () => {
      const test = fixture("never");
      let denyXtTimer = true;
      const mock = createSseMockFetch(() =>
        denyXtTimer ? new Response(null, { status: 403 }) : undefined,
      );
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(mock.impl);
        yield* test.setXtTimerSubscribers(1);
        const service = yield* FogBugzAutomation;
        const scope = yield* Scope.make();
        yield* service.start().pipe(Scope.provide(scope));
        yield* flushMicrotasks;

        expect(mock.requests.map((request) => request.url)).toEqual([
          "https://fogbugz.example/events/stream?topics=xt_timer",
        ]);
        expect(test.state.invalidatedStatuses).toBe(0);

        yield* TestClock.adjust("10 minutes");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(1);

        // Unsubscribing and resubscribing on the same connection keeps xt_timer paused.
        yield* test.setXtTimerSubscribers(0);
        yield* TestClock.adjust("60 millis");
        yield* flushMicrotasks;
        yield* test.setXtTimerSubscribers(1);
        yield* TestClock.adjust("60 millis");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(1);

        denyXtTimer = false;
        yield* test.emitConnectionChange();
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(2);
        expect(mock.requests[1]!.url).toBe("https://fogbugz.example/events/stream?topics=xt_timer");

        yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.provide(test.service));
    },
  );

  it.effect(
    "keeps cases SSE open for thread-case subscribers without automation, pushes invalidations on cases events and resync, honors 5-minute connected and 120-second disconnected cadences, and closes when idle",
    () => {
      const test = fixture("never");
      let unavailable = false;
      const mock = createSseMockFetch(() =>
        unavailable ? new Response("Not found", { status: 404 }) : undefined,
      );
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(mock.impl);
        const service = yield* FogBugzAutomation;
        const scope = yield* Scope.make();
        yield* service.start().pipe(Scope.provide(scope));
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(0);

        yield* test.setThreadCaseSubscribers(1);
        yield* TestClock.adjust("60 millis");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(1);
        const stream = mock.requests[0]!;
        expect(stream.url).toBe("https://fogbugz.example/events/stream?topics=cases");

        stream.push(
          'id: inst-1:1\nevent: ready\ndata: {"serverInstanceId":"inst-1","personId":7,"topics":["cases"],"ts":"2026-12-11T12:30:00Z"}\n\n',
        );
        yield* flushMicrotasks;
        expect(test.state.threadCaseNotifications).toBe(0);
        expect(test.state.snapshotBatchCalls).toBe(0);

        // Both updated and assigned cases_changed events notify mounted threadCases/thread views.
        stream.push(
          'id: inst-1:2\nevent: cases_changed\ndata: {"kind":"updated","ts":"2026-12-11T12:30:01Z"}\n\n',
        );
        yield* flushMicrotasks;
        yield* TestClock.adjust("1 second");
        yield* flushMicrotasks;
        expect(test.state.threadCaseNotifications).toBe(1);

        stream.push(
          'id: inst-1:3\nevent: cases_changed\ndata: {"kind":"assigned","ts":"2026-12-11T12:30:02Z"}\n\n',
        );
        yield* flushMicrotasks;
        yield* TestClock.adjust("1 second");
        yield* flushMicrotasks;
        expect(test.state.threadCaseNotifications).toBe(2);

        stream.push(
          'id: inst-1:4\nevent: resync\ndata: {"reason":"gap","topics":["cases"],"ts":"2026-12-11T12:30:03Z"}\n\n',
        );
        yield* flushMicrotasks;
        yield* TestClock.adjust("300 millis");
        yield* flushMicrotasks;
        expect(test.state.threadCaseNotifications).toBe(3);

        // Connected safety resync does not fire before 5 minutes (297.7s remain after 2.3s elapsed).
        yield* advanceWithKeepalives(stream, 297);
        expect(mock.requests).toHaveLength(1);
        expect(test.state.threadCaseNotifications).toBe(3);
        yield* TestClock.adjust("16 seconds");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(1);
        expect(test.state.threadCaseNotifications).toBe(4);

        // Disconnected transition switches thread-case notifications to the 120s + 10s jitter cadence.
        unavailable = true;
        stream.close();
        yield* flushMicrotasks;
        yield* TestClock.adjust("119 seconds");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(2);
        expect(test.state.threadCaseNotifications).toBe(4);
        yield* TestClock.adjust("11 seconds");
        yield* flushMicrotasks;
        expect(test.state.threadCaseNotifications).toBe(5);
        expect(test.state.snapshotBatchCalls).toBe(0);

        // Closing the last subscriber tears down the stream and suppresses further refreshes.
        yield* test.setThreadCaseSubscribers(0);
        yield* TestClock.adjust("60 millis");
        yield* flushMicrotasks;
        yield* TestClock.adjust("5 minutes");
        yield* flushMicrotasks;
        expect(mock.requests).toHaveLength(2);
        expect(test.state.threadCaseNotifications).toBe(5);

        yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.provide(test.service));
    },
  );
});

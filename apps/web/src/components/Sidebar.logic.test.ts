import { resolveSidebarRowStatus } from "./Sidebar.logic";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isThreadWorking as isSidebarThreadWorking,
  sortInboxThreadsByReturn,
} from "@t3tools/client-runtime/state/thread-inbox";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { AsyncResult } from "effect/reactivity";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
  shouldRecedeThreadListRow,
} from "@t3tools/client-runtime/state/thread-status";
import {
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  deleteSelectedThreadEntries,
  getFallbackThreadIdAfterDelete,
  groupIdleSidebarThreads,
  orderThreadsWithFogBugzCaseFolders,
  belongsInSidebarWorkingShelf,
  isSidebarEnvironmentDisconnected,
  resolveSidebarThreadActivityTimestamp,
  pinOrderKeyBetween,
  resolveSidebarSweepKeys,
  resolveThreadStatusPill,
  resolveWorkingShelfThreads,
  resolveSidebarDropTarget,
  sidebarMarkerId,
  planSidebarGroupMove,
  planSidebarThreadDrop,
  applySidebarThreadDrop,
  resolveSidebarReorderableThreadKeys,
  sortPinnedThreadsForSidebar,
  shouldNavigateAfterThreadPark,
  type FogBugzThreadFallZuordnung,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
  resolveSidebarDropVerb,
  groupSidebarThreadsByProject,
  threadGroupDestinations,
  withoutRemovedCheckout,
} from "./Sidebar.logic";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { buildFogBugzCaseFolderOutlines } from "./sidebar/fogbugzCaseFolders";
import {
  activeThreadSortKey,
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  adjacentGroupMembers,
  placePinnedGroups,
} from "@t3tools/client-runtime/state/thread-groups";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";

import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE, type Thread } from "../types";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../test-fixtures";
import { resolveSidebarRouteReveal } from "./sidebar/routeReveal";

const localEnvironmentId = EnvironmentId.make("environment-local");

describe("deleteSelectedThreadEntries", () => {
  const entries = [{ threadKey: "one" }, { threadKey: "two" }, { threadKey: "three" }] as const;
  const success = AsyncResult.success(undefined);

  it("waits for each delete and excludes only earlier successes from worktree checks", async () => {
    let resolveDelete!: (result: typeof success) => void;
    const pendingDelete = new Promise<typeof success>((resolve) => {
      resolveDelete = resolve;
    });
    const worktreeChecks: { threadKey: string; deletedThreadKeys: string[] }[] = [];
    const deletion = deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }, deletedThreadKeys) => {
        worktreeChecks.push({ threadKey, deletedThreadKeys: [...deletedThreadKeys] });
        return threadKey === "one" ? pendingDelete : success;
      },
    });

    expect(worktreeChecks).toEqual([{ threadKey: "one", deletedThreadKeys: [] }]);
    resolveDelete(success);
    const outcome = await deletion;

    expect(worktreeChecks).toEqual([
      { threadKey: "one", deletedThreadKeys: [] },
      { threadKey: "two", deletedThreadKeys: ["one"] },
      { threadKey: "three", deletedThreadKeys: ["one", "two"] },
    ]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["one", "two", "three"]),
      firstFailure: null,
    });
  });
});

function makeLatestRun(overrides?: {
  completedAt?: string | null;
  startedAt?: string | null;
}): NonNullable<Thread["latestRun"]> {
  return {
    runId: "turn-1" as never,
    status: "completed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt:
      overrides?.startedAt !== undefined ? overrides.startedAt : "2026-03-09T10:00:00.000Z",
    completedAt:
      overrides?.completedAt !== undefined ? overrides.completedAt : "2026-03-09T10:05:00.000Z",
  };
}

describe("withoutRemovedCheckout", () => {
  const worktree = { branch: "t3/task", worktreePath: "/worktrees/task" };
  const removed = { branch: null, worktreePath: null };

  it.each([
    { why: "a live checkout", thread: worktree, isRepo: true, project: null, to: worktree },
    { why: "a removed worktree", thread: worktree, isRepo: false, project: null, to: removed },
  ])("$why", ({ thread, isRepo, project, to }) => {
    expect(withoutRemovedCheckout(thread, { isRepo }, project)).toEqual(to);
  });
});

describe("resolveThreadStatusPill", () => {
  const baseThread = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "plan" as const,
    latestRun: null,
    lastVisitedAt: undefined,
    runtime: {
      status: "running" as const,
      providerName: "Codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      activeRunId: "turn-1" as never,
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    },
  };

  it.each([
    ["connecting", "connecting", "Connecting"],
    ["reconnecting", "reconnecting", "Reconnecting"],
    ["offline", "offline", "Offline"],
    ["connected", "working", "Working"],
  ] as const)(
    "presents cached running work with connection phase %s",
    (connectionPhase, status, label) => {
      const thread = { ...baseThread, connectionPhase };
      expect(resolveThreadListStatus(thread)).toBe(status);
      expect(resolveThreadStatusPill({ thread })).toMatchObject({
        label,
        pulse: status === "working",
      });
      expect(thread.runtime.status).toBe("running");
    },
  );

  it("keeps cached requests and terminal outcomes when the connection is lost", () => {
    const thread = { ...baseThread, connectionPhase: "reconnecting" as const };
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingApprovals: true } })?.label,
    ).toBe("Pending Approval");
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingUserInput: true } })?.label,
    ).toBe("Awaiting Input");
    for (const status of ["failed", "completed", "cancelled", "interrupted", "idle"] as const) {
      const online = {
        ...baseThread,
        runtime: { ...baseThread.runtime, status, activeRunId: null },
      };
      const disconnected = { ...online, connectionPhase: "reconnecting" as const };
      expect(resolveThreadListStatus(disconnected)).toBe(resolveThreadListStatus(online));
      expect(resolveThreadStatusPill({ thread: disconnected })).toEqual(
        resolveThreadStatusPill({ thread: online }),
      );
    }
  });

  it("shows plan ready when a settled plan turn has a proposed plan ready for follow-up", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasActionableProposedPlan: true,
          latestRun: makeLatestRun(),
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Plan Ready", pulse: false });
  });

  it("shows completed when there is an unseen completion and no active blocker", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: makeLatestRun(),
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Completed", pulse: false });
  });

  it("shows failed, not completed, when the unseen run failed", () => {
    const failed = {
      ...baseThread,
      interactionMode: "default" as const,
      latestRun: { ...makeLatestRun(), status: "failed" as const },
      lastVisitedAt: "2026-03-09T10:04:00.000Z",
      runtime: {
        ...baseThread.runtime,
        status: "failed" as const,
        activeRunId: null,
        lastError: "Provider turn failed.",
      },
    };
    expect(resolveThreadStatusPill({ thread: failed })).toMatchObject({
      label: "Failed",
      pulse: false,
    });
    // The failure sends the thread to the inbox, so its pill must not say it is still waiting.
    const watching = {
      ...failed,
      pendingBackgroundTasks: [
        {
          taskId: "pr-watch",
          description: "Watching pull request #7",
          kind: "monitor" as const,
          awaited: true as const,
        },
      ],
    };
    expect(isSidebarThreadWorking(watching)).toBe(false);
    expect(resolveThreadStatusPill({ thread: watching })).toMatchObject({ label: "Failed" });
    // A run blocked on another thread is still waiting, as its sidebar row says.
    const blocked = {
      ...watching,
      runtime: { ...failed.runtime, status: "running" as const },
      blockedOnThreadWait: true,
    };
    expect(resolveThreadListStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({ label: "Waiting" });
  });
});

function makeThread(overrides: ThreadFixtureOverrides = {}): Thread {
  return makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId: localEnvironmentId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...overrides?.modelSelection,
    },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    runtime: null,
    messages: [],
    proposedPlans: [],
    createdAt: "2026-03-09T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

describe("groupIdleSidebarThreads", () => {
  const now = Date.parse("2026-03-10T12:00:00.000Z");
  const thread = (id: string, updatedAt: string, projectId = "project-1") =>
    makeThread({
      id: ThreadId.make(id),
      projectId: ProjectId.make(projectId),
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt,
    });
  const projects = [
    {
      projectKey: "zebra",
      displayName: "Zebra",
      memberProjectRefs: [
        { environmentId: localEnvironmentId, projectId: ProjectId.make("project-2") },
      ],
    },
    {
      projectKey: "alpha",
      displayName: "Alpha",
      memberProjectRefs: [
        { environmentId: localEnvironmentId, projectId: ProjectId.make("project-1") },
      ],
    },
  ];

  it("splits at 24 hours without duplicating threads and lists recent activity first", () => {
    const result = groupIdleSidebarThreads(
      [
        thread("old", "2026-03-09T11:59:59.999Z"),
        thread("boundary", "2026-03-09T12:00:00.000Z"),
        thread("latest", "2026-03-10T11:00:00.000Z"),
      ],
      projects,
      now,
    );
    expect(result.recent.map((entry) => entry.id)).toEqual(["latest", "boundary"]);
    expect(result.projectGroups.flatMap((group) => group.threads.map((entry) => entry.id))).toEqual(
      ["old"],
    );
  });

  it("counts a completed response even when the last user message is older", () => {
    const result = groupIdleSidebarThreads(
      [
        {
          ...thread("response", "2026-03-02T00:00:00.000Z"),
          latestUserMessageAt: "2026-03-02T00:00:00.000Z",
          latestRun: makeLatestRun({ completedAt: "2026-03-10T11:00:00.000Z" }),
        },
      ],
      projects,
      now,
    );
    expect(result.recent.map((entry) => entry.id)).toEqual(["response"]);
    expect(resolveSidebarThreadActivityTimestamp(result.recent[0]!)).toBe(
      "2026-03-10T11:00:00.000Z",
    );
  });

  it("moves old parents into Idle 24h and updates idle project timestamps from child activity", () => {
    const result = groupIdleSidebarThreads(
      [
        {
          ...thread("recent-child", "2026-03-02T00:00:00.000Z"),
          latestUserMessageAt: "2026-03-02T00:00:00.000Z",
          latestChildActivityAt: "2026-03-10T11:45:00.000Z",
        },
        {
          ...thread("zebra-stale", "2026-03-07T00:00:00.000Z", "project-2"),
          latestUserMessageAt: "2026-03-07T00:00:00.000Z",
        },
        {
          ...thread("alpha-child", "2026-03-02T00:00:00.000Z", "project-1"),
          latestUserMessageAt: "2026-03-02T00:00:00.000Z",
          latestChildActivityAt: "2026-03-08T12:00:00.000Z",
        },
      ],
      projects,
      now,
    );
    expect(result.recent.map((entry) => entry.id)).toEqual(["recent-child"]);
    expect(resolveSidebarThreadActivityTimestamp(result.recent[0]!, now)).toBe(
      "2026-03-10T11:45:00.000Z",
    );
    expect(
      result.projectGroups.map((group) => [group.displayName, group.latestActivityAt]),
    ).toEqual([
      ["Alpha", "2026-03-08T12:00:00.000Z"],
      ["Zebra", "2026-03-07T00:00:00.000Z"],
    ]);
  });

  it("ignores metadata updates when ordering conversation activity", () => {
    const result = groupIdleSidebarThreads(
      [
        {
          ...thread("stale", "2026-03-10T11:59:00.000Z"),
          latestUserMessageAt: "2026-03-01T00:00:00.000Z",
        },
        {
          ...thread("older", "2026-03-10T11:58:00.000Z"),
          latestUserMessageAt: "2026-03-10T01:00:00.000Z",
        },
        {
          ...thread("newer", "2026-03-10T11:57:00.000Z"),
          latestUserMessageAt: "2026-03-10T11:00:00.000Z",
        },
      ],
      projects,
      now,
    );
    expect(result.recent.map((entry) => entry.id)).toEqual(["newer", "older"]);
    expect(result.projectGroups[0]?.threads.map((entry) => entry.id)).toEqual(["stale"]);
  });

  it("sorts projects by their most recent thread activity and threads by activity", () => {
    const result = groupIdleSidebarThreads(
      [
        thread("alpha-new", "2026-03-08T11:00:00.000Z"),
        thread("zebra-old", "2026-03-07T00:00:00.000Z", "project-2"),
        thread("alpha-old", "2026-03-06T00:00:00.000Z"),
        thread("zebra-new", "2026-03-08T00:00:00.000Z", "project-2"),
      ],
      projects,
      now,
    );
    expect(
      result.projectGroups.map((group) => [
        group.displayName,
        group.threads.map((entry) => entry.id),
      ]),
    ).toEqual([
      ["Alpha", ["alpha-new", "alpha-old"]],
      ["Zebra", ["zebra-new", "zebra-old"]],
    ]);
    expect(result.projectGroups.map((group) => group.latestActivityAt)).toEqual([
      "2026-03-08T11:00:00.000Z",
      "2026-03-08T00:00:00.000Z",
    ]);
  });

  it("counts an expired snooze as activity without counting a future wake", () => {
    const waking = {
      ...thread("waking", "2026-03-01T00:00:00.000Z"),
      latestUserMessageAt: "2026-03-01T00:00:00.000Z",
      snoozedUntil: "2026-03-10T11:00:00.000Z",
    };
    const future = {
      ...waking,
      id: ThreadId.make("future"),
      snoozedUntil: "2026-03-11T11:00:00.000Z",
    };
    const result = groupIdleSidebarThreads([waking, future], projects, now);
    expect(result.recent.map((entry) => entry.id)).toEqual(["waking"]);
    expect(result.projectGroups[0]?.threads.map((entry) => entry.id)).toEqual(["future"]);
    const dismissed = { ...waking, snoozedUntil: null, lastSnoozeWakeAt: waking.snoozedUntil };
    expect(
      groupIdleSidebarThreads([dismissed], projects, now).recent.map((entry) => entry.id),
    ).toEqual(["waking"]);
    expect(groupIdleSidebarThreads([waking], projects, now + 24 * 60 * 60_000).recent).toEqual([]);
  });

  it("groups logical project members across environments without merging unrelated project IDs", () => {
    const remote = EnvironmentId.make("remote");
    const result = groupIdleSidebarThreads(
      [
        thread("local", "2026-03-08T00:00:00.000Z"),
        { ...thread("remote", "2026-03-07T00:00:00.000Z", "project-2"), environmentId: remote },
        { ...thread("other", "2026-03-06T00:00:00.000Z"), environmentId: remote },
      ],
      [
        {
          ...projects[1]!,
          memberProjectRefs: [
            ...projects[1]!.memberProjectRefs,
            { environmentId: remote, projectId: ProjectId.make("project-2") },
          ],
        },
      ],
      now,
    );
    expect(result.projectGroups.map((group) => group.threads.map((entry) => entry.id))).toEqual([
      ["local", "remote"],
      ["other"],
    ]);
  });

  it("moves a recent thread into its project as the clock passes the boundary", () => {
    const threads = [thread("aging", "2026-03-09T12:00:00.000Z")];
    expect(groupIdleSidebarThreads(threads, projects, now).recent).toHaveLength(1);
    const result = groupIdleSidebarThreads(threads, projects, now + 60_000);
    expect(result.recent).toEqual([]);
    expect(result.projectGroups[0]?.threads.map((entry) => entry.id)).toEqual(["aging"]);
  });

  it("ignores invalid timestamps and keeps ties deterministic", () => {
    const threads = [thread("b", "invalid"), thread("a", "invalid")];
    expect(
      groupIdleSidebarThreads(threads, projects, now).projectGroups[0]?.threads.map(
        (entry) => entry.id,
      ),
    ).toEqual(["a", "b"]);
    expect(groupIdleSidebarThreads([], projects, now)).toEqual({ recent: [], projectGroups: [] });
  });
});

describe("getFallbackThreadIdAfterDelete", () => {
  it("skips other threads being deleted in the same action", () => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-active"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:05:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-newest"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:10:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-next"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:07:00.000Z",
          messages: [],
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      deletedThreadIds: new Set([ThreadId.make("thread-active"), ThreadId.make("thread-newest")]),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set(),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-next"));
  });

  it.each([
    ["settled", { settledOverride: "settled", settledAt: "2026-03-09T10:06:00.000Z" }],
    [
      "subagent",
      {
        lineage: {
          rootThreadId: ThreadId.make("thread-visible"),
          parentThreadId: ThreadId.make("thread-visible"),
          relationshipToParent: "subagent",
        },
      },
    ],
  ] as const)("skips a %s thread the sidebar does not list", (_state, parked) => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-visible"),
          createdAt: "2026-03-09T10:01:00.000Z",
          updatedAt: "2026-03-09T10:01:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("thread-parked"),
          createdAt: "2026-03-09T10:02:00.000Z",
          updatedAt: "2026-03-09T10:06:00.000Z",
          ...parked,
        }),
        makeThread({
          id: ThreadId.make("thread-active"),
          createdAt: "2026-03-09T10:03:00.000Z",
          updatedAt: "2026-03-09T10:03:00.000Z",
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set([
        threadKey({
          environmentId: localEnvironmentId,
          threadId: ThreadId.make("thread-delegated"),
        }),
      ]),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-visible"));
  });
});

describe("pinOrderKeyBetween", () => {
  it("stays strictly ordered under repeated top insertion", () => {
    let head: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(null, head)!;
      expect(key).not.toBeNull();
      if (head !== null) expect(key < head).toBe(true);
      keys.push(key);
      head = key;
    }
    expect(new Set(keys).size).toBe(100);
  });

  it("stays strictly ordered under repeated middle insertion", () => {
    let low = pinOrderKeyBetween(null, null)!;
    let high = pinOrderKeyBetween(low, null)!;
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(low, high)!;
      expect(low < key && key < high).toBe(true);
      if (i % 2 === 0) low = key;
      else high = key;
    }
  });
});

describe("sortPinnedThreadsForSidebar", () => {
  const pinnable = (input: { id: string; createdAt: string; pinOrderKey?: string | null }) => ({
    id: input.id,
    createdAt: input.createdAt,
    pinOrderKey: input.pinOrderKey ?? null,
  });

  it("sorts keyed threads by key ahead of keyless threads in creation order", () => {
    const sorted = sortPinnedThreadsForSidebar([
      pinnable({ id: "keyless-old", createdAt: "2026-03-09T08:00:00.000Z" }),
      pinnable({ id: "second", createdAt: "2026-03-09T09:00:00.000Z", pinOrderKey: "t" }),
      pinnable({ id: "keyless-new", createdAt: "2026-03-09T12:00:00.000Z" }),
      pinnable({ id: "first", createdAt: "2026-03-09T07:00:00.000Z", pinOrderKey: "g" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "first",
      "second",
      "keyless-new",
      "keyless-old",
    ]);
  });
});

describe("resolveSidebarSweepKeys", () => {
  const ordered = ["a", "b", "c", "d", "blocked"];
  const canSettle = (key: string) => key !== "blocked";

  it("leaves out rows that cannot settle and rows that left the list", () => {
    expect(resolveSidebarSweepKeys(ordered, "c", "blocked", canSettle)).toEqual(["c", "d"]);
    expect(resolveSidebarSweepKeys(ordered, "gone", "a", canSettle)).toEqual([]);
  });
});

describe("navigation after parking a thread", () => {
  it.each([
    ["settle", "settled", null, "thread", false],
    ["settle", "settled", null, null, false],
    ["settle", "active", null, "thread", false],
    ["settle", "settled", null, "other-thread", false],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "thread", true],
  ] as const)(
    "%s with state %s / %s on %s navigates: %s",
    (
      action,
      settledOverride,
      snoozedUntil,
      currentThreadKey,
      expected,
      hasPendingApprovals: boolean = false,
    ) => {
      expect(
        shouldNavigateAfterThreadPark({
          threadKey: "thread",
          currentThreadKey,
          action,
          now: "2026-09-12T10:00:00.000Z",
          thread: {
            settledOverride,
            snoozedUntil,
            snoozedAt: null,
            session: null,
            latestTurn: null,
            hasPendingApprovals,
            hasPendingUserInput: false,
          },
        }),
      ).toBe(expected);
    },
  );
});

describe("unseen completion with background work", () => {
  it.each([
    {
      roster: "dev server",
      task: { kind: "command" },
      status: "ready",
      receded: false,
      pill: "Completed",
    },
    {
      roster: "awaited command",
      task: { kind: "command", awaited: true },
      status: "waiting",
      receded: true,
      pill: "Waiting",
    },
  ] as const)("presents a completed thread with a $roster roster", (expected) => {
    const thread = presentThreadShell(localEnvironmentId, {
      ...makeThreadFixture().source,
      latestRunId: RunId.make("run-background-completion"),
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-06-20T00:59:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "background-work", ...expected.task }],
    });
    const status = resolveThreadListStatus(thread);
    const isUnread = hasUnseenCompletion(thread);

    expect(isUnread).toBe(true);
    expect(status).toBe(expected.status);
    expect(
      shouldRecedeThreadListRow({
        status,
        isUnread,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(expected.receded);
    expect(isSidebarThreadWorking(thread)).toBe(expected.receded);
    expect(resolveThreadStatusPill({ thread })).toMatchObject({ label: expected.pill });
  });
});

describe("Working shelf (beta)", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const backgroundTask = {
    taskId: "bg-1",
    description: "Watch build",
    kind: "monitor" as const,
    awaited: true as const,
  };
  const idle = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    latestRun: makeLatestRun(),
    runtime: null,
  };
  const waiting = {
    ...idle,
    runtime: { ...runtime, status: "idle" as const },
    pendingBackgroundTasks: [backgroundTask],
  };

  it("folds away running threads and threads waiting on background work only", () => {
    expect(isSidebarThreadWorking({ ...idle, runtime })).toBe(true);
    expect(isSidebarThreadWorking(waiting)).toBe(true);
    expect(isSidebarThreadWorking(idle)).toBe(false);
    const parent = { ...idle, hasWorkingChild: true };
    expect(resolveSidebarRowStatus(parent)).toBe("working");
    expect(resolveThreadStatusPill({ thread: parent })).toMatchObject({ label: "Working" });
    expect(isSidebarThreadWorking({ ...parent, pendingGuestMessageCount: 1 })).toBe(false);
    expect(isSidebarThreadWorking({ ...parent, runtime: { ...runtime, status: "failed" } })).toBe(
      false,
    );
    expect(
      resolveThreadStatusPill({
        thread: { ...parent, runtime: { ...runtime, status: "failed" } },
      }),
    ).toBeNull();
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingApprovals: true })).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingUserInput: true })).toBe(false);
    expect(
      isSidebarThreadWorking({
        ...waiting,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe(false);
  });

  it("keeps a ready plan in the inbox while background work runs", () => {
    expect(
      isSidebarThreadWorking({
        ...waiting,
        interactionMode: "plan",
        hasActionableProposedPlan: true,
      }),
    ).toBe(false);
  });

  it.each([
    ["connected", true, false],
    ["connected", false, true],
    ["connecting", false, false],
    ["reconnecting", false, true],
    ["offline", false, true],
    ["error", false, true],
    ["unsupported", false, true],
    ["available", false, true],
  ] as const)(
    "lists threads outside the shelf on a %s environment: %s",
    (phase, shellIsLive, disconnected) => {
      expect(isSidebarEnvironmentDisconnected(phase, shellIsLive)).toBe(disconnected);
    },
  );

  it("lists a running thread outside the shelf while its environment is disconnected", () => {
    const thread = { ...idle, runtime, environmentId: localEnvironmentId };
    const shelve = (disconnected: ReadonlyArray<EnvironmentId>, enabled = true) =>
      belongsInSidebarWorkingShelf(thread, {
        enabled,
        disconnectedEnvironmentIds: new Set(disconnected),
        isWorking: isSidebarThreadWorking,
      });

    expect(shelve([])).toBe(true);
    expect(shelve([localEnvironmentId])).toBe(false);
    expect(shelve([])).toBe(true);
    expect(shelve([EnvironmentId.make("environment-other")])).toBe(true);
    expect(shelve([], false)).toBe(false);
    expect(
      belongsInSidebarWorkingShelf(
        { ...thread, hasPendingApprovals: true },
        {
          enabled: true,
          disconnectedEnvironmentIds: new Set(),
          isWorking: isSidebarThreadWorking,
        },
      ),
    ).toBe(false);
  });

  it("hides the open working thread when the MGGM shelf is collapsed", () => {
    const openThread = { environmentId: localEnvironmentId, id: ThreadId.make("working") };
    const otherEnvironmentThread = {
      ...openThread,
      environmentId: EnvironmentId.make("environment-remote"),
    };
    const threads = [otherEnvironmentThread, openThread];
    const input = {
      threads,
      routeThreadKey: scopedThreadKey(scopeThreadRef(openThread.environmentId, openThread.id)),
      mggmThreadSidebarEnabled: true,
    };

    expect(resolveWorkingShelfThreads({ ...input, expanded: true })).toBe(threads);
    expect(resolveWorkingShelfThreads({ ...input, expanded: false })).toEqual([]);
    expect(
      resolveWorkingShelfThreads({ ...input, expanded: false, mggmThreadSidebarEnabled: false }),
    ).toEqual([openThread]);
    expect(
      resolveWorkingShelfThreads({
        ...input,
        expanded: false,
        mggmThreadSidebarEnabled: false,
        routeThreadKey: null,
      }),
    ).toEqual([]);
  });
  describe("sortInboxThreadsByReturn", () => {
    const thread = (
      id: string,
      input: { createdAt: string; completedAt?: string | null; unsettledAt?: string },
    ) => ({
      id: ThreadId.make(id),
      environmentId: localEnvironmentId,
      createdAt: input.createdAt,
      unsettledAt: input.unsettledAt ?? null,
      latestRun:
        input.completedAt === undefined
          ? null
          : { ...makeLatestRun({ completedAt: input.completedAt }), requestedAt: input.createdAt },
    });

    it("puts the thread that finished last on top, whatever its age", () => {
      const sorted = sortInboxThreadsByReturn([
        thread("new", { createdAt: "2026-03-09T11:00:00.000Z" }),
        thread("old-finished-now", {
          createdAt: "2026-03-01T09:00:00.000Z",
          completedAt: "2026-03-09T12:00:00.000Z",
        }),
        thread("reopened", {
          createdAt: "2026-03-02T09:00:00.000Z",
          unsettledAt: "2026-03-09T11:30:00.000Z",
        }),
      ]);
      expect(sorted.map((entry) => entry.id)).toEqual(["old-finished-now", "reopened", "new"]);
    });
  });

  describe("dragging", () => {
    const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
    const row = (key: string, section: SidebarSection): SidebarListItem => ({
      kind: "thread",
      key,
      section,
    });
    // Pinned p1 | Working w1 | Active a1 a2 | Settled s1
    const items: readonly SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("working-header"),
      row("w1", "working"),
      marker("pinned-divider"),
      row("a1", "active"),
      row("a2", "active"),
      marker("working-header"),
      row("w1", "working"),
      marker("settled-header"),
      row("s1", "settled"),
    ];

    it.each([
      ["active", "active", "none"],
      ["active", "settled", "none"],
      ["pinned", "settled", "none"],
      ["settled", "active", "none"],
      ["snoozed", "active", "none"],
      ["active", "pinned", "pin"],
      ["working", "pinned", "pin"],
      ["snoozed", "pinned", "pin"],
      ["settled", "pinned", "pin"],
      ["pinned", "pinned", "reorder-pinned"],
      ["pinned", "active", "move-active"],
    ] as const)("limits MGGM drops from %s to %s to %s", (from, to, kind) => {
      const sourceKey = from === "pinned" ? "p1" : "source";
      const target = {
        section: to,
        pinnedOrder: ["p2", sourceKey],
        activeOrder: ["a2", sourceKey],
      };
      const plan = planSidebarThreadDrop({
        activeKey: sourceKey,
        reorderableKeys: new Set([sourceKey, "p1", "p2", "a1", "a2"]),
        activeSection: from,
        target,
        pinnedOrder: ["p1", "p2"],
        pinnedKeysById: new Map([
          ["p1", "f"],
          ["p2", "t"],
        ]),
        activeOrder: ["a1", "a2"],
        activeKeysById: new Map(),
        pinningOnly: true,
      });
      expect(plan.kind).toBe(kind);
      if (plan.kind === "move-active") {
        expect(plan).toEqual({
          kind: "move-active",
          order: null,
          assignments: [],
          unpin: true,
          unsettle: false,
          unsnooze: false,
        });
      }
      const sourceItems: readonly SidebarListItem[] = [
        marker("pinned-header"),
        row("p2", "pinned"),
        ...(from === "pinned" ? [row(sourceKey, from)] : []),
        marker("pinned-divider"),
        ...(from !== "pinned" ? [row(sourceKey, from)] : []),
        row("a2", "active"),
        marker("settled-header"),
        row("s2", "settled"),
      ];
      const overKey = to === "pinned" ? "p2" : to === "active" ? "a2" : "s2";
      expect(resolveSidebarDropTarget(sourceItems, sourceKey, overKey, true)?.section ?? null).toBe(
        kind === "none" ? null : to,
      );
    });

    it("never drops into the Working shelf, and keeps it out of the inbox order", () => {
      expect(resolveSidebarDropTarget(items, "a1", "w1")).toBeNull();
      expect(resolveSidebarDropTarget(items, "p1", "a2")).toMatchObject({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["a1", "a2", "p1"],
      });
      expect(resolveSidebarDropVerb("active", "working")).toBeNull();
    });

    describe("thread groups", () => {
      const member = (key: string, group: string, hidden = false): SidebarListItem => ({
        kind: "thread",
        key,
        section: "active",
        group,
        ...(hidden ? { hidden: true } : {}),
      });
      const heading = (group: string, collapsed = false): SidebarListItem => ({
        kind: "group",
        key: `heading:${group}`,
        section: "active",
        group,
        ...(collapsed ? { collapsed: true } : {}),
      });
      // G is open. H is collapsed, so its member draws no row.
      const grouped: readonly SidebarListItem[] = [
        marker("pinned-header"),
        marker("pinned-divider"),
        heading("G"),
        member("g1", "G"),
        member("g2", "G"),
        heading("H", true),
        member("h1", "H", true),
        row("a", "active"),
        row("b", "active"),
        row("c", "active"),
        marker("settled-header"),
        row("s1", "settled"),
      ];
      // Groups sit at their first member, so the row order does not follow the keys.
      const keysById = new Map([
        ["a", "b"],
        ["g1", "d"],
        ["g2", "p"],
        ["b", "h"],
        ["h1", "m"],
        ["c", "t"],
      ]);
      const writable = new Set(keysById.keys());

      it.each([
        { name: "under a heading", drag: "a", over: "g1", group: "G", order: "a g1 g2" },
        { name: "between members", drag: "a", over: "g2", group: "G", order: "g1 a g2" },
        { name: "out of its group", drag: "g2", over: "b", group: null, order: "b g2 c" },
        { name: "last in its own group", drag: "g1", over: "g2", group: "G", order: "g2 g1 h1" },
        { name: "on a collapsed heading", drag: "c", over: "heading:H", group: "H", order: "c h1" },
      ])("a thread dropped $name ends in group $group", ({ drag, over, group, order }) => {
        const target = resolveSidebarDropTarget(grouped, drag, over)!;
        expect(target.group).toBe(group);
        expect(target.activeOrder.join(" ")).toContain(order);
        const plan = planSidebarThreadDrop({
          activeKey: drag,
          activeSection: "active",
          target,
          pinnedOrder: [],
          activeOrder: ["a", "g1", "g2", "b", "h1", "c"],
          pinnedKeysById: new Map(),
          activeKeysById: keysById,
          reorderableKeys: writable,
        });
        // The neighbor rows can hold keys out of order. Only the thread is written, plus the
        // member that takes over as first in the group it led.
        const assignments = plan.kind === "move-active" ? plan.assignments : [];
        expect(assignments.map(({ id }) => id)).toEqual(drag === "g1" ? ["g1", "g2"] : [drag]);
        const keys = new Map([...keysById, ...assignments.map((a) => [a.id, a.orderKey] as const)]);
        const groups = new Map([
          ["g1", "G"],
          ["g2", "G"],
          ["h1", "H"],
        ]);
        if (group === null) groups.delete(drag);
        else groups.set(drag, group);
        const sorted = [...keys.keys()].sort((x, y) => (keys.get(x)! < keys.get(y)! ? -1 : 1));
        const listed = adjacentGroupMembers(
          sorted.map((key) => {
            const id = groups.get(key);
            return { key, group: id === undefined ? null : { id, name: id } };
          }),
          true,
        );
        expect(listed.map(({ key }) => key)).toEqual(target.activeOrder);
      });

      it("drops at the visible edges of a collapsed group that shows only the open thread", () => {
        const collapsed = (open: string): readonly SidebarListItem[] => [
          marker("pinned-divider"),
          row("above", "active"),
          heading("A", true),
          ...["one", "two", "three"].map((key) => member(key, "A", key !== open)),
          row("below", "active"),
        ];
        // Below the visible row, the drop lands past the hidden rows that follow it.
        expect(resolveSidebarDropTarget(collapsed("two"), "above", "two")).toMatchObject({
          group: null,
          activeOrder: ["one", "two", "three", "above", "below"],
        });
        // Up onto a collapsed heading, the drop joins the group even with the open thread visible.
        expect(resolveSidebarDropTarget(collapsed("three"), "below", "heading:A")).toMatchObject({
          group: "A",
          activeOrder: ["above", "below", "one", "two", "three"],
        });
      });

      it("offers a new thread only where one can start, and names machines when they differ", () => {
        const local = EnvironmentId.make("local");
        const remote = EnvironmentId.make("remote");
        const offline = EnvironmentId.make("offline");
        const web = ProjectId.make("web");
        const destinations = (members: ReadonlyArray<readonly [EnvironmentId, string]>) =>
          threadGroupDestinations({
            members: members.map(([environmentId, projectId]) => ({
              environmentId,
              projectId: ProjectId.make(projectId),
            })),
            // The offline machine and the archived project take no new thread.
            projectLabel: ({ environmentId, projectId }) =>
              environmentId === offline || projectId === "archived" ? null : `Project ${projectId}`,
            environmentLabel: (environmentId) => `Machine ${environmentId}`,
          });

        // One place to start: the menu item opens its draft with no submenu.
        expect(
          destinations([
            [local, "web"],
            [local, "web"],
            [offline, "web"],
            [local, "archived"],
          ]),
        ).toEqual([
          {
            projectRef: { environmentId: local, projectId: web },
            projectLabel: "Project web",
            environmentLabel: null,
          },
        ]);
        expect(
          destinations([
            [local, "web"],
            [remote, "web"],
          ]).map((destination) => `${destination.projectLabel} on ${destination.environmentLabel}`),
        ).toEqual(["Project web on Machine local", "Project web on Machine remote"]);
      });

      it("moves a group as one block, past another group and never into it", () => {
        expect(resolveSidebarDropTarget(grouped, "heading:G", "s1")).toBeNull();
        expect(resolveSidebarDropTarget(grouped, "heading:G", "b")).toBeNull();
        expect(resolveSidebarDropTarget(grouped, "g1", "heading:G")).toBeNull();
        const open = grouped.map((item, index) =>
          index === 5 ? heading("H") : index === 6 ? member("h1", "H") : item,
        );
        expect(resolveSidebarDropTarget(open, "h1", "heading:H")).toMatchObject({ group: null });
        const target = resolveSidebarDropTarget(grouped, "heading:G", "heading:H")!;
        expect(target.activeOrder).toEqual(["h1", "g1", "g2", "a", "b", "c"]);
        const assignments = planSidebarGroupMove({
          members: ["g1", "g2"],
          target,
          keysById,
          reorderableKeys: writable,
        })!;
        const [first, second] = assignments.map(({ orderKey }) => orderKey);
        expect("m" < first! && first! < second!).toBe(true);
        expect(
          planSidebarGroupMove({
            members: ["g1", "g2"],
            target,
            keysById,
            reorderableKeys: new Set(["g1"]),
          }),
        ).toBeNull();
      });

      // regression: a pinned group also lists its unpinned members, which hold no pin key. A drop
      // beside one did nothing, and a drop of one on its own row pinned it and the members above.
      it("moves threads in a pinned group that has unpinned members", () => {
        const thread = (id: string, hour: number, pinOrderKey: string | null, group?: string) => ({
          id,
          createdAt: `2026-03-09T0${hour}:00:00.000Z`,
          pinnedAt: pinOrderKey === null ? null : "2026-03-10T00:00:00.000Z",
          pinOrderKey,
          group: group === undefined ? null : { id: group, name: group },
        });
        const threads = [
          thread("p1", 1, "f"),
          thread("g1", 2, "h", "G"),
          thread("g2", 4, "p", "G"),
          thread("u1", 0, null, "G"),
          thread("u2", 6, null, "G"),
          // Another machine gave this pin the key of g1. Equal keys order by id: g1, g1b, g2.
          thread("g1b", 7, "h"),
        ];
        const listPinned = (rows: typeof threads) => {
          const pinned = rows.filter((entry) => entry.pinnedAt !== null);
          placePinnedGroups(
            pinned,
            rows.filter((entry) => entry.pinnedAt === null),
          );
          return adjacentGroupMembers(sortPinnedThreadsByOrderKey(pinned)).map((entry) => entry.id);
        };
        const listed = listPinned(threads);
        expect(listed).toEqual(["p1", "g1", "g2", "u1", "u2", "g1b"]);
        const member = (key: string) =>
          ({ kind: "thread", key, section: "pinned", group: "G" }) as const;
        const list = [
          marker("pinned-header"),
          row("p1", "pinned"),
          { kind: "group", key: "heading", section: "pinned", group: "G" } as const,
          ...listed.slice(1, -1).map(member),
          row("g1b", "pinned"),
          marker("pinned-divider"),
        ];
        /** Drops `drag` on `over`, and checks that the sort lists the order the drop shows. */
        const drop = (drag: string, over: string) => {
          const target = resolveSidebarDropTarget(list, drag, over)!;
          const plan = planSidebarThreadDrop({
            activeKey: drag,
            activeSection: drag.startsWith("u") ? "active" : "pinned",
            target,
            pinnedOrder: listed,
            activeOrder: [],
            pinnedKeysById: new Map(threads.map((entry) => [entry.id, entry.pinOrderKey])),
            activeKeysById: new Map(),
            reorderableKeys: new Set(listed),
          });
          const keys = new Map(
            (plan.kind === "reorder-pinned"
              ? plan.assignments
              : plan.kind === "pin" && plan.orderKey !== undefined
                ? [{ id: drag, orderKey: plan.orderKey }, ...plan.extraAssignments]
                : []
            ).map(({ id, orderKey }) => [id, orderKey]),
          );
          // The sidebar pins an unpinned thread that takes a key.
          const dropped = threads.map((entry) => {
            const pinOrderKey = keys.get(entry.id);
            return pinOrderKey === undefined
              ? entry
              : { ...entry, pinnedAt: "2026-03-11T00:00:00.000Z", pinOrderKey };
          });
          expect(listPinned(dropped)).toEqual(target.pinnedOrder);
          return { order: target.pinnedOrder.join(" "), wrote: [...keys.keys()].sort() };
        };
        expect(drop("u1", "u2")).toEqual({ order: "p1 g1 g2 u2 u1 g1b", wrote: ["u1", "u2"] });
        // The first member leaves its place: the next member takes a key that holds it, above g1b.
        expect(drop("g1", "u1")).toEqual({
          order: "p1 g2 u1 g1 u2 g1b",
          wrote: ["g1", "g2", "u1"],
        });
        // A drop on its own row moves nothing, so it pins nothing.
        expect(drop("u2", "u2")).toEqual({ order: "p1 g1 g2 u1 u2 g1b", wrote: [] });
      });

      // regression: the list holds a hidden placeholder before the first Active row. A drop on it
      // lost the row below as a bound, so the keys sorted the group below every other thread.
      it("keeps the first row as a bound when a drop lands on the marker above it", () => {
        const listed = [...grouped.slice(0, 2), marker("active-placeholder"), ...grouped.slice(2)];
        const top = sidebarMarkerId("active-placeholder");
        const target = resolveSidebarDropTarget(listed, "heading:H", top)!;
        expect(target.activeOrder).toEqual(["h1", "g1", "g2", "a", "b", "c"]);
        expect(target.bounds).toEqual({ before: null, after: "g1" });
        const [first] = planSidebarGroupMove({
          members: ["h1"],
          target,
          keysById,
          reorderableKeys: writable,
        })!.map(({ orderKey }) => orderKey);
        expect(first! < keysById.get("g1")!).toBe(true);
        // An ungrouped thread stays below every group.
        expect(resolveSidebarDropTarget(listed, "c", top)).toBeNull();
      });
    });

    it.each([
      ["pinned", "p1"],
      ["active", "a2"],
      ["settled", "s1"],
    ] as const)(
      "does not move a Working thread into %s when its reference drag ends in the sidebar",
      (section, overKey) => {
        const target = resolveSidebarDropTarget(items, "w1", overKey);
        expect(target?.section).toBe(section);
        expect(
          planSidebarThreadDrop({
            activeKey: "w1",
            reorderableKeys: new Set(["w1", "p1", "a1", "a2"]),
            activeSection: "working",
            target: target!,
            pinnedOrder: ["p1"],
            pinnedKeysById: new Map([["p1", "m"]]),
            activeOrder: ["a1", "a2"],
            activeKeysById: new Map([
              ["a1", "f"],
              ["a2", "t"],
            ]),
            activeTimeOrdered: true,
          }),
        ).toEqual({ kind: "none" });
      },
    );
    it("keeps working rows out of the pinned order when pinning an inbox thread", () => {
      expect(resolveSidebarDropTarget(items, "a1", "p1")).toMatchObject({
        section: "pinned",
        pinnedOrder: ["a1", "p1"],
        activeOrder: ["a2"],
      });
    });

    it("arranges the rows it can write when another row's server cannot store an order", () => {
      const plan = planSidebarThreadDrop({
        activeKey: "a2",
        activeSection: "active",
        target: {
          section: "active",
          pinnedOrder: [],
          activeOrder: ["offline", "a2", "a1"],
        },
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        activeOrder: ["offline", "a1", "a2"],
        activeKeysById: new Map([
          ["offline", null],
          ["a1", null],
          ["a2", null],
        ]),
        reorderableKeys: new Set(["a1", "a2"]),
      });
      expect(plan.kind).toBe("move-active");
      if (plan.kind !== "move-active") return;
      expect(plan.assignments.map(({ id }) => id)).toEqual(["a2", "a1"]);
      const [a2, a1] = plan.assignments.map(({ orderKey }) => orderKey);
      expect(a2! < a1!).toBe(true);

      const above = planSidebarThreadDrop({
        activeKey: "a2",
        activeSection: "active",
        target: { section: "active", pinnedOrder: [], activeOrder: ["a2", "offline"] },
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        activeOrder: ["offline", "a2"],
        activeKeysById: new Map([
          ["offline", "m"],
          ["a2", "t"],
        ]),
        reorderableKeys: new Set(["a2"]),
      });
      expect(above.kind === "move-active" && above.assignments[0]!.orderKey < "m").toBe(true);
    });

    describe("reordering with cached offline configuration", () => {
      const onlineEnvironmentId = EnvironmentId.make("online");
      const offlineEnvironmentId = EnvironmentId.make("offline");
      const capabilities = {
        repositoryIdentity: true,
        threadPinning: true,
        threadPinReorder: true,
        threadActiveReorder: true,
      };
      const config = (environmentId: EnvironmentId) => ({
        environment: {
          environmentId,
          label: environmentId,
          platform: { os: "linux" as const, arch: "x64" as const },
          serverVersion: "0.1.1",
          capabilities,
        },
      });
      const serverConfigs = new Map([
        [onlineEnvironmentId, config(onlineEnvironmentId)],
        [offlineEnvironmentId, config(offlineEnvironmentId)],
      ]);
      const thread = (
        id: string,
        environmentId = onlineEnvironmentId,
        key: string | null = null,
      ) => ({
        id: ThreadId.make(id),
        environmentId,
        createdAt: `2026-03-09T${id === "offline" ? "12" : id === "online" ? "11" : "10"}:00:00.000Z`,
        activeOrderKey: key,
        pinOrderKey: key,
      });
      const keyOf = (entry: ReturnType<typeof thread>) =>
        scopedThreadKey(scopeThreadRef(entry.environmentId, entry.id));
      const planDrop = (input: {
        section: "active" | "pinned";
        rows: ReturnType<typeof thread>[];
        moved: ReturnType<typeof thread>;
        order: ReturnType<typeof thread>[];
        from?: "active" | "pinned";
        connectedEnvironmentIds?: EnvironmentId[];
      }) => {
        const writable = resolveSidebarReorderableThreadKeys({
          threads: input.rows,
          serverConfigs,
          connectedEnvironmentIds: input.connectedEnvironmentIds ?? [onlineEnvironmentId],
        });
        const sort = (rows: typeof input.rows) =>
          input.section === "active"
            ? sortActiveThreadsByOrderKey(rows)
            : sortPinnedThreadsByOrderKey(rows);
        const originalOrder = sort(input.rows).map(keyOf);
        const targetOrder = input.order.map(keyOf);
        const keysById = new Map(
          input.rows.map((entry) => [
            keyOf(entry),
            input.section === "active" ? activeThreadSortKey(entry) : entry.pinOrderKey,
          ]),
        );
        const plan = planSidebarThreadDrop({
          activeKey: keyOf(input.moved),
          activeSection: input.from ?? input.section,
          target: { section: input.section, pinnedOrder: targetOrder, activeOrder: targetOrder },
          pinnedOrder: originalOrder,
          activeOrder: originalOrder,
          pinnedKeysById: keysById,
          activeKeysById: keysById,
          reorderableKeys: writable,
        });
        const assignments =
          plan.kind === "move-active" || plan.kind === "reorder-pinned"
            ? plan.assignments
            : plan.kind === "pin"
              ? [
                  ...plan.extraAssignments,
                  ...(plan.orderKey === undefined
                    ? []
                    : [{ id: keyOf(input.moved), orderKey: plan.orderKey }]),
                ]
              : [];
        const assignedKeys = new Map(assignments.map(({ id, orderKey }) => [id, orderKey]));
        const actualOrder = sort(
          input.rows.map((entry) => ({
            ...entry,
            activeOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.activeOrderKey,
            pinOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.pinOrderKey,
          })),
        ).map(keyOf);

        return { plan, assignments, actualOrder, targetOrder };
      };

      it.each(["active", "pinned"] as const)("preserves a keyed offline bound in %s", (section) => {
        const bound = thread("offline", offlineEnvironmentId, "m");
        const moved = thread("online", onlineEnvironmentId, "t");
        const result = planDrop({ section, rows: [bound, moved], moved, order: [moved, bound] });

        expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });

      it("splits matching pin keys without writing to the offline environment", () => {
        const offline = thread("a", offlineEnvironmentId, "m");
        const online = thread("b", onlineEnvironmentId, "m");
        const moved = thread("c", onlineEnvironmentId, "z");
        const result = planDrop({
          section: "pinned",
          rows: [offline, online, moved],
          moved,
          order: [offline, moved, online],
        });
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved), keyOf(online)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });
    });
  });
});

describe("resolveSidebarRouteReveal", () => {
  const scopedProjectKeys = new Set(["environment-test:project-scoped"]);
  const hidden = makeThreadFixture({ projectId: ProjectId.make("project-other") });
  const hiddenKey = "environment-test:thread-test";
  const findThread = (key: string) => (key === hiddenKey ? hidden : undefined);

  it("widens the scope for a newly opened thread the scope hides", () => {
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: "environment-test:other", pendingKey: null },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: hiddenKey, widensScope: true });
  });
});

describe("groupSidebarThreadsByProject", () => {
  it("puts each thread in its project's folder and drops empty projects unless kept", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const t3code = ProjectId.make("t3code");
    const t3codeRemote = ProjectId.make("t3code-remote");
    const fleet = ProjectId.make("fleet");
    const thread = (id: string, environmentId: EnvironmentId, projectId: ProjectId) => ({
      id,
      environmentId,
      projectId,
    });
    const groups = [
      {
        projectKey: "t3code",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: t3code },
          { environmentId: remoteEnvironmentId, projectId: t3codeRemote },
        ],
      },
      {
        projectKey: "fleet",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: fleet }],
      },
      {
        projectKey: "notes",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: ProjectId.make("notes") },
        ],
      },
    ];

    const threads = [
      thread("a", localEnvironmentId, t3code),
      thread("orphan", localEnvironmentId, ProjectId.make("deleted")),
      thread("b", remoteEnvironmentId, t3codeRemote),
    ];
    const summarize = (keepEmpty: (group: (typeof groups)[number]) => boolean) =>
      groupSidebarThreadsByProject(groups, threads, keepEmpty).map((folder) => ({
        projectKey: folder.group.projectKey,
        threads: folder.threads.map((entry) => entry.id),
      }));

    expect(summarize(() => true)).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
      { projectKey: "notes", threads: [] },
    ]);
    expect(summarize(() => false)).toEqual([{ projectKey: "t3code", threads: ["a", "b"] }]);
    // A pinned project keeps its empty folder while other empty projects drop out.
    expect(summarize((group) => group.projectKey === "fleet")).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
    ]);
  });
});

describe("shouldCreateNewThreadInCurrentProject", () => {
  it("opens the picker when several projects are open, or only archived ones exist", () => {
    expect(shouldCreateNewThreadInCurrentProject(false, 2, 3)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 2)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 1, 3)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 0)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(true, 0, 0)).toBe(false);
  });
});

describe("resolveScopedNewThreadProjectRef", () => {
  const local = { environmentId: "env-local", projectId: "api" };
  const remote = { environmentId: "env-remote", projectId: "api-remote" };
  const api = { environmentId: "env-local", id: "api", memberProjectRefs: [local, remote] };
  const viewedWeb = { environmentId: "env-local", projectId: "web" };

  it("starts in the one scoped project even while another project's thread is open", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: viewedWeb,
      }),
    ).toBe(local);
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: null,
      }),
    ).toBe(local);
  });

  it("keeps the viewed thread's environment when that thread is in the scoped project", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: { environmentId: "env-remote", projectId: "api-remote" },
      }),
    ).toBe(remote);
  });
});

describe("FogBugz case folder grouping", () => {
  const envId = EnvironmentId.make("env-local");
  const opsId = ProjectId.make("project-ops");
  const omsId = ProjectId.make("project-oms");
  const now = Date.parse("2026-12-19T12:00:00.000Z");

  const makeCase = (id: number, title: string) => ({
    id,
    title,
    projectId: 1,
    projectName: "OPS",
    status: "10. Active",
    open: true,
    assignedTo: 7,
    assignedToName: "Alice",
    priority: "3 - Normal",
    priorityId: 3,
    categoryId: 1,
    categoryName: "Bug",
    categoryIconType: 1,
    notifiedAt: null,
    updatedAt: null,
  });

  const makeActivityThread = (
    id: string,
    projectId: ProjectId,
    latestUserMessageAt: string,
    group?: { readonly id: string; readonly name: string } | null,
  ) => ({
    id: ThreadId.make(id),
    environmentId: envId,
    projectId,
    createdAt: latestUserMessageAt,
    updatedAt: latestUserMessageAt,
    latestUserMessageAt,
    latestChildActivityAt: null,
    latestRun: null,
    snoozedUntil: null,
    lastSnoozeWakeAt: null,
    ...(group !== undefined ? { group } : {}),
  });

  it("keeps open case threads together across the 24h boundary and interleaves folders by latest activity", () => {
    const threads = [
      makeActivityThread("solo-newest", opsId, "2026-12-19T11:30:00.000Z"),
      makeActivityThread("case1-old", opsId, "2026-12-15T08:00:00.000Z"),
      makeActivityThread("case1-new", opsId, "2026-12-19T10:00:00.000Z"),
      makeActivityThread("solo-mid", opsId, "2026-12-19T09:00:00.000Z"),
      makeActivityThread("case2-b", opsId, "2026-12-19T07:00:00.000Z"),
      makeActivityThread("case2-a", opsId, "2026-12-19T08:30:00.000Z"),
      makeActivityThread("single-case", opsId, "2026-12-19T08:00:00.000Z"),
      makeActivityThread("old-case-older", omsId, "2026-12-14T10:00:00.000Z"),
      makeActivityThread("old-case-newer", opsId, "2026-12-16T10:00:00.000Z"),
      makeActivityThread("old-solo", omsId, "2026-12-17T10:00:00.000Z"),
    ];
    const projects = [
      {
        projectKey: "ops",
        displayName: "OPS",
        memberProjectRefs: [{ environmentId: envId, projectId: opsId }],
      },
      {
        projectKey: "oms",
        displayName: "OMS",
        memberProjectRefs: [{ environmentId: envId, projectId: omsId }],
      },
    ];
    const case1 = makeCase(54013, "Invoice rounding fix");
    const case2 = makeCase(54014, "Sidebar performance");
    const singleCase = makeCase(54015, "Single thread case");
    const oldCase = makeCase(54016, "Legacy migration");
    const fallByKey = new Map<string, FogBugzThreadFallZuordnung>([
      [`${envId}:case1-new`, { fallKey: "fb#54013", fall: case1 }],
      [`${envId}:case1-old`, { fallKey: "fb#54013", fall: case1 }],
      [`${envId}:case2-a`, { fallKey: "fb#54014", fall: case2 }],
      [`${envId}:case2-b`, { fallKey: "fb#54014", fall: case2 }],
      [`${envId}:single-case`, { fallKey: "fb#54015", fall: singleCase }],
      [`${envId}:old-case-newer`, { fallKey: "fb#54016", fall: oldCase }],
      [`${envId}:old-case-older`, { fallKey: "fb#54016", fall: oldCase }],
    ]);

    const grouped = groupIdleSidebarThreads(threads, projects, now, fallByKey);

    expect(grouped.recent.map((t) => t.id)).toEqual([
      "solo-newest",
      "case1-new",
      "case1-old",
      "solo-mid",
      "case2-a",
      "case2-b",
      "single-case",
    ]);
    expect(
      grouped.projectGroups.map((project) => ({
        projectKey: project.projectKey,
        ids: project.threads.map((t) => t.id),
      })),
    ).toEqual([
      { projectKey: "oms", ids: ["old-solo"] },
      { projectKey: "ops", ids: ["old-case-newer", "old-case-older"] },
    ]);
  });

  it("orders folders and standalone threads by latest activity, skips single-thread cases, and keeps upstream groups intact", () => {
    const threads = [
      makeActivityThread("g-old", opsId, "2026-12-19T06:00:00.000Z", {
        id: "grp-1",
        name: "Manual",
      }),
      makeActivityThread("c-old", opsId, "2026-12-19T05:00:00.000Z"),
      makeActivityThread("solo", opsId, "2026-12-19T09:00:00.000Z"),
      makeActivityThread("c-new", opsId, "2026-12-19T10:00:00.000Z"),
      makeActivityThread("g-new", opsId, "2026-12-19T08:00:00.000Z", {
        id: "grp-1",
        name: "Manual",
      }),
      makeActivityThread("one-off", opsId, "2026-12-19T07:00:00.000Z"),
    ];
    const sharedCase = makeCase(700, "Shared case");
    const soloCase = makeCase(701, "Solo case");
    const fallByKey = new Map<string, FogBugzThreadFallZuordnung>([
      [`${envId}:g-old`, { fallKey: "fb#700", fall: sharedCase }],
      [`${envId}:g-new`, { fallKey: "fb#700", fall: sharedCase }],
      [`${envId}:c-old`, { fallKey: "fb#700", fall: sharedCase }],
      [`${envId}:c-new`, { fallKey: "fb#700", fall: sharedCase }],
      [`${envId}:one-off`, { fallKey: "fb#701", fall: soloCase }],
    ]);

    const ordered = orderThreadsWithFogBugzCaseFolders(threads, fallByKey, now);
    expect(ordered.map((t) => t.id)).toEqual([
      "c-new",
      "c-old",
      "solo",
      "g-old",
      "g-new",
      "one-off",
    ]);

    const settled1 = makeActivityThread("c-settled-1", opsId, "2026-12-18T10:00:00.000Z");
    const settled2 = makeActivityThread("c-settled-2", opsId, "2026-12-18T09:00:00.000Z");
    const settled3 = makeActivityThread("c-settled-3", opsId, "2026-12-18T08:00:00.000Z");
    const fallWithSettled = new Map<string, FogBugzThreadFallZuordnung>([
      ...fallByKey,
      [`${envId}:c-settled-1`, { fallKey: "fb#700", fall: sharedCase }],
      [`${envId}:c-settled-2`, { fallKey: "fb#700", fall: sharedCase }],
      [`${envId}:c-settled-3`, { fallKey: "fb#700", fall: sharedCase }],
    ]);

    const outlines = buildFogBugzCaseFolderOutlines({
      sections: [
        {
          scope: "idle-recent",
          section: "active",
          threads: ordered as unknown as Parameters<
            typeof buildFogBugzCaseFolderOutlines
          >[0]["sections"][number]["threads"],
        },
        {
          scope: "settled",
          section: "settled",
          threads: [settled1, settled2] as unknown as Parameters<
            typeof buildFogBugzCaseFolderOutlines
          >[0]["sections"][number]["threads"],
        },
      ],
      fallByThreadKey: fallWithSettled,
      toggled: new Set(),
      activeKey: `${envId}:c-new`,
      settledThreads: [settled1, settled2, settled3] as unknown as Parameters<
        typeof buildFogBugzCaseFolderOutlines
      >[0]["settledThreads"],
      now,
    });

    expect(outlines.byId.size).toBe(2);
    const activeFolder = outlines.byThreadKey.get(`${envId}:c-new`);
    expect(activeFolder).toMatchObject({
      fallKey: "fb#700",
      collapsed: false,
      active: true,
      partial: false,
    });
    expect(activeFolder?.members.map((m) => m.id)).toEqual(["c-new", "c-old"]);
    expect(outlines.byThreadKey.get(`${envId}:one-off`)).toBeUndefined();
    expect(outlines.byThreadKey.get(`${envId}:g-new`)).toBeUndefined();

    const settledFolder = outlines.byId.get("fall:settled:fb#700");
    expect(settledFolder).toMatchObject({ collapsed: true, partial: true });
  });
});

describe("applySidebarThreadDrop", () => {
  it("settling a group origin dragged below another group keeps the group below it", () => {
    const groupA = { id: "a", name: "A" };
    const groupB = { id: "b", name: "B" };
    const lifecycle = {
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      snoozedAt: null,
      snoozedUntil: null,
      settledAt: null,
      settledOverride: null,
      unsettledAt: null,
    };
    const b1 = { ...lifecycle, id: "b1", createdAt: "2026-06-02T09:00:00.000Z", group: groupB };
    // Reopened after B formed, then its heading was dragged below B.
    const a1 = {
      ...lifecycle,
      id: "a1",
      createdAt: "2026-06-01T09:00:00.000Z",
      settledOverride: "active" as const,
      unsettledAt: "2026-06-03T09:00:00.000Z",
      activeOrderKey: pinOrderKeyBetween(activeThreadSortKey(b1), null)!,
      activeOrderAt: "2026-06-04T09:00:00.000Z",
      group: groupA,
    };
    const a2 = { ...lifecycle, id: "a2", createdAt: "2026-06-05T09:00:00.000Z", group: groupA };
    expect(sortActiveThreadsByOrderKey([a1, b1, a2]).map((thread) => thread.id)).toEqual([
      "b1",
      "a1",
      "a2",
    ]);

    const settled = applySidebarThreadDrop(a1, "settled", "2026-06-06T09:00:00.000Z");
    expect(
      sortActiveThreadsByOrderKey([b1, a2], undefined, [settled, b1, a2]).map(
        (thread) => thread.id,
      ),
    ).toEqual(["b1", "a2"]);
  });
});

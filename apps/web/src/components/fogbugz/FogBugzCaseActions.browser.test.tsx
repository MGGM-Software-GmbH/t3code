import { EnvironmentId, ProjectId, CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2DispatchCommandError,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type FogBugzCase,
  type FogBugzCaseContextInput,
  type FogBugzCreateThreadInput,
  type FogBugzCaseFilesInput,
  type FogBugzConnectInput,
  type FogBugzConnection,
  type FogBugzProjectLink,
  type FogBugzThreadLink,
  type FogBugzLinkThreadInput,
  FogBugzError,
} from "@t3tools/contracts/fogbugz";
import { type PreviewOpenInput, PreviewTabId } from "@t3tools/contracts/preview";
import { DEFAULT_SERVER_SETTINGS, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";

import {
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { scopeThreadRef, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Compile the lazy chat view before the integrated journeys enter their test timeout.
import "~/components/ChatView";
import { getRouter } from "~/router";
import { __setClientSettingsForTests, persistClientSettingsPatch } from "~/hooks/useSettings";
import { setTheme } from "~/hooks/useTheme";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment as installEnvironment,
  threadWithHistory,
  projectionOf,
  emitThreadShell,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../test/render";
import { fogbugzCasePrompt } from "./fogbugzCaseActions";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { buildSidebarProjectSnapshots } from "~/sidebarProjectGrouping";
import { readProjects } from "~/state/entities";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentCatalog } from "~/connection/catalog";
import { fogbugzEnvironment } from "~/state/fogbugz";

function installFakeEnvironment(...args: Parameters<typeof installEnvironment>) {
  const fixture = installEnvironment(...args);
  // The shared registry outlives a render; each fixture owns its connection state.
  appAtomRegistry.refresh(fogbugzEnvironment.status({ environmentId: ENVIRONMENT_ID, input: {} }));
  appAtomRegistry.refresh(
    fogbugzEnvironment.threadCases({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  return fixture;
}

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { ENVIRONMENT_ID: primaryId, fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    const scopedDriver: FakeDriver = {
      ...fakeDriver,
      connect: (entry) =>
        entry.target.environmentId === primaryId ? fakeDriver.connect(entry) : Effect.never,
    };
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, scopedDriver) };
  },
);
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it("explains unavailable integration features and refreshes compatibility after a FogBugz update", async () => {
  let connection: FogBugzConnection = {
    id: "legacy-connection",
    baseUrl: "https://fogbugz.example/",
    username: "developer@example.test",
    personId: 7,
    personName: "Test Developer",
    authenticated: true,
    capabilities: { projectGroups: false, browserSession: false, caseGit: false },
  };
  let checked = false;
  using _environment = installFakeEnvironment([], {
    [WS_METHODS.fogbugzStatus]: () => Effect.succeed({ connection, projects: [] }),
    [WS_METHODS.fogbugzTest]: () =>
      Effect.sync(() => {
        checked = true;
        connection = {
          ...connection,
          capabilities: { projectGroups: true, browserSession: true, caseGit: true },
        };
        return connection;
      }),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
  });
  await page.viewport(1400, 1000);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/settings/mggm?machine=${ENVIRONMENT_ID}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.className = "h-[1000px] w-[1400px]";
  // AppRoot owns the router for this integrated settings journey.
  await using screen = await render(<AppRoot router={router} />, { container, router: false });
  const compatibility = page.getByRole("status", { name: "FogBugz compatibility" });
  await expect
    .element(page.getByText("Project groups are not supported", { exact: false }))
    .toBeVisible();
  await expect
    .element(page.getByText("Automatic browser sign-in is not supported", { exact: false }))
    .toBeVisible();
  await expect.element(page.getByText("Case-Git is not supported", { exact: false })).toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-compatibility-wide.png" });
  await page.viewport(390, 1000);
  screen.container.className = "h-[1000px] w-[390px]";
  compatibility.element().scrollIntoView();
  await expect.element(compatibility).toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-compatibility-narrow.png" });
  await userEvent.click(page.getByRole("button", { name: "Test connection", exact: true }));
  await expect
    .element(page.getByText("All integration features are supported.", { exact: true }))
    .toBeVisible();
  expect(checked).toBe(true);
  expect(connection.authenticated).toBe(true);
});

it("shows case metadata and acknowledges reactivated threads on wide and narrow screens", async () => {
  using themeStack = new DisposableStack();
  setTheme("mggm-dark");
  themeStack.defer(() => {
    setTheme("system");
  });
  const thread = {
    ...threadWithHistory("linked-case-sidebar", 1),
    title: "Analyze notification handling",
  };
  const item: FogBugzCase = {
    id: 12345,
    title: "Missing notifications after reopening a case",
    projectId: 12,
    projectName: "OPS MGGM",
    status: "1 ToDo",
    open: true,
    assignedTo: 7,
    assignedToName: "Test User",
    priority: "High",
    priorityId: 1,
    categoryId: 1,
    categoryName: "Bug",
    categoryIconType: 1,
    notifiedAt: null,
    updatedAt: null,
  };
  const reactivatedAt = DateTime.makeUnsafe("2026-10-31T10:00:00.000Z");
  const reactivatedThread = {
    ...threadWithHistory("reactivated-case", 1),
    title: "#43 Investigate reopened case",
    lifecycle: {
      unsettledReason: "fogbugz-reactivated" as const,
      unsettledAt: reactivatedAt,
      settledOverride: "active" as const,
    },
  };
  const visits: { threadId: ThreadId; visitedAt: string }[] = [];
  const lifecycle = { settledAt: reactivatedAt, settledOverride: "settled" as const };
  const linked = { ...threadWithHistory("settled-case", 1), lifecycle };
  const ordinary = { ...threadWithHistory("settled-thread", 1), lifecycle };
  const settledCase = { ...item, id: 12346, title: "Incorrect delivery date" };
  using _environment = installFakeEnvironment([thread, reactivatedThread, linked, ordinary], {
    [WS_METHODS.fogbugzThreadCases]: () =>
      Effect.succeed([
        { threadId: thread.id, case: item },
        { threadId: linked.id, case: settledCase },
      ]),
    [WS_METHODS.fogbugzThread]: () => Effect.succeed(null),
    [WS_METHODS.fogbugzStatus]: () => Effect.succeed({ connection: null, projects: [] }),
    [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (input: {
      type: string;
      threadId: ThreadId;
      visitedAt: string;
    }) => {
      if (input.type === "thread.visit") {
        visits.push(input);
        if (input.threadId === reactivatedThread.id) {
          return Effect.promise(() =>
            emitThreadShell({
              ...reactivatedThread,
              lifecycle: {
                ...reactivatedThread.lifecycle,
                lastVisitedAt: DateTime.makeUnsafe(input.visitedAt),
              },
            }),
          ).pipe(Effect.as({ sequence: 1, storedEvents: [] }));
        }
      }
      return Effect.succeed({ sequence: 1, storedEvents: [] });
    },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    mggmThreadSidebarEnabled: true,
    panelAnimationDurationMs: 0,
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.className = "h-[900px] w-[1400px]";
  // AppRoot owns the router in this integrated client scenario.
  await using screen = await render(<AppRoot router={router} />, { container, router: false });
  await expect.element(screen.getByText("OPS MGGM", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Prio 1", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("ToDo", { exact: true })).toBeVisible();
  await expect.element(screen.getByLabelText("Bug", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("# 12345", { exact: true })).toBeVisible();
  const defaultActiveRow = screen.getByTestId("sidebar-row-card").filter({ hasText: thread.title });
  await expect.element(defaultActiveRow.getByText(thread.title, { exact: true })).toBeVisible();
  await expect.element(screen.getByText(item.title, { exact: true })).not.toBeInTheDocument();
  const settledShelf = screen.getByTestId("sidebar-settled-shelf-toggle");
  if (settledShelf.element().getAttribute("aria-expanded") === "false") {
    await userEvent.click(settledShelf);
  }
  const defaultCaseRow = screen.getByRole("button", { name: new RegExp(linked.title) });
  const ordinaryRow = screen.getByRole("button", { name: new RegExp(ordinary.title) });
  await expect.element(defaultCaseRow.getByText("# 12346", { exact: true })).toBeVisible();
  await expect.element(defaultCaseRow.getByText(linked.title, { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText(settledCase.title, { exact: true }))
    .not.toBeInTheDocument();
  expect(defaultCaseRow.element().getBoundingClientRect().height).toBe(
    ordinaryRow.element().getBoundingClientRect().height,
  );
  const searchInput = screen.getByRole("combobox", { name: "Search threads", exact: true });
  await userEvent.fill(searchInput, "Analyze notification");
  const defaultSearchRow = screen.getByRole("option", { name: new RegExp(thread.title) });
  await expect.element(defaultSearchRow.getByText(thread.title, { exact: true })).toBeVisible();
  await expect.element(defaultSearchRow.getByText("# 12345", { exact: true })).toBeVisible();
  await act(() =>
    persistClientSettingsPatch(
      { mggmFogBugzFalltitelAlsThreadnameErzwingen: true },
      async () => {},
    ),
  );
  const enforcedSearchRow = screen.getByRole("option", { name: new RegExp(item.title) });
  await expect.element(enforcedSearchRow.getByText(item.title, { exact: true })).toBeVisible();
  await userEvent.clear(searchInput);
  const activeRow = screen.getByTestId("sidebar-row-card").filter({ hasText: item.title });
  await expect.element(activeRow.getByText(item.title, { exact: true })).toBeVisible();
  const caseRow = screen.getByRole("button", { name: new RegExp(settledCase.title) });
  await expect.element(caseRow.getByText("# 12346", { exact: true })).toBeVisible();
  await expect.element(caseRow.getByText(settledCase.title, { exact: true })).toBeVisible();
  expect(caseRow.element().getBoundingClientRect().height).toBe(
    ordinaryRow.element().getBoundingClientRect().height,
  );
  await emitThreadShell({
    ...thread,
    titleRegeneration: { requestId: CommandId.make("regen-1"), startedAt: reactivatedAt },
  });
  await expect.element(activeRow.getByText("Regenerating title")).not.toBeInTheDocument();
  await act(() =>
    persistClientSettingsPatch(
      { mggmFogBugzFalltitelAlsThreadnameErzwingen: false },
      async () => {},
    ),
  );
  await expect.element(defaultActiveRow.getByText(thread.title, { exact: true })).toBeVisible();
  await expect.element(defaultActiveRow.getByText("Regenerating title")).toBeInTheDocument();
  await expect.element(defaultCaseRow.getByText(linked.title, { exact: true })).toBeVisible();
  await emitThreadShell({ ...thread, titleRegeneration: null });
  await userEvent.click(screen.getByTestId("sidebar-idle-projects-shelf-toggle"));
  await userEvent.click(screen.getByTestId("sidebar-idle-project-toggle"));
  await expect.element(screen.getByText("Reactivated", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Dismiss Reactivated notification" }))
    .toHaveClass("text-warning-foreground");
  const idleProjectCaseCard = screen
    .getByTestId("sidebar-row-card")
    .filter({ hasText: thread.title });
  const idleProjectCaseCardEl = idleProjectCaseCard.element() as HTMLElement;
  const idleProjectMetaEl = idleProjectCaseCardEl.querySelector<HTMLElement>(
    '[data-testid="fogbugz-thread-metadata"]',
  );
  expect(idleProjectMetaEl).not.toBeNull();
  const idleProjectCardRect = idleProjectCaseCardEl.getBoundingClientRect();
  const idleProjectMetaRect = idleProjectMetaEl!.getBoundingClientRect();
  expect(idleProjectCardRect.height).toBeLessThanOrEqual(64);
  expect(idleProjectMetaRect.height).toBeLessThanOrEqual(24);
  const idleProjectAgeEl = idleProjectCaseCard.getByText(/\d+[dmy]|just now/i).element();
  expect(idleProjectMetaEl!.contains(idleProjectAgeEl)).toBe(true);
  const idleProjectStatusRect = idleProjectCaseCard
    .getByText("ToDo", { exact: true })
    .element()
    .getBoundingClientRect();
  const idleProjectAgeRect = idleProjectAgeEl.getBoundingClientRect();
  expect(idleProjectAgeRect.left).toBeGreaterThanOrEqual(idleProjectStatusRect.right - 1);
  expect(idleProjectAgeRect.top).toBeGreaterThanOrEqual(idleProjectMetaRect.top - 2);
  expect(idleProjectAgeRect.bottom).toBeLessThanOrEqual(idleProjectMetaRect.bottom + 2);
  await page.screenshot({ path: ".t3/fogbugz-thread-wide.png" });
  await page.viewport(390, 900);
  screen.container.className = "h-[900px] w-[390px]";
  await userEvent.click(page.getByRole("button", { name: "Toggle main sidebar", exact: true }));
  await expect.element(page.getByText("Prio 1", { exact: true })).toBeVisible();
  await expect.element(page.getByText("# 12345", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("dialog")).toHaveStyle({ opacity: "1" });
  await expect.element(page.getByText("Reactivated", { exact: true })).toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-thread-narrow.png" });
  await userEvent.click(page.getByRole("button", { name: "Dismiss Reactivated notification" }));
  await expect.element(page.getByText("Reactivated", { exact: true })).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(visits).toContainEqual(
      expect.objectContaining({
        threadId: reactivatedThread.id,
        visitedAt: DateTime.formatIso(reactivatedAt),
      }),
    ),
  );
});

it("shows a case linked by an agent while thread details are open", async () => {
  const thread = threadWithHistory("agent-case-link", 1);
  let linked: typeof FogBugzThreadLink.Type | null = null;
  let pushRefresh: ((revision: number) => void) | undefined;
  using _environment = installFakeEnvironment([thread], {
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: "connection",
          baseUrl: "https://fogbugz.example/",
          username: "test@example.test",
          personId: 7,
          personName: "Test User",
          authenticated: true,
          capabilities: { projectGroups: true, browserSession: true, caseGit: false },
        },
        projects: [],
      }),
    [WS_METHODS.fogbugzThread]: () => Effect.succeed(linked),
    [WS_METHODS.fogbugzThreadCases]: () => Effect.succeed([]),
    [WS_METHODS.fogbugzSubscribeThreadLinkRefreshes]: () =>
      Stream.unwrap(
        Effect.map(Queue.unbounded<number>(), (queue) => {
          pushRefresh = (revision) => {
            Queue.offerUnsafe(queue, revision);
          };
          return Stream.fromQueue(queue);
        }),
      ),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  using _timers = fakeTimers();
  // AppRoot owns the live thread and its details panel.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const title = screen.getByText("#54231: Assigned case", { exact: true });
  await expect
    .element(screen.getByRole("button", { name: "Link FogBugz case", exact: true }))
    .toBeVisible();
  expect(title.query()).toBeNull();
  linked = {
    threadId: thread.id,
    projectId: ProjectId.make("project-render"),
    caseId: 54231,
    title: "Assigned case",
    url: "https://fogbugz.example/default.asp?ixBug=54231",
  };
  await vi.waitFor(() => expect(pushRefresh).toBeTypeOf("function"));
  pushRefresh!(1);
  await expect.element(title).toBeVisible();
});

it("refreshes thread and threadCases from the pushed thread-case stream without 30-second client polling", async () => {
  const thread = threadWithHistory("pushed-thread-case-refresh", 1);
  let threadCalls = 0;
  let threadCasesCalls = 0;
  let linkedTitle = "Initial title";
  let pushCaseRefresh: ((revision: number) => void) | undefined;
  using _environment = installFakeEnvironment([thread], {
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: "connection",
          baseUrl: "https://fogbugz.example/",
          username: "test@example.test",
          personId: 7,
          personName: "Test User",
          authenticated: true,
          capabilities: { projectGroups: true, browserSession: true, caseGit: false },
        },
        projects: [],
      }),
    [WS_METHODS.fogbugzThread]: () => {
      threadCalls += 1;
      return Effect.succeed({
        threadId: thread.id,
        projectId: ProjectId.make("project-render"),
        caseId: 54232,
        title: linkedTitle,
        url: "https://fogbugz.example/default.asp?ixBug=54232",
      });
    },
    [WS_METHODS.fogbugzThreadCases]: () => {
      threadCasesCalls += 1;
      return Effect.succeed([]);
    },
    [WS_METHODS.fogbugzSubscribeThreadCaseRefreshes]: () =>
      Stream.unwrap(
        Effect.map(Queue.unbounded<number>(), (queue) => {
          pushCaseRefresh = (revision) => {
            Queue.offerUnsafe(queue, revision);
          };
          return Stream.fromQueue(queue);
        }),
      ),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  using _timers = fakeTimers();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(screen.getByText("#54232: Initial title", { exact: true })).toBeVisible();
  await vi.waitFor(() => {
    expect(pushCaseRefresh).toBeTypeOf("function");
    expect(threadCalls).toBeGreaterThanOrEqual(1);
    expect(threadCasesCalls).toBeGreaterThanOrEqual(1);
  });
  const initialThreadCalls = threadCalls;
  const initialThreadCasesCalls = threadCasesCalls;

  await vi.advanceTimersByTimeAsync(90_000);
  expect(threadCalls).toBe(initialThreadCalls);
  expect(threadCasesCalls).toBe(initialThreadCasesCalls);

  linkedTitle = "Updated via SSE";
  pushCaseRefresh!(1);
  await expect.element(screen.getByText("#54232: Updated via SSE", { exact: true })).toBeVisible();
  expect(threadCalls).toBeGreaterThan(initialThreadCalls);
  expect(threadCasesCalls).toBeGreaterThan(initialThreadCasesCalls);
});

it("links, opens and unlinks a case without a project mapping on wide and narrow screens", async () => {
  using themeStack = new DisposableStack();
  setTheme("mggm-dark");
  themeStack.defer(() => {
    setTheme("system");
  });
  const thread = threadWithHistory("case-details-actions", 1);
  let linked: typeof FogBugzThreadLink.Type | null = null;
  const opened: Array<PreviewOpenInput["url"]> = [];
  const otherThread = threadWithHistory("case-details-other", 1);
  using _environment = installFakeEnvironment([thread, otherThread], {
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: "connection",
          baseUrl: "http://fogbugz.test/",
          username: "test@example.com",
          personId: 7,
          personName: "Test User",
          authenticated: true,
        },
        projects: [],
      }),
    [WS_METHODS.fogbugzThread]: (input: { threadId: ThreadId }) =>
      Effect.succeed(input.threadId === thread.id ? linked : null),
    [WS_METHODS.fogbugzThreadCases]: () => Effect.succeed([]),
    [WS_METHODS.fogbugzLinkThread]: (input: typeof FogBugzLinkThreadInput.Type) => {
      if (!("caseId" in input)) throw new Error("Expected a link from the thread settings");
      if (input.caseId === 999) {
        return Effect.fail(new FogBugzError({ code: "access" }));
      }
      linked =
        input.caseId === null
          ? null
          : {
              threadId: thread.id,
              projectId: ProjectId.make("project-render"),
              caseId: input.caseId,
              title: "Investigate the assigned case",
              url: `http://fogbugz.test/default.asp?${input.caseId}`,
            };
      return Effect.void;
    },
    [WS_METHODS.fogbugzOpenCase]: (input: PreviewOpenInput) => {
      opened.push(input.url);
      return Effect.succeed({
        threadId: thread.id,
        tabId: PreviewTabId.make("case-details-browser"),
        navStatus: { _tag: "Success", url: input.url, title: "FogBugz case" },
        canGoBack: false,
        canGoForward: false,
        updatedAt: "2026-10-31T10:00:00.000Z",
      });
    },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.className = "h-[900px] w-[1400px]";
  // AppRoot owns routing for this integrated thread-details journey.
  await using screen = await render(<AppRoot router={router} />, { container, router: false });
  const linkButton = page.getByRole("button", { name: "Link FogBugz case", exact: true });
  await expect.element(linkButton).toBeVisible();
  expect(linkButton.element().textContent?.trim()).toBe("");
  expect(linkButton.element().closest("[data-thread-details-card]")).not.toBeNull();
  const fogbugzHeading = page.getByRole("heading", { name: "FogBugz", exact: true }).element();
  const headingRect = fogbugzHeading.getBoundingClientRect();
  const linkRect = linkButton.element().getBoundingClientRect();
  const linkRightInset =
    linkButton.element().closest("section")!.getBoundingClientRect().right - linkRect.right;
  expect(
    Math.abs(headingRect.top + headingRect.height / 2 - (linkRect.top + linkRect.height / 2)),
  ).toBeLessThanOrEqual(2);
  await userEvent.hover(linkButton);
  await expect.element(page.getByText("Link FogBugz case", { exact: true })).toBeVisible();
  const userBubbleText = screen.container.querySelector<HTMLElement>(
    "[data-user-message-bubble] .user-message-markdown",
  )!;
  const composerEditor = page.getByTestId("composer-editor").element();
  expect(getComputedStyle(userBubbleText).color).toBe(getComputedStyle(composerEditor).color);
  await page.screenshot({ path: ".t3/fogbugz-details-unlinked-wide.png" });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  useRightPanelStore.getState().toggleVisibility(threadRef);
  await expect.element(page.getByText("Fogbugz-Cases", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("Fogbugz-Cases", { exact: true }).element().parentElement!)
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("C");
  await expect.element(page.getByRole("heading", { name: "Open a surface" })).toBeVisible();
  useRightPanelStore.getState().toggleVisibility(threadRef);
  await expect.element(linkButton).toBeVisible();
  await userEvent.click(linkButton);
  await userEvent.fill(page.getByRole("spinbutton", { name: "FogBugz case number" }), "999");
  await userEvent.click(page.getByRole("button", { name: "Link case", exact: true }));
  await expect
    .element(
      page.getByRole("alert").filter({ hasText: new FogBugzError({ code: "access" }).message }),
    )
    .toBeVisible();
  expect(linked).toBeNull();
  await userEvent.fill(page.getByRole("spinbutton", { name: "FogBugz case number" }), "42");
  await userEvent.click(page.getByRole("button", { name: "Link case", exact: true }));
  await expect
    .element(page.getByRole("button", { name: "Open FogBugz case", exact: true }))
    .toBeVisible();
  expect(opened).toEqual([]);
  useRightPanelStore.getState().toggleVisibility(threadRef);
  await userEvent.click(page.getByRole("button", { name: "Add panel surface" }));
  await expect.element(page.getByRole("menuitem", { name: /Fogbugz-Cases/ })).toBeDisabled();
  await expect.element(page.getByRole("menuitem", { name: /FogBugz-Case-Git/ })).toBeEnabled();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(page.getByRole("button", { name: "Toggle thread details panel" }));
  const openButton = page.getByRole("button", { name: "Open FogBugz case", exact: true });
  const unlinkButton = page.getByRole("button", { name: "Unlink FogBugz case", exact: true });
  await expect.element(openButton).toBeVisible();
  await expect.element(unlinkButton).toBeVisible();
  await expect
    .element(page.getByRole("dialog", { name: "Thread details", exact: true }))
    .toHaveStyle({ opacity: "1" });
  expect(unlinkButton.element().textContent?.trim()).toBe("");
  const openRect = openButton.element().getBoundingClientRect();
  const unlinkRect = unlinkButton.element().getBoundingClientRect();
  const unlinkRightInset =
    unlinkButton.element().closest("section")!.getBoundingClientRect().right - unlinkRect.right;
  expect(
    Math.abs(openRect.top + openRect.height / 2 - (unlinkRect.top + unlinkRect.height / 2)),
  ).toBeLessThanOrEqual(2);
  expect(unlinkRect.left).toBeGreaterThanOrEqual(openRect.right - 1);
  expect(Math.abs(unlinkRightInset - linkRightInset)).toBeLessThanOrEqual(2);
  await page.screenshot({ path: ".t3/fogbugz-details-wide.png" });
  await userEvent.hover(unlinkButton);
  await expect.element(page.getByText("Unlink FogBugz case", { exact: true })).toBeVisible();
  await userEvent.click(unlinkButton);
  const confirmDialog = page.getByRole("alertdialog");
  await expect.element(confirmDialog).toBeVisible();
  await expect.element(page.getByText("Unlink FogBugz case #42?", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("You can link a FogBugz case again at any time.", { exact: true }))
    .toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-details-unlink-confirm.png" });
  await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
  await expect.element(confirmDialog).not.toBeInTheDocument();
  expect(linked).toMatchObject({ caseId: 42 });
  await expect.element(openButton).toBeVisible();
  await userEvent.click(openButton);
  await vi.waitFor(() => expect(opened).toEqual(["http://fogbugz.test/default.asp?42"]));
  // Opening the case preview in the right panel closes the thread details popover automatically.
  await expect.element(openButton).not.toBeInTheDocument();

  useRightPanelStore.getState().close(threadRef);
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: otherThread.id },
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: thread.id },
  });
  await expect.element(openButton).toBeVisible();
  expect(opened).toHaveLength(1);
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).isOpen,
  ).toBe(false);

  await page.viewport(390, 900);
  screen.container.className = "h-[900px] w-[390px]";
  await userEvent.click(page.getByRole("button", { name: "Toggle thread details panel" }));
  await expect.element(openButton).toBeVisible();
  await expect.element(unlinkButton).toBeVisible();
  await expect
    .element(page.getByRole("dialog", { name: "Thread details", exact: true }))
    .toHaveStyle({ opacity: "1" });
  expect(unlinkButton.element().textContent?.trim()).toBe("");
  const narrowOpenRect = openButton.element().getBoundingClientRect();
  const narrowUnlinkRect = unlinkButton.element().getBoundingClientRect();
  expect(
    Math.abs(
      narrowOpenRect.top +
        narrowOpenRect.height / 2 -
        (narrowUnlinkRect.top + narrowUnlinkRect.height / 2),
    ),
  ).toBeLessThanOrEqual(2);
  expect(narrowUnlinkRect.left).toBeGreaterThanOrEqual(narrowOpenRect.right - 1);
  await page.screenshot({ path: ".t3/fogbugz-details-narrow.png" });
  await userEvent.click(unlinkButton);
  await expect.element(confirmDialog).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Confirm", exact: true }));
  await expect.element(confirmDialog).not.toBeInTheDocument();
  await vi.waitFor(() => expect(linked).toBeNull());
  await expect.element(linkButton).toBeVisible();
  await userEvent.click(linkButton);
  await expect.element(page.getByRole("spinbutton", { name: "FogBugz case number" })).toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-details-link-narrow.png" });
  await userEvent.keyboard("{Escape}");
  useRightPanelStore.getState().toggleVisibility(threadRef);
  await userEvent.click(page.getByRole("button", { name: "Add panel surface" }));
  await expect.element(page.getByRole("menuitem", { name: /Fogbugz-Cases/ })).toBeDisabled();
  await page.screenshot({ path: ".t3/fogbugz-surface-disabled-narrow.png" });
});

it("saves an alternate FogBugz address without asking for the password again", async () => {
  let connection: FogBugzConnection = {
    id: "connection",
    baseUrl: "http://127.0.0.1:18080/",
    username: "test@example.com",
    personId: 7,
    personName: "Test User",
    authenticated: true,
  };
  const testedUrls: string[] = [];
  const saved: (typeof FogBugzConnectInput.Type)[] = [];
  using _environment = installFakeEnvironment([], {
    [WS_METHODS.fogbugzStatus]: () => Effect.succeed({ connection, projects: [] }),
    [WS_METHODS.fogbugzTest]: () =>
      Effect.sync(() => {
        testedUrls.push(connection.baseUrl);
        return connection;
      }),
    [WS_METHODS.fogbugzConnect]: (input: typeof FogBugzConnectInput.Type) => {
      if (input.baseUrl.includes("unreachable")) {
        return Effect.fail(new FogBugzError({ code: "authentication" }));
      }
      saved.push(input);
      connection = {
        ...connection,
        baseUrl: new URL(input.baseUrl).href,
        username: input.username,
      };
      return Effect.succeed(connection);
    },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/settings/mggm?machine=${ENVIRONMENT_ID}`] }),
  );
  await router.load();
  // AppRoot owns the settings route and connection mutation pipeline.
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  const url = page.getByRole("textbox", { name: "FogBugz base URL" });
  const test = page.getByRole("button", { name: "Test connection" });
  await expect.element(url).toHaveValue(connection.baseUrl);
  await userEvent.click(test);
  await vi.waitFor(() => expect(testedUrls).toEqual(["http://127.0.0.1:18080/"]));
  await userEvent.fill(url, "http://192.168.2.159:18080/");
  await expect
    .element(page.getByText("Unsaved connection changes. Save changes to apply and verify them."))
    .toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-unsaved-wide.png" });
  await page.viewport(390, 900);
  await page.screenshot({ path: ".t3/fogbugz-unsaved-narrow.png" });
  await expect.element(test).toBeDisabled();
  await expect.element(page.getByText("Connection verified: Test User.")).not.toBeInTheDocument();
  await userEvent.fill(url, "http://127.0.0.1:18080/");
  await expect.element(test).toBeEnabled();
  await userEvent.fill(url, "https://unreachable.example/");
  const password = page.getByLabelText("FogBugz password");
  await expect.element(password).toHaveValue("");
  await expect.element(page.getByRole("button", { name: "Save changes" })).toBeEnabled();
  await userEvent.click(page.getByRole("button", { name: "Save changes" }));
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(new FogBugzError({ code: "authentication" }).message);
  await expect.element(test).toBeDisabled();
  await userEvent.fill(url, "http://192.168.2.159:18080");
  await userEvent.click(page.getByRole("button", { name: "Save changes" }));
  await expect.element(page.getByText("Connected as Test User.")).toBeVisible();
  expect(saved).toEqual([
    {
      baseUrl: "http://192.168.2.159:18080",
      username: "test@example.com",
      password: "",
    },
  ]);
  await expect.element(test).toBeEnabled();
  await userEvent.click(test);
  await vi.waitFor(() =>
    expect(testedUrls).toEqual(["http://127.0.0.1:18080/", "http://192.168.2.159:18080/"]),
  );
  await userEvent.fill(page.getByRole("textbox", { name: "FogBugz account" }), "other@example.com");
  await expect.element(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await expect
    .element(page.getByText("Enter your password to save these connection changes."))
    .toBeVisible();
});

it("saves global and project FogBugz automation choices", async () => {
  const patches: ServerSettingsPatch[] = [];
  using _environment = installFakeEnvironment([], {
    [WS_METHODS.fogbugzStatus]: () => Effect.succeed({ connection: null, projects: [] }),
    [WS_METHODS.serverUpdateSettings]: ({ patch }: { patch: ServerSettingsPatch }) =>
      Effect.sync(() => {
        patches.push(patch);
        return applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, patch);
      }),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({
      initialEntries: [`/settings/mggm?machine=${ENVIRONMENT_ID}`],
    }),
  );
  await router.load();
  const container = document.createElement("div");
  container.className = "h-[900px] w-[1400px]";
  // AppRoot owns the router in this integrated client scenario.
  await using screen = await render(<AppRoot router={router} />, { container, router: false });
  const autoLinkSwitch = page.getByRole("switch", { name: "Auto-Link Single Case Reference" });
  await expect.element(autoLinkSwitch).toBeVisible();
  await expect.element(autoLinkSwitch).toBeChecked();
  await userEvent.click(autoLinkSwitch);
  await vi.waitFor(() =>
    expect(patches).toContainEqual(expect.objectContaining({ fogbugzAutoLink: false })),
  );
  await expect.element(page.getByRole("combobox", { name: "Auto-Settle on" })).toBeVisible();
  await expect
    .element(page.getByRole("combobox", { name: "Auto-Analyze New Cases" }))
    .toBeVisible();
  await userEvent.click(page.getByRole("combobox", { name: "Auto-Analyze New Cases" }));
  await userEvent.click(page.getByRole("option", { name: "Only initial event", exact: true }));
  await vi.waitFor(() =>
    expect(patches).toContainEqual(expect.objectContaining({ fogbugzAutoAnalyze: "initial" })),
  );
  const globalDirectoryInput = page.getByRole("textbox", { name: "Case-Git checkout folder" });
  await expect.element(globalDirectoryInput).toBeVisible();
  const patchCountBeforeInvalid = patches.length;
  await userEvent.fill(globalDirectoryInput, "docs/.git");
  await userEvent.tab();
  await expect
    .element(page.getByText("Use an empty value or a directory path", { exact: false }))
    .toBeVisible();
  await expect.element(globalDirectoryInput).toHaveValue("docs/.git");
  expect(patches).toHaveLength(patchCountBeforeInvalid);
  await userEvent.click(globalDirectoryInput);
  await userEvent.keyboard("{Escape}");
  await expect.element(globalDirectoryInput).toHaveValue("");
  await expect
    .element(page.getByText("Use an empty value or a directory path", { exact: false }))
    .not.toBeInTheDocument();
  await userEvent.fill(globalDirectoryInput, "docs/cases");
  await userEvent.tab();
  await vi.waitFor(() =>
    expect(patches).toContainEqual(
      expect.objectContaining({ fogbugzCaseGitDirectory: "docs/cases" }),
    ),
  );
  await page.screenshot({ path: ".t3/fogbugz-settings-wide.png" });
  await page.viewport(390, 900);
  screen.container.className = "h-[900px] w-[390px]";
  await expect
    .element(page.getByRole("combobox", { name: "Auto-Analyze New Cases" }))
    .toBeVisible();
  page.getByRole("switch", { name: "Auto-Link Single Case Reference" }).element().scrollIntoView();
  await page.screenshot({ path: ".t3/fogbugz-settings-narrow.png" });
  const projectKey = buildSidebarProjectSnapshots({
    projects: readProjects(),
    settings: DEFAULT_CLIENT_SETTINGS,
    primaryEnvironmentId: ENVIRONMENT_ID,
    resolveEnvironmentLabel: () => "Test",
  })[0]!.projectKey;
  await router.navigate({
    to: "/settings/projects",
    search: { machine: ENVIRONMENT_ID, project: projectKey },
  });
  await expect
    .element(page.getByRole("switch", { name: "Auto-Link Single Case Reference" }))
    .toBeVisible();
  await expect.element(page.getByRole("combobox", { name: "Auto-Settle on" })).toBeVisible();
  page.getByRole("combobox", { name: "Auto-Settle on" }).element().scrollIntoView();
  const directoryInput = page.getByRole("textbox", { name: "Case-Git checkout folder" });
  await userEvent.fill(directoryInput, "docs/case-artifacts");
  await userEvent.tab();
  await vi.waitFor(() =>
    expect(patches).toContainEqual(
      expect.objectContaining({
        projectSettingsOverrides: expect.objectContaining({
          [ProjectId.make("project-render")]: expect.objectContaining({
            fogbugzCaseGitDirectory: "docs/case-artifacts",
          }),
        }),
      }),
    ),
  );
  await userEvent.click(page.getByRole("combobox", { name: "Auto-Settle on" }));
  await userEvent.click(page.getByRole("option", { name: "On closed", exact: true }));
  await vi.waitFor(() =>
    expect(patches).toContainEqual(
      expect.objectContaining({
        projectSettingsOverrides: expect.objectContaining({
          [ProjectId.make("project-render")]: expect.objectContaining({
            fogbugzAutoSettle: "closed",
          }),
        }),
      }),
    ),
  );
  page
    .getByRole("combobox", { name: "Auto-Settle on" })
    .element()
    .closest("section")
    ?.scrollIntoView();
  await page.screenshot({ path: ".t3/fogbugz-project-settings-narrow.png" });
  await page.viewport(1400, 900);
  screen.container.className = "h-[900px] w-[1400px]";
  page
    .getByRole("combobox", { name: "Auto-Settle on" })
    .element()
    .closest("section")
    ?.scrollIntoView();
  await page.screenshot({ path: ".t3/fogbugz-project-settings-wide.png" });
});

it("selects an optional project area, preserves it on navigation, and clears it for groups", async () => {
  type ProjectLink = typeof FogBugzProjectLink.Type;
  let selected: ProjectLink | null = null;
  let areasUnavailable = true;
  const saved: ProjectLink[] = [];
  using _environment = installFakeEnvironment([], {
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: "areas",
          baseUrl: "https://fogbugz.example/",
          username: "test@example.test",
          personId: 7,
          personName: "Test User",
          authenticated: true,
        },
        projects: selected ? [selected] : [],
      }),
    [WS_METHODS.fogbugzProjects]: () =>
      Effect.succeed([
        { id: 12, name: "OPS", groups: [{ id: 3, name: "MGGM" }] },
        { id: 13, name: "OMS", groups: [{ id: 3, name: "MGGM" }] },
      ]),
    [WS_METHODS.fogbugzAreas]: ({ fogbugzProjectId }: { fogbugzProjectId: number }) =>
      areasUnavailable
        ? Effect.fail(new FogBugzError({ code: "network" }))
        : Effect.succeed(
            fogbugzProjectId === 12
              ? [
                  { id: 1, name: "General" },
                  { id: 2, name: "Support" },
                ]
              : [{ id: 3, name: "Development" }],
          ),
    [WS_METHODS.fogbugzLinkProject]: (input: ProjectLink) =>
      Effect.sync(() => {
        selected = input;
        saved.push(input);
      }),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
  });
  await page.viewport(1400, 1000);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/settings/projects"] }));
  await router.load();
  const container = document.createElement("div");
  container.className = "h-[1000px] w-[1400px]";
  // AppRoot owns the router for the project mapping journey.
  await using screen = await render(<AppRoot router={router} />, { container, router: false });
  await vi.waitFor(() => expect(readProjects().length).toBeGreaterThan(0));
  const projectKey = buildSidebarProjectSnapshots({
    projects: readProjects(),
    settings: DEFAULT_CLIENT_SETTINGS,
    primaryEnvironmentId: ENVIRONMENT_ID,
    resolveEnvironmentLabel: () => "Test",
  })[0]!.projectKey;
  await router.navigate({
    to: "/settings/projects",
    search: { machine: ENVIRONMENT_ID, project: projectKey },
  });
  const project = page.getByRole("combobox", { name: /FogBugz project/ });
  const area = page.getByRole("combobox", { name: /FogBugz area/ });
  await page.screenshot({ path: ".t3/fogbugz-area-unlinked.png" });
  await expect.element(project).toBeVisible();
  await expect.element(area).not.toBeInTheDocument();
  await userEvent.click(project);
  await userEvent.click(page.getByRole("option", { name: "OPS", exact: true }));
  await expect
    .element(page.getByText(new FogBugzError({ code: "network" }).message, { exact: false }))
    .toBeVisible();
  await expect.element(area).toBeDisabled();
  areasUnavailable = false;
  await userEvent.click(page.getByRole("button", { name: "Retry", exact: true }));
  await expect.element(area).toBeEnabled();
  await expect.element(area).toHaveTextContent("All areas");
  await userEvent.click(area);
  await userEvent.click(page.getByRole("option", { name: "Support", exact: true }));
  await expect.element(area).toHaveTextContent("Support");
  expect(saved.at(-1)).toMatchObject({
    fogbugzProjectId: 12,
    fogbugzProjectGroupId: null,
    fogbugzAreaId: 2,
  });
  area.element().closest("section")?.scrollIntoView();
  await page.screenshot({ path: ".t3/fogbugz-area-wide.png" });
  await page.viewport(390, 1000);
  screen.container.className = "h-[1000px] w-[390px]";
  area.element().closest("[data-slot=settings-row]")?.scrollIntoView({ block: "center" });
  await expect.element(area).toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-area-narrow.png" });
  await router.navigate({ to: "/settings/mggm" });
  await router.navigate({
    to: "/settings/projects",
    search: { machine: ENVIRONMENT_ID, project: projectKey },
  });
  await expect.element(area).toHaveTextContent("Support");
  await userEvent.click(area);
  await userEvent.click(page.getByRole("option", { name: "All areas", exact: true }));
  await expect.element(area).toHaveTextContent("All areas");
  expect(saved.at(-1)?.fogbugzAreaId).toBeNull();
  await userEvent.click(area);
  await userEvent.click(page.getByRole("option", { name: "Support", exact: true }));
  await userEvent.click(project);
  await userEvent.click(page.getByRole("option", { name: "Group: MGGM", exact: true }));
  await expect.element(area).not.toBeInTheDocument();
  expect(saved.at(-1)).toMatchObject({
    fogbugzProjectId: null,
    fogbugzProjectGroupId: 3,
    fogbugzAreaId: null,
  });
  await userEvent.click(project);
  await userEvent.click(page.getByRole("option", { name: "OMS", exact: true }));
  await expect.element(area).toHaveTextContent("All areas");
  await userEvent.click(area);
  await expect
    .element(page.getByRole("option", { name: "Development", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("option", { name: "Support", exact: true }))
    .not.toBeInTheDocument();
  await userEvent.click(page.getByRole("option", { name: "All areas", exact: true }));
  await userEvent.click(project);
  await userEvent.click(page.getByRole("option", { name: "Not linked", exact: true }));
  await expect.element(area).not.toBeInTheDocument();
});

it.each([
  { width: 1400, height: 900 },
  { width: 390, height: 844 },
])(
  "opens case Git through thread details and reads files from its own checkout at $width px",
  async ({ width, height }) => {
    const thread = threadWithHistory(`case-git-panel-${width}`, 0);
    const projectId = ProjectId.make("project-render");
    const cwd = `/case-files/connection/7/42/${thread.id}/repo`;
    let unavailable = true;
    let failing = true;
    const files = new Set(["PRP.md"]);
    let createdFolder = false;
    const readRoots: string[] = [];
    using _environment = installFakeEnvironment([thread], {
      [WS_METHODS.fogbugzStatus]: () =>
        Effect.succeed({
          connection: {
            id: "connection",
            baseUrl: "https://fogbugz.example/",
            username: "test@example.com",
            personId: 7,
            personName: "Test User",
            authenticated: true,
          },
          projects: [{ projectId, fogbugzProjectId: 12, fogbugzProjectGroupId: null }],
        }),
      [WS_METHODS.fogbugzThread]: () =>
        Effect.succeed({
          threadId: thread.id,
          projectId,
          caseId: 42,
          title: "Case files",
          url: "https://fogbugz.example/default.asp?42",
          caseGitEnabled: true,
        }),
      [WS_METHODS.fogbugzEnsureCaseGit]: () =>
        unavailable
          ? Effect.fail(new FogBugzError({ code: "case_git_unavailable" }))
          : failing
            ? Effect.fail(new FogBugzError({ code: "case_git" }))
            : Effect.succeed({
                caseId: 42,
                repositoryId: "fixture",
                cwd,
                canWrite: true,
                syncIssue:
                  "Local and remote commits conflict. The working tree has been preserved.",
              }),
      [WS_METHODS.projectsListEntries]: (input: { cwd: string }) =>
        Effect.sync(() => {
          return {
            entries:
              input.cwd === cwd
                ? [
                    ...Array.from(files, (path) => ({ path, kind: "file" as const })),
                    ...(createdFolder ? [{ path: "design", kind: "directory" as const }] : []),
                  ]
                : [],
            truncated: false,
          };
        }),
      [WS_METHODS.fogbugzMutateCaseFiles]: (input: typeof FogBugzCaseFilesInput.Type) => {
        expect(input.threadId).toBe(thread.id);
        const action = input.action;
        if (action.type === "create-directory") {
          if (createdFolder) return Effect.fail(new FogBugzError({ code: "case_files_exists" }));
          expect(action.path).toBe("design");
          createdFolder = true;
        } else if (action.type === "create-file") {
          files.add(action.path);
        } else if (action.type === "delete") {
          expect(action.path).toBe("design");
          createdFolder = false;
        }
        return Effect.void;
      },
      [WS_METHODS.projectsReadFile]: (input: { cwd: string; relativePath: string }) =>
        Effect.sync(() => {
          if (input.relativePath === "PRP.md") readRoots.push(input.cwd);
          return {
            relativePath: input.relativePath,
            contents: "# Case implementation plan\n\nFiles belong to this case checkout.\n",
            byteLength: 67,
            truncated: false,
          };
        }),
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00Z",
      panelAnimationDurationMs: 0,
    });
    await page.viewport(width, height);
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    const container = document.createElement("div");
    container.style.width = `${width}px`;
    container.style.height = `${height}px`;
    // AppRoot owns the router and the file viewer's composer context.
    await using _screen = await render(<AppRoot router={router} />, { container, router: false });
    if (width < 640)
      await userEvent.click(
        page.getByRole("button", { name: "Toggle thread details panel", exact: true }),
      );
    const caseGitEntry = page
      .getByRole("region", { name: "FogBugz", exact: true })
      .getByRole("button", { name: "FogBugz-Case-Git", exact: true });
    await expect.element(caseGitEntry).toBeVisible();
    await userEvent.click(caseGitEntry);
    if (width < 640)
      await expect
        .element(page.getByRole("dialog", { name: "Thread details", exact: true }))
        .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("status").filter({ hasText: "Case Git files are unavailable" }))
      .toBeVisible();
    await expect
      .element(page.getByText("Unable to prepare FogBugz case files", { exact: true }))
      .not.toBeInTheDocument();
    await page.screenshot({ path: `.t3/fogbugz-case-git-unavailable-${width}.png` });
    unavailable = false;
    await userEvent.click(page.getByRole("button", { name: "Retry", exact: true }));
    await expect
      .element(
        page.getByRole("alert").filter({ hasText: "Could not prepare the case Git checkout" }),
      )
      .toBeVisible();
    failing = false;
    await userEvent.click(page.getByRole("button", { name: "Retry", exact: true }));
    await expect
      .element(page.getByRole("status").filter({ hasText: "Local and remote commits conflict." }))
      .toBeVisible();
    await expect.element(page.getByRole("treeitem", { name: "PRP.md", exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "New folder", exact: true }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name in case root" }), "design");
    await userEvent.click(page.getByRole("button", { name: "Create", exact: true }));
    await expect.element(page.getByRole("treeitem", { name: "design", exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "New folder", exact: true }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name in case root" }), "design");
    await userEvent.click(page.getByRole("button", { name: "Create", exact: true }));
    await expect
      .element(
        page
          .getByRole("dialog")
          .getByRole("alert")
          .filter({ hasText: "destination already exists" }),
      )
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
    await userEvent.click(page.getByRole("treeitem", { name: "design", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Delete selected", exact: true }));
    await expect.element(page.getByRole("dialog", { name: "Delete case files" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Delete", exact: true }));
    await expect
      .element(page.getByRole("dialog", { name: "Delete case files" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("treeitem", { name: "design", exact: true }))
      .not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "New file", exact: true }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name in case root" }), "notes.md");
    await userEvent.click(page.getByRole("button", { name: "Create", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Case #42", exact: true }));
    await expect
      .element(page.getByRole("treeitem", { name: "notes.md", exact: true }))
      .toBeVisible();
    await userEvent.click(page.getByRole("treeitem", { name: "PRP.md", exact: true }));
    await expect
      .element(page.getByText("Files belong to this case checkout.", { exact: true }))
      .toBeVisible();
    expect(readRoots.length).toBeGreaterThan(0);
    expect(readRoots.every((root) => root === cwd)).toBe(true);
    await userEvent.click(page.getByRole("button", { name: "Case #42", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Case Git actions", exact: true }));
    await expect.element(page.getByRole("menuitem", { name: "Update", exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("menuitem", { name: "Commit…", exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("menuitem", { name: "Revert…", exact: true }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
  },
);

it.each(["linked", "unlinked", "draft"])("gates the case list (%s)", async (kind) => {
  const initialDrafts = useComposerDraftStore.getState();
  using _drafts = {
    [Symbol.dispose]: () => useComposerDraftStore.setState(initialDrafts, true),
  };
  const thread = threadWithHistory(`fogbugz-actions-${kind}`, 1);
  const projectId = ProjectId.make("project-render");
  const draftId = DraftId.make("fogbugz-new-draft");
  const activeThreadId = kind === "draft" ? ThreadId.make("fogbugz-new") : thread.id;
  if (kind === "draft") {
    useComposerDraftStore
      .getState()
      .setLogicalProjectDraftThreadId(
        "fogbugz-project",
        scopeProjectRef(ENVIRONMENT_ID, projectId),
        draftId,
        {
          threadId: activeThreadId,
          envMode: "local",
          branch: "main",
        },
      );
    useComposerDraftStore.getState().setModelSelection(draftId, {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    });
  }
  const item: FogBugzCase = {
    id: 42,
    title: "Repair notifications",
    projectId: 12,
    projectName: "OPS",
    status: "1 ToDo",
    open: true,
    assignedTo: 7,
    assignedToName: "Test User",
    priority: "High",
    categoryId: 1,
    categoryName: "Bug",
    categoryIconType: 1,
    notifiedAt: null,
    updatedAt: null,
  };
  const requests: (typeof FogBugzCaseContextInput.Type)[] = [];
  const messages: unknown[] = [];
  const launches: OrchestrationV2ThreadLaunchInput[] = [];
  using _environment = installFakeEnvironment([thread], {
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: "connection",
          baseUrl: "https://fogbugz.example/",
          username: "test@example.com",
          personId: 7,
          personName: "Test User",
          authenticated: true,
        },
        projects: [
          { projectId, fogbugzProjectId: 12, fogbugzProjectGroupId: null, fogbugzAreaId: 1 },
        ],
      }),
    [WS_METHODS.fogbugzThread]: () =>
      Effect.succeed(
        kind !== "linked"
          ? null
          : {
              threadId: thread.id,
              projectId,
              caseId: item.id,
              title: item.title,
              url: "https://fogbugz.example/default.asp?42",
            },
      ),
    [WS_METHODS.fogbugzCases]: () =>
      Effect.succeed({
        cases: [item],
        threads: [],
        projects: [{ projectId, fogbugzProjectId: 12 }],
        truncated: false,
      }),
    [WS_METHODS.fogbugzCaseContext]: (input: typeof FogBugzCaseContextInput.Type) =>
      Effect.sync(() => {
        requests.push(input);
        return {
          case: item,
          url: "https://fogbugz.example/default.asp?42",
          events: [
            {
              id: 501,
              author: "Reporter",
              createdAt: null,
              text: "Preserve notification preferences.",
            },
          ],
        };
      }),
    [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (input: { type: string }) =>
      Effect.sync(() => {
        if (input.type === "message.dispatch") messages.push(input);
        return { sequence: 1 };
      }),
    [ORCHESTRATION_V2_WS_METHODS.launchThread]: (input: OrchestrationV2ThreadLaunchInput) =>
      Effect.sync(() => {
        if (!input.threadId)
          throw new Error("The case action must use the current draft's thread ID.");
        launches.push(input);
        return {
          threadId: input.threadId,
          projection: projectionOf(threadWithHistory(input.threadId, 0)),
          resumed: false,
          sequence: 1,
        };
      }),
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({
      initialEntries: [kind === "draft" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`],
    }),
  );
  await router.load();
  const container = document.createElement("div");
  container.className = "h-[900px] w-[1400px]";
  // AppRoot provides the application's router.
  await using screen = await render(<AppRoot router={router} />, { container, router: false });
  const editor = screen.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await userEvent.click(editor);
  await userEvent.type(editor, "Existing draft. ");
  useRightPanelStore.getState().toggleVisibility(scopeThreadRef(ENVIRONMENT_ID, activeThreadId));
  if (kind === "draft") {
    await expect.element(page.getByText("Fogbugz-Cases", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Fogbugz-Cases", { exact: true }).element().parentElement!)
      .toHaveAttribute("aria-disabled", "true");
    expect(messages).toEqual([]);
    expect(launches).toEqual([]);
    return;
  }
  if (kind === "unlinked") {
    await userEvent.click(page.getByRole("button", { name: "Add panel surface" }));
    await expect.element(page.getByRole("menuitem", { name: /FogBugz-Case-Git/ })).toBeDisabled();
    const casesMenuItem = page.getByRole("menuitem", { name: /Fogbugz-Cases/ });
    await expect.element(casesMenuItem).toBeEnabled();
    await userEvent.click(casesMenuItem);
    await expect.element(page.getByRole("button", { name: "Case actions for #42" })).toBeVisible();
    return;
  }
  await userEvent.click(page.getByRole("button", { name: /Fogbugz-Cases/ }));
  await userEvent.click(page.getByRole("button", { name: "Case actions for #42" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Add to Context", exact: true }));
  await vi.waitFor(() => {
    expect(editor.element().textContent).toContain("Existing draft.");
    expect(editor.element().textContent).toContain("FogBugz #42");
    expect(editor.element().textContent).not.toContain("Use the FogBugz MCP");
    expect(editor.element().textContent).not.toContain("Preserve notification preferences.");
  });
  expect(requests).toEqual([]);
  expect(
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, thread.id))
      ?.prompt,
  ).toContain("Use the FogBugz MCP");
  await expect.element(editor.getByRole("link", { name: "FogBugz #42" })).toBeVisible();
  expect(messages).toEqual([]);
  expect(launches).toEqual([]);
  const draft = editor.element().textContent;
  for (const label of ["Create PRP", "Implement"]) {
    await userEvent.click(page.getByRole("button", { name: "Case actions for #42" }));
    await userEvent.click(page.getByRole("menuitem", { name: label, exact: true }));
    await vi.waitFor(() => expect(messages).toHaveLength(label === "Create PRP" ? 1 : 2));
    expect(messages.at(-1)).toMatchObject({
      threadId: thread.id,
      text: expect.stringContaining("Use the FogBugz MCP"),
    });
    expect(editor.element().textContent).toBe(draft);
  }
});

it.each(["context", "prp", "implement", "send failure", "preview failure"] as const)(
  "starts the global case %s action in the selected project",
  async (scenario) => {
    const action =
      scenario === "send failure"
        ? "implement"
        : scenario === "preview failure"
          ? "context"
          : scenario;
    const projectId = ProjectId.make("project-render");
    const fixtures = [threadWithHistory("global-existing", 1)];
    const created: (typeof FogBugzCreateThreadInput.Type)[] = [];
    const messages: { threadId: ThreadId; text: string }[] = [];
    const opened: PreviewOpenInput[] = [];
    const item: FogBugzCase = {
      id: 42,
      title: "Order confirmation: create multiple confirmations per customer reference",
      projectId: 12,
      projectName: "OPS ItWorks",
      status: "1 ToDo",
      open: true,
      assignedTo: 7,
      assignedToName: "Alex Developer",
      priority: "Must Fix (P3)",
      categoryId: 1,
      categoryName: "Bug",
      categoryIconType: 1,
      notifiedAt: null,
      updatedAt: null,
    };
    using _environment = installFakeEnvironment(fixtures, {
      [WS_METHODS.fogbugzStatus]: () =>
        Effect.succeed({
          connection: {
            id: "connection",
            baseUrl: "https://fogbugz.example/",
            username: "test@example.com",
            personId: 7,
            personName: "Test User",
            authenticated: true,
          },
          projects: [{ projectId, fogbugzProjectId: 12, fogbugzProjectGroupId: null }],
        }),
      [WS_METHODS.fogbugzCases]: () =>
        Effect.succeed({
          cases: [item],
          threads: [
            {
              threadId: fixtures[0]!.id,
              projectId,
              caseId: 42,
              title: "#42 Order confirmation: create multiple confirmations per customer reference",
              url: "https://fogbugz.example/default.asp?42",
            },
          ],
          projects: [{ projectId, fogbugzProjectId: 12 }],
          truncated: false,
        }),
      [WS_METHODS.fogbugzThread]: () => Effect.succeed(null),
      [WS_METHODS.fogbugzOpenCase]: (input: PreviewOpenInput) => {
        opened.push(input);
        if (scenario === "preview failure")
          return Effect.fail(new FogBugzError({ code: "network" }));
        return Effect.succeed({
          threadId: input.threadId,
          tabId: PreviewTabId.make(`case-${input.threadId}`),
          navStatus: { _tag: "Success", url: input.url, title: "FogBugz case" },
          canGoBack: false,
          canGoForward: false,
          updatedAt: "2026-10-31T10:00:00.000Z",
        });
      },
      [WS_METHODS.fogbugzCreateThread]: (input: typeof FogBugzCreateThreadInput.Type) =>
        Effect.sync(() => {
          created.push(input);
          fixtures.push(threadWithHistory(input.threadId, 0));
          return input.threadId;
        }),
      [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (input: {
        commandId: CommandId;
        type: string;
        threadId: ThreadId;
        text: string;
      }) => {
        if (input.type === "message.dispatch") messages.push(input);
        return scenario === "send failure"
          ? Effect.fail(
              new OrchestrationV2DispatchCommandError({
                commandId: input.commandId,
                commandType: input.type,
                message: "Provider offline",
              }),
            )
          : Effect.succeed({ sequence: 1 });
      },
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(createMemoryHistory({ initialEntries: ["/cases"] }));
    await router.load();
    // AppRoot owns the real router and command pipeline.
    await using screen = await render(<AppRoot router={router} />, { router: false });
    if (scenario === "context") {
      await expect
        .element(page.getByRole("button", { name: "Case actions for #42" }))
        .toBeVisible();
      await page.viewport(390, 900);
      await page.screenshot({ path: ".t3/fogbugz-cases-mobile.png" });
      await page.viewport(320, 740);
      await page.screenshot({ path: ".t3/fogbugz-cases-small-mobile.png" });
      await page.viewport(1400, 900);
      await page.screenshot({ path: ".t3/fogbugz-cases-desktop.png" });
      await page.viewport(390, 900);
    }
    await userEvent.click(page.getByRole("button", { name: "Case actions for #42" }));
    if (scenario === "context") {
      await expect.element(page.getByRole("menuitem", { name: "Add to Context" })).toBeVisible();
      await page.screenshot({ path: ".t3/fogbugz-cases-mobile-actions.png" });
    }
    await userEvent.click(
      page.getByRole("menuitem", {
        name:
          action === "context" ? "Add to Context" : action === "prp" ? "Create PRP" : "Implement",
        exact: true,
      }),
    );
    await vi.waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ projectId, caseId: 42 });
    const ref = scopeThreadRef(ENVIRONMENT_ID, created[0]!.threadId);
    await vi.waitFor(() =>
      expect(opened).toEqual([
        expect.objectContaining({
          threadId: ref.threadId,
          url: "https://fogbugz.example/default.asp?42",
        }),
      ]),
    );
    const prompt = fogbugzCasePrompt(action, 42, "https://fogbugz.example/");
    if (scenario !== "preview failure") {
      await vi.waitFor(() =>
        expect(
          selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).isOpen,
        ).toBe(true),
      );
      useRightPanelStore.getState().close(ref);
    }
    if (scenario === "preview failure") {
      await expect
        .element(page.getByText("Unable to open FogBugz case", { exact: true }))
        .toBeVisible();
      expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe(prompt);
      expect(messages).toEqual([]);
    } else if (action === "context") {
      await userEvent.click(screen.getByRole("button", { name: "Expand composer" }));
      await expect
        .element(screen.getByTestId("composer-editor").getByRole("link", { name: "FogBugz #42" }))
        .toBeVisible();
      expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe(prompt);
      expect(messages).toEqual([]);
    } else if (scenario === "send failure") {
      await expect
        .element(page.getByText("Unable to process the case", { exact: true }))
        .toBeVisible();
      expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe(prompt);
    } else {
      await vi.waitFor(() => expect(messages).toHaveLength(1));
      expect(messages[0]).toMatchObject({ threadId: ref.threadId, text: prompt });
      await vi.waitFor(() =>
        expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt ?? "").toBe(""),
      );
    }
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${ref.threadId}`);
  },
);

it("groups threads sharing a FogBugz case into activity-sorted folders with case titles and individual thread titles", async () => {
  const now = Date.parse("2026-12-07T08:40:00.000Z");
  using stack = new DisposableStack();
  setTheme("mggm-dark");
  stack.defer(() => {
    setTheme("system");
  });
  vi.setSystemTime(new Date(now));
  stack.defer(() => vi.useRealTimers());
  const isoAgo = (ms: number) => DateTime.makeUnsafe(now - ms);
  const hour = 60 * 60 * 1000;
  const day = 24 * hour;

  const soloNewest = {
    ...threadWithHistory("solo-newest", 1),
    title: "Quick hotfix note",
    latestUserMessageAt: isoAgo(1 * hour),
  };
  const case1New = {
    ...threadWithHistory("case1-new", 1),
    title: "Fix VAT rounding",
    latestUserMessageAt: isoAgo(2 * hour),
  };
  const case1Old = {
    ...threadWithHistory("case1-old", 1),
    title: "Initial investigation",
    latestUserMessageAt: isoAgo(3 * day),
  };
  const case2New = {
    ...threadWithHistory("case2-new", 1),
    title: "Profile list renders",
    latestUserMessageAt: isoAgo(4 * hour),
  };
  const case2Old = {
    ...threadWithHistory("case2-old", 1),
    title: "Benchmark snapshots with a long title for two-line wrap verification",
    latestUserMessageAt: isoAgo(6 * hour),
  };
  const singleCaseThread = {
    ...threadWithHistory("single-case", 1),
    title: "Single thread title",
    latestUserMessageAt: isoAgo(5 * hour),
  };
  const oldCaseNew = {
    ...threadWithHistory("old-case-new", 1),
    title: "Step 2 cleanup",
    latestUserMessageAt: isoAgo(2 * day),
  };
  const oldCaseOld = {
    ...threadWithHistory("old-case-old", 1),
    title: "Step 1 inventory",
    latestUserMessageAt: isoAgo(4 * day),
  };
  const settledCaseNew = {
    ...threadWithHistory("settled-case-new", 1),
    title: "Settled follow-up",
    latestUserMessageAt: isoAgo(8 * hour),
    lifecycle: { settledOverride: "settled" as const },
  };
  const settledCaseOld = {
    ...threadWithHistory("settled-case-old", 1),
    title: "Settled kickoff",
    latestUserMessageAt: isoAgo(10 * hour),
    lifecycle: { settledOverride: "settled" as const },
  };

  const makeCaseItem = (id: number, title: string, categoryIconType = 1) => ({
    id,
    title,
    projectId: 10,
    projectName: "OPS MGGM",
    status: "10. Active",
    open: true,
    assignedTo: 7,
    assignedToName: "Alice",
    priority: "2 - High",
    priorityId: 2,
    categoryId: 1,
    categoryName: "Bug",
    categoryIconType,
    notifiedAt: null,
    updatedAt: null,
  });

  const case54013 = makeCaseItem(54013, "Invoice export rounding fix", 1);
  const case54014 = makeCaseItem(54014, "Sidebar performance audit", 2);
  const case54015 = makeCaseItem(54015, "Single case ticket", 3);
  const case54016 = makeCaseItem(54016, "Legacy migration cleanup", 1);
  const case54017 = makeCaseItem(54017, "Settled archive task", 2);

  localStorage.removeItem("t3code:sidebar:collapsed-fogbugz-case-folders");
  localStorage.removeItem("t3code:sidebar:settled-expanded");
  localStorage.removeItem("t3code:sidebar:idle-recent-expanded");
  localStorage.removeItem("t3code:sidebar:idle-projects-expanded");
  localStorage.removeItem("t3code:sidebar:idle-project-expanded");
  using _env = installFakeEnvironment(
    [
      soloNewest,
      case1New,
      case1Old,
      case2New,
      case2Old,
      singleCaseThread,
      oldCaseNew,
      oldCaseOld,
      settledCaseNew,
      settledCaseOld,
    ],
    {
      fogbugzIssues: true,
      [WS_METHODS.fogbugzStatus]: () =>
        Effect.succeed({
          connection: {
            id: "conn-1",
            baseUrl: "https://fogbugz.example",
            username: "alice",
            personId: 7,
            personName: "Alice",
            authenticated: true,
          },
          projects: [],
        }),
      [WS_METHODS.fogbugzThreadCases]: () =>
        Effect.succeed([
          { threadId: case1New.id, case: case54013 },
          { threadId: case1Old.id, case: case54013 },
          { threadId: case2New.id, case: case54014 },
          { threadId: case2Old.id, case: case54014 },
          { threadId: singleCaseThread.id, case: case54015 },
          { threadId: oldCaseNew.id, case: case54016 },
          { threadId: oldCaseOld.id, case: case54016 },
          { threadId: settledCaseNew.id, case: case54017 },
          { threadId: settledCaseOld.id, case: case54017 },
        ]),
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    mggmThreadSidebarEnabled: true,
    mggmFogBugzFalltitelAlsThreadnameErzwingen: true,
    mggmFogBugzThreadsNachFallGruppieren: false,
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${case1New.id}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.className = "h-[900px] w-[1400px]";
  await using screen = await render(<AppRoot router={router} />, { container, router: false });

  await expect.element(screen.getByText("Quick hotfix note", { exact: true })).toBeVisible();
  expect(document.querySelectorAll('[data-testid="sidebar-fogbugz-case-folder"]')).toHaveLength(0);

  await act(() =>
    persistClientSettingsPatch({ mggmFogBugzThreadsNachFallGruppieren: true }, async () => {}),
  );

  await expect
    .element(screen.getByText("Invoice export rounding fix", { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByText("Sidebar performance audit", { exact: true }))
    .toBeVisible();

  const folders = Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid="sidebar-fogbugz-case-folder"]'),
  );
  expect(folders.map((el) => el.dataset.fogbugzCaseId)).toEqual(["54013", "54014"]);

  const orderedIdleEntries = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-testid="sidebar-fogbugz-case-folder"], [data-testid="sidebar-row-card"], [data-testid="sidebar-row-outline"]',
    ),
  ).map((el) => el.textContent ?? "");
  const indexOf = (needle: string) => orderedIdleEntries.findIndex((text) => text.includes(needle));
  expect(indexOf("Quick hotfix note")).toBeGreaterThanOrEqual(0);
  expect(indexOf("Invoice export rounding fix")).toBeGreaterThan(indexOf("Quick hotfix note"));
  expect(indexOf("Fix VAT rounding")).toBeGreaterThan(indexOf("Invoice export rounding fix"));
  expect(indexOf("Initial investigation")).toBeGreaterThan(indexOf("Fix VAT rounding"));
  expect(indexOf("Sidebar performance audit")).toBeGreaterThan(indexOf("Initial investigation"));
  expect(indexOf("Profile list renders")).toBeGreaterThan(indexOf("Sidebar performance audit"));
  expect(indexOf("Benchmark snapshots")).toBeGreaterThan(indexOf("Profile list renders"));
  expect(indexOf("Single case ticket")).toBeGreaterThan(indexOf("Benchmark snapshots"));

  // Single-thread case stays a normal card and keeps case-title override when enabled.
  const singleCard = screen
    .getByTestId("sidebar-row-card")
    .filter({ hasText: "Single case ticket" });
  await expect.element(singleCard).toBeVisible();
  const singleCardEl = singleCard.element() as HTMLElement;
  const singleMetaEl = singleCardEl.querySelector<HTMLElement>(
    '[data-testid="fogbugz-thread-metadata"]',
  );
  expect(singleMetaEl).not.toBeNull();
  expect(singleCardEl.getBoundingClientRect().height).toBeLessThanOrEqual(88);
  expect(singleMetaEl!.getBoundingClientRect().height).toBeLessThanOrEqual(24);

  // Child threads inside case folders always show their individual thread titles.
  const outlineTitles = Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid="sidebar-row-outline"]'),
  ).map((el) => el.textContent ?? "");
  expect(outlineTitles.some((text) => text.includes("Fix VAT rounding"))).toBe(true);
  expect(outlineTitles.some((text) => text.includes("Initial investigation"))).toBe(true);
  expect(outlineTitles.some((text) => text.includes("Invoice export rounding fix"))).toBe(false);

  // Folder thread rows stay single-line by default with the provider icon on the right of line 1.
  const shortOutlineRow = screen
    .getByTestId("sidebar-row-outline")
    .filter({ hasText: "Fix VAT rounding" });
  const longOutlineRow = screen
    .getByTestId("sidebar-row-outline")
    .filter({ hasText: "Benchmark snapshots" });
  const shortRowEl = shortOutlineRow.element() as HTMLElement;
  const longRowEl = longOutlineRow.element() as HTMLElement;
  const shortRect = shortRowEl.getBoundingClientRect();
  const longRect = longRowEl.getBoundingClientRect();
  expect(shortRect.height).toBeLessThanOrEqual(42);
  expect(Math.abs(longRect.height - shortRect.height)).toBeLessThanOrEqual(1);

  const shortProviderIcon = shortRowEl.querySelector<HTMLElement>(
    '[data-testid="sidebar-fogbugz-folder-provider-icon"]',
  );
  const shortTitleEl = shortOutlineRow.getByText("Fix VAT rounding", { exact: true }).element();
  expect(shortProviderIcon).not.toBeNull();
  const shortIconRect = shortProviderIcon!.getBoundingClientRect();
  const shortTitleRect = shortTitleEl.getBoundingClientRect();
  expect(shortIconRect.width).toBeGreaterThan(0);
  expect(shortIconRect.left).toBeGreaterThanOrEqual(shortTitleRect.right - 1);
  expect(shortIconRect.right).toBeGreaterThanOrEqual(shortRect.right - 20);
  expect(shortIconRect.top).toBeGreaterThanOrEqual(shortRect.top);
  expect(shortIconRect.bottom).toBeLessThanOrEqual(shortRect.bottom);

  // When title wrapping is enabled in sidebarRowLayout, only long titles expand to two lines
  // while short titles stay single-line and the provider icon stays aligned to line 1 on the right.
  await act(() =>
    persistClientSettingsPatch(
      {
        sidebarRowLayout: {
          top: ["projectIcon", "projectName", "spacer", "time"],
          middle: ["title:wrap"],
          bottom: ["agents"],
          hidden: ["environment:wide", "branch:wide"],
        },
      },
      async () => {},
    ),
  );
  await expect.element(longOutlineRow).toBeVisible();
  const shortWrappedRect = shortRowEl.getBoundingClientRect();
  const longWrappedRect = longRowEl.getBoundingClientRect();
  const longProviderIcon = longRowEl.querySelector<HTMLElement>(
    '[data-testid="sidebar-fogbugz-folder-provider-icon"]',
  );
  expect(longProviderIcon).not.toBeNull();
  const longIconRect = longProviderIcon!.getBoundingClientRect();
  expect(shortWrappedRect.height).toBeLessThanOrEqual(42);
  expect(longWrappedRect.height).toBeGreaterThanOrEqual(shortWrappedRect.height + 12);
  expect(longIconRect.right).toBeGreaterThanOrEqual(longWrappedRect.right - 20);
  expect(longIconRect.bottom).toBeLessThanOrEqual(longWrappedRect.top + 32);
  await page.screenshot({ path: ".t3/fogbugz-case-folders-wrap-wide.png" });

  // Restore default sidebarRowLayout before verifying collapsible shelves and default screenshots.
  await act(() => persistClientSettingsPatch({ sidebarRowLayout: {} }, async () => {}));
  expect(longRowEl.getBoundingClientRect().height).toBeLessThanOrEqual(42);

  // Expand Idle Projects and project to verify >24h case folder grouping.
  // Programmatic settings toggle above shifted rows without pointer input, so open via keyboard.
  const idleProjectsShelf = screen.getByTestId("sidebar-idle-projects-shelf-toggle");
  await expect.element(idleProjectsShelf).toBeVisible();
  if (idleProjectsShelf.element().getAttribute("aria-expanded") === "false") {
    (idleProjectsShelf.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
  }
  await expect.element(idleProjectsShelf).toHaveAttribute("aria-expanded", "true");
  const idleProjectToggle = screen.getByTestId("sidebar-idle-project-toggle");
  await expect.element(idleProjectToggle).toBeVisible();
  if (idleProjectToggle.element().getAttribute("aria-expanded") === "false") {
    await userEvent.click(idleProjectToggle);
  }
  await expect.element(idleProjectToggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Legacy migration cleanup", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Step 2 cleanup", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Step 1 inventory", { exact: true })).toBeVisible();

  // Expand Settled to verify settled case folders start collapsed and expand on click.
  const settledShelf = screen.getByTestId("sidebar-settled-shelf-toggle");
  await expect.element(settledShelf).toBeVisible();
  if (settledShelf.element().getAttribute("aria-expanded") === "false") {
    await userEvent.click(settledShelf);
  }
  const settledFolder = screen
    .getByTestId("sidebar-fogbugz-case-folder")
    .filter({ hasText: "Settled archive task" });
  await expect.element(settledFolder).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("Settled follow-up")).not.toBeInTheDocument();
  await userEvent.click(settledFolder);
  await expect.element(settledFolder).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Settled follow-up", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Settled kickoff", { exact: true })).toBeVisible();

  // Collapsing the open thread's folder keeps only the open thread visible.
  const case1Folder = screen
    .getByTestId("sidebar-fogbugz-case-folder")
    .filter({ hasText: "Invoice export rounding fix" });
  await userEvent.click(case1Folder);
  await expect.element(case1Folder).toHaveAttribute("aria-expanded", "false");
  await expect
    .element(screen.getByTestId("sidebar-row-outline").filter({ hasText: "Fix VAT rounding" }))
    .toBeVisible();
  await expect.element(screen.getByText("Initial investigation")).not.toBeInTheDocument();

  // Single-host mode keeps host labels hidden on FogBugz cards and case-folder child rows.
  expect(singleCardEl.textContent).not.toContain("Render scenarios");
  expect(shortRowEl.textContent).not.toContain("Render scenarios");

  // Re-expand case 1 and capture wide + narrow visual verification screenshots.
  await userEvent.click(case1Folder);
  await expect.element(screen.getByText("Initial investigation", { exact: true })).toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-case-folders-wide.png" });

  // Multi-host mode shows the host label on FogBugz cards and case-folder child rows alike.
  const remoteEnvironmentId = EnvironmentId.make("remote-fogbugz-host");
  await using remoteCleanup = new AsyncDisposableStack();
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new RelayConnectionRegistration({
      target: new RelayConnectionTarget({
        environmentId: remoteEnvironmentId,
        label: "spark-d933",
      }),
    }),
    { reportFailure: false },
  );
  remoteCleanup.defer(async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, remoteEnvironmentId, {
      reportFailure: false,
    });
  });

  await expect
    .element(shortOutlineRow.getByText("Render scenarios", { exact: true }))
    .toBeVisible();
  await expect.element(singleCard.getByText("Render scenarios", { exact: true })).toBeVisible();
  expect(
    shortRowEl.querySelector('[data-testid="sidebar-fogbugz-folder-provider-icon"]'),
  ).not.toBeNull();
  await page.screenshot({ path: ".t3/fogbugz-case-folders-multihost-wide.png" });

  await page.viewport(390, 900);
  screen.container.className = "h-[900px] w-[390px]";
  await userEvent.click(page.getByRole("button", { name: "Toggle main sidebar", exact: true }));
  await expect
    .element(page.getByText("Invoice export rounding fix", { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByTestId("sidebar-row-outline").filter({ hasText: "Fix VAT rounding" }))
    .toBeVisible();
  await expect
    .element(
      page
        .getByTestId("sidebar-row-outline")
        .filter({ hasText: "Fix VAT rounding" })
        .getByText("Render scenarios", { exact: true }),
    )
    .toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-case-folders-narrow.png" });
});

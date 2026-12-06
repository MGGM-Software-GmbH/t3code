import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  FogBugzError,
  PreviewTabId,
  ProjectId,
  WS_METHODS,
  type FogBugzActiveXtTimer,
  type FogBugzCaseContext,
  type FogBugzCaseContextInput,
  type FogBugzStartXtTimerInput,
  type FogBugzStopXtTimerInput,
  type FogBugzThreadLink,
  type PreviewOpenInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Compile the lazy chat view before the integrated journeys enter their test timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { selectThreadPanelOpen, useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { fogbugzEnvironment } from "~/state/fogbugz";
import { FogBugzIssueDetail } from "./FogBugzIssueDetail";
import { FogBugzThreadContext } from "./FogBugzThreadContext";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

function withClientSettingsScope() {
  const scope = new DisposableStack();
  scope.adopt(getClientSettings(), __setClientSettingsForTests);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
  });
  return scope;
}

it("renders the running XpertTimer indicator in the sidebar header, opens its case beside the active thread, and stops with account binding", async () => {
  const baseUrl = "https://fogbugz.example/FogBugz/";
  const connectionId = "sidebar-xt-active";
  let timerState: FogBugzActiveXtTimer = {
    active: true,
    serverNow: "2026-12-05T20:00:00Z",
    uuidXtTime: "{TIME-54795}",
    uuidXtProject: "{XT-1}",
    clientName: "MGGM",
    projectPath: "OPS > Core",
    projectLabel: "MGGM > OPS > Core",
    secondsActive: 3725,
    minutesToday: 135,
    syncConfirmed: true,
    paused: false,
    activeTimers: 1,
    caseId: 54795,
    caseTitle: "Demo-Fall Sidebar Timer",
  };
  const stopPayloads: Array<typeof FogBugzStopXtTimerInput.Type> = [];

  const thread = threadWithHistory("sidebar-xt-thread", 1);
  const environment = installFakeEnvironment([thread], {
    fogbugzIssues: true,
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: connectionId,
          baseUrl,
          username: "dev@example.test",
          personId: 7,
          personName: "Alex Developer",
          authenticated: true,
        },
        projects: [
          {
            projectId: ProjectId.make("project-render"),
            fogbugzProjectId: 12,
            fogbugzProjectGroupId: null,
          },
        ],
      }),
    [WS_METHODS.fogbugzActiveXtTimer]: () => Effect.succeed(timerState),
    [WS_METHODS.fogbugzStopXtTimer]: (input: typeof FogBugzStopXtTimerInput.Type) => {
      stopPayloads.push(input);
      timerState = { active: false, serverNow: "2026-12-05T20:05:00Z" };
      return Effect.void;
    },
  });
  appAtomRegistry.refresh(fogbugzEnvironment.status({ environmentId: ENVIRONMENT_ID, input: {} }));
  appAtomRegistry.refresh(
    fogbugzEnvironment.activeXtTimer({ environmentId: ENVIRONMENT_ID, input: {} }),
  );

  using _settings = withClientSettingsScope();
  await page.viewport(1440, 900);
  using _env = environment;
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot already wraps RouterProvider with the configured memory history.
  await using screen = await render(<AppRoot router={router} />, { router: false });

  const timerPill = screen.getByTestId("sidebar-fogbugz-xt-timer");
  await expect.element(timerPill).toBeVisible();
  const durationEl = timerPill.getByText("1:02", { exact: true });
  const caseNumberEl = timerPill.getByText("#54795", { exact: true });
  await expect.element(durationEl).toBeVisible();
  await expect.element(caseNumberEl).toBeVisible();
  expect(timerPill.element().textContent).not.toMatch(/\d+:\d{2}:\d{2}/);
  expect(caseNumberEl.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(
    durationEl.element().getBoundingClientRect().right,
  );
  const wasDark = document.documentElement.classList.contains("dark");
  document.documentElement.classList.add("dark");
  try {
    const pillStyle = getComputedStyle(timerPill.element());
    expect(pillStyle.borderTopWidth).toBe("1px");
    expect(pillStyle.borderTopStyle).toBe("solid");
    const slashAlpha = pillStyle.borderTopColor.match(/\/\s*([0-9.]+)\s*\)/);
    const rgbaAlpha = pillStyle.borderTopColor.match(/rgba?\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)/);
    const borderAlpha = slashAlpha
      ? Number.parseFloat(slashAlpha[1]!)
      : rgbaAlpha
        ? Number.parseFloat(rgbaAlpha[1]!)
        : 1;
    expect(borderAlpha).toBeGreaterThanOrEqual(0.2);
  } finally {
    if (!wasDark) document.documentElement.classList.remove("dark");
  }

  // Open details popover to inspect full FogBugz timer details without seconds.
  await userEvent.click(timerPill.getByRole("button", { name: /XpertTimer details/ }));
  await expect.element(page.getByText("MGGM > OPS > Core")).toBeVisible();
  await expect.element(page.getByText("Demo-Fall Sidebar Timer")).toBeVisible();
  await expect.element(page.getByText("Synced")).toBeVisible();
  await expect.element(page.getByText(/Σ 2:15/)).toBeVisible();
  expect(page.elementLocator(document.body).element().textContent).not.toMatch(/1:02:\d{2}/);

  // Clicking the case link opens the native FogBugz tab beside the active thread without leaving the route.
  await userEvent.click(page.getByRole("button", { name: /#54795/ }));
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${thread.id}`);
  const threadKey = scopedThreadKey({ environmentId: ENVIRONMENT_ID, threadId: thread.id });
  expect(useRightPanelStore.getState().byThreadKey[threadKey]?.isOpen).toBe(true);

  // Stop directly from the header stop button and verify account-bound payload.
  await userEvent.click(timerPill.getByRole("button", { name: "Stop XpertTimer" }));
  await vi.waitFor(() =>
    expect(stopPayloads).toEqual([
      {
        connectionId,
        baseUrl,
        personId: 7,
        uuidXtTime: "{TIME-54795}",
      },
    ]),
  );
  await expect.element(timerPill).not.toBeInTheDocument();
});

it("handles paused, conflict, pending sync, locked stop reason, and stop errors in the sidebar XT indicator", async () => {
  const baseUrl = "https://fogbugz.example/FogBugz/";
  let mode: "pausedLocked" | "conflictError" | "inactive" = "pausedLocked";
  const thread = threadWithHistory("sidebar-xt-states", 1);
  const environment = installFakeEnvironment([thread], {
    fogbugzIssues: true,
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: "sidebar-xt-states",
          baseUrl,
          username: "dev@example.test",
          personId: 7,
          personName: "Alex Developer",
          authenticated: true,
        },
        projects: [],
      }),
    [WS_METHODS.fogbugzActiveXtTimer]: () => {
      if (mode === "inactive") {
        return Effect.succeed({ active: false, serverNow: "2026-12-05T20:10:00Z" });
      }
      if (mode === "pausedLocked") {
        return Effect.succeed({
          active: true,
          serverNow: "2026-12-05T20:00:00Z",
          uuidXtTime: "{TIME-PAUSED}",
          projectLabel: "Client > Project",
          secondsActive: 120,
          syncConfirmed: false,
          paused: true,
          activeTimers: 1,
          stopUnavailableReason: "Stop disabled until desktop sync completes.",
        });
      }
      return Effect.succeed({
        active: true,
        serverNow: "2026-12-05T20:05:00Z",
        uuidXtTime: "{TIME-CONFLICT}",
        projectLabel: "Client > Conflict",
        secondsActive: 90,
        minutesToday: 45,
        syncConfirmed: false,
        paused: false,
        activeTimers: 2,
      });
    },
    [WS_METHODS.fogbugzStopXtTimer]: () => Effect.fail(new FogBugzError({ code: "case_action" })),
  });
  appAtomRegistry.refresh(fogbugzEnvironment.status({ environmentId: ENVIRONMENT_ID, input: {} }));
  appAtomRegistry.refresh(
    fogbugzEnvironment.activeXtTimer({ environmentId: ENVIRONMENT_ID, input: {} }),
  );

  using _settings = withClientSettingsScope();
  await page.viewport(1440, 900);
  using _env = environment;
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot already wraps RouterProvider with the configured memory history.
  await using screen = await render(<AppRoot router={router} />, { router: false });

  const timerPill = screen.getByTestId("sidebar-fogbugz-xt-timer");
  await expect.element(timerPill).toBeVisible();
  expect(timerPill.element().textContent).toContain("0:02");
  expect(timerPill.element().textContent).not.toMatch(/\d+:\d{2}:\d{2}/);
  expect(timerPill.element().querySelector('button[aria-label="Stop XpertTimer"]')).toBeNull();
  await expect
    .element(timerPill.getByRole("img", { name: "Stop disabled until desktop sync completes." }))
    .toBeVisible();

  await userEvent.click(timerPill.getByRole("button", { name: /XpertTimer details/ }));
  await expect.element(page.getByText("XT paused")).toBeVisible();
  await expect.element(page.getByText("Sync pending")).toBeVisible();
  await expect.element(page.getByText("Stop disabled until desktop sync completes.")).toBeVisible();
  expect(page.elementLocator(document.body).element().textContent).not.toContain("Today: Σ");

  // Switch to conflict timer and verify stop failure shows toast and refreshes.
  mode = "conflictError";
  appAtomRegistry.refresh(
    fogbugzEnvironment.activeXtTimer({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  await expect.element(page.getByText("XT conflict: 2 running")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Stop", exact: true }));
  await expect.element(page.getByText("Could not stop XpertTimer")).toBeVisible();

  // Switch to inactive and confirm pill hides.
  mode = "inactive";
  appAtomRegistry.refresh(
    fogbugzEnvironment.activeXtTimer({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  await expect.element(timerPill).not.toBeInTheDocument();
});

it("renders compact Context-style FogBugz effort bars inside 280px Thread Details including small values, decimals, warning/error tones, tooltips, and header XT-Start", async () => {
  const thread = threadWithHistory("thread-effort-bars", 1);
  const baseUrl = "https://fogbugz.example/FogBugz/";
  const receivedIncludeAufwand: Array<boolean | undefined> = [];
  const startPayloads: Array<typeof FogBugzStartXtTimerInput.Type> = [];
  let xtStartState: (typeof FogBugzThreadLink.Type)["xtStart"] = {
    show: true,
    canStart: true,
    projectName: "Client -> Main XT",
  };
  let caseGitEnabledState: boolean | undefined = true;
  const linkedBase: typeof FogBugzThreadLink.Type = {
    threadId: thread.id,
    projectId: ProjectId.make("project-render"),
    caseId: 54795,
    title: "Billing breakdown case",
    url: `${baseUrl}default.asp?54795`,
    aufwand: {
      hrsBillableEst: 10.5,
      hrsCurrEst: 12.25,
      hrsXtTotal: 15.75,
      hrsXtBillable: 11.25,
      hrsXtCurrentMonthTotal: 4.5,
      hrsXtCurrentMonthBillable: 3.25,
      sAbrechnungsregeln: "Billable monthly",
    },
  };

  const environment = installFakeEnvironment([thread], {
    fogbugzIssues: true,
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: "thread-effort-bars",
          baseUrl,
          username: "dev@example.test",
          personId: 7,
          personName: "Alex Developer",
          authenticated: true,
        },
        projects: [],
      }),
    [WS_METHODS.fogbugzThread]: (input: { threadId: string; includeAufwand?: boolean }) => {
      receivedIncludeAufwand.push(input.includeAufwand);
      return Effect.succeed(
        input.includeAufwand
          ? {
              ...linkedBase,
              ...(xtStartState ? { xtStart: xtStartState } : {}),
              ...(caseGitEnabledState !== undefined ? { caseGitEnabled: caseGitEnabledState } : {}),
            }
          : { ...linkedBase, aufwand: undefined },
      );
    },
    [WS_METHODS.fogbugzStartXtTimer]: (input: typeof FogBugzStartXtTimerInput.Type) => {
      startPayloads.push(input);
      return Effect.void;
    },
  });
  appAtomRegistry.refresh(fogbugzEnvironment.status({ environmentId: ENVIRONMENT_ID, input: {} }));
  appAtomRegistry.refresh(
    fogbugzEnvironment.thread({
      environmentId: ENVIRONMENT_ID,
      input: { threadId: thread.id, includeAufwand: true },
    }),
  );
  using _env = environment;
  await using screen = await render(
    <div style={{ width: "280px" }} className="p-2">
      <FogBugzThreadContext
        threadRef={{ environmentId: ENVIRONMENT_ID, threadId: thread.id }}
        display="details"
      />
    </div>,
  );

  const effortBlock = screen.getByTestId("thread-details-fogbugz-effort");
  await expect.element(effortBlock).toBeVisible();
  expect(receivedIncludeAufwand).toContain(true);
  const approvalLabel = screen.getByText("Cust. approval", { exact: true }).element();
  expect(approvalLabel.scrollWidth).toBeLessThanOrEqual(approvalLabel.clientWidth + 1);
  expect(effortBlock.element().textContent).toContain("11.25 h / 10.5 h");
  expect(effortBlock.element().textContent).toContain("Total estimate");
  expect(effortBlock.element().textContent).toContain("15.75 h / 12.25 h");

  // XT-Start sits on the FogBugz section heading row when the linked case has an XT project.
  const heading = screen.getByRole("heading", { name: "FogBugz" }).element();
  const xtStartBtn = screen.getByRole("button", { name: "XT-Start" });
  await expect.element(xtStartBtn).toBeVisible();
  await expect.element(xtStartBtn).toBeEnabled();
  expect(
    Math.abs(
      xtStartBtn.element().getBoundingClientRect().top - heading.getBoundingClientRect().top,
    ),
  ).toBeLessThan(8);
  await userEvent.click(xtStartBtn);
  await vi.waitFor(() =>
    expect(startPayloads).toEqual([
      {
        connectionId: "thread-effort-bars",
        baseUrl,
        personId: 7,
        caseId: 54795,
      },
    ]),
  );

  // Neither row overflows the 280px thread details container horizontally.
  expect(effortBlock.element().scrollWidth).toBeLessThanOrEqual(
    effortBlock.element().clientWidth + 1,
  );

  // Warning tone on row 1 (11.25 > 10.5 <= 12.075) and error tone on row 2 (15.75 > 12.25 * 1.15).
  expect(effortBlock.element().querySelector(".bg-warning")).not.toBeNull();
  expect(effortBlock.element().querySelector(".bg-error")).not.toBeNull();

  await userEvent.hover(screen.getByText("Cust. approval"));
  await expect.element(page.getByText("Customer approval")).toBeVisible();
  await expect.element(page.getByText("Billable monthly")).toBeVisible();

  await userEvent.hover(screen.getByText("Total estimate"));
  await expect.element(page.getByText("Over target")).toBeVisible();

  // FogBugz-Case-Git link appears when the project has Case-Git enabled.
  await expect.element(screen.getByRole("button", { name: "FogBugz-Case-Git" })).toBeVisible();

  // Disabled state preserves unavailable reason; missing XT project / disabled Case-Git hide their controls.
  xtStartState = { show: true, canStart: false, unavailableReason: "XT project paused" };
  caseGitEnabledState = false;
  await using pausedScreen = await render(
    <div style={{ width: "280px" }} className="p-2">
      <FogBugzThreadContext
        threadRef={{
          environmentId: ENVIRONMENT_ID,
          threadId: threadWithHistory("thread-effort-paused", 1).id,
        }}
        display="details"
      />
    </div>,
  );
  await expect.element(pausedScreen.getByRole("button", { name: "XT-Start" })).toBeDisabled();
  expect(pausedScreen.getByRole("button", { name: "FogBugz-Case-Git" }).elements()).toHaveLength(0);

  xtStartState = undefined;
  caseGitEnabledState = undefined;
  await using hiddenScreen = await render(
    <div style={{ width: "280px" }} className="p-2">
      <FogBugzThreadContext
        threadRef={{
          environmentId: ENVIRONMENT_ID,
          threadId: threadWithHistory("thread-effort-no-xt", 1).id,
        }}
        display="details"
      />
    </div>,
  );
  await expect.element(hiddenScreen.getByTestId("thread-details-fogbugz-effort")).toBeVisible();
  expect(hiddenScreen.getByRole("button", { name: "XT-Start" }).elements()).toHaveLength(0);
  expect(hiddenScreen.getByRole("button", { name: "FogBugz-Case-Git" }).elements()).toHaveLength(0);
});

it("opens linked FogBugz cases in the browser by default and in a native right-panel tab when enabled", async () => {
  using _settings = withClientSettingsScope();
  const baseUrl = "https://fogbugz.example/FogBugz/";
  const caseUrl = `${baseUrl}default.asp?54795`;
  const thread = threadWithHistory("thread-open-case-mode", 1);
  const threadRef = { environmentId: ENVIRONMENT_ID, threadId: thread.id };
  const threadKey = scopedThreadKey(threadRef);
  let authenticated = true;
  const openedBrowserUrls: Array<string> = [];
  const environment = installFakeEnvironment([thread], {
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: "thread-open-case-conn",
          baseUrl,
          personId: 7,
          personName: "Manuel Stolte",
          authenticated,
          capabilities: { caseGit: false },
        },
        projects: [],
        threads: [],
      }),
    [WS_METHODS.fogbugzThread]: () =>
      Effect.succeed({
        threadId: thread.id,
        projectId: ProjectId.make("project-unlinked"),
        caseId: 54795,
        title: "Demo-Fall Open Mode",
        url: caseUrl,
      } satisfies typeof FogBugzThreadLink.Type),
    [WS_METHODS.fogbugzOpenCase]: (input: PreviewOpenInput) => {
      if (input.url !== undefined) openedBrowserUrls.push(input.url);
      return Effect.succeed({
        threadId: thread.id,
        tabId: PreviewTabId.make("fogbugz-browser-default"),
        navStatus: { _tag: "Success", url: input.url ?? caseUrl, title: "FogBugz #54795" },
        canGoBack: false,
        canGoForward: false,
        updatedAt: "2026-12-06T01:00:00.000Z",
      });
    },
  });
  using _env = environment;
  appAtomRegistry.refresh(fogbugzEnvironment.status({ environmentId: ENVIRONMENT_ID, input: {} }));
  useRightPanelStore.getState().closeAllSurfaces(threadRef);

  {
    await using defaultScreen = await render(
      <AppAtomRegistryProvider>
        <FogBugzThreadContext threadRef={threadRef} display="details" />
      </AppAtomRegistryProvider>,
    );
    const defaultOpenButton = defaultScreen.getByRole("button", {
      name: "Open FogBugz case",
      exact: true,
    });
    await expect.element(defaultOpenButton).toBeEnabled();
    await userEvent.click(defaultOpenButton);
    await vi.waitFor(() => expect(openedBrowserUrls).toEqual([caseUrl]));
    expect(
      (useRightPanelStore.getState().byThreadKey[threadKey]?.surfaces ?? []).some(
        (surface) => surface.kind === "issue",
      ),
    ).toBe(false);
  }

  __setClientSettingsForTests({
    ...getClientSettings(),
    mggmFogBugzFallInNativemTabOeffnen: true,
  });
  useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", true);
  expect(
    selectThreadPanelOpen(
      useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
      threadRef,
      "popover",
    ),
  ).toBe(true);
  {
    await using nativeScreen = await render(
      <AppAtomRegistryProvider>
        <FogBugzThreadContext threadRef={threadRef} display="details" />
      </AppAtomRegistryProvider>,
    );
    const nativeOpenButton = nativeScreen.getByRole("button", {
      name: "Open FogBugz case",
      exact: true,
    });
    await expect.element(nativeOpenButton).toBeEnabled();
    await userEvent.click(nativeOpenButton);
    await vi.waitFor(() => {
      const panel = useRightPanelStore.getState().byThreadKey[threadKey];
      const nativeCase = panel?.surfaces.find(
        (surface) =>
          surface.kind === "issue" && surface.tracker === "fogbugz" && surface.key === "54795",
      );
      expect(nativeCase).toMatchObject({
        kind: "issue",
        tracker: "fogbugz",
        projectId: "",
        host: `fogbugz:${baseUrl}`,
        scope: "fogbugz",
        key: "54795",
        url: caseUrl,
      });
      expect(panel?.isOpen).toBe(true);
      expect(panel?.activeSurfaceId).toBe(nativeCase?.id);
    });
    expect(
      selectThreadPanelOpen(
        useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
        threadRef,
        "popover",
      ),
    ).toBe(false);
    expect(openedBrowserUrls).toEqual([caseUrl]);
  }

  authenticated = false;
  appAtomRegistry.refresh(fogbugzEnvironment.status({ environmentId: ENVIRONMENT_ID, input: {} }));
  await using unauthenticatedScreen = await render(
    <AppAtomRegistryProvider>
      <FogBugzThreadContext
        threadRef={{
          environmentId: ENVIRONMENT_ID,
          threadId: threadWithHistory("thread-open-case-unauth", 1).id,
        }}
        display="details"
      />
    </AppAtomRegistryProvider>,
  );
  await expect
    .element(unauthenticatedScreen.getByRole("button", { name: "Open FogBugz case", exact: true }))
    .toBeDisabled();
});

it("switches XT-Start to XT-Stop in case panel and Thread Details while running and reverts on switch or stop", async () => {
  using _settings = withClientSettingsScope();
  const baseUrl = "https://fogbugz.example/FogBugz/";
  const connectionId = "xt-toggle-conn";
  const thread54795 = threadWithHistory("xt-toggle-thread-54795", 1);
  const thread54796 = threadWithHistory("xt-toggle-thread-54796", 1);
  const thread54797 = threadWithHistory("xt-toggle-thread-54797", 1);
  const startedCases: Array<number> = [];
  const stopPayloads: Array<typeof FogBugzStopXtTimerInput.Type> = [];
  let failNextStop = false;
  let activeFetchCount = 0;
  let timerState: FogBugzActiveXtTimer = {
    active: false,
    serverNow: "2026-12-06T19:30:00Z",
  };

  const makeCaseContext = (caseId: number, showXtStartButton: boolean): FogBugzCaseContext => ({
    case: {
      id: caseId,
      title: `Case #${caseId}`,
      projectId: 12,
      projectName: "OPS",
      status: "2 In Arbeit",
      open: true,
      assignedTo: 7,
      assignedToName: "Manuel Stolte",
      priority: "Must Fix (P3)",
      priorityId: 3,
      categoryId: 2,
      categoryName: "Feature",
      categoryIconType: 2,
      notifiedAt: null,
      updatedAt: "2026-12-06T18:00:00Z",
    },
    url: `${baseUrl}default.asp?${caseId}`,
    mggmView: true,
    showXtStartButton,
    canStartXtTimer: showXtStartButton,
    events: [
      {
        id: caseId * 10,
        eventType: 1,
        author: "Manuel Stolte",
        createdAt: "2026-12-06T18:00:00Z",
        text: `Body for #${caseId}`,
        verb: "Opened",
        evtDescription: "Opened by Manuel Stolte",
      },
    ],
  });

  const makeThreadLink = (
    threadId: typeof thread54795.id,
    caseId: number,
    showXtStart: boolean,
  ): typeof FogBugzThreadLink.Type => ({
    threadId,
    projectId: ProjectId.make("project-render"),
    caseId,
    title: `Case #${caseId}`,
    url: `${baseUrl}default.asp?${caseId}`,
    ...(showXtStart ? { xtStart: { show: true, canStart: true, projectName: "OPS > Core" } } : {}),
  });

  const environment = installFakeEnvironment([thread54795, thread54796, thread54797], {
    fogbugzIssues: true,
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: connectionId,
          baseUrl,
          personId: 7,
          personName: "Manuel Stolte",
          authenticated: true,
          capabilities: { caseGit: false },
        },
        projects: [
          {
            projectId: ProjectId.make("project-render"),
            fogbugzProjectId: 12,
            fogbugzProjectGroupId: null,
          },
        ],
        threads: [],
      }),
    [WS_METHODS.fogbugzActiveXtTimer]: () => {
      activeFetchCount += 1;
      return Effect.succeed(timerState);
    },
    [WS_METHODS.fogbugzCaseContext]: (input: typeof FogBugzCaseContextInput.Type) =>
      Effect.succeed(makeCaseContext(input.caseId, input.caseId !== 54797)),
    [WS_METHODS.fogbugzThread]: ({ threadId }: { threadId: typeof thread54795.id }) => {
      if (threadId === thread54795.id) return Effect.succeed(makeThreadLink(threadId, 54795, true));
      if (threadId === thread54796.id) return Effect.succeed(makeThreadLink(threadId, 54796, true));
      return Effect.succeed(makeThreadLink(threadId, 54797, false));
    },
    [WS_METHODS.fogbugzStartXtTimer]: (input: typeof FogBugzStartXtTimerInput.Type) => {
      startedCases.push(input.caseId);
      timerState = {
        active: true,
        serverNow: "2026-12-06T19:31:00Z",
        uuidXtTime: `{TIME-${input.caseId}}`,
        uuidXtProject: "{XT-1}",
        projectLabel: "MGGM > OPS > Core",
        secondsActive: 120,
        minutesToday: 60,
        syncConfirmed: true,
        paused: false,
        activeTimers: 1,
        caseId: input.caseId,
        caseTitle: `Case #${input.caseId}`,
      };
      return Effect.void;
    },
    [WS_METHODS.fogbugzStopXtTimer]: (input: typeof FogBugzStopXtTimerInput.Type) => {
      stopPayloads.push(input);
      if (failNextStop) {
        failNextStop = false;
        return Effect.fail(new FogBugzError({ code: "response" }));
      }
      timerState = { active: false, serverNow: "2026-12-06T19:32:00Z" };
      return Effect.void;
    },
  });
  using _env = environment;
  appAtomRegistry.refresh(fogbugzEnvironment.status({ environmentId: ENVIRONMENT_ID, input: {} }));
  appAtomRegistry.refresh(
    fogbugzEnvironment.activeXtTimer({ environmentId: ENVIRONMENT_ID, input: {} }),
  );

  await page.viewport(960, 760);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <div className="grid grid-cols-2 gap-4 bg-background p-4">
        <div data-testid="details-54795" className="w-72">
          <FogBugzThreadContext
            threadRef={{ environmentId: ENVIRONMENT_ID, threadId: thread54795.id }}
            display="details"
          />
        </div>
        <div data-testid="details-54796" className="w-72">
          <FogBugzThreadContext
            threadRef={{ environmentId: ENVIRONMENT_ID, threadId: thread54796.id }}
            display="details"
          />
        </div>
        <div data-testid="panel-54795" className="h-60 overflow-hidden rounded-md border">
          <FogBugzIssueDetail
            environmentId={ENVIRONMENT_ID}
            caseId={54795}
            host={`fogbugz:${baseUrl}`}
          />
        </div>
        <div data-testid="panel-54796" className="h-60 overflow-hidden rounded-md border">
          <FogBugzIssueDetail
            environmentId={ENVIRONMENT_ID}
            caseId={54796}
            host={`fogbugz:${baseUrl}`}
          />
        </div>
        <div data-testid="details-54797" className="w-72">
          <FogBugzThreadContext
            threadRef={{ environmentId: ENVIRONMENT_ID, threadId: thread54797.id }}
            display="details"
          />
        </div>
      </div>
    </AppAtomRegistryProvider>,
  );

  const details54795 = screen.getByTestId("details-54795");
  const details54796 = screen.getByTestId("details-54796");
  const details54797 = screen.getByTestId("details-54797");
  const panel54795 = screen.getByTestId("panel-54795");
  const panel54796 = screen.getByTestId("panel-54796");

  // Idle: mapped cases show XT-Start; the unmapped case shows no button.
  await expect.element(details54795.getByRole("button", { name: "XT-Start" })).toBeVisible();
  await expect.element(panel54795.getByRole("button", { name: "XT-Start" })).toBeVisible();
  await expect.element(details54796.getByRole("button", { name: "XT-Start" })).toBeVisible();
  await expect.element(panel54796.getByRole("button", { name: "XT-Start" })).toBeVisible();
  expect(details54797.getByRole("button", { name: /XT-/ }).elements()).toHaveLength(0);

  // Starting from Thread Details flips both surfaces of the active case to XT-Stop.
  await userEvent.click(details54795.getByRole("button", { name: "XT-Start" }));
  await expect.element(details54795.getByRole("button", { name: "XT-Stop" })).toBeVisible();
  await expect.element(panel54795.getByRole("button", { name: "XT-Stop" })).toBeVisible();
  expect(
    details54795.getByRole("button", { name: "XT-Stop" }).element().querySelector("rect"),
  ).not.toBeNull();
  expect(
    panel54795.getByRole("button", { name: "XT-Stop" }).element().querySelector("rect"),
  ).not.toBeNull();
  await expect.element(details54796.getByRole("button", { name: "XT-Start" })).toBeVisible();
  await expect.element(panel54796.getByRole("button", { name: "XT-Start" })).toBeVisible();
  expect(startedCases).toEqual([54795]);

  // Switching to another case flips the previous case back to XT-Start everywhere.
  await userEvent.click(panel54796.getByRole("button", { name: "XT-Start" }));
  await expect.element(details54795.getByRole("button", { name: "XT-Start" })).toBeVisible();
  await expect.element(panel54795.getByRole("button", { name: "XT-Start" })).toBeVisible();
  await expect.element(details54796.getByRole("button", { name: "XT-Stop" })).toBeVisible();
  await expect.element(panel54796.getByRole("button", { name: "XT-Stop" })).toBeVisible();
  expect(startedCases).toEqual([54795, 54796]);

  // Locked stop reason disables XT-Stop across both surfaces.
  timerState = { ...timerState, stopUnavailableReason: "Desktop sync pending" };
  appAtomRegistry.refresh(
    fogbugzEnvironment.activeXtTimer({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  await expect.element(panel54796.getByRole("button", { name: "XT-Stop" })).toBeDisabled();
  await expect.element(details54796.getByRole("button", { name: "XT-Stop" })).toBeDisabled();

  // Clear lock and verify a failed stop refreshes the active timer without locking the button.
  const { stopUnavailableReason: _removed, ...unlockedTimer } = timerState;
  timerState = unlockedTimer;
  appAtomRegistry.refresh(
    fogbugzEnvironment.activeXtTimer({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  await expect.element(panel54796.getByRole("button", { name: "XT-Stop" })).toBeEnabled();
  const fetchesBeforeFailedStop = activeFetchCount;
  failNextStop = true;
  await userEvent.click(panel54796.getByRole("button", { name: "XT-Stop" }));
  await vi.waitFor(() => expect(activeFetchCount).toBeGreaterThan(fetchesBeforeFailedStop));
  await expect.element(panel54796.getByRole("button", { name: "XT-Stop" })).toBeEnabled();

  // Successful stop sends account-bound payload and flips the case back to XT-Start everywhere.
  await userEvent.click(details54796.getByRole("button", { name: "XT-Stop" }));
  await expect.element(details54796.getByRole("button", { name: "XT-Start" })).toBeVisible();
  await expect.element(panel54796.getByRole("button", { name: "XT-Start" })).toBeVisible();
  expect(stopPayloads.at(-1)).toEqual({
    connectionId,
    baseUrl,
    personId: 7,
    uuidXtTime: "{TIME-54796}",
  });

  // Even without showXtStart, an active timer still renders XT-Stop and clears on stop.
  timerState = {
    active: true,
    serverNow: "2026-12-06T19:33:00Z",
    uuidXtTime: "{TIME-54797}",
    secondsActive: 60,
    caseId: 54797,
    caseTitle: "Case #54797",
  };
  appAtomRegistry.refresh(
    fogbugzEnvironment.activeXtTimer({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  await expect.element(details54797.getByRole("button", { name: "XT-Stop" })).toBeVisible();
  await userEvent.click(details54797.getByRole("button", { name: "XT-Stop" }));
  await expect
    .element(details54797.getByRole("button", { name: "XT-Stop" }))
    .not.toBeInTheDocument();
  expect(details54797.getByRole("button", { name: /XT-/ }).elements()).toHaveLength(0);
});

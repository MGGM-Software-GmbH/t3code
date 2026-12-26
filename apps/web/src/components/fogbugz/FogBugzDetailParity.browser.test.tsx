import {
  FOGBUGZ_ATTACHMENT_ASSET,
  type AssetCreateUrlInput,
  type AssetCreateUrlResult,
} from "@t3tools/contracts/assets";
import {
  FogBugzError,
  type FogBugzCase,
  type FogBugzCaseContext,
  type FogBugzCaseContextInput,
  type FogBugzCaseEvent,
  type FogBugzCaseNotificationEvent,
  type FogBugzLabel,
  type FogBugzOptionsInput,
  type FogBugzUpdateInput,
} from "@t3tools/contracts/fogbugz";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type IssueListInput } from "@t3tools/contracts/issue";
import { createMemoryHistory } from "@tanstack/react-router";

import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Compile the lazy issues and chat views before the integrated journeys enter their test timeout.
import "~/components/ChatView";
import "~/components/fogbugz/FogBugzIssueDetail";
import "~/components/issue/IssuesPage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { fogbugzEnvironment } from "~/state/fogbugz";
import { useFogBugzCaseDraftStore } from "./fogbugzCaseDraftStore";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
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

let seq = 0;

function parityFixture(
  options: {
    mostRecentEventFirst?: boolean;
    allowEventReactions?: boolean;
    revisedEvent903?: boolean;
    showXtStartButton?: boolean;
    threads?: FakeThread[];
    omitHinweise?: boolean;
    extraContext?: Partial<FogBugzCaseContext>;
    onAssetCreateUrl?: (input: AssetCreateUrlInput) => Effect.Effect<AssetCreateUrlResult, unknown>;
  } = {},
) {
  const projectId = ProjectId.make("project-render");
  const projectLinks = [{ projectId, fogbugzProjectId: 12, fogbugzProjectGroupId: null }];
  const baseUrl = "https://fogbugz.example/FogBugz/";
  const connectionId = `parity-conn-${++seq}`;

  const labelCatalog: FogBugzLabel[] = [
    {
      id: 10,
      name: "Prio 0 !!!",
      color: "cc0000",
      description: "Critical blocker",
      mggmOnly: true,
    },
    { id: 11, name: "Billing", color: "2a7ae2", description: "Invoice related" },
    { id: 12, name: "Customer Visible", color: "2e8b57", description: "Shared tag" },
  ];
  let activeLabels: FogBugzLabel[] = [labelCatalog[0]!];

  let mainCase: FogBugzCase = {
    id: 100,
    title: "External ticket without XT project",
    projectId: 12,
    areaId: 1,
    projectName: "OPS Support",
    status: "1 ToDo",
    editing: { latestEventId: 903, statusId: 1, operations: ["edit", "assign", "resolve"] },
    open: true,
    assignedTo: 7,
    assignedToName: "Alex Developer",
    priority: "Normal",
    priorityId: 3,
    categoryId: 1,
    categoryName: "Bug",
    categoryIconType: 1,
    openedAt: "2026-12-01T10:00:00Z",
    notifiedAt: "2026-12-05T10:00:00Z",
    updatedAt: "2026-12-05T11:00:00Z",
    labels: activeLabels,
  };

  const parentCase: FogBugzCase = {
    ...mainCase,
    id: 90,
    title: "Parent epic case",
    labels: [labelCatalog[1]!],
  };

  let events: FogBugzCaseEvent[] = [
    {
      id: 901,
      author: "External User",
      createdAt: "2026-12-01T10:00:00Z",
      text: "First report body",
      verb: "Opened",
      evtDescription: "Opened by External User",
      editable: true,
      ixEdit: -1,
      canTogglePin: true,
      canToggleInternal: false,
      canAddReaction: true,
      reactions: [],
      attachments: [
        {
          fileName: "screenshot.png",
          url: `${baseUrl}default.asp?pg=pgDownload&ixAttachment=1`,
        },
      ],
    },
    {
      id: 902,
      author: "Alex Developer",
      createdAt: "2026-12-03T12:00:00Z",
      text: "Important pinned summary",
      verb: "Edited",
      evtDescription: "Edited by Alex Developer",
      angepinnt: true,
      pinOrder: 1,
      pinnedAt: "2026-12-03T12:05:00Z",
      editable: true,
      ixEdit: -1,
      canTogglePin: true,
      canToggleInternal: true,
      canAddReaction: true,
      ...(options.allowEventReactions
        ? {
            reactions: [
              {
                key: "+1",
                count: 1,
                mine: false,
                users: [{ id: 8, name: "Robin Tester", dt: "2026-12-03T12:10:00Z" }],
              },
            ],
          }
        : {}),
    },
    {
      id: 903,
      author: "Robin Tester",
      createdAt: "2026-12-05T11:00:00Z",
      text: "Latest follow-up comment",
      verb: "Assigned",
      evtDescription: "Assigned to Alex Developer by Robin Tester",
      editable: true,
      ixEdit: -1,
      canTogglePin: true,
      canToggleInternal: true,
      canAddReaction: true,
      ...(options.revisedEvent903
        ? {
            revisedAt: "2026-12-05T12:30:00Z",
            revisedBy: "Alex Developer",
          }
        : {}),
      ...(options.allowEventReactions ? { reactions: [] } : {}),
    },
  ];

  let notifications: FogBugzCaseNotificationEvent[] = [
    {
      eventId: 903,
      notifiedAt: "2026-12-05T11:00:00Z",
      oldestAt: "2026-12-05T11:00:00Z",
      readAt: null,
      actor: "Robin Tester",
      original: null,
      reason: 2,
      reasonLabel: "Zugewiesen",
      snapshot: "snap-903",
    },
    {
      eventId: 901,
      notifiedAt: "2026-12-01T10:00:00Z",
      oldestAt: "2026-12-01T10:00:00Z",
      readAt: null,
      actor: "External User",
      original: null,
      reason: 5,
      reasonLabel: "Neuer Fall",
      snapshot: "snap-901",
    },
  ];

  let xtProjectId: string | undefined;
  let xtProjectName: string | undefined;
  let erstpruefung = true;
  const writes: Array<typeof FogBugzUpdateInput.Type> = [];

  const environment = installFakeEnvironment(options.threads ?? [], {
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
        projects: projectLinks,
      }),
    [WS_METHODS.fogbugzCases]: () =>
      Effect.succeed({
        cases: [{ ...mainCase, labels: activeLabels }],
        projects: projectLinks,
        threads: [],
        truncated: false,
      }),
    [WS_METHODS.fogbugzIssueCandidates]: () =>
      Effect.succeed({ labels: [], assignees: [], truncated: false }),
    [WS_METHODS.fogbugzCaseOptions]: ({ field, intern }: typeof FogBugzOptionsInput.Type) => {
      if (field === "notify") {
        const people = [
          { id: 7, name: "Alex Developer", mggmUser: true },
          { id: 8, name: "Robin Tester", mggmUser: false },
          { id: 9, name: "Sonja Kaiser", mggmUser: true },
        ];
        return Effect.succeed(intern ? people.filter((person) => person.mggmUser) : people);
      }
      if (field === "labels") {
        return Effect.succeed(
          labelCatalog.map((label) => ({
            id: label.id!,
            name: label.name,
            color: label.color,
            ...(label.description ? { description: label.description } : {}),
            ...(label.mggmOnly ? { mggmOnly: label.mggmOnly } : {}),
          })),
        );
      }
      if (field === "xtProject") {
        return Effect.succeed([{ id: 1, name: "Client -> Main XT", value: "{XT-1111}" }]);
      }
      if (field === "xtCase") {
        return Effect.succeed([
          {
            id: 250,
            name: "Billing target umbrella",
            xtProjectUuid: "{XT-250}",
            xtProjectName: "Client > Umbrella",
          },
        ]);
      }
      if (field === "priority") {
        return Effect.succeed([
          { id: 1, name: "1 - Must Fix" },
          { id: 3, name: "3 - Normal" },
        ]);
      }
      if (field === "category") {
        return Effect.succeed([
          { id: 1, name: "Bug" },
          { id: 2, name: "Feature" },
        ]);
      }
      if (field === "area") {
        return Effect.succeed([
          { id: 1, name: "General" },
          { id: 2, name: "Billing" },
        ]);
      }
      if (field === "milestone") {
        return Effect.succeed([
          { id: 1, name: "Undecided" },
          { id: 4, name: "Sprint 12" },
        ]);
      }
      return Effect.succeed([]);
    },
    [WS_METHODS.fogbugzUpdateCase]: (input: typeof FogBugzUpdateInput.Type) => {
      writes.push(input);
      const { change } = input;
      if (change.kind === "addLabel") {
        const found = labelCatalog.find((l) => l.id === change.labelId);
        if (found && !activeLabels.some((l) => l.id === found.id)) {
          activeLabels = [...activeLabels, found];
          mainCase = { ...mainCase, labels: activeLabels };
        }
      } else if (change.kind === "removeLabel") {
        activeLabels = activeLabels.filter((l) => l.id !== change.labelId);
        mainCase = { ...mainCase, labels: activeLabels };
      } else if (change.kind === "editEvent") {
        events = events.map((ev) =>
          ev.id === change.eventId
            ? {
                ...ev,
                text: change.body,
                ixEdit: (ev.ixEdit ?? 0) + 1,
                revisedAt: "2026-12-05T12:00:00Z",
                revisedBy: "Alex Developer",
              }
            : ev,
        );
      } else if (change.kind === "toggleReaction") {
        events = events.map((ev) => {
          if (ev.id !== change.eventId) return ev;
          const existing = ev.reactions ?? [];
          const hit = existing.find((r) => r.key === change.reaction);
          const next = hit
            ? hit.mine
              ? existing
                  .map((r) =>
                    r.key === change.reaction ? { ...r, count: r.count - 1, mine: false } : r,
                  )
                  .filter((r) => r.count > 0)
              : existing.map((r) =>
                  r.key === change.reaction ? { ...r, count: r.count + 1, mine: true } : r,
                )
            : [
                ...existing,
                {
                  key: change.reaction,
                  count: 1,
                  mine: true,
                  users: [{ id: 7, name: "Alex Developer", dt: "2026-12-05T12:00:00Z" }],
                },
              ];
          return { ...ev, reactions: next };
        });
      } else if (change.kind === "togglePin") {
        events = events.map((ev) =>
          ev.id === change.eventId
            ? { ...ev, angepinnt: change.pinned, pinOrder: change.pinned ? 2 : 0 }
            : ev,
        );
      } else if (change.kind === "confirmNotification") {
        notifications = notifications.map((notice) =>
          change.eventId === 0 || notice.eventId === change.eventId
            ? {
                ...notice,
                readAt: "2026-12-05T12:01:00Z",
                restoreSnapshot: `restore-${notice.eventId}`,
              }
            : notice,
        );
      } else if (change.kind === "restoreNotification") {
        notifications = notifications.map((notice) =>
          notice.eventId === change.eventId
            ? { ...notice, readAt: null, snapshot: `snap-${notice.eventId}` }
            : notice,
        );
      } else if (change.kind === "applyMetadata") {
        if (change.title) mainCase = { ...mainCase, title: change.title };
        if (change.categoryId)
          mainCase = { ...mainCase, categoryId: change.categoryId, categoryName: "Feature" };
        if (change.xtProjectUuid) {
          xtProjectId = change.xtProjectUuid;
          xtProjectName = "Client -> Main XT";
        }
        if (change.addLabelIds) {
          for (const id of change.addLabelIds) {
            const found = labelCatalog.find((l) => l.id === id);
            if (found && !activeLabels.some((l) => l.id === found.id)) {
              activeLabels = [...activeLabels, found];
            }
          }
          mainCase = { ...mainCase, labels: activeLabels };
        }
        erstpruefung = false;
        mainCase = {
          ...mainCase,
          editing: { ...mainCase.editing!, latestEventId: mainCase.editing!.latestEventId + 1 },
        };
      } else if (change.kind === "title") {
        mainCase = {
          ...mainCase,
          title: change.title,
          editing: { ...mainCase.editing!, latestEventId: mainCase.editing!.latestEventId + 1 },
        };
      }
      return Effect.void;
    },
    [WS_METHODS.fogbugzCaseContext]: (input: typeof FogBugzCaseContextInput.Type) => {
      if (input.caseId === 90) {
        return Effect.succeed({
          case: parentCase,
          url: `${baseUrl}default.asp?90`,
          events: [
            {
              id: 801,
              author: "Alex Developer",
              createdAt: "2026-11-20T09:00:00Z",
              text: "Parent epic overview",
              verb: "Opened",
              evtDescription: "Opened by Alex Developer",
            },
          ],
          labels: parentCase.labels,
          mostRecentEventFirst: options.mostRecentEventFirst ?? true,
        });
      }
      const unread = notifications.filter((n) => n.readAt === null);
      return Effect.succeed({
        case: { ...mainCase, labels: activeLabels },
        url: `${baseUrl}default.asp?100`,
        events,
        bereich: "General",
        labels: activeLabels,
        mostRecentEventFirst: options.mostRecentEventFirst ?? true,
        mggmView: true,
        canChangeLabels: true,
        allowEventReactions: options.allowEventReactions ?? true,
        caseNotificationsEnabled: true,
        ...(options.showXtStartButton ? { showXtStartButton: true, canStartXtTimer: true } : {}),
        ...(xtProjectId ? { xtProjectId, xtProjectName } : {}),
        parent: {
          id: 90,
          readable: true,
          open: true,
          title: "Parent epic case",
          status: "1 ToDo",
          categoryId: 2,
          categoryName: "Feature",
          categoryIconType: 2,
          projectId: 12,
          projectName: "OPS Support",
        },
        subcases: [
          {
            id: 101,
            readable: true,
            open: true,
            title: "Open child task",
            status: "1 ToDo",
            categoryId: 1,
            categoryName: "Bug",
            categoryIconType: 1,
          },
          {
            id: 102,
            readable: true,
            open: false,
            title: "Closed child task",
            status: "Closed",
            categoryId: 1,
            categoryName: "Bug",
            categoryIconType: 1,
          },
        ],
        related: [
          {
            id: 103,
            readable: true,
            open: true,
            title: "Related billing case",
            status: "1 ToDo",
            categoryId: 2,
            categoryName: "Feature",
            categoryIconType: 2,
          },
          {
            id: 104,
            readable: true,
            open: false,
            title: "Closed related task",
            status: "Closed",
            categoryId: 1,
            categoryName: "Bug",
            categoryIconType: 1,
          },
        ],
        duplicates: [
          {
            id: 105,
            readable: true,
            open: false,
            title: "Duplicate report",
            status: "Closed",
            categoryId: 1,
            categoryName: "Bug",
            categoryIconType: 1,
          },
        ],
        notifications: {
          serverNow: "2026-12-05T12:00:00Z",
          ...(unread.length > 0 ? { caseSnapshot: "snap-case-all" } : {}),
          events: notifications,
        },
        ...(options.omitHinweise
          ? {}
          : {
              hinweise: {
                zielfehler: "",
                zuordnungFehlt: !xtProjectId && !erstpruefung,
                zuordnungText: !xtProjectId && !erstpruefung ? "XT project required!" : "",
                freigabeFehlt: true,
                freigabeText: "Approved hours required for this billable XT project.",
                bugAbrechenbar: mainCase.categoryId === 1,
                bugText: "Category Bug is assigned to a billable XT project.",
                mehrGesamt: "",
                mehrFreigabe: "",
                erstpruefung,
                metadatenZustand: erstpruefung ? "vorhanden" : "",
                ...(erstpruefung
                  ? {
                      metadatenVorschlag: {
                        vorschlagId: 50,
                        werte: {
                          falltitel: "Refined invoice export title",
                          kategorie: 2,
                          xtProjekt: "{XT-1111}",
                          labels: [11],
                        },
                        katalog: {
                          kategorien: { "2": "Feature" },
                          xtProjekte: { "{XT-1111}": "Client -> Main XT" },
                          labels: { "11": labelCatalog[1]! },
                        },
                      },
                    }
                  : {}),
              },
            }),
        ...options.extraContext,
      });
    },
    ...(options.onAssetCreateUrl ? { [WS_METHODS.assetsCreateUrl]: options.onAssetCreateUrl } : {}),
    [WS_METHODS.issuesList]: (_input: IssueListInput) =>
      Effect.succeed({
        viewers: {},
        entries: [],
        errors: [],
        nextCursors: {},
        scopes: [],
        trackers: [],
      }),
  });
  appAtomRegistry.refresh(fogbugzEnvironment.status({ environmentId: ENVIRONMENT_ID, input: {} }));
  return { environment, baseUrl, writes };
}

async function mountRoute(
  initialPath: string,
  settingsOverrides?: Partial<typeof DEFAULT_CLIENT_SETTINGS>,
) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
    ...settingsOverrides,
  });
  await page.viewport(1440, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [initialPath] }));
  await router.load();
  return await render(<AppRoot router={router} />, { router: false });
}

it("renders styled labels, pinned top + newest-first events, inline editing, reactions, notifications, alerts, suggestions, and hierarchy", async () => {
  const { environment, writes } = parityFixture({
    mostRecentEventFirst: true,
    allowEventReactions: true,
  });
  using _env = environment;
  await using screen = await mountRoute("/issues");

  // 1. Styled label appears in the case list
  const caseButton = screen.getByRole("button", {
    name: "#100 External ticket without XT project",
  });
  await expect.element(caseButton).toBeVisible();
  const rowArticle = caseButton.element().closest("article")!;
  expect(rowArticle.textContent).toContain("Prio 0 !!!");

  // Open case detail
  await userEvent.click(caseButton);
  await expect.element(screen.getByText("Important pinned summary")).toBeVisible();

  // 2. Pinned section at top + chronological newest-first order (903 -> 902 stub -> 901)
  await expect.element(screen.getByText("Pinned entries")).toBeVisible();
  await expect.element(screen.getByText("Jump to pinned entry")).toBeVisible();
  const lists = screen.container.querySelectorAll("section ol");
  expect(lists.length).toBe(2);
  const timelineItems = lists[1]!.querySelectorAll("li");
  expect(timelineItems).toHaveLength(3);
  expect(timelineItems[0]?.textContent).toContain("Latest follow-up comment");
  expect(timelineItems[1]?.textContent).toContain("Pinned at top");
  expect(timelineItems[2]?.textContent).toContain("First report body");

  // 3. Toggle header edit mode, then add label via popover & remove via X
  await userEvent.click(screen.getByRole("button", { name: "Edit case fields" }));
  await userEvent.click(screen.getByRole("button", { name: "Edit labels" }));
  await userEvent.click(page.getByRole("button", { name: "Billing" }));
  await vi.waitFor(() =>
    expect(writes.some((w) => w.change.kind === "addLabel" && w.change.labelId === 11)).toBe(true),
  );
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("button", { name: "Remove label Billing" }));
  await vi.waitFor(() =>
    expect(writes.some((w) => w.change.kind === "removeLabel" && w.change.labelId === 11)).toBe(
      true,
    ),
  );

  // 4. Inline CaseEvent editing on non-first event
  const editButtons = screen.getByRole("button", { name: "Edit entry" });
  await userEvent.click(editButtons.first());
  const editBox = screen.getByRole("textbox", { name: "Edit entry text" });
  await userEvent.clear(editBox);
  await userEvent.fill(editBox, "Updated pinned summary text");
  await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
  await expect.element(screen.getByText("Updated pinned summary text")).toBeVisible();

  // 5. Reactions: toggle existing +1 and add heart from picker
  await userEvent.click(screen.getByRole("button", { name: "Toggle reaction +1 (1)" }));
  await vi.waitFor(() =>
    expect(
      writes.some((w) => w.change.kind === "toggleReaction" && w.change.reaction === "+1"),
    ).toBe(true),
  );
  await userEvent.click(screen.getByRole("button", { name: "Add reaction" }).first());
  await userEvent.click(page.getByRole("button", { name: "Heart" }));
  await vi.waitFor(() =>
    expect(
      writes.some((w) => w.change.kind === "toggleReaction" && w.change.reaction === "heart"),
    ).toBe(true),
  );

  // 6. Notifications: single confirm + undo, then direct header bulk confirm without dialog
  await userEvent.click(screen.getByRole("button", { name: "Confirm", exact: true }).first());
  await expect.element(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  await expect.element(screen.getByRole("button", { name: "Confirm all" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Confirm all" }));
  expect(page.getByRole("dialog", { name: "Confirm all notifications?" }).elements()).toHaveLength(
    0,
  );
  await vi.waitFor(() =>
    expect(
      writes.some((w) => w.change.kind === "confirmNotification" && w.change.eventId === 0),
    ).toBe(true),
  );

  // 7. Warnings & Erstprüfung metadata suggestion apply all
  await expect
    .element(screen.getByText("Approved hours required for this billable XT project."))
    .toBeVisible();
  await expect.element(screen.getByText("Refined invoice export title")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Apply all" }));
  await vi.waitFor(() => expect(writes.some((w) => w.change.kind === "applyMetadata")).toBe(true));
  await expect
    .element(screen.getByRole("heading", { name: "Feature Refined invoice export title" }))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "XT: Client -> Main XT" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Remove label Billing" })).toBeVisible();

  // 8. Parent & collapsed subcases/related/duplicates navigation opens native FogBugz tab
  await expect.element(screen.getByText("Open child task")).not.toBeVisible();
  await expect.element(screen.getByText("Related billing case")).not.toBeVisible();
  await expect.element(screen.getByText("Duplicate report")).not.toBeVisible();
  await userEvent.click(screen.getByText("Subcases (1 open, 1 closed)"));
  await expect.element(screen.getByText("Open child task")).toBeVisible();
  await expect.element(screen.getByText("Show 1 closed subcases")).toBeVisible();
  await userEvent.click(screen.getByText("Related cases (2)"));
  await expect.element(screen.getByText("Related billing case")).toBeVisible();
  await userEvent.click(screen.getByText("Duplicates (1)"));
  await expect.element(screen.getByText("Duplicate report")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: /#90.*Parent epic case/ }));
  await expect.element(screen.getByText("Parent epic overview")).toBeVisible();
});

it("filters empty edits via Tidy switch, supports XT case search & XT-Start, and renders bordered side-by-side effort bars", async () => {
  using storageCleanup = new DisposableStack();
  storageCleanup.defer(() => window.localStorage.removeItem("t3.fogbugz.tidyCaseEvents"));
  window.localStorage.removeItem("t3.fogbugz.tidyCaseEvents");
  const projectId = ProjectId.make("project-render");
  const projectLinks = [{ projectId, fogbugzProjectId: 12, fogbugzProjectGroupId: null }];
  const baseUrl = "https://fogbugz.example/FogBugz/";
  const connectionId = `tidy-xt-conn-${++seq}`;
  let xtFallId: number | undefined;
  let xtFallTitle: string | undefined;
  let effectiveXtProjectName: string | undefined;
  let startedCaseIds: number[] = [];
  const xtSearchQueries: Array<string | undefined> = [];

  const baseCase: FogBugzCase = {
    id: 200,
    title: "Tidy & XT showcase case",
    projectId: 12,
    areaId: 1,
    projectName: "OPS Support",
    status: "1 ToDo",
    editing: { latestEventId: 1004, statusId: 1, operations: ["edit", "assign", "resolve"] },
    open: true,
    assignedTo: 7,
    assignedToName: "Alex Developer",
    priority: "Normal",
    priorityId: 3,
    categoryId: 1,
    categoryName: "Bug",
    categoryIconType: 1,
    openedAt: "2026-12-01T10:00:00Z",
    notifiedAt: null,
    updatedAt: "2026-12-05T11:00:00Z",
  };

  const environment = installFakeEnvironment([], {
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
        projects: projectLinks,
      }),
    [WS_METHODS.fogbugzCases]: () =>
      Effect.succeed({ cases: [baseCase], projects: projectLinks, threads: [], truncated: false }),
    [WS_METHODS.fogbugzIssueCandidates]: () =>
      Effect.succeed({ labels: [], assignees: [], truncated: false }),
    [WS_METHODS.fogbugzCaseOptions]: ({ field, query }: typeof FogBugzOptionsInput.Type) => {
      if (field === "xtCase") {
        xtSearchQueries.push(query);
        return Effect.succeed([
          {
            id: 250,
            name: "Feature billing umbrella",
            xtProjectUuid: "{XT-250}",
            xtProjectName: "Client > Umbrella",
          },
          {
            id: 251,
            name: "Unmapped umbrella",
          },
        ]);
      }
      return Effect.succeed([]);
    },
    [WS_METHODS.fogbugzUpdateCase]: (input: typeof FogBugzUpdateInput.Type) => {
      if (input.change.kind === "submitChanges" && input.change.xtFallId !== undefined) {
        xtFallId = input.change.xtFallId ?? undefined;
        xtFallTitle = xtFallId === 250 ? "Feature billing umbrella" : undefined;
        effectiveXtProjectName = xtFallId === 250 ? "Client > Umbrella" : undefined;
      }
      return Effect.void;
    },
    [WS_METHODS.fogbugzStartXtTimer]: (input: { caseId: number }) => {
      startedCaseIds = [...startedCaseIds, input.caseId];
      return Effect.void;
    },
    [WS_METHODS.fogbugzCaseContext]: () =>
      Effect.succeed({
        case: baseCase,
        url: `${baseUrl}default.asp?200`,
        bereich: "General",
        mggmView: true,
        mostRecentEventFirst: true,
        showXtStartButton: true,
        canStartXtTimer: xtFallId !== undefined,
        ...(xtFallId === undefined
          ? {
              xtStartUnavailableReason: "No XT project assigned yet.",
              xtZielFehler: "Target XT project missing.",
            }
          : {}),
        ...(xtFallId !== undefined
          ? { xtFallId, xtFallTitle, effectiveXtProjectId: "{XT-250}", effectiveXtProjectName }
          : {}),
        aufwand: {
          hrsBillableEst: 10,
          hrsCurrEst: 12,
          hrsXtTotal: 6,
          hrsXtBillable: 5,
          hrsXtCurrentMonthTotal: 2,
          hrsXtCurrentMonthBillable: 2,
        },
        events: [
          {
            id: 1001,
            eventType: 1,
            author: "Alex Developer",
            createdAt: "2026-12-01T10:00:00Z",
            text: "Initial case text",
            verb: "Opened",
            evtDescription: "Opened by Alex Developer",
          },
          {
            id: 1002,
            eventType: 2,
            author: "Alex Developer",
            createdAt: "2026-12-02T10:00:00Z",
            text: "",
            verb: "Edited",
            evtDescription: "Edited by Alex Developer",
            changes: "Priority changed from 4 to 3.",
          },
          {
            id: 1003,
            eventType: 2,
            author: "Alex Developer",
            createdAt: "2026-12-03T10:00:00Z",
            text: "",
            verb: "Edited",
            evtDescription: "Edited with attachment",
            attachments: [{ fileName: "spec.txt", url: `${baseUrl}att/1` }],
          },
          {
            id: 1004,
            eventType: 2,
            author: "Alex Developer",
            createdAt: "2026-12-04T10:00:00Z",
            text: "",
            angepinnt: true,
            verb: "Edited",
            evtDescription: "Pinned empty metadata edit",
            changes: "Milestone updated.",
          },
        ],
      }),
    [WS_METHODS.issuesList]: () =>
      Effect.succeed({
        viewers: {},
        entries: [],
        errors: [],
        nextCursors: {},
        scopes: [],
        trackers: [],
      }),
  });
  appAtomRegistry.refresh(fogbugzEnvironment.status({ environmentId: ENVIRONMENT_ID, input: {} }));
  using _env = environment;
  await using screen = await mountRoute("/issues");
  await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));

  await userEvent.click(screen.getByRole("button", { name: "#200 Tidy & XT showcase case" }));
  await expect.element(screen.getByText("Initial case text")).toBeVisible();

  // Standalone xtZielFehler is shown even without hinweise.
  await expect.element(screen.getByText("Target XT project missing.")).toBeVisible();

  // Tidy is active by default: empty edit (1002) is hidden; attachment edit (1003) and pinned edit (1004) stay visible.
  const tidySwitch = screen.getByRole("switch", { name: "Tidy" });
  await expect.element(tidySwitch).toBeChecked();
  expect(screen.getByText("Priority changed from 4 to 3.").elements()).toHaveLength(0);
  await expect.element(screen.getByText("Edited with attachment")).toBeVisible();
  await expect.element(screen.getByText("Pinned empty metadata edit")).toBeVisible();

  // Toggling Tidy off reveals the hidden empty edit event and persists to localStorage.
  await userEvent.click(tidySwitch);
  await expect.element(screen.getByText("Priority changed from 4 to 3.")).toBeVisible();
  expect(window.localStorage.getItem("t3.fogbugz.tidyCaseEvents")).toBe("false");

  // Effort bars sit side-by-side at desktop width (1440px) with visible borders and items-start alignment.
  const customerCard = screen.getByText("Customer approval").first().element().closest("details")!;
  const totalCard = screen.getByText("Total estimate").first().element().closest("details")!;
  expect(getComputedStyle(customerCard).borderTopWidth).toBe("1px");
  expect(getComputedStyle(totalCard).borderTopWidth).toBe("1px");
  expect(
    Math.abs(customerCard.getBoundingClientRect().top - totalCard.getBoundingClientRect().top),
  ).toBeLessThan(2);
  expect(totalCard.getBoundingClientRect().left).toBeGreaterThan(
    customerCard.getBoundingClientRect().right - 1,
  );

  // Disabled XT-Start button still displays its unavailable-reason tooltip on hover.
  const xtStartBtn = screen.getByRole("button", { name: "XT-Start" });
  await expect.element(xtStartBtn).toBeDisabled();
  await userEvent.hover(xtStartBtn.element().parentElement!);
  await expect.element(page.getByText("No XT project assigned yet.")).toBeVisible();

  // Selecting an XT case without an XT project previews a warning; switching to a mapped case stages a chip and locks XT project.
  await userEvent.click(screen.getByRole("button", { name: "Edit case fields" }));
  await userEvent.click(screen.getByRole("button", { name: "XT case: None" }));
  await userEvent.fill(page.getByRole("textbox", { name: "Search XT case" }), "umbrella");
  await vi.waitFor(() => expect(xtSearchQueries).toContain("umbrella"));
  await userEvent.click(page.getByRole("button", { name: /#251.*Unmapped umbrella/ }));
  await expect
    .element(screen.getByText("Linked XT case #251 has no XT project assigned."))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "XT: None" })).toBeDisabled();

  await userEvent.click(screen.getByRole("button", { name: "XT case: #251" }));
  await userEvent.click(page.getByRole("button", { name: /#250.*Feature billing umbrella/ }));
  await expect.element(screen.getByTestId("fogbugz-composer-chips")).toBeVisible();
  expect(screen.getByTestId("fogbugz-composer-chips").element().textContent).toContain(
    "XT case: #250",
  );
  await expect
    .element(screen.getByRole("button", { name: "XT: Client > Umbrella" }))
    .toBeDisabled();

  // Submit staged XT case link atomically, then verify XT-Start enables and fires.
  await userEvent.click(screen.getByRole("button", { name: "Submit changes" }));
  await expect.element(xtStartBtn).toBeEnabled();
  await userEvent.click(xtStartBtn);
  await vi.waitFor(() => expect(startedCaseIds).toEqual([200]));
});

it("stages multi-field edits with attachments, toggles Teams-style Markdown toolbar, renders Markdown + Mermaid, and preserves drafts on conflict", async () => {
  const projectId = ProjectId.make("project-render");
  const projectLinks = [{ projectId, fogbugzProjectId: 12, fogbugzProjectGroupId: null }];
  const baseUrl = "https://fogbugz.example/FogBugz/";
  const connectionId = `composer-md-conn-${++seq}`;
  const writes: Array<typeof FogBugzUpdateInput.Type> = [];
  let failNextConflict = true;

  let currentCase: FogBugzCase = {
    id: 300,
    title: "Composer & Markdown case",
    projectId: 12,
    areaId: 1,
    projectName: "OPS Support",
    status: "1 ToDo",
    editing: { latestEventId: 2001, statusId: 1, operations: ["edit", "assign", "resolve"] },
    open: true,
    assignedTo: 7,
    assignedToName: "Alex Developer",
    priority: "Normal",
    priorityId: 3,
    categoryId: 1,
    categoryName: "Bug",
    categoryIconType: 1,
    openedAt: "2026-12-01T10:00:00Z",
    notifiedAt: null,
    updatedAt: "2026-12-05T11:00:00Z",
  };

  let events: Array<{
    id: number;
    eventType: number;
    author: string;
    createdAt: string;
    text: string;
    verb: string;
    evtDescription: string;
    editable?: boolean;
    ixEdit?: number;
  }> = [
    {
      id: 2001,
      eventType: 1,
      author: "Alex Developer",
      createdAt: "2026-12-01T10:00:00Z",
      verb: "Opened",
      evtDescription: "Opened by Alex Developer",
      editable: true,
      ixEdit: 0,
      text: [
        "**Important** ==highlighted== item",
        "",
        "- [x] First task",
        "",
        `<img src=x onerror=alert(1)> See [event](${baseUrl}default.asp?300#BugEvent.2001)`,
        "",
        "```mermaid",
        "flowchart TD",
        "  A[Start] --> B[End]",
        "```",
      ].join("\n"),
    },
  ];

  const environment = installFakeEnvironment([], {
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
        projects: projectLinks,
      }),
    [WS_METHODS.fogbugzCases]: () =>
      Effect.succeed({
        cases: [currentCase],
        projects: projectLinks,
        threads: [],
        truncated: false,
      }),
    [WS_METHODS.fogbugzIssueCandidates]: () =>
      Effect.succeed({ labels: [], assignees: [], truncated: false }),
    [WS_METHODS.fogbugzCaseOptions]: ({ field, categoryId }: typeof FogBugzOptionsInput.Type) => {
      if (field === "priority") {
        return Effect.succeed([
          { id: 1, name: "1 - Must Fix" },
          { id: 3, name: "3 - Normal" },
        ]);
      }
      if (field === "category") {
        return Effect.succeed([
          { id: 1, name: "Bug" },
          { id: 2, name: "Feature" },
        ]);
      }
      if (field === "status") {
        if (categoryId === 2) {
          return Effect.succeed([
            { id: 20, name: "Feature Active", resolved: false },
            { id: 21, name: "Feature Done", resolved: true },
          ]);
        }
        return Effect.succeed([
          { id: 1, name: "1 ToDo", resolved: false },
          { id: 2, name: "Resolved (Fixed)", resolved: true },
        ]);
      }
      if (field === "assignee") {
        return Effect.succeed([
          { id: 7, name: "Alex Developer" },
          { id: 8, name: "Robin Tester" },
        ]);
      }
      return Effect.succeed([]);
    },
    [WS_METHODS.fogbugzUpdateCase]: (input: typeof FogBugzUpdateInput.Type) => {
      writes.push(input);
      if (input.change.kind === "submitChanges") {
        if (failNextConflict) {
          failNextConflict = false;
          currentCase = {
            ...currentCase,
            editing: { ...currentCase.editing!, latestEventId: 2002 },
          };
          return Effect.fail(new FogBugzError({ code: "case_conflict" }));
        }
        if (input.change.title) currentCase = { ...currentCase, title: input.change.title };
        if (input.change.priorityId)
          currentCase = {
            ...currentCase,
            priorityId: input.change.priorityId,
            priority: "Must Fix",
          };
        if (input.change.body) {
          events = [
            ...events,
            {
              id: 2003,
              eventType: 2,
              author: "Alex Developer",
              createdAt: "2026-12-05T12:00:00Z",
              verb: "Edited",
              evtDescription: "Edited by Alex Developer",
              text: input.change.body,
            },
          ];
        }
        currentCase = {
          ...currentCase,
          editing: { ...currentCase.editing!, latestEventId: 2003 },
        };
      }
      return Effect.void;
    },
    [WS_METHODS.fogbugzCaseContext]: () =>
      Effect.succeed({
        case: currentCase,
        url: `${baseUrl}default.asp?300`,
        bereich: "General",
        mggmView: true,
        mostRecentEventFirst: false,
        events,
      }),
    [WS_METHODS.issuesList]: () =>
      Effect.succeed({
        viewers: {},
        entries: [],
        errors: [],
        nextCursors: {},
        scopes: [],
        trackers: [],
      }),
  });
  appAtomRegistry.refresh(fogbugzEnvironment.status({ environmentId: ENVIRONMENT_ID, input: {} }));
  using _env = environment;
  await using screen = await mountRoute("/issues");
  await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
  await userEvent.click(screen.getByRole("button", { name: "#300 Composer & Markdown case" }));

  // 1. Markdown + ==highlight== + escaped raw HTML + same-case #BugEvent link + Mermaid render inside CaseEvent card.
  await expect.element(screen.getByText("Important")).toBeVisible();
  const markEl = screen.container.querySelector("mark");
  expect(markEl?.textContent).toBe("highlighted");
  expect(screen.container.querySelector("img")).toBeNull();
  await userEvent.click(screen.getByRole("link", { name: "event", exact: true }));
  await vi.waitFor(() => {
    expect(screen.container.querySelector("li.ring-2")).not.toBeNull();
  });
  await vi.waitFor(() => {
    expect(screen.container.querySelector("[data-markdown-mermaid]")).not.toBeNull();
  });

  // 1b. Category -> Status staging clears dependent Status chip when Category chip is removed.
  await userEvent.click(screen.getByRole("button", { name: "Edit case fields" }));
  await userEvent.click(screen.getByRole("button", { name: "Bug", exact: true }));
  await userEvent.click(page.getByRole("menuitem", { name: "Feature" }));
  await userEvent.click(screen.getByRole("button", { name: "1 ToDo", exact: true }));
  await userEvent.click(page.getByRole("menuitem", { name: "Feature Done" }));
  // Resolving disables Internal switch with explanation tooltip.
  await expect.element(screen.getByRole("switch", { name: "Internal" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Remove Category: Feature" }));
  await expect.element(screen.getByTestId("fogbugz-composer-chips")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("switch", { name: "Internal" })).toBeEnabled();

  // 2. Inline event edit includes Markdown toolbar + Preview + No email Switch.
  await userEvent.click(screen.getByRole("button", { name: "Edit entry" }));
  await expect.element(screen.getByRole("toolbar", { name: "Markdown formatting" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Preview" }));
  await expect.element(screen.getByRole("button", { name: "Write" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

  // 3. Teams-style pen toggle shows/hides Markdown toolbar in bottom composer.
  expect(screen.getByRole("toolbar", { name: "Markdown formatting" }).elements()).toHaveLength(0);
  await userEvent.click(screen.getByRole("button", { name: "Toggle formatting toolbar" }));
  const toolbar = screen.getByRole("toolbar", { name: "Markdown formatting" });
  await expect.element(toolbar).toBeVisible();
  await userEvent.click(toolbar.getByRole("button", { name: "Highlight" }));
  const composerBox = screen.getByRole("textbox", { name: "Add a comment" });
  await expect.element(composerBox).toHaveValue("==highlighted text==");

  // 4. Stage title + priority + assignee, remove assignee chip, attach file, toggle switches.
  await userEvent.click(screen.getByRole("button", { name: "Edit title" }));
  const titleInput = screen.getByRole("textbox", { name: "Case title" });
  await userEvent.clear(titleInput);
  await userEvent.fill(titleInput, "Atomic staged title");
  await userEvent.click(screen.getByRole("button", { name: "Save title" }));

  await userEvent.click(screen.getByRole("button", { name: "Prio 3 · Normal" }));
  await userEvent.click(page.getByRole("menuitem", { name: "1 - Must Fix" }));

  await userEvent.click(screen.getByRole("button", { name: "Assigned to Alex Developer" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Robin Tester" }));

  const chips = screen.getByTestId("fogbugz-composer-chips");
  expect(chips.element().textContent).toContain("Title: Atomic staged title");
  expect(chips.element().textContent).toContain("Priority: 1 - Must Fix");
  expect(chips.element().textContent).toContain("Assigned: Robin Tester");

  // Remove the assignee chip before submitting.
  await userEvent.click(screen.getByRole("button", { name: "Remove Assigned: Robin Tester" }));
  expect(chips.element().textContent).not.toContain("Assigned: Robin Tester");

  // Attach an empty file (rejected with toast) and a valid file via the hidden file input.
  const fileInput = screen.container.querySelector<HTMLInputElement>(
    '[data-fogbugz-case-drop-target="true"] input[type="file"]',
  )!;
  const emptyFile = new File([], "empty.txt", { type: "text/plain" });
  await userEvent.upload(fileInput, emptyFile);
  await expect.element(page.getByText("Empty file skipped")).toBeVisible();
  const testFile = new File(["attachment payload"], "spec.txt", { type: "text/plain" });
  await userEvent.upload(fileInput, testFile);
  await vi.waitFor(() => expect(chips.element().textContent).toContain("spec.txt"));

  await userEvent.click(screen.getByRole("switch", { name: "Internal" }));
  await userEvent.click(screen.getByRole("switch", { name: "No email" }));

  // First submit hits conflict -> staged chips, comment, and attachment stay preserved!
  await userEvent.click(screen.getByRole("button", { name: "Submit changes" }));
  await expect.element(page.getByText("The case changes could not be saved")).toBeVisible();
  expect(chips.element().textContent).toContain("Title: Atomic staged title");
  expect(chips.element().textContent).toContain("spec.txt");
  await expect.element(composerBox).toHaveValue("==highlighted text==");

  // Retry succeeds with ONE atomic submitChanges payload containing title, priority, comment, flags, and file!
  await userEvent.click(screen.getByRole("button", { name: "Submit changes" }));
  await vi.waitFor(() => expect(writes).toHaveLength(2));
  const finalWrite = writes[1]!;
  expect(finalWrite.change).toMatchObject({
    kind: "submitChanges",
    title: "Atomic staged title",
    priorityId: 1,
    body: "==highlighted text==",
    intern: true,
    ohneMail: true,
    attachments: [
      {
        name: "spec.txt",
        mimeType: "text/plain",
      },
    ],
  });
  expect((finalWrite.change as { personId?: number }).personId).toBeUndefined();
  await expect.element(screen.getByTestId("fogbugz-composer-chips")).not.toBeInTheDocument();
  await expect.element(composerBox).toHaveValue("");
});

it("hides reaction controls when project disables event reactions", async () => {
  const { environment } = parityFixture({ allowEventReactions: false });
  using _env = environment;
  await using screen = await mountRoute("/issues");
  await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
  await userEvent.click(
    screen.getByRole("button", { name: "#100 External ticket without XT project" }),
  );
  await expect.element(screen.getByText("Important pinned summary")).toBeVisible();
  expect(screen.getByRole("button", { name: "Add reaction" }).elements()).toHaveLength(0);
});

it("previews and opens FogBugz case links from chat beside the thread", async () => {
  const baseUrl = "https://fogbugz.example/FogBugz/";
  const baseThread = threadWithHistory("chat-link-test", 1);
  const thread: FakeThread = {
    ...baseThread,
    items: baseThread.items.map((item, idx) =>
      idx === 1
        ? ({
            ...item,
            text: `Please review [Case #100](${baseUrl}default.asp?100#BugEvent.901) right away.`,
          } as typeof item)
        : item,
    ),
  };
  const { environment } = parityFixture({ threads: [thread] });
  using _env = environment;
  await using screen = await mountRoute(`/${ENVIRONMENT_ID}/${thread.id}`);

  const caseLink = screen.getByRole("link", { name: "Case #100" });
  await expect.element(caseLink).toBeVisible();
  await userEvent.hover(caseLink);
  await expect.element(page.getByText("External ticket without XT project")).toBeVisible();

  await userEvent.click(caseLink);
  await expect.element(screen.getByText("Important pinned summary")).toBeVisible();
  await expect.element(screen.getByText("First report body")).toBeVisible();
});

it("keeps FogBugz event header icon order (Edit rightmost) and preserves scroll on reaction and notification actions", async () => {
  const { environment, writes } = parityFixture({ allowEventReactions: true });
  using _env = environment;
  await page.viewport(1440, 520);
  await using screen = await mountRoute("/issues");
  await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
  await userEvent.click(
    screen.getByRole("button", { name: "#100 External ticket without XT project" }),
  );
  await expect.element(screen.getByText("Important pinned summary")).toBeVisible();

  // Verify exact FogBugz header icon order: Add reaction, reaction pills, Copy, Internal, Pin, Edit (rightmost).
  const pinnedCard = screen.container
    .querySelectorAll<HTMLLIElement>("section ol")[0]!
    .querySelector("li")!;
  const headerButtons = Array.from(
    pinnedCard
      .querySelector('[data-slot="fogbugz-event-actions"]')!
      .querySelectorAll<HTMLButtonElement>("button"),
  );
  expect(headerButtons.map((btn) => btn.getAttribute("aria-label"))).toEqual([
    "Add reaction",
    "Toggle reaction +1 (1)",
    "Copy link to event",
    "Mark entry internal",
    "Unpin entry",
    "Edit entry",
  ]);
  const xs = headerButtons.map((btn) => btn.getBoundingClientRect().left);
  for (let i = 1; i < xs.length; i++) {
    expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
  }

  // Scroll the detail pane down so the pinned card is still visible and verify toggling/adding reactions never shifts scrollTop.
  const scroller = screen.container.querySelector<HTMLElement>("section.overflow-y-auto")!;
  pinnedCard.scrollIntoView({ block: "center" });
  expect(scroller.scrollTop).toBeGreaterThanOrEqual(120);
  const beforeReactionScroll = scroller.scrollTop;

  await userEvent.click(screen.getByRole("button", { name: "Toggle reaction +1 (1)" }));
  await expect
    .element(screen.getByRole("button", { name: "Toggle reaction +1 (2)" }))
    .toBeVisible();
  expect(writes.some((w) => w.change.kind === "toggleReaction" && w.change.reaction === "+1")).toBe(
    true,
  );
  expect(Math.abs(scroller.scrollTop - beforeReactionScroll)).toBeLessThan(2);

  await userEvent.click(screen.getByRole("button", { name: "Add reaction" }).first());
  await userEvent.click(page.getByRole("button", { name: "Heart" }));
  await expect
    .element(screen.getByRole("button", { name: "Toggle reaction heart (1)" }))
    .toBeVisible();
  expect(
    writes.some((w) => w.change.kind === "toggleReaction" && w.change.reaction === "heart"),
  ).toBe(true);
  expect(Math.abs(scroller.scrollTop - beforeReactionScroll)).toBeLessThan(2);

  // Confirming and undoing an event notification while scrolled down keeps the card anchored in place.
  const chronologicalCards = screen.container
    .querySelectorAll<HTMLLIElement>("section ol")[1]!
    .querySelectorAll("li");
  const noticedCard = chronologicalCards[0]!;
  noticedCard.scrollIntoView({ block: "center" });
  expect(scroller.scrollTop).toBeGreaterThan(100);
  const beforeNoticeCardTop = noticedCard.getBoundingClientRect().top;

  await userEvent.click(screen.getByRole("button", { name: "Confirm", exact: true }).first());
  await expect.element(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  expect(scroller.scrollTop).toBeGreaterThan(100);
  expect(Math.abs(noticedCard.getBoundingClientRect().top - beforeNoticeCardTop)).toBeLessThan(2);

  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  await expect
    .element(screen.getByRole("button", { name: "Confirm", exact: true }).first())
    .toBeVisible();
  expect(scroller.scrollTop).toBeGreaterThan(100);
  expect(Math.abs(noticedCard.getBoundingClientRect().top - beforeNoticeCardTop)).toBeLessThan(2);
});

it("wraps narrow FogBugz event headers across the full card width from line two without hanging indents", async () => {
  const { environment } = parityFixture({ allowEventReactions: true, revisedEvent903: true });
  using _env = environment;
  await using screen = await mountRoute("/issues");
  await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
  await userEvent.click(
    screen.getByRole("button", { name: "#100 External ticket without XT project" }),
  );
  await expect.element(screen.getByText("Latest follow-up comment")).toBeVisible();

  const targetCard = screen.container
    .querySelectorAll<HTMLLIElement>("section ol")[1]!
    .querySelector("li")!;
  const actions = targetCard.querySelector<HTMLElement>('[data-slot="fogbugz-event-actions"]')!;
  const header = actions.parentElement!;

  const measureHeaderLines = () => {
    const rects: DOMRect[] = [];
    const walker = document.createTreeWalker(header, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      if (actions.contains(node)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width > 0.5 && rect.height > 0.5) {
          rects.push(rect);
        }
      }
    }
    const grouped: Array<{ top: number; minLeft: number; maxRight: number }> = [];
    for (const rect of rects.toSorted((a, b) => a.top - b.top || a.left - b.left)) {
      const existing = grouped.find((line) => Math.abs(line.top - rect.top) < 6);
      if (existing) {
        existing.minLeft = Math.min(existing.minLeft, rect.left);
        existing.maxRight = Math.max(existing.maxRight, rect.right);
      } else {
        grouped.push({ top: rect.top, minLeft: rect.left, maxRight: rect.right });
      }
    }
    return grouped;
  };

  // Desktop baseline: actions sit flush-right and stay clear of header text.
  const desktopHeaderRect = header.getBoundingClientRect();
  const desktopActionsRect = actions.getBoundingClientRect();
  const desktopLines = measureHeaderLines();
  expect(desktopLines.length).toBeGreaterThanOrEqual(1);
  expect(Math.abs(desktopActionsRect.right - desktopHeaderRect.right)).toBeLessThan(2);
  expect(desktopLines[0]!.maxRight).toBeLessThanOrEqual(desktopActionsRect.left + 1);

  // Narrow mobile viewport: line 2 onward spans underneath the floated action icons with flush-left alignment.
  await page.viewport(375, 700);
  await vi.waitFor(() => {
    expect(header.getBoundingClientRect().width).toBeLessThan(360);
  });

  const mobileHeaderRect = header.getBoundingClientRect();
  const mobileActionsRect = actions.getBoundingClientRect();
  const mobileLines = measureHeaderLines();
  expect(mobileLines.length).toBeGreaterThanOrEqual(2);
  expect(mobileLines[1]!.top).toBeGreaterThanOrEqual(mobileActionsRect.bottom - 2);
  expect(mobileLines[1]!.maxRight).toBeGreaterThan(mobileActionsRect.left);
  expect(Math.max(...mobileLines.slice(1).map((line) => line.maxRight))).toBeGreaterThan(
    mobileActionsRect.left + 80,
  );
  for (const wrappedLine of mobileLines.slice(1)) {
    expect(Math.abs(wrappedLine.minLeft - mobileHeaderRect.left)).toBeLessThan(2);
  }
});

it("toggles compact readonly header vs comboboxes, renders icon-only composer switches, and stages removable notify recipients", async () => {
  const { environment, writes } = parityFixture({ allowEventReactions: true });
  using _env = environment;
  await using screen = await mountRoute("/issues");
  await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
  await userEvent.click(
    screen.getByRole("button", { name: "#100 External ticket without XT project" }),
  );
  await expect.element(screen.getByText("Latest follow-up comment")).toBeVisible();

  // Header starts in compact structured readonly mode without comboboxes or label edit button.
  const metadataBox = () =>
    screen.container.querySelector<HTMLElement>('[data-slot="fogbugz-header-metadata"]')!;
  expect(metadataBox().getAttribute("data-mode")).toBe("readonly");
  expect(metadataBox().textContent).toContain("Assigned");
  expect(metadataBox().textContent).toContain("Alex Developer");
  expect(metadataBox().textContent).toContain("Area");
  expect(metadataBox().textContent).toContain("General");
  expect(screen.getByRole("button", { name: "Edit labels" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Prio 3 · Normal" }).elements()).toHaveLength(0);

  // Toggling edit mode reveals comboboxes & label editor; staged priority stays reflected after toggling back.
  const toggleBtn = screen.getByRole("button", { name: "Edit case fields" });
  await expect.element(toggleBtn).toHaveAttribute("aria-pressed", "false");
  await userEvent.click(toggleBtn);
  expect(metadataBox().getAttribute("data-mode")).toBe("edit");
  await expect.element(toggleBtn).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("button", { name: "Edit labels" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Prio 3 · Normal" }));
  await userEvent.click(page.getByRole("menuitem", { name: "1 - Must Fix" }));
  await userEvent.click(toggleBtn);
  expect(metadataBox().getAttribute("data-mode")).toBe("readonly");
  expect(metadataBox().textContent).toContain("1 - Must Fix");
  await userEvent.click(screen.getByRole("button", { name: "Remove Priority: 1 - Must Fix" }));

  // Notify icon sits between paperclip and pen; Internal & No email switches show icons without text labels.
  const attachBtn = screen.getByRole("button", { name: "Attach files" });
  const notifyBtn = screen.getByRole("button", { name: "Notify additional users" });
  const penBtn = screen.getByRole("button", { name: "Toggle formatting toolbar" });
  expect(notifyBtn.element().getBoundingClientRect().left).toBeGreaterThan(
    attachBtn.element().getBoundingClientRect().right - 1,
  );
  expect(penBtn.element().getBoundingClientRect().left).toBeGreaterThan(
    notifyBtn.element().getBoundingClientRect().right - 1,
  );
  const internalSwitch = screen.getByRole("switch", { name: "Internal" });
  const noEmailSwitch = screen.getByRole("switch", { name: "No email" });
  expect(internalSwitch.element().closest("label")?.textContent?.trim()).toBe("");
  expect(noEmailSwitch.element().closest("label")?.textContent?.trim()).toBe("");

  // Select multiple recipients sequentially -> removable chips appear in the composer panel.
  await userEvent.click(notifyBtn);
  await userEvent.click(page.getByRole("button", { name: "Alex Developer" }));
  await userEvent.click(page.getByRole("button", { name: "Robin Tester" }));
  await userEvent.keyboard("{Escape}");

  const chips = screen.getByTestId("fogbugz-composer-chips");
  expect(chips.element().textContent).toContain("Notify: Alex Developer");
  expect(chips.element().textContent).toContain("Notify: Robin Tester");

  // Enabling Internal prunes external recipients while keeping MGGM users.
  await userEvent.click(internalSwitch);
  expect(chips.element().textContent).toContain("Notify: Alex Developer");
  expect(chips.element().textContent).not.toContain("Notify: Robin Tester");
  await userEvent.click(internalSwitch);

  // Enabling No email clears staged notify recipients and disables the Notify picker button.
  await userEvent.click(noEmailSwitch);
  await expect.element(screen.getByTestId("fogbugz-composer-chips")).not.toBeInTheDocument();
  await expect.element(notifyBtn).toBeDisabled();
  await userEvent.click(noEmailSwitch);
  await expect.element(notifyBtn).toBeEnabled();

  // Pick two users, remove one chip via X, and submit -> atomic submitChanges carries notifyPersonIds.
  await userEvent.click(notifyBtn);
  await userEvent.click(page.getByRole("button", { name: "Alex Developer" }));
  await userEvent.click(page.getByRole("button", { name: "Sonja Kaiser" }));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("button", { name: "Remove Notify: Alex Developer" }));
  expect(screen.getByTestId("fogbugz-composer-chips").element().textContent).toContain(
    "Notify: Sonja Kaiser",
  );
  expect(screen.getByTestId("fogbugz-composer-chips").element().textContent).not.toContain(
    "Notify: Alex Developer",
  );

  await userEvent.click(screen.getByRole("button", { name: "Submit changes" }));
  await vi.waitFor(() =>
    expect(
      writes.some(
        (w) =>
          w.change.kind === "submitChanges" &&
          JSON.stringify(w.change.notifyPersonIds) === JSON.stringify([9]),
      ),
    ).toBe(true),
  );
});

it("keeps Tidy and Reload right-aligned on narrow mobile viewports with compact header line-height", async () => {
  const { environment } = parityFixture({ allowEventReactions: true, showXtStartButton: true });
  using _env = environment;
  await using screen = await mountRoute("/issues");
  await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
  await userEvent.click(
    screen.getByRole("button", { name: "#100 External ticket without XT project" }),
  );
  await expect.element(screen.getByText("Latest follow-up comment")).toBeVisible();

  const headerTop = screen.container.querySelector<HTMLElement>(
    '[data-slot="fogbugz-header-top"]',
  )!;
  const rightActions = screen.container.querySelector<HTMLElement>(
    '[data-slot="fogbugz-header-right-actions"]',
  )!;
  const projectLink = headerTop.querySelector<HTMLElement>("a")!;
  const xtStartBtn = screen.getByRole("button", { name: "XT-Start" }).element();
  const refreshBtn = screen.getByRole("button", { name: "Refresh case" }).element();
  const tidySwitch = screen.getByRole("switch", { name: "Tidy" }).element();

  // Desktop: project link, XT-Start, Tidy, and Reload share one line with controls right-aligned.
  expect(
    Math.abs(rightActions.getBoundingClientRect().right - headerTop.getBoundingClientRect().right),
  ).toBeLessThan(2);
  expect(
    Math.abs(xtStartBtn.getBoundingClientRect().top - projectLink.getBoundingClientRect().top),
  ).toBeLessThan(12);

  // Mobile (375px): actions wrap below the project link, XT-Start stays left, Tidy & Reload stay right-aligned.
  await page.viewport(375, 700);
  await vi.waitFor(() => {
    expect(headerTop.getBoundingClientRect().width).toBeLessThan(360);
  });

  const headerTopRect = headerTop.getBoundingClientRect();
  const projectLinkRect = projectLink.getBoundingClientRect();
  const rightActionsRect = rightActions.getBoundingClientRect();
  const xtStartRect = xtStartBtn.getBoundingClientRect();
  const refreshRect = refreshBtn.getBoundingClientRect();
  const tidyRect = tidySwitch.getBoundingClientRect();

  expect(xtStartRect.top).toBeGreaterThanOrEqual(projectLinkRect.bottom - 2);
  expect(Math.abs(xtStartRect.left - headerTopRect.left)).toBeLessThan(2);
  expect(Math.abs(rightActionsRect.right - headerTopRect.right)).toBeLessThan(2);
  expect(Math.abs(refreshRect.right - headerTopRect.right)).toBeLessThan(2);
  expect(tidyRect.left).toBeGreaterThan(xtStartRect.right + 20);

  // Readonly header values use tight 16px (leading-4) line height.
  const metadataDl = screen.container.querySelector<HTMLElement>(
    '[data-slot="fogbugz-header-metadata"] dl',
  )!;
  expect(Number.parseFloat(getComputedStyle(metadataDl).lineHeight)).toBeLessThanOrEqual(16.5);

  // Subcases, Related cases, and Duplicates stay collapsed by default.
  await expect.element(screen.getByText("Open child task")).not.toBeVisible();
  await expect.element(screen.getByText("Related billing case")).not.toBeVisible();
  await expect.element(screen.getByText("Duplicate report")).not.toBeVisible();

  // In dark mode, unchecked switches and checkboxes keep a visibly lifted background over dark surfaces.
  const wasDark = document.documentElement.classList.contains("dark");
  document.documentElement.classList.add("dark");
  try {
    await userEvent.click(screen.getByRole("button", { name: "Edit case fields" }));
    await userEvent.click(screen.getByRole("button", { name: "Edit labels" }));
    await expect.element(page.getByPlaceholder("Filter labels…")).toBeVisible();

    const uncheckedSwitch = screen.getByRole("switch", { name: "Internal" }).element();
    const uncheckedCheckbox = document.querySelector<HTMLElement>(
      '[data-slot="popover-popup"] [data-slot="checkbox"][data-unchecked]',
    )!;
    const parseAlpha = (color: string) => {
      const slash = color.match(/\/\s*([0-9.]+)\s*\)/);
      if (slash) return Number.parseFloat(slash[1]!);
      const rgba = color.match(/rgba?\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)/);
      return rgba ? Number.parseFloat(rgba[1]!) : 1;
    };
    expect(parseAlpha(getComputedStyle(uncheckedSwitch).backgroundColor)).toBeGreaterThanOrEqual(
      0.2,
    );
    expect(parseAlpha(getComputedStyle(uncheckedCheckbox).backgroundColor)).toBeGreaterThanOrEqual(
      0.14,
    );

    // Popover picker list rows must lift above the dark overlay surface even when --accent is darker (#141414).
    const previousAccent = document.documentElement.style.getPropertyValue("--accent");
    document.documentElement.style.setProperty("--accent", "#141414");
    const compositeOverDarkPopover = (color: string) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "rgb(24, 24, 24)";
      context.fillRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
      return (red! + green! + blue!) / 3;
    };
    try {
      const labelRow = document.querySelector<HTMLElement>(
        '[data-slot="popover-popup"] ul li button',
      )!;
      await userEvent.hover(labelRow);
      expect(compositeOverDarkPopover(getComputedStyle(labelRow).backgroundColor)).toBeGreaterThan(
        38,
      );
      await userEvent.keyboard("{Escape}");

      await userEvent.click(screen.getByRole("button", { name: /XT case:/ }));
      await expect.element(page.getByPlaceholder("Search case # or title…")).toBeVisible();
      const xtRow = page
        .getByRole("button", { name: /Billing target umbrella/ })
        .element() as HTMLElement;
      await userEvent.hover(xtRow);
      expect(compositeOverDarkPopover(getComputedStyle(xtRow).backgroundColor)).toBeGreaterThan(38);
      await userEvent.keyboard("{Escape}");

      await userEvent.click(screen.getByRole("button", { name: "Notify additional users" }));
      await expect
        .element(page.getByRole("textbox", { name: "Filter users to notify" }))
        .toBeVisible();
      const notifyRow = page
        .getByRole("button", { name: "Alex Developer" })
        .element() as HTMLElement;
      await userEvent.hover(notifyRow);
      expect(compositeOverDarkPopover(getComputedStyle(notifyRow).backgroundColor)).toBeGreaterThan(
        38,
      );
      await userEvent.keyboard("{Escape}");
    } finally {
      if (previousAccent) {
        document.documentElement.style.setProperty("--accent", previousAccent);
      } else {
        document.documentElement.style.removeProperty("--accent");
      }
    }
  } finally {
    if (!wasDark) document.documentElement.classList.remove("dark");
  }
});

it("renders aligned readonly metadata grid in FogBugz order with lifted dark surfaces and full-width effort cards", async () => {
  const compositeOverDarkCanvas = (color: string) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "rgb(10, 10, 10)";
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [red, green, blue] = ctx.getImageData(0, 0, 1, 1).data;
    return (red! + green! + blue!) / 3;
  };

  const { environment } = parityFixture({
    showXtStartButton: true,
    omitHinweise: true,
    extraContext: {
      teilprojekt: "Winter 2026",
      xtProjectId: "{XT-1111}",
      xtProjectName: "OPS-Mittlersoftware → Entwicklung",
      effectiveXtProjectId: "{XT-1111}",
      effectiveXtProjectName: "OPS-Mittlersoftware → Entwicklung",
      xtFallId: 90,
      xtFallTitle: "Parent epic case",
      aufwand: {
        hrsBillableEst: 0,
        hrsXtBillable: 0,
        hrsXtCurrentMonthBillable: 0,
        hrsCurrEst: 0,
        hrsXtTotal: 0.68,
        hrsXtCurrentMonthTotal: 0.68,
      },
      notifications: {
        serverNow: "2026-12-05T12:00:00Z",
        events: [],
      },
    },
  });
  using _env = environment;
  await using screen = await mountRoute("/issues");
  await page.viewport(1800, 900);
  await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
  await userEvent.click(
    screen.getByRole("button", { name: "#100 External ticket without XT project" }),
  );
  await expect.element(screen.getByText("Latest follow-up comment")).toBeVisible();

  const metaBox = screen.container.querySelector<HTMLElement>(
    '[data-slot="fogbugz-header-metadata"][data-mode="readonly"]',
  )!;
  const hierarchyBox = screen.container.querySelector<HTMLElement>(
    '[data-slot="fogbugz-case-hierarchy"]',
  )!;
  const aufwandBox = screen.container.querySelector<HTMLElement>('[data-slot="fogbugz-aufwand"]')!;
  const fieldNodes = Array.from(metaBox.querySelectorAll<HTMLElement>("[data-field]"));
  expect(fieldNodes.map((node) => node.dataset.field)).toEqual([
    "project",
    "area",
    "milestone",
    "category",
    "assignee",
    "status",
    "priority",
    "xt",
  ]);

  const cellRect = (name: string) =>
    metaBox.querySelector<HTMLElement>(`[data-field="${name}"]`)!.getBoundingClientRect();

  // Desktop 3-column grid matches FogBugz TopBar rows and aligns vertically across all rows.
  expect(Math.abs(cellRect("project").top - cellRect("area").top)).toBeLessThan(1.5);
  expect(Math.abs(cellRect("area").top - cellRect("milestone").top)).toBeLessThan(1.5);
  expect(Math.abs(cellRect("category").top - cellRect("assignee").top)).toBeLessThan(1.5);
  expect(Math.abs(cellRect("assignee").top - cellRect("status").top)).toBeLessThan(1.5);
  expect(Math.abs(cellRect("priority").top - cellRect("xt").top)).toBeLessThan(1.5);

  expect(Math.abs(cellRect("category").left - cellRect("project").left)).toBeLessThan(1.5);
  expect(Math.abs(cellRect("assignee").left - cellRect("area").left)).toBeLessThan(1.5);
  expect(Math.abs(cellRect("status").left - cellRect("milestone").left)).toBeLessThan(1.5);
  expect(Math.abs(cellRect("priority").left - cellRect("project").left)).toBeLessThan(1.5);
  expect(Math.abs(cellRect("xt").left - cellRect("area").left)).toBeLessThan(1.5);
  expect(Math.abs(cellRect("xt").right - cellRect("milestone").right)).toBeLessThan(1.5);

  // Effort cards use full header width instead of stopping at max-w-3xl.
  const metaRect = metaBox.getBoundingClientRect();
  const hierarchyRect = hierarchyBox.getBoundingClientRect();
  const aufwandRect = aufwandBox.getBoundingClientRect();
  expect(aufwandRect.width).toBeGreaterThan(768);
  expect(Math.abs(hierarchyRect.right - metaRect.right)).toBeLessThan(1.5);
  expect(Math.abs(aufwandRect.right - metaRect.right)).toBeLessThan(1.5);

  const root = document.documentElement;
  const wasDark = root.classList.contains("dark");
  const prevProps = {
    background: root.style.getPropertyValue("--background"),
    foreground: root.style.getPropertyValue("--foreground"),
    muted: root.style.getPropertyValue("--muted"),
    border: root.style.getPropertyValue("--border"),
  };
  try {
    root.classList.add("dark");
    root.style.setProperty("--background", "#0a0a0a");
    root.style.setProperty("--foreground", "#f5f5f5");
    root.style.setProperty("--muted", "#111111");
    root.style.setProperty("--border", "#191919");

    const effortCard = aufwandBox.querySelector<HTMLElement>("details")!;
    const effortTrack = effortCard.querySelector<HTMLElement>(
      'summary > span[aria-hidden="true"]',
    )!;
    for (const box of [metaBox, hierarchyBox, effortCard]) {
      const style = getComputedStyle(box);
      expect(compositeOverDarkCanvas(style.backgroundColor)).toBeGreaterThanOrEqual(18);
      expect(compositeOverDarkCanvas(style.borderTopColor)).toBeGreaterThanOrEqual(40);
    }
    expect(compositeOverDarkCanvas(getComputedStyle(effortTrack).backgroundColor)).toBeGreaterThan(
      32,
    );

    // Edit mode preserves the same aligned 3-column grid, field order, and lifted dark surface contrast.
    await userEvent.click(screen.getByRole("button", { name: "Edit case fields" }));
    const editBox = screen.container.querySelector<HTMLElement>(
      '[data-slot="fogbugz-header-metadata"][data-mode="edit"]',
    )!;
    expect(
      compositeOverDarkCanvas(getComputedStyle(editBox).backgroundColor),
    ).toBeGreaterThanOrEqual(18);
    expect(
      compositeOverDarkCanvas(getComputedStyle(editBox).borderTopColor),
    ).toBeGreaterThanOrEqual(40);
    expect(
      Array.from(editBox.querySelectorAll<HTMLElement>("[data-field]")).map(
        (node) => node.dataset.field,
      ),
    ).toEqual(["project", "area", "milestone", "category", "assignee", "status", "priority", "xt"]);
    const editCellRect = (name: string) =>
      editBox.querySelector<HTMLElement>(`[data-field="${name}"]`)!.getBoundingClientRect();
    expect(Math.abs(editCellRect("category").left - editCellRect("project").left)).toBeLessThan(
      1.5,
    );
    expect(Math.abs(editCellRect("assignee").left - editCellRect("area").left)).toBeLessThan(1.5);
    expect(Math.abs(editCellRect("status").left - editCellRect("milestone").left)).toBeLessThan(
      1.5,
    );
    expect(Math.abs(editCellRect("xt").left - editCellRect("area").left)).toBeLessThan(1.5);
    expect(Math.abs(editCellRect("xt").right - editCellRect("milestone").right)).toBeLessThan(1.5);
    expect(editBox.querySelector('[data-field="area"] button')?.textContent).toBe("General");
    expect(editBox.querySelector('[data-field="assignee"] button')?.textContent).toBe(
      "Alex Developer",
    );
    await page.viewport(375, 820);
    await vi.waitFor(() => {
      expect(editBox.getBoundingClientRect().width).toBeLessThan(360);
    });
    const editDl = editBox.querySelector<HTMLElement>("dl")!;
    expect(editDl.scrollWidth).toBeLessThanOrEqual(editDl.clientWidth);
    await page.viewport(1800, 900);
    await userEvent.click(screen.getByRole("button", { name: "Edit case fields" }));

    // Narrow mobile viewport switches cleanly to 2 columns with full-width priority and XT cells.
    await page.viewport(375, 820);
    const metaDl = metaBox.querySelector<HTMLElement>("dl")!;
    await vi.waitFor(() => {
      expect(metaBox.getBoundingClientRect().width).toBeLessThan(360);
    });
    expect(metaDl.scrollWidth).toBeLessThanOrEqual(metaDl.clientWidth);
    const mobileBoxWidth = metaDl.getBoundingClientRect().width;
    expect(Math.abs(cellRect("project").top - cellRect("area").top)).toBeLessThan(1.5);
    expect(cellRect("milestone").top).toBeGreaterThan(cellRect("project").bottom - 1.5);
    expect(Math.abs(cellRect("priority").width - mobileBoxWidth)).toBeLessThan(1.5);
    expect(Math.abs(cellRect("xt").width - mobileBoxWidth)).toBeLessThan(1.5);
  } finally {
    root.classList.toggle("dark", wasDark);
    for (const [key, value] of Object.entries(prevProps)) {
      const cssVar = `--${key}`;
      if (value) root.style.setProperty(cssVar, value);
      else root.style.removeProperty(cssVar);
    }
  }
});

it("appends populated optional metadata fields in FogBugz sidebar order with flush trailing spans", async () => {
  const { environment } = parityFixture({
    omitHinweise: true,
    extraContext: {
      correspondent: "customer@example.com",
      dueAt: "2026-12-20T15:30:00Z",
      tags: ["billing", "urgent"],
      version: "9.4.2",
      custom1Name: "Release version",
      computer: "SRV-APP-01",
      custom2Name: "Host",
      notifications: {
        serverNow: "2026-12-05T12:00:00Z",
        events: [],
      },
    },
  });
  using _env = environment;
  await using screen = await mountRoute("/issues");
  await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
  await userEvent.click(
    screen.getByRole("button", { name: "#100 External ticket without XT project" }),
  );
  await expect.element(screen.getByText("Latest follow-up comment")).toBeVisible();

  const metaBox = screen.container.querySelector<HTMLElement>(
    '[data-slot="fogbugz-header-metadata"][data-mode="readonly"]',
  )!;
  expect(
    Array.from(metaBox.querySelectorAll<HTMLElement>("[data-field]")).map(
      (node) => node.dataset.field,
    ),
  ).toEqual([
    "project",
    "area",
    "milestone",
    "category",
    "assignee",
    "status",
    "priority",
    "xt",
    "correspondent",
    "due",
    "tags",
    "version",
    "computer",
  ]);
  expect(metaBox.querySelector('[data-field="milestone"]')?.textContent).toContain("Undecided");
  expect(metaBox.querySelector('[data-field="xt"]')?.textContent).toContain("None");

  const rect = (field: string) =>
    metaBox.querySelector<HTMLElement>(`[data-field="${field}"]`)!.getBoundingClientRect();
  expect(Math.abs(rect("correspondent").left - rect("project").left)).toBeLessThan(1.5);
  expect(Math.abs(rect("due").left - rect("area").left)).toBeLessThan(1.5);
  expect(Math.abs(rect("tags").left - rect("milestone").left)).toBeLessThan(1.5);
  expect(Math.abs(rect("version").left - rect("project").left)).toBeLessThan(1.5);
  expect(Math.abs(rect("computer").left - rect("area").left)).toBeLessThan(1.5);
  expect(Math.abs(rect("computer").right - rect("milestone").right)).toBeLessThan(1.5);
});

it("stages files dropped onto the FogBugz panel and inserts pasted images at the cursor position", async () => {
  const { environment, writes } = parityFixture({ omitHinweise: true });
  using _env = environment;
  await using screen = await mountRoute("/issues");
  await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
  await userEvent.click(
    screen.getByRole("button", { name: "#100 External ticket without XT project" }),
  );
  await expect.element(screen.getByText("Latest follow-up comment")).toBeVisible();

  const dropTarget = screen.container.querySelector<HTMLElement>(
    '[data-fogbugz-case-drop-target="true"]',
  )!;
  const droppedFile = new File(["hello attachment"], "spec.txt", { type: "text/plain" });
  const dragTransfer = new DataTransfer();
  dragTransfer.items.add(droppedFile);

  dropTarget.dispatchEvent(
    new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dragTransfer }),
  );
  await vi.waitFor(() => {
    expect(dropTarget.querySelector('[data-chat-workspace-drop-overlay="true"]')).not.toBeNull();
  });

  // Leaving the drop target hides the overlay before drop.
  dropTarget.dispatchEvent(
    new DragEvent("dragleave", {
      bubbles: true,
      cancelable: true,
      relatedTarget: document.body,
      dataTransfer: dragTransfer,
    }),
  );
  await vi.waitFor(() => {
    expect(dropTarget.querySelector('[data-chat-workspace-drop-overlay="true"]')).toBeNull();
  });

  // Dropping stages the file chip in the comment composer.
  dropTarget.dispatchEvent(
    new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dragTransfer }),
  );
  dropTarget.dispatchEvent(
    new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dragTransfer }),
  );
  await expect.element(screen.getByText(/spec\.txt \(/)).toBeVisible();

  // Pasting two generic clipboard screenshots inserts unique Markdown image references at the cursor.
  const textarea = screen
    .getByRole("textbox", { name: "Add a comment" })
    .element() as HTMLTextAreaElement;
  await userEvent.fill(textarea, "Before  after");
  textarea.focus();
  textarea.setSelectionRange(7, 7);

  const pastePng = (name: string) => {
    const dt = new DataTransfer();
    dt.items.add(
      new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], name, { type: "image/png" }),
    );
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    textarea.dispatchEvent(pasteEvent);
    expect(pasteEvent.defaultPrevented).toBe(true);
  };

  const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_733_529_600_000);
  try {
    pastePng("image.png");
    await vi.waitFor(() => {
      expect(textarea.value).toBe(
        "Before ![screenshot-1733529600000](screenshot-1733529600000.png) after",
      );
    });
    pastePng("image.png");
    await vi.waitFor(() => {
      expect(textarea.value).toContain(
        "![screenshot-1733529600000-2](screenshot-1733529600000-2.png)",
      );
    });
  } finally {
    nowSpy.mockRestore();
  }

  // Removing the second inline pasted image chip strips its Markdown reference too.
  await userEvent.click(
    screen.getByRole("button", { name: "Remove attachment screenshot-1733529600000-2.png" }),
  );
  expect(textarea.value).toBe(
    "Before ![screenshot-1733529600000](screenshot-1733529600000.png) after",
  );

  // Plain-text paste alongside an image (without image-only HTML) keeps native paste unintercepted.
  const mixedTransfer = new DataTransfer();
  mixedTransfer.setData("text/plain", "copied table text");
  mixedTransfer.items.add(
    new File([new Uint8Array([1, 2, 3])], "table.png", { type: "image/png" }),
  );
  const mixedEvent = new ClipboardEvent("paste", {
    bubbles: true,
    cancelable: true,
    clipboardData: mixedTransfer,
  });
  textarea.dispatchEvent(mixedEvent);
  expect(mixedEvent.defaultPrevented).toBe(false);

  // Submitting sends both the dropped file and the remaining pasted inline image with matching names.
  await userEvent.click(screen.getByRole("button", { name: "Comment", exact: true }));
  await vi.waitFor(() => {
    expect(writes.some((entry) => entry.change.kind === "submitChanges")).toBe(true);
  });
  const submitEntry = writes.find((entry) => entry.change.kind === "submitChanges")!;
  if (submitEntry.change.kind === "submitChanges") {
    expect(submitEntry.change.body).toBe(
      "Before ![screenshot-1733529600000](screenshot-1733529600000.png) after",
    );
    expect(submitEntry.change.attachments?.map((att) => att.name)).toEqual([
      "spec.txt",
      "screenshot-1733529600000.png",
    ]);
  }
});

async function makeCanvasPngBlob(
  width: number,
  height: number,
  background: string,
  accent: string,
  label: string,
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, width, 28);
  ctx.strokeStyle = "rgba(255,255,255,0.25)";
  ctx.lineWidth = 2;
  ctx.strokeRect(12, 42, width - 24, height - 56);
  ctx.fillStyle = "#ffffff";
  ctx.font = "600 14px sans-serif";
  ctx.fillText(label, 20, 20);
  ctx.font = "500 13px sans-serif";
  ctx.fillText(`${width}x${height} PNG`, 24, 72);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Canvas PNG failed"))),
      "image/png",
    );
  });
}

it("renders inline markdown images, standalone image thumbnails, signed non-image downloads, and pending pasted image previews", async () => {
  const inlineBlob = await makeCanvasPngBlob(360, 140, "#1d3557", "#2a9d8f", "Inline screenshot");
  const refBlob = await makeCanvasPngBlob(260, 110, "#3d2c5e", "#7c3aed", "attachment:42 ref");
  const standaloneBlob = await makeCanvasPngBlob(
    320,
    160,
    "#1f2937",
    "#2563eb",
    "Standalone diagram",
  );
  const pastedBlob = await makeCanvasPngBlob(240, 120, "#3b1d2a", "#e11d48", "Pasted preview");
  const inlineUrl = URL.createObjectURL(inlineBlob);
  const refUrl = URL.createObjectURL(refBlob);
  const standaloneUrl = URL.createObjectURL(standaloneBlob);
  const createdAssets: Array<AssetCreateUrlInput["resource"]> = [];

  try {
    const baseUrl = "https://fogbugz.example/FogBugz/";
    const inlineAttachmentUrl = `${baseUrl}default.asp?ixAttachment=41&pg=pgDownload&pgType=pgFile&sFileName=screenshot-inline.png`;
    const refAttachmentUrl = `${baseUrl}default.asp?ixAttachment=42&pg=pgDownload&pgType=pgFile&sFileName=legacy-shot.png`;
    const standaloneImageUrl = `${baseUrl}default.asp?ixAttachment=43&pg=pgDownload&pgType=pgFile&sFileName=diagram.png`;
    const pdfUrl = `${baseUrl}default.asp?ixAttachment=44&pg=pgDownload&pgType=pgFile&sFileName=report.pdf`;
    const svgUrl = `${baseUrl}default.asp?ixAttachment=45&pg=pgDownload&pgType=pgFile&sFileName=vector.svg`;
    const codeMentionedUrl = `${baseUrl}default.asp?ixAttachment=46&pg=pgDownload&pgType=pgFile&sFileName=code-only.png`;

    const imageEvents: FogBugzCaseEvent[] = [
      {
        id: 951,
        author: "Manuel Stolte",
        createdAt: "2026-12-07T02:11:00Z",
        verb: "Edited",
        evtDescription: "Bearbeitet von Manuel Stolte",
        text: [
          "Inline image by filename:",
          "![screenshot-inline](screenshot-inline.png)",
          "Text after inline image.",
          "",
          "Referenced image by attachment ID:",
          "",
          "![legacy-shot](attachment:42)",
          "",
          "Code mention must not suppress standalone card: `![ignored](code-only.png)`",
          "```md",
          "![fenced](diagram.png)",
          "```",
        ].join("\n"),
        attachments: [
          { fileName: "screenshot-inline.png", url: inlineAttachmentUrl, attachmentId: 41 },
          { fileName: "diagram.png", url: standaloneImageUrl, attachmentId: 43 },
          { fileName: "code-only.png", url: codeMentionedUrl, attachmentId: 46 },
          { fileName: "report.pdf", url: pdfUrl, attachmentId: 44 },
          { fileName: "vector.svg", url: svgUrl, attachmentId: 45 },
        ],
      },
      {
        id: 950,
        author: "Alex Developer",
        createdAt: "2026-12-06T12:00:00Z",
        verb: "Opened",
        evtDescription: "Opened by Alex Developer",
        text: "Earlier attachment referenced from follow-up entry.",
        attachments: [{ fileName: "legacy-shot.png", url: refAttachmentUrl, attachmentId: 42 }],
      },
    ];

    const { environment } = parityFixture({
      omitHinweise: true,
      extraContext: { events: imageEvents },
      onAssetCreateUrl: (input) => {
        createdAssets.push(input.resource);
        if (input.resource._tag !== FOGBUGZ_ATTACHMENT_ASSET) {
          return Effect.succeed({
            relativeUrl: "/api/assets/other/file.bin",
            expiresAt: 4_102_444_800_000,
          });
        }
        const name = input.resource.fileName ?? "attachment";
        if (input.resource.disposition === "inline") {
          const blobHref =
            name === "screenshot-inline.png"
              ? inlineUrl
              : name === "legacy-shot.png"
                ? refUrl
                : standaloneUrl;
          return Effect.succeed({ relativeUrl: blobHref, expiresAt: 4_102_444_800_000 });
        }
        return Effect.succeed({
          relativeUrl: `/api/assets/signed-fogbugz/${encodeURIComponent(name)}`,
          expiresAt: 4_102_444_800_000,
        });
      },
    });
    using _env = environment;
    await using screen = await mountRoute("/issues");

    await userEvent.click(
      screen.getByRole("button", { name: "#100 External ticket without XT project" }),
    );
    await expect.element(screen.getByText(/Inline image by filename:/)).toBeVisible();

    // Inline markdown images load via fogbugz-attachment proxy with naturalWidth > 0 (not Image unavailable).
    await vi.waitFor(
      () => {
        const inlineImg = document.querySelector<HTMLImageElement>('img[alt="screenshot-inline"]');
        const refImg = document.querySelector<HTMLImageElement>('img[alt="legacy-shot"]');
        expect(inlineImg?.complete && inlineImg.naturalWidth > 0).toBe(true);
        expect(refImg?.complete && refImg.naturalWidth > 0).toBe(true);
      },
      { timeout: 5000 },
    );
    const standaloneImgEl = document.querySelector<HTMLImageElement>('img[alt="diagram.png"]');
    standaloneImgEl?.scrollIntoView({ block: "center" });
    await vi.waitFor(
      () => {
        const standaloneImg = document.querySelector<HTMLImageElement>('img[alt="diagram.png"]');
        const codeOnlyImg = document.querySelector<HTMLImageElement>('img[alt="code-only.png"]');
        expect(standaloneImg?.complete && standaloneImg.naturalWidth > 0).toBe(true);
        expect(codeOnlyImg?.complete && codeOnlyImg.naturalWidth > 0).toBe(true);
      },
      { timeout: 5000 },
    );
    expect(document.body.textContent).not.toContain("Image unavailable");

    // Inline-referenced raster image is suppressed from its event's bottom attachment strip.
    expect(document.querySelector('a[download="screenshot-inline.png"]')).toBeNull();
    expect(document.querySelector('figure img[alt="screenshot-inline.png"]')).toBeNull();

    // Standalone images expose download links and open T3's lightbox when clicked.
    expect(document.querySelector('a[download="diagram.png"]')).not.toBeNull();
    expect(document.querySelector('a[download="code-only.png"]')).not.toBeNull();

    // Non-image PDF and SVG stay signed /api/assets download links (never raw unauthenticated default.asp).
    const pdfLink = document.querySelector<HTMLAnchorElement>('a[download="report.pdf"]');
    const svgLink = document.querySelector<HTMLAnchorElement>('a[download="vector.svg"]');
    expect(pdfLink?.getAttribute("href")).toContain("/api/assets/signed-fogbugz/report.pdf");
    expect(svgLink?.getAttribute("href")).toContain("/api/assets/signed-fogbugz/vector.svg");
    expect(document.querySelector('a[href*="default.asp?pg=pgDownload"]')).toBeNull();
    expect(
      createdAssets.some(
        (res) =>
          res._tag === FOGBUGZ_ATTACHMENT_ASSET &&
          res.fileName === "report.pdf" &&
          res.disposition === "attachment",
      ),
    ).toBe(true);
    expect(
      createdAssets.some(
        (res) =>
          res._tag === FOGBUGZ_ATTACHMENT_ASSET &&
          res.fileName === "screenshot-inline.png" &&
          res.disposition === "inline",
      ),
    ).toBe(true);

    // Pasting a PNG shows a live thumbnail in the composer chip bar AND renders in Markdown Preview.
    const textarea = screen
      .getByRole("textbox", { name: "Add a comment" })
      .element() as HTMLTextAreaElement;
    textarea.focus();
    const dt = new DataTransfer();
    dt.items.add(new File([pastedBlob], "pasted-shot.png", { type: "image/png" }));
    textarea.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }),
    );
    await vi.waitFor(() => {
      const chipImg = document.querySelector<HTMLImageElement>(
        '[data-testid="fogbugz-composer-chips"] img[alt="pasted-shot.png"]',
      );
      expect(chipImg?.complete && chipImg.naturalWidth > 0).toBe(true);
    });

    // Enable Markdown toolbar + Preview mode to verify pending inline image rendering before submit.
    await userEvent.click(screen.getByRole("button", { name: "Toggle formatting toolbar" }));
    await userEvent.click(screen.getByRole("button", { name: "Preview" }));
    await vi.waitFor(() => {
      const previewImg = document.querySelector<HTMLImageElement>('img[alt="pasted-shot"]');
      expect(previewImg?.complete && previewImg.naturalWidth > 0).toBe(true);
    });

    // Clicking standalone image opens ExpandedImageDialog lightbox in a portal and Escape closes it.
    await userEvent.click(screen.getByRole("button", { name: "Preview diagram.png" }));
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    });
  } finally {
    URL.revokeObjectURL(inlineUrl);
    URL.revokeObjectURL(refUrl);
    URL.revokeObjectURL(standaloneUrl);
  }
});

it("preserves all unsubmitted FogBugz case panel drafts across thread and right-panel tab switches", async () => {
  using draftCleanup = new DisposableStack();
  draftCleanup.defer(() => {
    useFogBugzCaseDraftStore.getState().reset();
    window.localStorage.removeItem("t3code:fogbugz-case-drafts:v1");
  });
  useFogBugzCaseDraftStore.getState().reset();
  window.localStorage.removeItem("t3code:fogbugz-case-drafts:v1");

  const baseUrl = "https://fogbugz.example/FogBugz/";
  const activeLifecycle = { settledOverride: "active" as const };
  const baseThreadA = threadWithHistory("case-draft-a", 1);
  const threadA: FakeThread = {
    ...baseThreadA,
    lifecycle: activeLifecycle,
    items: baseThreadA.items.map((item, idx) =>
      idx === 1
        ? ({
            ...item,
            text: `Inspect [Case #100](${baseUrl}default.asp?100) before switching threads.`,
          } as typeof item)
        : item,
    ),
  };
  const threadB: FakeThread = {
    ...threadWithHistory("case-draft-b", 1),
    lifecycle: activeLifecycle,
  };
  const { environment, writes } = parityFixture({
    threads: [threadA, threadB],
    omitHinweise: true,
  });
  using _env = environment;
  await using screen = await mountRoute(`/${ENVIRONMENT_ID}/${threadA.id}`, {
    mggmThreadSidebarEnabled: false,
  });

  // Open the native FogBugz case panel beside Thread A.
  await userEvent.click(screen.getByRole("link", { name: "Case #100" }));
  await expect.element(screen.getByText("Important pinned summary")).toBeVisible();

  // 1. Draft comment text, attach a file, and paste an inline screenshot image.
  const composerBox = screen
    .getByRole("textbox", { name: "Add a comment" })
    .element() as HTMLTextAreaElement;
  await userEvent.fill(composerBox, "Unsent comment before switching threads ");
  composerBox.focus();
  composerBox.setSelectionRange(composerBox.value.length, composerBox.value.length);

  const pastedBlob = await makeCanvasPngBlob(180, 90, "#1d3557", "#2a9d8f", "Draft shot");
  const pasteTransfer = new DataTransfer();
  pasteTransfer.items.add(new File([pastedBlob], "draft-shot.png", { type: "image/png" }));
  composerBox.dispatchEvent(
    new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: pasteTransfer,
    }),
  );
  await vi.waitFor(() => {
    expect(composerBox.value).toContain("![draft-shot](draft-shot.png)");
  });

  const fileInput = screen.container.querySelector<HTMLInputElement>(
    '[data-fogbugz-case-drop-target="true"] input[type="file"]',
  )!;
  await userEvent.upload(
    fileInput,
    new File(["draft payload"], "notes.txt", { type: "text/plain" }),
  );
  await vi.waitFor(() => {
    expect(screen.getByTestId("fogbugz-composer-chips").element().textContent).toContain(
      "notes.txt",
    );
  });

  // 2. Stage metadata changes, notify recipient, and composer Internal switch.
  await userEvent.click(screen.getByRole("button", { name: "Edit case fields" }));
  await userEvent.click(screen.getByRole("button", { name: "Prio 3 · Normal" }));
  await userEvent.click(page.getByRole("menuitem", { name: "1 - Must Fix" }));
  await userEvent.click(screen.getByRole("button", { name: "Area: General" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Billing" }));
  await userEvent.click(screen.getByRole("button", { name: "Milestone: Undecided" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Sprint 12" }));
  await userEvent.click(screen.getByRole("button", { name: "XT case: None" }));
  await userEvent.click(page.getByRole("button", { name: /#250.*Billing target umbrella/ }));

  await userEvent.click(screen.getByRole("button", { name: "Notify additional users" }));
  await userEvent.click(page.getByRole("button", { name: "Sonja Kaiser" }));
  await userEvent.keyboard("{Escape}");

  await userEvent.click(screen.getByRole("switch", { name: "Internal" }));

  // 3. Open inline title edit and inline event edit without submitting either.
  await userEvent.click(screen.getByRole("button", { name: "Edit title" }));
  const titleInput = screen.getByRole("textbox", { name: "Case title" });
  await userEvent.clear(titleInput);
  await userEvent.fill(titleInput, "Unconfirmed draft title");

  await userEvent.click(screen.getByRole("button", { name: "Edit entry" }).first());
  const eventEditBox = screen.getByRole("textbox", { name: "Edit entry text" });
  await userEvent.clear(eventEditBox);
  await userEvent.fill(eventEditBox, "Unsaved inline event edit");
  const eventEditCard = eventEditBox.element().closest("li")!;
  const eventNoEmailSwitch = eventEditCard.querySelector<HTMLElement>(
    '[role="switch"][aria-label="No email"]',
  )!;
  await userEvent.click(eventNoEmailSwitch);

  // 4. Switch to Thread B via the sidebar (unmounting the case panel), then switch back to Thread A.
  await userEvent.click(screen.getByText("Thread case-draft-b"));
  await expect.element(screen.getByText("Answer 0 for case-draft-b.")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Add a comment" }).elements()).toHaveLength(0);

  await userEvent.click(screen.getByText("Thread case-draft-a"));
  await expect.element(screen.getByText("Latest follow-up comment")).toBeVisible();

  // 5. Verify every unsubmitted draft survived the thread switch, including live blob thumbnail.
  const restoredComposer = screen.getByRole("textbox", { name: "Add a comment" });
  await expect
    .element(restoredComposer)
    .toHaveValue("Unsent comment before switching threads ![draft-shot](draft-shot.png)");
  const restoredChips = screen.getByTestId("fogbugz-composer-chips");
  expect(restoredChips.element().textContent).toContain("Priority: 1 - Must Fix");
  expect(restoredChips.element().textContent).toContain("Area: Billing");
  expect(restoredChips.element().textContent).toContain("Milestone: Sprint 12");
  expect(restoredChips.element().textContent).toContain("XT case: #250");
  expect(restoredChips.element().textContent).toContain("Notify: Sonja Kaiser");
  expect(restoredChips.element().textContent).toContain("notes.txt");
  await vi.waitFor(() => {
    const chipImg = document.querySelector<HTMLImageElement>(
      '[data-testid="fogbugz-composer-chips"] img[alt="draft-shot.png"]',
    );
    expect(chipImg?.complete && chipImg.naturalWidth > 0).toBe(true);
  });
  await expect.element(screen.getByRole("switch", { name: "Internal" })).toBeChecked();
  await expect
    .element(screen.getByRole("textbox", { name: "Case title" }))
    .toHaveValue("Unconfirmed draft title");
  const restoredEventEditBox = screen.getByRole("textbox", { name: "Edit entry text" });
  await expect.element(restoredEventEditBox).toHaveValue("Unsaved inline event edit");
  const restoredEventNoEmail = restoredEventEditBox
    .element()
    .closest("li")!
    .querySelector<HTMLElement>('[role="switch"][aria-label="No email"]')!;
  expect(restoredEventNoEmail.getAttribute("aria-checked")).toBe("true");

  // 6. Switch to the parent case tab in the same thread's right panel and back to the original case.
  await userEvent.click(screen.getByRole("button", { name: /#90.*Parent epic case/ }));
  await expect.element(screen.getByText("Parent epic overview")).toBeVisible();
  await expect.element(screen.getByRole("textbox", { name: "Add a comment" })).toHaveValue("");
  const tabBar = screen.container.querySelector<HTMLElement>("[data-right-panel-tabbar]")!;
  const case100Tab = Array.from(tabBar.querySelectorAll<HTMLElement>("button")).find((btn) =>
    btn.textContent?.includes("#100"),
  )!;
  await userEvent.click(case100Tab);
  await expect
    .element(screen.getByRole("textbox", { name: "Add a comment" }))
    .toHaveValue("Unsent comment before switching threads ![draft-shot](draft-shot.png)");

  // 7. Save the inline event edit, stage the title edit, and submit all staged composer changes.
  await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
  await vi.waitFor(() =>
    expect(
      writes.some(
        (entry) =>
          entry.change.kind === "editEvent" &&
          entry.change.body === "Unsaved inline event edit" &&
          entry.change.ohneMail === true,
      ),
    ).toBe(true),
  );
  await userEvent.click(screen.getByRole("button", { name: "Save title" }));
  await userEvent.click(screen.getByRole("button", { name: "Submit changes" }));
  await vi.waitFor(() =>
    expect(writes.some((entry) => entry.change.kind === "submitChanges")).toBe(true),
  );
  const submitWrite = writes.find((entry) => entry.change.kind === "submitChanges")!;
  expect(submitWrite.change).toMatchObject({
    kind: "submitChanges",
    body: "Unsent comment before switching threads ![draft-shot](draft-shot.png)",
    intern: true,
    title: "Unconfirmed draft title",
    priorityId: 1,
    areaId: 2,
    milestoneId: 4,
    xtFallId: 250,
    notifyPersonIds: [9],
    attachments: [
      { name: "draft-shot.png", mimeType: "image/png" },
      { name: "notes.txt", mimeType: "text/plain" },
    ],
  });

  // 8. After submitting, switching threads and returning keeps the composer clean.
  await userEvent.click(screen.getByText("Thread case-draft-b"));
  await expect.element(screen.getByText("Answer 0 for case-draft-b.")).toBeVisible();
  await userEvent.click(screen.getByText("Thread case-draft-a"));
  await expect.element(screen.getByRole("textbox", { name: "Add a comment" })).toHaveValue("");
  await expect.element(screen.getByTestId("fogbugz-composer-chips")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("switch", { name: "Internal" })).not.toBeChecked();
  expect(screen.getByRole("textbox", { name: "Case title" }).elements()).toHaveLength(0);
  expect(screen.getByRole("textbox", { name: "Edit entry text" }).elements()).toHaveLength(0);
});

import { createMemoryHistory } from "@tanstack/react-router";
import {
  ProjectId,
  WS_METHODS,
  type FogBugzCase,
  type FogBugzCaseContextInput,
  type FogBugzCaseEvent,
  type FogBugzCaseNotificationEvent,
  type FogBugzLabel,
  type FogBugzOptionsInput,
  type FogBugzUpdateInput,
  type IssueListInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { fogbugzEnvironment } from "~/state/fogbugz";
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
    threads?: FakeThread[];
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
    [WS_METHODS.fogbugzCaseOptions]: ({ field }: typeof FogBugzOptionsInput.Type) => {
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
        notifications: {
          serverNow: "2026-12-05T12:00:00Z",
          ...(unread.length > 0 ? { caseSnapshot: "snap-case-all" } : {}),
          events: notifications,
        },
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
      });
    },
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

async function mountRoute(initialPath: string) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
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

  // 3. Labels add via popover & remove via X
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

  // 6. Notifications: single confirm + undo, then header bulk confirm with dialog
  await userEvent.click(screen.getByRole("button", { name: "Confirm", exact: true }).first());
  await expect.element(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  await expect.element(screen.getByRole("button", { name: "Confirm all" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Confirm all" }));
  const confirmDialog = page.getByRole("dialog", { name: "Confirm all notifications?" });
  await expect.element(confirmDialog).toBeVisible();
  await userEvent.click(confirmDialog.getByRole("button", { name: "Confirm all" }));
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

  // 8. Parent & subcases navigation opens native FogBugz tab
  await expect.element(screen.getByText("Open child task")).toBeVisible();
  await expect.element(screen.getByText("Show 1 closed subcases")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: /#90.*Parent epic case/ }));
  await expect.element(screen.getByText("Parent epic overview")).toBeVisible();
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

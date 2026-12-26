import { ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  type FogBugzCase,
  type FogBugzCaseContextInput,
  type FogBugzCasesInput,
  type FogBugzLinkThreadInput,
  type FogBugzUpdateInput,
  type FogBugzOptionsInput,
  FogBugzError,
} from "@t3tools/contracts/fogbugz";
import { type IssueListInput } from "@t3tools/contracts/issue";
import { createMemoryHistory } from "@tanstack/react-router";

import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { fogbugzEnvironment } from "~/state/fogbugz";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import * as Atom from "effect/reactivity/Atom";
import "~/components/issue/IssuesPage";
import { getRouter } from "~/router";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeThread,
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

let connectionSequence = 0;

function issueFixture(authenticated = true, threads: FakeThread[] = []) {
  const projectId = ProjectId.make("project-render");
  const projectLinks = [{ projectId, fogbugzProjectId: 12, fogbugzProjectGroupId: null }];
  const baseUrl = "https://fogbugz.example/FogBugz/";
  let item: FogBugzCase = {
    id: 42,
    title: "Restore project notifications",
    projectId: 12,
    projectName: "OPS Support",
    status: "1 ToDo",
    open: true,
    assignedTo: 7,
    assignedToName: "Alex Developer",
    priority: "High",
    priorityId: 2,
    categoryId: 1,
    categoryName: "Bug",
    categoryIconType: 1,
    openedAt: "2026-10-01T10:00:00Z",
    notifiedAt: "2026-10-30T10:00:00Z",
    updatedAt: "2026-10-29T10:00:00Z",
  };
  const second = { ...item, id: 43, title: "Show delivery status" };
  item = {
    ...item,
    editing: { latestEventId: 501, statusId: 1, operations: ["edit", "assign", "resolve"] },
  };
  let connectionId = `issues-connection-${++connectionSequence}`;
  const comments: string[] = [];
  const writes: (typeof FogBugzUpdateInput.Type)[] = [];
  const requests: IssueListInput[] = [];
  const caseRequests: (typeof FogBugzCasesInput.Type)[] = [];
  const verknuepfungen = new Map<ThreadId, number>();
  const links: (typeof FogBugzLinkThreadInput.Type)[] = [];
  const environment = installFakeEnvironment(threads, {
    fogbugzIssues: true,
    extraProjects: threads.some((thread) => thread.projectId === "other-project")
      ? [{ id: ProjectId.make("other-project"), title: "Other project" }]
      : [],
    [WS_METHODS.fogbugzLinkThread]: (input: typeof FogBugzLinkThreadInput.Type) => {
      if (!("fall" in input)) throw new Error("Expected a link from the case tab");
      links.push(input);
      verknuepfungen.set(input.threadId, input.fall.caseId);
      return Effect.void;
    },
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: connectionId,
          baseUrl,
          username: "test@example.com",
          personId: 7,
          personName: "Alex Developer",
          authenticated,
        },
        projects: projectLinks,
      }),
    [WS_METHODS.fogbugzCases]: (input: typeof FogBugzCasesInput.Type) => {
      caseRequests.push(input);
      return Effect.succeed({
        cases: [item, second],
        projects: projectLinks,
        threads: [],
        truncated: false,
      });
    },
    [WS_METHODS.fogbugzIssueCandidates]: () =>
      Effect.succeed({
        labels: [{ name: "Support", description: null, color: "008800" }],
        assignees: [{ login: "Alex Developer", name: null, id: "7", avatarUrl: null }],
        truncated: false,
      }),
    [WS_METHODS.fogbugzCaseOptions]: ({ field }: typeof FogBugzOptionsInput.Type) =>
      Effect.succeed(
        field === "assignee"
          ? [{ id: 8, name: "Robin Tester" }]
          : [{ id: 2, name: "Resolved (Fixed)", resolved: true }],
      ),
    [WS_METHODS.fogbugzUpdateCase]: (input: typeof FogBugzUpdateInput.Type) => {
      writes.push(input);
      if (
        input.connectionId !== connectionId ||
        input.latestEventId === undefined ||
        input.latestEventId !== item.editing?.latestEventId
      )
        return Effect.fail(new FogBugzError({ code: "case_conflict" }));
      const latestEventId = input.latestEventId;
      const { change } = input;
      if (change.kind === "submitChanges") {
        if (change.body?.trim()) comments.push(change.body);
        if (change.personId !== undefined) {
          item = { ...item, assignedTo: change.personId, assignedToName: "Robin Tester" };
        }
        if (change.statusId !== undefined) {
          item = {
            ...item,
            status: "Resolved (Fixed)",
            editing: {
              statusId: change.statusId,
              latestEventId,
              operations: ["edit", "assign", "reactivate", "close"],
            },
          };
        }
        if (change.operation === "close" || change.operation === "reopen") {
          item = {
            ...item,
            open: change.operation === "reopen",
            editing: {
              ...item.editing!,
              operations:
                change.operation === "close" ? ["edit", "reopen"] : ["edit", "assign", "resolve"],
            },
          };
        }
      }
      if (change.kind === "comment") comments.push(change.body);
      if (change.kind === "assign")
        item = { ...item, assignedTo: change.personId, assignedToName: "Robin Tester" };
      if (change.kind === "status")
        item = {
          ...item,
          status: "Resolved (Fixed)",
          editing: {
            statusId: 2,
            latestEventId,
            operations: ["edit", "assign", "reactivate", "close"],
          },
        };
      if (change.kind === "close" || change.kind === "reopen")
        item = {
          ...item,
          open: change.kind === "reopen",
          editing: {
            ...item.editing!,
            operations:
              change.kind === "close" ? ["edit", "reopen"] : ["edit", "assign", "resolve"],
          },
        };
      item = { ...item, editing: { ...item.editing!, latestEventId: latestEventId + 1 } };
      return Effect.void;
    },
    [WS_METHODS.fogbugzCaseContext]: (input: typeof FogBugzCaseContextInput.Type) => {
      if (!("account" in input) || input.account?.connectionId !== connectionId)
        return Effect.fail(new FogBugzError({ code: "case_conflict" }));
      const { caseId } = input;
      return Effect.succeed({
        case: caseId === 42 ? item : second,
        projektVerknuepfungen: threads
          .filter(
            (thread) =>
              verknuepfungen.has(thread.id) && (thread.projectId ?? projectId) === projectId,
          )
          .map(({ id, title }) => ({
            id,
            titel: verknuepfungen.get(id) === caseId ? title : null,
          })),
        ...(caseId === 42 && input.mitFallkopf
          ? {
              bereich: "Operations",
              teilprojekt: "Winter delivery",
              intern: true,
              labels: [{ name: "Regression", color: "#c06050" }],
              releases: [
                {
                  name: "December update",
                  testDatum: "05.12.2026",
                  live: "08.12.2026",
                  intern: { risiko: 2, teststand: 1, verantwortlich: "Robin Tester" },
                },
              ],
              aufwand: {
                hrsBillableEst: 16,
                hrsCurrEst: 30,
                hrsXtTotal: 24,
                hrsXtBillable: 18,
                hrsXtCurrentMonthTotal: 8,
                hrsXtCurrentMonthBillable: 6,
              },
            }
          : {}),
        url: baseUrl + "default.asp?" + caseId,
        events: [
          {
            id: 499,
            author: "Robin Tester",
            verb: "Opened",
            evtDescription: "Opened by Robin Tester",
            createdAt: "2026-10-28T08:00:00Z",
            text: "Notifications are missing after a project transfer.\n\nThe original project still appears in the delivery report.",
          },
          {
            id: 500,
            author: "Robin Tester",
            verb: "Assigned",
            evtDescription: "Assigned to Research &amp; Support by Robin Tester",
            createdAt: "2026-10-28T08:15:00Z",
            changes: "Priority changed from Normal to High.",
            text: "",
          },
          {
            id: 501,
            author: "Alex Developer",
            verb: "Edited",
            createdAt: "2026-10-29T10:00:00Z",
            text: "Case history for #" + caseId,
          },
          ...(caseId === 42
            ? comments.map((text, index) => ({
                id: 502 + index,
                author: "Alex Developer",
                verb: "Edited",
                createdAt: "2026-10-30T12:15:00Z",
                text,
              }))
            : []),
        ],
      });
    },
    [WS_METHODS.issuesList]: (input: IssueListInput) => {
      requests.push(input);
      return Effect.succeed({
        viewers: {},
        entries: [],
        errors: [],
        nextCursors: {},
        scopes: [],
        trackers: ["github", "forgejo"].map((tracker) => ({
          tracker,
          host: tracker + ".example",
          projectCount: 1,
          capabilities: null,
          configured: true,
          detail: null,
        })),
      });
    },
  });
  // The fake environments share one server ID while each fixture installs a fresh connection.
  appAtomRegistry.refresh(fogbugzEnvironment.status({ environmentId: ENVIRONMENT_ID, input: {} }));
  return {
    environment,
    baseUrl,
    requests,
    caseRequests,
    links,
    connectionId,
    verknuepfungen,
    item,
    writes,
    reconnect: () => {
      connectionId = "replacement-connection";
    },
    externalEdit: () => {
      item = {
        ...item,
        editing: { ...item.editing!, latestEventId: item.editing!.latestEventId + 1 },
      };
    },
  };
}

async function mountIssues() {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
  });
  await page.viewport(1440, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/issues"] }));
  await router.load();
  // AppRoot owns the real router and the native issue panel.
  return await render(<AppRoot router={router} />, { router: false });
}

it("links an existing project thread from the case and opens its navigation menu", async () => {
  const verfuegbar = threadWithHistory("delivery", 1);
  const bereitsVerknuepft = threadWithHistory("notification audit", 1);
  const belegt = threadWithHistory("unrelated case", 1);
  const projektfremd = {
    ...threadWithHistory("other project", 1),
    projectId: ProjectId.make("other-project"),
  };
  const fixture = issueFixture(true, [verfuegbar, bereitsVerknuepft, belegt, projektfremd]);
  fixture.verknuepfungen.set(belegt.id, 43);
  fixture.verknuepfungen.set(bereitsVerknuepft.id, 42);
  using _environment = fixture.environment;
  await using screen = await mountIssues();
  await userEvent.click(screen.getByRole("button", { name: "#42 Restore project notifications" }));
  const oeffnen = page.getByRole("button", { name: "Link to thread", exact: true });
  await userEvent.click(oeffnen);
  const picker = page.getByRole("dialog", { name: "Link issue to a thread" });
  const option = (title: string) => picker.getByRole("option", { name: new RegExp(title) });
  await expect.element(option(verfuegbar.title)).toBeVisible();
  await expect.element(option(bereitsVerknuepft.title)).toHaveAttribute("aria-disabled", "true");
  expect(option(belegt.title).elements()).toHaveLength(0);
  expect(option(projektfremd.title).elements()).toHaveLength(0);
  await page.screenshot({ path: ".t3/fogbugz-thread-picker-wide.png" });
  await page.viewport(390, 844);
  await expect.element(option(verfuegbar.title)).toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-thread-picker-narrow.png" });
  await userEvent.fill(picker.getByPlaceholder("Search threads or projects..."), "delivery");
  await userEvent.click(option(verfuegbar.title));
  await userEvent.click(page.getByRole("button", { name: "Linked from 2 threads" }));
  const threadLink = page.getByRole("menuitem", { name: verfuegbar.title });
  await expect.element(threadLink).toHaveAttribute("href", `/${ENVIRONMENT_ID}/${verfuegbar.id}`);
  await expect.element(page.getByRole("menuitem", { name: bereitsVerknuepft.title })).toBeVisible();
  expect(fixture.links).toEqual([
    {
      threadId: verfuegbar.id,
      fall: {
        caseId: 42,
        projectId: "project-render",
        personId: 7,
        connectionId: fixture.connectionId,
        baseUrl: fixture.baseUrl,
      },
    },
  ]);
  await userEvent.click(threadLink);
  await expect.element(screen.getByText("delivery: question 0", { exact: true })).toBeVisible();
});

it("opens FogBugz cases in native issue tabs and combines tracker checkboxes", async () => {
  const { environment, baseUrl, item, requests, caseRequests } = issueFixture();
  using _environment = environment;
  await using screen = await mountIssues();
  const firstRow = screen.getByRole("button", { name: "#42 Restore project notifications" });
  await expect.element(firstRow).toBeVisible();
  const timestamp = page.elementLocator(
    firstRow.element().closest("article")!.querySelector("time")!,
  );
  await expect.element(timestamp).toHaveAttribute("datetime", item.updatedAt!);
  const priority = page
    .getByRole("article")
    .filter({ has: firstRow })
    .getByText("High", { exact: true });
  await userEvent.hover(priority);
  await expect.element(page.getByText("Priority", { exact: true })).toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-issues-tooltip.png" });
  await userEvent.click(priority);
  await expect.element(screen.getByText("Case history for #42")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "#43 Show delivery status" }));
  await expect.element(screen.getByText("Case history for #43")).toBeVisible();
  expect(screen.getByText("Customer approval", { exact: true }).elements()).toHaveLength(0);
  await userEvent.click(
    page
      .elementLocator(screen.container.querySelector("[data-right-panel-tab-list]")!)
      .getByText("#42", { exact: true }),
  );
  await expect.element(screen.getByText("Case history for #42")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: /Filter by tracker/ }));
  await userEvent.click(page.getByRole("menuitemcheckbox", { name: /GitHub/i }));
  await vi.waitFor(() =>
    expect(requests.at(-1)?.hosts).toEqual(["fogbugz:" + baseUrl, "forgejo.example"]),
  );
  await expect.element(page.getByRole("menuitemcheckbox", { name: /FogBugz/i })).toBeChecked();
  await expect.element(page.getByRole("menuitemcheckbox", { name: /Forgejo/i })).toBeChecked();
  await expect.element(page.getByRole("menuitemcheckbox", { name: /GitHub/i })).not.toBeChecked();
  await page.screenshot({ path: ".t3/fogbugz-issues-trackers.png" });
  await userEvent.keyboard("{Escape}");
  await page.viewport(390, 844);
  await expect.element(screen.getByText("Case history for #42")).toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-issues-mobile.png" });
  await userEvent.click(screen.getByRole("button", { name: "Back to issue list" }));
  await expect
    .element(screen.getByRole("button", { name: "#43 Show delivery status" }))
    .toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Filters", exact: true }));
  await userEvent.hover(page.getByRole("menuitem", { name: /Labels/ }));
  await userEvent.click(page.getByRole("menuitemcheckbox", { name: "Support" }));
  await vi.waitFor(() => expect(caseRequests.at(-1)?.issueFilters?.labels).toEqual(["Support"]));
});

it("allows removing an expired FogBugz connection from All and clearing the remaining trackers", async () => {
  const { environment, requests } = issueFixture(false);
  using _environment = environment;
  await using screen = await mountIssues();
  await userEvent.click(screen.getByRole("button", { name: "Refresh issues" }));
  await userEvent.click(screen.getByRole("button", { name: /Filter by tracker/ }));
  const tracker = (name: RegExp) => page.getByRole("menuitemcheckbox", { name });
  await expect.element(tracker(/FogBugz/i)).toBeChecked();
  await userEvent.click(tracker(/FogBugz/i));
  await expect.element(tracker(/FogBugz/i)).toBeDisabled();
  await vi.waitFor(() =>
    expect(requests.at(-1)?.hosts).toEqual(["forgejo.example", "github.example"]),
  );
  await userEvent.click(tracker(/Forgejo/i));
  await userEvent.click(tracker(/GitHub/i));
  await expect.element(screen.getByText("Select a tracker to show issues.")).toBeVisible();
  await userEvent.click(tracker(/^All$/));
  await expect.element(tracker(/^All$/)).toBeChecked();
  await expect.element(tracker(/FogBugz/i)).toBeChecked();
});

it("keeps assignment details and field changes together between the two case notes", async () => {
  const { environment } = issueFixture();
  using _environment = environment;
  await using screen = await mountIssues();
  await userEvent.click(screen.getByRole("button", { name: "#42 Restore project notifications" }));
  const note = screen.getByText("Case history for #42");
  await expect.element(note).toBeVisible();
  const history = note.element().closest("ol")!;
  const headerMeta = screen.container.querySelector('[data-slot="fogbugz-header-metadata"]')!;
  expect(headerMeta.textContent).toContain("Operations");
  expect(headerMeta.textContent).toContain("Winter delivery");
  await userEvent.click(screen.getByText("Release: December update"));
  await expect.element(screen.getByText("Risk: Medium")).toBeVisible();
  await userEvent.click(screen.getByText("Release: December update"));
  const budget = screen.getByText("Customer approval", { exact: true }).first();
  await userEvent.hover(budget);
  await vi.waitFor(() => {
    const popup = document.querySelector('[data-slot="tooltip-popup"]');
    expect(popup?.textContent).toContain("Billable share");
    expect(getComputedStyle(popup!).opacity).toBe("1");
  });
  await page.screenshot({ path: ".t3/fogbugz-aufwand-tooltip.png" });
  await userEvent.click(budget);
  const zahlen = budget.element().closest("details")!.querySelector("dl")!;
  expect(zahlen.textContent).toContain("Over target2 h");
  expect(zahlen.textContent).toContain("Of which this month6 h");
  expect(zahlen.textContent).toContain("Billable share75%");
  await userEvent.click(budget);
  const entries = history.querySelectorAll("li");
  expect(entries).toHaveLength(3);
  expect(entries[0]?.textContent).toContain("The original project");
  expect(entries[1]?.textContent).toContain("Assigned to Research & Support by Robin Tester");
  expect(entries[1]?.textContent).toContain("Priority changed from Normal to High.");
  expect(entries[1]?.querySelector("time")?.dateTime).toBe("2026-10-28T08:15:00Z");
  expect(entries[2]?.textContent).toContain("Alex Developer");
  const root = document.documentElement;
  using cleanup = new DisposableStack();
  const wasDark = root.classList.contains("dark");
  cleanup.defer(() => root.classList.toggle("dark", wasDark));
  for (const [width, dark] of [
    [1440, false],
    [1440, true],
    [390, true],
  ] as const) {
    await page.viewport(width, 900);
    root.classList.toggle("dark", dark);
    const entry = entries[0]!;
    const frame = getComputedStyle(entry);
    expect(frame.borderTopWidth).toBe("1px");
    expect(frame.backgroundColor).not.toBe(getComputedStyle(note.element()).backgroundColor);
    expect(entries[1]!.getBoundingClientRect().top).toBeGreaterThan(
      entry.getBoundingClientRect().bottom,
    );
    expect(history.scrollWidth).toBeLessThanOrEqual(history.clientWidth);
    await page.screenshot({ path: `.t3/fogbugz-history-${width}-${dark ? "dark" : "light"}.png` });
  }
});

it("posts comments and changes workflow and assignment in a native FogBugz tab", async () => {
  const { environment, externalEdit, writes } = issueFixture();
  using _environment = environment;
  await using screen = await mountIssues();
  await userEvent.click(screen.getByRole("button", { name: "#42 Restore project notifications" }));
  const history = screen.getByText("Case history for #42");
  await expect.element(history).toBeVisible();
  const comment = screen.getByRole("textbox", { name: "Add a comment" });
  await expect.element(comment).toBeEnabled();
  await userEvent.fill(comment, "Verified the notification fix.");
  externalEdit();
  await userEvent.click(screen.getByRole("button", { name: "Comment", exact: true }));
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  await expect.element(page.getByText("The comment could not be posted")).toBeVisible();
  await expect
    .element(page.getByText("The case has changed. Refresh it before submitting again."))
    .toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Dismiss notification" }));
  await expect.element(comment).toHaveValue("Verified the notification fix.");
  await userEvent.click(screen.getByRole("button", { name: "Refresh case" }));
  await expect.element(comment).toBeEnabled();
  await userEvent.click(screen.getByRole("button", { name: "Comment", exact: true }));
  await expect
    .element(screen.getByText("Verified the notification fix.", { exact: true }))
    .toBeVisible();
  await expect.element(comment).toHaveValue("");
  await userEvent.click(screen.getByRole("button", { name: "Edit case fields" }));
  await userEvent.click(screen.getByRole("button", { name: "Assigned to Alex Developer" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Robin Tester" }));
  await expect
    .element(screen.getByRole("button", { name: "Assigned to Robin Tester" }))
    .toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "1 ToDo", exact: true }));
  await userEvent.click(page.getByRole("menuitem", { name: "Resolved (Fixed)" }));
  // Both field edits are staged as composer chips with zero extra API calls until Submit.
  const chips = screen.getByTestId("fogbugz-composer-chips");
  await expect.element(chips).toBeVisible();
  expect(chips.element().textContent).toContain("Assigned: Robin Tester");
  expect(chips.element().textContent).toContain("Status: Resolved (Fixed)");
  expect(writes).toHaveLength(2);
  await userEvent.click(screen.getByRole("button", { name: "Submit changes" }));
  await expect.element(screen.getByRole("button", { name: "Close case" })).toBeVisible();
  await vi.waitFor(() => {
    const row = screen
      .getByRole("button", { name: "#42 Restore project notifications" })
      .element()
      .closest("article");
    expect(row?.textContent).toContain("Resolved (Fixed)");
    expect(row?.textContent).toContain("Robin Tester");
  });
  await page.screenshot({ path: ".t3/fogbugz-case-actions-wide.png" });
  await userEvent.click(screen.getByRole("button", { name: "Close case" }));
  await expect.element(screen.getByTestId("fogbugz-composer-chips")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Submit changes" }));
  await expect.element(screen.getByRole("button", { name: "Reopen case" })).toBeVisible();
  await page.viewport(390, 844);
  await expect.element(comment).toBeVisible();
  await page.screenshot({ path: ".t3/fogbugz-case-actions-narrow.png" });
  await userEvent.click(screen.getByRole("button", { name: "Reopen case" }));
  await userEvent.click(screen.getByRole("button", { name: "Submit changes" }));
  await expect
    .element(screen.getByRole("button", { name: "Assigned to Robin Tester" }))
    .toBeVisible();
  expect(writes.map((input) => input.latestEventId)).toEqual([501, 502, 503, 504, 505]);
  await userEvent.click(screen.getByRole("button", { name: "Back to issue list" }));
  await userEvent.click(screen.getByRole("button", { name: "#43 Show delivery status" }));
  await expect.element(screen.getByText("Case history for #43")).toBeVisible();
  await expect.element(comment).not.toBeInTheDocument();
});

it("reloads the connected account before writing after a reconnect", async () => {
  const { environment, reconnect, writes } = issueFixture();
  using _environment = environment;
  await using screen = await mountIssues();
  await userEvent.click(screen.getByRole("button", { name: "#42 Restore project notifications" }));
  const box = screen.getByRole("textbox", { name: "Add a comment" });
  await expect.element(box).toBeEnabled();
  await userEvent.fill(box, "Draft for the previous account");
  reconnect();
  await userEvent.click(screen.getByRole("button", { name: "Refresh case" }));
  await expect.element(box).toHaveValue("");
  await expect.element(box).toBeEnabled();
  await userEvent.fill(box, "Comment on the reconnected account");
  await userEvent.click(screen.getByRole("button", { name: "Comment", exact: true }));
  await expect
    .element(screen.getByText("Comment on the reconnected account", { exact: true }))
    .toBeVisible();
  expect(writes.map((input) => input.connectionId)).toEqual(["replacement-connection"]);
});

it("shows history without editing controls when the T3 session has read access only", async () => {
  const { environment } = issueFixture();
  using _environment = environment;
  const denied = Atom.make(false);
  using _permission = vi
    .spyOn(fogbugzEnvironment.updateCase, "permissionAtom")
    .mockReturnValue(denied);
  await using screen = await mountIssues();
  await userEvent.click(screen.getByRole("button", { name: "#42 Restore project notifications" }));
  await expect.element(screen.getByText("Case history for #42")).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "Add a comment" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "1 ToDo" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /Assigned to/ })).not.toBeInTheDocument();
});

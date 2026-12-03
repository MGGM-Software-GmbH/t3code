import { createMemoryHistory } from "@tanstack/react-router";
import {
  ProjectId,
  WS_METHODS,
  type FogBugzCase,
  type FogBugzCaseContextInput,
  type FogBugzCasesInput,
  type IssueListInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/issue/IssuesPage";
import { getRouter } from "~/router";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { installFakeEnvironment, type FakeDriver } from "../../../test/fakeEnvironment";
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

it("opens FogBugz cases in native issue tabs and combines tracker checkboxes", async () => {
  const projectId = ProjectId.make("project-render");
  const projectLinks = [{ projectId, fogbugzProjectId: 12, fogbugzProjectGroupId: null }];
  const baseUrl = "https://fogbugz.example/";
  const item: FogBugzCase = {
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
  const requests: IssueListInput[] = [];
  const caseRequests: (typeof FogBugzCasesInput.Type)[] = [];
  using _environment = installFakeEnvironment([], {
    fogbugzIssues: true,
    [WS_METHODS.fogbugzStatus]: () =>
      Effect.succeed({
        connection: {
          id: "issues-connection",
          baseUrl,
          username: "test@example.com",
          personId: 7,
          personName: "Alex Developer",
          authenticated: true,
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
    [WS_METHODS.fogbugzCaseContext]: ({ caseId }: typeof FogBugzCaseContextInput.Type) =>
      Effect.succeed({
        case: caseId === 42 ? item : second,
        url: baseUrl + "default.asp?" + caseId,
        events: [
          {
            id: 501,
            author: "Alex Developer",
            verb: "Opened",
            createdAt: "2026-10-29T10:00:00Z",
            text: "Case history for #" + caseId,
          },
        ],
      }),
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
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
  });
  await page.viewport(1440, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/issues"] }));
  await router.load();
  // AppRoot owns the real router and the native issue panel.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const firstRow = screen.getByRole("button", { name: "#42 Restore project notifications" });
  await expect.element(firstRow).toBeVisible();
  const timestamp = page.elementLocator(
    firstRow.element().closest("article")!.querySelector("time")!,
  );
  await expect.element(timestamp).toHaveAttribute("datetime", item.updatedAt!);
  await userEvent.click(firstRow);
  await expect.element(screen.getByText("Case history for #42")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "#43 Show delivery status" }));
  await expect.element(screen.getByText("Case history for #43")).toBeVisible();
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

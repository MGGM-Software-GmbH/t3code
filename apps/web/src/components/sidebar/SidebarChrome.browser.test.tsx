import "~/index.css";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import {
  __setClientSettingsForTests,
  getClientSettings,
  persistClientSettingsPatch,
} from "../../hooks/useSettings";
import { SidebarProvider } from "../ui/sidebar";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useLocation: ({ select }: { select: (loc: { pathname: string }) => unknown }) =>
    select({ pathname: "/" }),
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  useIssuesSupported: () => true,
  usePullRequestsSupported: () => true,
}));
vi.mock("./mainAppLocation", () => ({
  isSidebarUtilityPage: () => false,
  useNavigateToMainApp: () => vi.fn(),
}));
vi.mock("./SidebarThreadUndoNotice", () => ({ SidebarThreadUndoNotice: () => null }));
vi.mock("./PdSecretsControl", () => ({ PdSecretsControl: () => null }));
vi.mock("../usage/WeeklyLimitIndicator", () => ({
  SidebarWeeklyLimit: () => (
    <li className="size-8">
      <button
        className="size-8"
        type="button"
        aria-label="Weekly limit, all accounts: 75% remaining"
      />
    </li>
  ),
}));
vi.mock("../usage/CodexResetForecastIndicator", () => ({
  CodexResetForecastIndicator: () => (
    <li data-sidebar-forecast className="size-8 shrink-0">
      <button className="size-8" type="button" aria-label="Codex reset forecast: test" />
    </li>
  ),
}));
vi.mock("./SidebarProviderUpdatePill", () => ({ SidebarProviderUpdatePill: () => null }));
vi.mock("./SidebarUpdatePill", () => ({
  SidebarUpdateArchitectureWarning: () => null,
  SidebarUpdatePill: () => (
    <li className="ml-auto shrink-0">
      <button className="size-8" type="button" aria-label="Update" />
    </li>
  ),
}));

vi.mock("./SidebarFogBugzXtTimer", () => ({
  SidebarFogBugzXtTimer: () => (
    <div
      data-testid="sidebar-fogbugz-xt-timer"
      className="ml-auto flex min-w-0 shrink items-center gap-0.5 overflow-hidden rounded-md border px-1.5 py-0.5 text-2xs tabular-nums"
    >
      <span className="shrink-0 font-medium">1:02</span>
    </div>
  ),
}));

import { SidebarChromeFooter, SidebarChromeHeader } from "./SidebarChrome";

function footer(width: number) {
  return (
    <SidebarProvider>
      <div style={{ width }}>
        <SidebarChromeFooter isElectron={false} />
      </div>
    </SidebarProvider>
  );
}

it("omits the redundant Usage icon button from the sidebar footer while keeping the weekly limit indicator", async () => {
  await using screen = await render(footer(400));
  expect(screen.getByRole("button", { name: "Settings", exact: true }).elements()).toHaveLength(1);
  await expect.element(screen.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Fogbugz Cases", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Issues", exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Weekly limit, all accounts: 75% remaining" }))
    .toBeVisible();
  expect(screen.container.querySelector('button[aria-label="Usage"]')).toBeNull();
});

it("hides only the forecast when the toolbar wraps and restores it when the sidebar grows", async () => {
  using settingsScope = new DisposableStack();
  settingsScope.adopt(getClientSettings(), __setClientSettingsForTests);
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  await using screen = await render(footer(400));
  const forecast = screen.getByRole("button", { name: /^Codex reset forecast:/ });
  const update = screen.getByRole("button", { name: "Update" });
  await expect.element(forecast).toBeVisible();
  await screen.rerender(footer(250));
  await expect.element(forecast).not.toBeInTheDocument();
  await expect.element(update).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Wrapped 2026" })).toBeVisible();
  await screen.rerender(footer(280));
  await expect.element(forecast).toBeVisible();
  await act(() =>
    persistClientSettingsPatch({ mggmFogBugzFalllistenSymbolAnzeigen: true }, async () => {}),
  );
  await expect
    .element(screen.getByRole("button", { name: "Fogbugz Cases", exact: true }))
    .toBeVisible();
  await expect.element(forecast).not.toBeInTheDocument();
  await expect.element(update).toBeVisible();
  const settings = screen.getByRole("button", { name: "Settings", exact: true });
  expect(update.element().getBoundingClientRect().top).toBeLessThan(
    settings.element().getBoundingClientRect().bottom,
  );
  await screen.rerender(footer(400));
  await expect.element(forecast).toBeVisible();
});

it("keeps the sidebar header XT timer visible without horizontal clipping at 240px", async () => {
  await using screen = await render(
    <SidebarProvider>
      <div style={{ width: 240 }}>
        <SidebarChromeHeader isElectron={false} />
      </div>
    </SidebarProvider>,
  );
  const timer = screen.getByTestId("sidebar-fogbugz-xt-timer");
  await expect.element(timer).toBeVisible();
  const headerRect = screen.container.firstElementChild!.getBoundingClientRect();
  const timerRect = timer.element().getBoundingClientRect();
  expect(timerRect.right).toBeLessThanOrEqual(headerRect.right + 1);
  expect(timerRect.width).toBeGreaterThan(30);
});

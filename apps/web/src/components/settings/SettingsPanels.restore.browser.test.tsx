import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PdSecretsError } from "@t3tools/contracts/pdSecrets";
import { useEffect } from "react";
import { act, render } from "../../../test/render";

import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

const state = vi.hoisted(() => ({
  svnCheckout: true,
  pdSecrets: true,
  target: null as { readonly environmentId: EnvironmentId } | null,
  settings: null as UnifiedSettings | null,
  update: vi.fn(),
  confirm: vi.fn(),
  runMaintenance: vi.fn(),
}));

vi.mock(import("../../hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () =>
    ({
      theme: "system",
      followSystem: true,
      themeHalves: null,
      setTheme: vi.fn(),
      setFollowSystem: vi.fn(),
      setThemeHalf: vi.fn(),
      clearThemeHalves: vi.fn(),
    }) as never,
  readThemePreference: () => "system",
  readThemeHalves: () => null,
  readAppearanceModePreference: () => "system",
}));
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() => state.settings!) as never,
  useUpdateScopedSettings: () => state.update,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    target: state.target ? { ...state.target, settings: state.settings! } : null,
    targets: state.target ? [{ ...state.target, settings: state.settings! }] : [],
    connectedEnvironments: [
      {
        serverConfig: {
          environment: {
            capabilities: { mggmClaudeSvnCheckout: state.svnCheckout, pdSecrets: state.pdSecrets },
          },
        },
      },
    ],
  })) as never,
}));
vi.mock("./FogBugzSettings", () => ({
  FogBugzSettings: () => null,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const allowed = Atom.family((_id: string) => Atom.make(true));
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      runPdSecretsMaintenance: {
        ...actual.serverEnvironment.runPdSecretsMaintenance,
        run: state.runMaintenance,
        permissionAtom: allowed,
      } as never,
    },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { run: unknown }) => command.run,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  usePrimarySettingsAvailable: () => true,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: () => ({ dialogs: { confirm: state.confirm } }) as never,
}));

import { useSettingsRestore } from "./SettingsPanels";
import { MggmSettingsPanel } from "./MggmSettings";

async function renderRestore() {
  let restore!: ReturnType<typeof useSettingsRestore>;
  function Probe() {
    const result = useSettingsRestore();
    useEffect(() => {
      restore = result;
    });
    return null;
  }
  const screen = await render(<Probe />);
  return {
    ...screen,
    get restore() {
      return restore;
    },
  };
}
function setup() {
  state.svnCheckout = true;
  state.pdSecrets = true;
  state.target = null;
  vi.clearAllMocks();
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS };
  state.confirm.mockResolvedValue(true);
  state.runMaintenance.mockResolvedValue(AsyncResult.success({ status: "ran" }));
}

describe("restoring V2 settings", () => {
  it("requires pd-secrets support and restores browser sign-in to off", async () => {
    setup();
    state.pdSecrets = false;
    await using screen = await render(<MggmSettingsPanel />);
    const toggle = screen.getByRole("switch", { name: "Allow browser sign-in via pd-secrets" });
    await expect.element(toggle).toBeDisabled();
    state.pdSecrets = true;
    await screen.rerender(<MggmSettingsPanel />);
    await expect.element(toggle).toBeEnabled();
    await expect.element(toggle).not.toBeChecked();
    await toggle.hover();
    await expect
      .element(page.getByRole("tooltip"))
      .toHaveTextContent(
        "Only use with a trusted agent and login page. Filled credentials can be read by both. Applies to the selected environments.",
      );
    await userEvent.keyboard("{Escape}");
    await userEvent.unhover(toggle);
    await userEvent.keyboard("{Tab}");
    await expect.element(toggle).toHaveFocus();
    await expect.element(page.getByRole("tooltip")).toBeVisible();
    expect(toggle.element().getAttribute("aria-describedby")).toBe(
      page.getByRole("tooltip").element().id,
    );
    await userEvent.keyboard("{Escape}");
    await toggle.click();
    expect(state.update).toHaveBeenLastCalledWith({ pdSecretsBrowserSignInEnabled: true });
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, pdSecretsBrowserSignInEnabled: true };
    await screen.rerender(<MggmSettingsPanel />);
    await screen.getByRole("button", { name: "Reset to default" }).click();
    expect(state.update).toHaveBeenLastCalledWith({ pdSecretsBrowserSignInEnabled: false });
  });
  it("controls automatic workplace maintenance and resets the maintenance script to default", async () => {
    setup();
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, pdSecretsPostLoginScript: "" };
    await using screen = await render(<MggmSettingsPanel />);
    const toggle = screen.getByRole("switch", { name: "Automatic workplace maintenance" });
    await expect.element(toggle).toBeDisabled();
    await expect.element(toggle).not.toBeChecked();
    await expect
      .element(screen.getByText(/Disabled because the maintenance script path is empty/))
      .toBeVisible();
    await screen.getByRole("button", { name: "Reset maintenance script to default" }).click();
    expect(state.update).toHaveBeenLastCalledWith({
      pdSecretsPostLoginScript: "~/.claude/install/update-agent-workplace.sh",
    });

    state.settings = { ...DEFAULT_UNIFIED_SETTINGS };
    await screen.rerender(<MggmSettingsPanel />);
    await expect.element(toggle).toBeEnabled();
    await expect.element(toggle).toBeChecked();
    await toggle.click();
    expect(state.update).toHaveBeenLastCalledWith({ mggmAutoSvnUpdate: false });
  });
  it("runs workplace maintenance on demand and renders success and failure feedback", async () => {
    setup();
    const envId = EnvironmentId.make("env-local");
    state.target = { environmentId: envId };
    await using screen = await render(<MggmSettingsPanel />);
    const runButton = screen.getByRole("button", { name: "Run now" });
    await expect.element(runButton).toBeEnabled();
    await runButton.click();
    expect(state.runMaintenance).toHaveBeenCalledWith({ environmentId: envId, input: {} });
    await expect.element(screen.getByText("Workplace maintenance succeeded.")).toBeVisible();

    state.runMaintenance.mockResolvedValueOnce(
      AsyncResult.failure(Cause.fail(new PdSecretsError({ reason: "maintenance_failed" }))),
    );
    await runButton.click();
    await expect.element(screen.getByText(/The workplace maintenance script failed/)).toBeVisible();
  });
  it("defaults expiry redemption to on, saves opt-out and restores the default", async () => {
    setup();
    await using screen = await render(<MggmSettingsPanel />);
    const toggle = screen.getByRole("switch", { name: "Redeem expiring banked resets" });
    await expect.element(toggle).toBeChecked();
    await toggle.click();
    expect(state.update).toHaveBeenLastCalledWith({ mggmCodexAutoRedeemExpiringResets: false });
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, mggmCodexAutoRedeemExpiringResets: false };
    await screen.rerender(<MggmSettingsPanel />);
    await expect.element(toggle).not.toBeChecked();
    await screen
      .getByRole("button", { name: "Reset Redeem expiring banked resets to default" })
      .click();
    expect(state.update).toHaveBeenLastCalledWith({ mggmCodexAutoRedeemExpiringResets: true });
  });
  it("toggles the MGGM layout and restores its enabled default", async () => {
    setup();
    await using screen = await render(<MggmSettingsPanel />);
    const toggle = screen.getByRole("switch", { name: "MGGM thread layout" });
    await expect.element(toggle).toBeChecked();
    await toggle.click();
    expect(state.update).toHaveBeenLastCalledWith({ mggmThreadSidebarEnabled: false });

    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, mggmThreadSidebarEnabled: false };
    await screen.rerender(<MggmSettingsPanel />);
    await expect.element(toggle).not.toBeChecked();
    await screen.getByRole("button", { name: "Reset MGGM thread layout to default" }).click();
    expect(state.update).toHaveBeenLastCalledWith({ mggmThreadSidebarEnabled: true });
  });
  it("toggles opening FogBugz cases in the native tab and restores its disabled default", async () => {
    setup();
    await using screen = await render(<MggmSettingsPanel />);
    const toggle = screen.getByRole("switch", { name: "Open FogBugz case in native tab" });
    await expect.element(toggle).not.toBeChecked();
    await toggle.click();
    expect(state.update).toHaveBeenLastCalledWith({ mggmFogBugzFallInNativemTabOeffnen: true });

    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, mggmFogBugzFallInNativemTabOeffnen: true };
    await screen.rerender(<MggmSettingsPanel />);
    await expect.element(toggle).toBeChecked();
    await screen.getByRole("button", { name: "Reset to default" }).click();
    expect(state.update).toHaveBeenLastCalledWith({ mggmFogBugzFallInNativemTabOeffnen: false });
  });
  it("toggles enforcing FogBugz case titles as thread names and restores its disabled default", async () => {
    setup();
    await using screen = await render(<MggmSettingsPanel />);
    const toggle = screen.getByRole("switch", { name: "Enforce case title as thread name" });
    await expect.element(toggle).not.toBeChecked();
    await toggle.click();
    expect(state.update).toHaveBeenLastCalledWith({
      mggmFogBugzFalltitelAlsThreadnameErzwingen: true,
    });

    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      mggmFogBugzFalltitelAlsThreadnameErzwingen: true,
    };
    await screen.rerender(<MggmSettingsPanel />);
    await expect.element(toggle).toBeChecked();
    await screen.getByRole("button", { name: "Reset to default" }).click();
    expect(state.update).toHaveBeenLastCalledWith({
      mggmFogBugzFalltitelAlsThreadnameErzwingen: false,
    });

    await using germanScreen = await render(<MggmSettingsPanel />, { locale: "de" });
    await expect
      .element(germanScreen.getByRole("switch", { name: "Falltitel als Threadname erzwingen" }))
      .toBeVisible();
  });
  it("toggles grouping FogBugz case threads into folders and restores its disabled default", async () => {
    setup();
    await using screen = await render(<MggmSettingsPanel />);
    const toggle = screen.getByRole("switch", { name: "Group threads by FogBugz case" });
    await expect.element(toggle).not.toBeChecked();
    await toggle.click();
    expect(state.update).toHaveBeenLastCalledWith({
      mggmFogBugzThreadsNachFallGruppieren: true,
    });

    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      mggmFogBugzThreadsNachFallGruppieren: true,
    };
    await screen.rerender(<MggmSettingsPanel />);
    await expect.element(toggle).toBeChecked();
    await screen.getByRole("button", { name: "Reset to default" }).click();
    expect(state.update).toHaveBeenLastCalledWith({
      mggmFogBugzThreadsNachFallGruppieren: false,
    });

    await using germanScreen = await render(<MggmSettingsPanel />, { locale: "de" });
    await expect
      .element(germanScreen.getByRole("switch", { name: "Threads nach FogBugz-Fall gruppieren" }))
      .toBeVisible();
  });
  it("toggles auto-connecting linked environments and restores its enabled default", async () => {
    setup();
    await using screen = await render(<MggmSettingsPanel />);
    const toggle = screen.getByRole("switch", { name: "Auto-connect linked environments" });
    await expect.element(toggle).toBeChecked();
    await toggle.click();
    expect(state.update).toHaveBeenLastCalledWith({
      mggmAutoConnectLinkedEnvironments: false,
    });

    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      mggmAutoConnectLinkedEnvironments: false,
    };
    await screen.rerender(<MggmSettingsPanel />);
    await expect.element(toggle).not.toBeChecked();
    await screen.getByRole("button", { name: "Reset to default" }).click();
    expect(state.update).toHaveBeenLastCalledWith({
      mggmAutoConnectLinkedEnvironments: true,
    });

    await using germanScreen = await render(<MggmSettingsPanel />, { locale: "de" });
    await expect
      .element(
        germanScreen.getByRole("switch", { name: "Verknüpfte Umgebungen automatisch verbinden" }),
      )
      .toBeVisible();
  });
  it("can restore the global FogBugz shortcut as the only changed setting", async () => {
    setup();
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, mggmFogBugzFalllistenSymbolAnzeigen: true };
    await using screen = await renderRestore();
    expect(screen.restore.changedSettingLabels).toEqual(["Fogbugz global case list"]);
    await act(() => screen.restore.restoreDefaults());
    expect(state.update.mock.calls[0]?.[0].mggmFogBugzFalllistenSymbolAnzeigen).toBe(false);
  });
  it("restores model capacity retries after disabling them", async () => {
    setup();
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, modelCapacityRetryDelayMinutes: 0 };
    await using screen = await renderRestore();
    const { restore } = screen;
    expect(restore.changedSettingLabels).toEqual(["Model capacity retry delay"]);
    await act(() => restore.restoreDefaults());
    expect(state.update.mock.calls[0]?.[0].modelCapacityRetryDelayMinutes).toBe(5);
  });

  it("restores the slow request warning threshold after disabling warnings", async () => {
    setup();
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, slowRequestWarningThresholdSeconds: 0 };
    await using screen = await renderRestore();
    const { restore } = screen;
    expect(restore.changedSettingLabels).toEqual(["Slow request warning threshold"]);
    await act(() => restore.restoreDefaults());
    expect(state.update.mock.calls[0]?.[0].slowRequestWarningThresholdSeconds).toBe(60);
  });

  it.each([
    ["mggmFogBugzFallInNativemTabOeffnen", "Open FogBugz case in native tab"],
    ["mggmFogBugzFalltitelAlsThreadnameErzwingen", "Enforce case title as thread name"],
    ["mggmFogBugzThreadsNachFallGruppieren", "Group threads by FogBugz case"],
    ["mggmAutoConnectLinkedEnvironments", "Auto-connect linked environments"],
    ["mggmCodexAutoRedeemExpiringResets", "Redeem expiring banked resets"],
    ["pdSecretsBrowserSignInEnabled", "Allow browser sign-in via pd-secrets"],
    ["mggmCodexAutoRedeemAtWeeklyLimit", "Auto-redeem banked reset at 0% weekly limit"],
    ["persistComposerContextStrip", "Composer context"],
    ["autoResumeLimitedThreads", "Resume after usage limits"],
    ["snoozeLimitedThreads", "Snooze until limits reset"],
  ] as const)("restores %s when it is the only changed setting", async (key, label) => {
    setup();
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, [key]: !DEFAULT_UNIFIED_SETTINGS[key] };
    await using screen = await renderRestore();
    const { restore } = screen;

    expect(restore.changedSettingLabels).toEqual([label]);
    await act(() => restore.restoreDefaults());

    expect(state.confirm.mock.calls[0]?.[0]).toContain(label);
    expect(state.update).toHaveBeenCalledOnce();
    expect(state.update.mock.calls[0]?.[0][key]).toBe(DEFAULT_UNIFIED_SETTINGS[key]);
  });

  it("does not reset settings after cancellation", async () => {
    setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      autoResumeLimitedThreads: !DEFAULT_UNIFIED_SETTINGS.autoResumeLimitedThreads,
    };
    state.confirm.mockResolvedValue(false);
    await using screen = await renderRestore();
    const { restore } = screen;

    await act(() => restore.restoreDefaults());

    expect(state.confirm).toHaveBeenCalledOnce();
    expect(state.update).not.toHaveBeenCalled();
  });
});

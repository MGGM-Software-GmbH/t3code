import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_MGGM_WORKPLACE_MAINTENANCE_SCRIPT,
  DEFAULT_SERVER_SETTINGS,
} from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { useId, useRef, useState } from "react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useSearchableSetting } from "./settingsSearch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { FogBugzSettings } from "./FogBugzSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { ScopedSwitch } from "./ScopedSwitch";

function RunWorkplaceMaintenanceRow({
  environmentId,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
}) {
  const uebersetzen = useGT();
  const allowed = useAtomValue(
    serverEnvironment.runPdSecretsMaintenance.permissionAtom(environmentId),
  );
  const run = useAtomCommand(serverEnvironment.runPdSecretsMaintenance);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly text: string;
    readonly error: boolean;
  } | null>(null);

  const handleRun = async () => {
    if (pending || disabled || !allowed) return;
    setPending(true);
    setFeedback(null);
    const result = await run({ environmentId, input: {} });
    setPending(false);
    if (result._tag === "Success") {
      if (result.value.status === "ran") {
        setFeedback({ text: uebersetzen`Workplace maintenance succeeded.`, error: false });
      } else if (result.value.status === "missing-default") {
        setFeedback({
          text: uebersetzen`Skipped: default maintenance script was not found on this environment.`,
          error: false,
        });
      } else if (result.value.status === "disabled") {
        setFeedback({ text: uebersetzen`Skipped: maintenance script is empty.`, error: false });
      } else {
        setFeedback({
          text: uebersetzen`Skipped: pd-secrets cache is disconnected.`,
          error: false,
        });
      }
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setFeedback({
      text:
        failure instanceof Error && failure.message
          ? failure.message
          : uebersetzen`Workplace maintenance failed.`,
      error: true,
    });
  };

  return (
    <SettingsRow
      title={uebersetzen`Run maintenance now`}
      description={
        feedback ? (
          <span role="status" className={feedback.error ? "text-destructive" : undefined}>
            {feedback.text}
          </span>
        ) : (
          uebersetzen`Execute the configured maintenance script immediately on the selected environment.`
        )
      }
      serverScoped
      control={
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={pending || disabled || !allowed}
          onClick={() => void handleRun()}
        >
          {pending ? uebersetzen`Running…` : uebersetzen`Run now`}
        </Button>
      }
    />
  );
}

export function MggmSettingsPanel() {
  const uebersetzen = useGT();
  const browserSignInHelpId = useId();
  const searchableSetting = useSearchableSetting();
  const autoConnectLinkedEnvironments = searchableSetting("mggm-auto-connect-linked-environments");
  const falllistenSymbol = searchableSetting("mggm-fogbugz-global-case-list");
  const nativerFallTab = searchableSetting("mggm-fogbugz-open-case-native-tab");
  const falltitelAlsThreadname = searchableSetting("mggm-fogbugz-enforce-case-title");
  const threadsNachFallGruppieren = searchableSetting("mggm-fogbugz-group-threads-by-case");
  const { target, targets, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const browserSignInMixed = useScopedSettingsMixed(["pdSecretsBrowserSignInEnabled"]);
  const scriptMixed = useScopedSettingsMixed(["pdSecretsPostLoginScript"]);
  const autoMaintenanceMixed = useScopedSettingsMixed(["mggmAutoSvnUpdate"]);
  const scriptEdited = useRef(false);
  const scopeKey = targets.map((entry) => entry.environmentId).join(",");
  const scriptDisabled = !scriptMixed && settings.pdSecretsPostLoginScript === "";
  const pdSecretsAvailable =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every(
      (environment) => environment.serverConfig?.environment.capabilities.pdSecrets === true,
    );
  const enabled = settings.mggmThreadSidebarEnabled;
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsPageContainer>
      {target ? (
        <FogBugzSettings key={target.environmentId} environmentId={target.environmentId} />
      ) : null}
      <SettingsSection title="pd-secrets">
        <SettingsRow
          {...searchableSetting("mggm-pd-secrets-browser-sign-in")}
          serverScoped
          settingKeys={["pdSecretsBrowserSignInEnabled"]}
          resetAction={
            browserSignInMixed || settings.pdSecretsBrowserSignInEnabled ? (
              <SettingResetButton
                ariaLabel={uebersetzen`Reset to default`}
                onClick={() => updateSettings({ pdSecretsBrowserSignInEnabled: false })}
              />
            ) : null
          }
          control={
            <Tooltip>
              <TooltipTrigger
                render={
                  <ScopedSwitch
                    settingKeys={["pdSecretsBrowserSignInEnabled"]}
                    disabled={!pdSecretsAvailable}
                    checked={settings.pdSecretsBrowserSignInEnabled}
                    onCheckedChange={(checked) =>
                      updateSettings({ pdSecretsBrowserSignInEnabled: checked })
                    }
                    aria-label={uebersetzen`Allow browser sign-in via pd-secrets`}
                    aria-describedby={browserSignInHelpId}
                  />
                }
              />
              <TooltipPopup id={browserSignInHelpId} role="tooltip">
                {uebersetzen`Only use with a trusted agent and login page. Filled credentials can be read by both. Applies to the selected environments.`}
              </TooltipPopup>
            </Tooltip>
          }
        />
      </SettingsSection>
      <SettingsSection title={uebersetzen`Workplace maintenance`}>
        <SettingsRow
          {...searchableSetting("mggm-auto-svn-update")}
          serverScoped
          settingKeys={["mggmAutoSvnUpdate"]}
          description={
            scriptDisabled
              ? uebersetzen`Disabled because the maintenance script path is empty.`
              : uebersetzen`Runs the maintenance script on server startup and daily at 06:00 and 13:00 local time while pd-secrets is connected.`
          }
          resetAction={
            autoMaintenanceMixed ||
            settings.mggmAutoSvnUpdate !== DEFAULT_SERVER_SETTINGS.mggmAutoSvnUpdate ? (
              <SettingResetButton
                ariaLabel={uebersetzen`Reset automatic workplace maintenance to default`}
                onClick={() => updateSettings({ mggmAutoSvnUpdate: true })}
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["mggmAutoSvnUpdate"]}
              disabled={scriptDisabled}
              checked={!scriptDisabled && settings.mggmAutoSvnUpdate}
              onCheckedChange={(checked) => updateSettings({ mggmAutoSvnUpdate: checked })}
              aria-label={uebersetzen`Automatic workplace maintenance`}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("mggm-workplace-maintenance-script")}
          serverScoped
          settingKeys={["pdSecretsPostLoginScript"]}
          description={uebersetzen`Bash script on this environment, run after pd-secrets sign-in, automatically when enabled, and on demand. Use an absolute path or ~/; leave empty to disable.`}
          resetAction={
            scriptMixed ||
            settings.pdSecretsPostLoginScript !== DEFAULT_MGGM_WORKPLACE_MAINTENANCE_SCRIPT ? (
              <SettingResetButton
                ariaLabel={uebersetzen`Reset maintenance script to default`}
                onClick={() =>
                  updateSettings({
                    pdSecretsPostLoginScript: DEFAULT_MGGM_WORKPLACE_MAINTENANCE_SCRIPT,
                  })
                }
              />
            ) : null
          }
          control={
            <Input
              key={`${scopeKey}:${scriptMixed}:${settings.pdSecretsPostLoginScript}`}
              className="w-full sm:w-96"
              aria-label={uebersetzen`Maintenance script`}
              autoCapitalize="none"
              spellCheck={false}
              placeholder={scriptMixed ? uebersetzen`Mixed` : uebersetzen`No script (disabled)`}
              defaultValue={scriptMixed ? "" : settings.pdSecretsPostLoginScript}
              onChange={() => {
                scriptEdited.current = true;
              }}
              onBlur={(event) => {
                const value = event.target.value.trim();
                if (
                  scriptEdited.current &&
                  (scriptMixed || value !== settings.pdSecretsPostLoginScript)
                )
                  updateSettings({ pdSecretsPostLoginScript: value });
                scriptEdited.current = false;
              }}
            />
          }
        />
        {target ? (
          <RunWorkplaceMaintenanceRow
            key={target.environmentId}
            environmentId={target.environmentId}
            disabled={scriptDisabled}
          />
        ) : null}
      </SettingsSection>
      <SettingsSection title="Codex">
        <SettingsRow
          {...searchableSetting("mggm-codex-expiring-resets")}
          serverScoped
          settingKeys={["mggmCodexAutoRedeemExpiringResets"]}
          description={uebersetzen`Redeem a banked reset during its last hour before expiry, even when the model picker is closed. Applies to Codex accounts on this environment.`}
          resetAction={
            settings.mggmCodexAutoRedeemExpiringResets !==
            DEFAULT_SERVER_SETTINGS.mggmCodexAutoRedeemExpiringResets ? (
              <SettingResetButton
                ariaLabel={uebersetzen`Reset Redeem expiring banked resets to default`}
                onClick={() => updateSettings({ mggmCodexAutoRedeemExpiringResets: true })}
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.mggmCodexAutoRedeemExpiringResets}
              onCheckedChange={(checked) =>
                updateSettings({ mggmCodexAutoRedeemExpiringResets: checked })
              }
              aria-label={uebersetzen`Redeem expiring banked resets`}
            />
          }
        />
      </SettingsSection>
      <SettingsSection title={uebersetzen`Connections`}>
        <SettingsRow
          {...autoConnectLinkedEnvironments}
          description={uebersetzen`Automatically pair this browser with reachable full-access linked environments and repair refused or expired sessions.`}
          resetAction={
            settings.mggmAutoConnectLinkedEnvironments !==
            DEFAULT_CLIENT_SETTINGS.mggmAutoConnectLinkedEnvironments ? (
              <SettingResetButton
                ariaLabel={uebersetzen`Reset to default`}
                onClick={() =>
                  updateSettings({
                    mggmAutoConnectLinkedEnvironments:
                      DEFAULT_CLIENT_SETTINGS.mggmAutoConnectLinkedEnvironments,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              aria-label={autoConnectLinkedEnvironments.title}
              checked={settings.mggmAutoConnectLinkedEnvironments}
              onCheckedChange={(checked) =>
                updateSettings({ mggmAutoConnectLinkedEnvironments: checked })
              }
            />
          }
        />
      </SettingsSection>
      <SettingsSection title={uebersetzen`Layout`}>
        <SettingsRow
          {...searchableSetting("mggm-thread-sidebar")}
          description={uebersetzen`Group idle threads by activity and project, with compact project cards and group separators.`}
          resetAction={
            enabled !== DEFAULT_CLIENT_SETTINGS.mggmThreadSidebarEnabled ? (
              <SettingResetButton
                ariaLabel={uebersetzen`Reset MGGM thread layout to default`}
                onClick={() =>
                  updateSettings({
                    mggmThreadSidebarEnabled: DEFAULT_CLIENT_SETTINGS.mggmThreadSidebarEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={enabled}
              onCheckedChange={(checked) => updateSettings({ mggmThreadSidebarEnabled: checked })}
              aria-label={uebersetzen`MGGM thread layout`}
            />
          }
        />
        <SettingsRow
          {...falllistenSymbol}
          description={uebersetzen`Show a shortcut to the FogBugz case list below the thread list.`}
          resetAction={
            settings.mggmFogBugzFalllistenSymbolAnzeigen ? (
              <SettingResetButton
                ariaLabel={uebersetzen`Reset to default`}
                onClick={() => updateSettings({ mggmFogBugzFalllistenSymbolAnzeigen: false })}
              />
            ) : null
          }
          control={
            <Switch
              aria-label={falllistenSymbol.title}
              checked={settings.mggmFogBugzFalllistenSymbolAnzeigen}
              onCheckedChange={(checked) =>
                updateSettings({ mggmFogBugzFalllistenSymbolAnzeigen: checked })
              }
            />
          }
        />
        <SettingsRow
          {...nativerFallTab}
          description={uebersetzen`Open the linked FogBugz case from the thread panel in the native case tab instead of the browser.`}
          resetAction={
            settings.mggmFogBugzFallInNativemTabOeffnen ? (
              <SettingResetButton
                ariaLabel={uebersetzen`Reset to default`}
                onClick={() => updateSettings({ mggmFogBugzFallInNativemTabOeffnen: false })}
              />
            ) : null
          }
          control={
            <Switch
              aria-label={nativerFallTab.title}
              checked={settings.mggmFogBugzFallInNativemTabOeffnen}
              onCheckedChange={(checked) =>
                updateSettings({ mggmFogBugzFallInNativemTabOeffnen: checked })
              }
            />
          }
        />
        <SettingsRow
          {...falltitelAlsThreadname}
          description={uebersetzen`Show the linked FogBugz case title instead of the thread title in the thread list.`}
          resetAction={
            settings.mggmFogBugzFalltitelAlsThreadnameErzwingen ? (
              <SettingResetButton
                ariaLabel={uebersetzen`Reset to default`}
                onClick={() =>
                  updateSettings({ mggmFogBugzFalltitelAlsThreadnameErzwingen: false })
                }
              />
            ) : null
          }
          control={
            <Switch
              aria-label={falltitelAlsThreadname.title}
              checked={settings.mggmFogBugzFalltitelAlsThreadnameErzwingen}
              onCheckedChange={(checked) =>
                updateSettings({ mggmFogBugzFalltitelAlsThreadnameErzwingen: checked })
              }
            />
          }
        />
        <SettingsRow
          {...threadsNachFallGruppieren}
          description={uebersetzen`Group threads linked to the same FogBugz case into activity-sorted folders using the case title as the folder heading and each thread's own title inside.`}
          resetAction={
            settings.mggmFogBugzThreadsNachFallGruppieren ? (
              <SettingResetButton
                ariaLabel={uebersetzen`Reset to default`}
                onClick={() => updateSettings({ mggmFogBugzThreadsNachFallGruppieren: false })}
              />
            ) : null
          }
          control={
            <Switch
              aria-label={threadsNachFallGruppieren.title}
              checked={settings.mggmFogBugzThreadsNachFallGruppieren}
              onCheckedChange={(checked) =>
                updateSettings({ mggmFogBugzThreadsNachFallGruppieren: checked })
              }
            />
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

import { useGT } from "gt-react";
import { useId } from "react";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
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

export function MggmSettingsPanel() {
  const uebersetzen = useGT();
  const browserSignInHelpId = useId();
  const searchableSetting = useSearchableSetting();
  const falllistenSymbol = searchableSetting("mggm-fogbugz-global-case-list");
  const nativerFallTab = searchableSetting("mggm-fogbugz-open-case-native-tab");
  const { target, connectedEnvironments } = useSettingsScope();
  const svnAvailable =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every(
      (environment) =>
        environment.serverConfig?.environment.capabilities.mggmClaudeSvnCheckout === true,
    );
  const settings = useScopedSettings();
  const browserSignInMixed = useScopedSettingsMixed(["pdSecretsBrowserSignInEnabled"]);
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
                ariaLabel={uebersetzen("Reset to default")}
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
                    aria-label={uebersetzen("Allow browser sign-in via pd-secrets")}
                    aria-describedby={browserSignInHelpId}
                  />
                }
              />
              <TooltipPopup id={browserSignInHelpId} role="tooltip">
                {uebersetzen(
                  "Only use with a trusted agent and login page. Filled credentials can be read by both. Applies to the selected environments.",
                )}
              </TooltipPopup>
            </Tooltip>
          }
        />
      </SettingsSection>
      <SettingsSection title={uebersetzen("Subversion")}>
        <SettingsRow
          {...searchableSetting("mggm-auto-svn-update")}
          serverScoped
          settingKeys={["mggmAutoSvnUpdate"]}
          description={
            svnAvailable
              ? uebersetzen(
                  "Runs svn update in ~/.claude/ daily at 06:00 and 13:00, in the environment’s local time.",
                )
              : uebersetzen(
                  "Requires a T3 environment with a ~/.claude/.svn/ directory. Select an environment with an SVN working copy.",
                )
          }
          control={
            <ScopedSwitch
              settingKeys={["mggmAutoSvnUpdate"]}
              disabled={!svnAvailable}
              checked={svnAvailable && settings.mggmAutoSvnUpdate}
              onCheckedChange={(checked) => updateSettings({ mggmAutoSvnUpdate: checked })}
              aria-label={uebersetzen("Auto-SVN-Update ~/.claude/")}
            />
          }
        />
      </SettingsSection>
      <SettingsSection title="Codex">
        <SettingsRow
          {...searchableSetting("mggm-codex-expiring-resets")}
          serverScoped
          settingKeys={["mggmCodexAutoRedeemExpiringResets"]}
          description={uebersetzen(
            "Redeem a banked reset during its last hour before expiry, even when the model picker is closed. Applies to Codex accounts on this environment.",
          )}
          resetAction={
            settings.mggmCodexAutoRedeemExpiringResets !==
            DEFAULT_SERVER_SETTINGS.mggmCodexAutoRedeemExpiringResets ? (
              <SettingResetButton
                ariaLabel={uebersetzen("Reset Redeem expiring banked resets to default")}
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
              aria-label={uebersetzen("Redeem expiring banked resets")}
            />
          }
        />
      </SettingsSection>
      <SettingsSection title={uebersetzen("Layout")}>
        <SettingsRow
          {...searchableSetting("mggm-thread-sidebar")}
          description={uebersetzen(
            "Group idle threads by activity and project, with compact project cards and group separators.",
          )}
          resetAction={
            enabled !== DEFAULT_CLIENT_SETTINGS.mggmThreadSidebarEnabled ? (
              <SettingResetButton
                ariaLabel={uebersetzen("Reset MGGM thread layout to default")}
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
              aria-label={uebersetzen("MGGM thread layout")}
            />
          }
        />
        <SettingsRow
          {...falllistenSymbol}
          description={uebersetzen(
            "Show a shortcut to the FogBugz case list below the thread list.",
          )}
          resetAction={
            settings.mggmFogBugzFalllistenSymbolAnzeigen ? (
              <SettingResetButton
                ariaLabel={uebersetzen("Reset to default")}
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
          description={uebersetzen(
            "Open the linked FogBugz case from the thread panel in the native case tab instead of the browser.",
          )}
          resetAction={
            settings.mggmFogBugzFallInNativemTabOeffnen ? (
              <SettingResetButton
                ariaLabel={uebersetzen("Reset to default")}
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
      </SettingsSection>
    </SettingsPageContainer>
  );
}

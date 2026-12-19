import { useGT, T } from "gt-react";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useUpdateScopedSettings,
  useScopedSettingsMixed,
} from "./useScopedSettings";

export function FogBugzAutomationSettings() {
  const uebersetzen = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const mixedAutoLink = useScopedSettingsMixed(["fogbugzAutoLink"]);
  const mixedSettle = useScopedSettingsMixed(["fogbugzAutoSettle"]);
  const mixedUnsettle = useScopedSettingsMixed(["fogbugzAutoUnsettle"]);
  const mixedAnalyze = useScopedSettingsMixed(["fogbugzAutoAnalyze"]);
  const settle = { never: "Never", resolved: "On resolved", closed: "On closed" };
  const analyze = { never: "Never", initial: "Only initial event", assigned: "Any assigned to me" };
  return (
    <>
      <SettingsRow
        {...searchableSetting("fogbugz-auto-link")}
        title={uebersetzen`Auto-Link Single Case Reference`}
        description={uebersetzen`Automatically links an unlinked thread when a prompt names one unique accessible FogBugz case, including reading and analysis. Existing links stay unchanged unless replaced explicitly, and manually unlinked threads remain unlinked.`}
        serverScoped
        settingKeys={["fogbugzAutoLink"]}
        mixed={mixedAutoLink}
        control={
          <Switch
            aria-label={uebersetzen`Auto-Link Single Case Reference`}
            checked={settings.fogbugzAutoLink}
            onCheckedChange={(value) => update({ fogbugzAutoLink: value })}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("fogbugz-auto-settle")}
        title={uebersetzen`Auto-Settle on`}
        serverScoped
        settingKeys={["fogbugzAutoSettle"]}
        mixed={mixedSettle}
        control={
          <Select
            value={mixedSettle ? null : settings.fogbugzAutoSettle}
            onValueChange={(value) => {
              if (value === "never" || value === "resolved" || value === "closed")
                update({ fogbugzAutoSettle: value });
            }}
          >
            <SelectTrigger aria-label={uebersetzen`Auto-Settle on`}>
              <SelectValue>
                {mixedSettle ? uebersetzen`Mixed` : settle[settings.fogbugzAutoSettle]}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {Object.entries(settle).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...searchableSetting("fogbugz-auto-unsettle")}
        title={uebersetzen`Auto-Unsettle On reactivate`}
        serverScoped
        settingKeys={["fogbugzAutoUnsettle"]}
        mixed={mixedUnsettle}
        control={
          <Switch
            aria-label={uebersetzen`Auto-Unsettle On reactivate`}
            checked={settings.fogbugzAutoUnsettle}
            onCheckedChange={(value) => update({ fogbugzAutoUnsettle: value })}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("fogbugz-auto-analyze")}
        title={uebersetzen`Auto-Analyze New Cases`}
        serverScoped
        settingKeys={["fogbugzAutoAnalyze"]}
        mixed={mixedAnalyze}
        description={uebersetzen`Starts an analysis-only agent run for newly created cases assigned to you, or also after a later assignment. Uses the project's default model and may incur costs.`}
        control={
          <Select
            value={mixedAnalyze ? null : settings.fogbugzAutoAnalyze}
            onValueChange={(value) => {
              if (value === "never" || value === "initial" || value === "assigned")
                update({ fogbugzAutoAnalyze: value });
            }}
          >
            <SelectTrigger aria-label={uebersetzen`Auto-Analyze New Cases`}>
              <SelectValue>
                {mixedAnalyze ? uebersetzen`Mixed` : analyze[settings.fogbugzAutoAnalyze]}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {Object.entries(analyze).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {settings.fogbugzAutoAnalyze !== "never" && settings.defaultModelSelection === null ? (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          <T>Select a default model for this scope to run automatic case analysis.</T>
        </p>
      ) : null}
    </>
  );
}

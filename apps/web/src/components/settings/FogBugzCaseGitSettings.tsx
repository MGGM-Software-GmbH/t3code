import { isValidFogBugzCaseGitDirectory } from "@t3tools/contracts";
import { useGT, T } from "gt-react";
import { useState } from "react";
import { DraftInput } from "../ui/draft-input";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function FogBugzCaseGitSettings() {
  const uebersetzen = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["fogbugzCaseGitDirectory"]);
  const [invalid, setInvalid] = useState(false);
  return (
    <>
      <SettingsRow
        {...searchableSetting("fogbugz-case-git-directory")}
        title={uebersetzen`Case-Git checkout folder`}
        description={uebersetzen`Absolute or project-relative path. Threads share ${{ folder: "<folder>" }}/FB12345; empty keeps per-thread checkouts. For SVN projects, adding this folder to svn:ignore is recommended.`}
        serverScoped
        settingKeys={["fogbugzCaseGitDirectory"]}
        mixed={mixed}
        control={
          <DraftInput
            aria-label={uebersetzen`Case-Git checkout folder`}
            aria-invalid={invalid || undefined}
            placeholder={mixed ? uebersetzen`Mixed` : uebersetzen`Separate per-thread checkouts`}
            value={mixed ? "" : settings.fogbugzCaseGitDirectory}
            onCommit={(value) => {
              const trimmed = value.trim();
              if (!isValidFogBugzCaseGitDirectory(trimmed)) {
                setInvalid(true);
                return;
              }
              setInvalid(false);
              update({ fogbugzCaseGitDirectory: trimmed });
            }}
          />
        }
      />
      {invalid ? (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          <T>
            Use an empty value or a directory path that is not a filesystem root and does not
            contain control characters, .git, or .svn.
          </T>
        </p>
      ) : null}
    </>
  );
}

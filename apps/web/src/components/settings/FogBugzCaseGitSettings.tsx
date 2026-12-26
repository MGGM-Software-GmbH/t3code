import { isValidFogBugzCaseGitDirectory } from "@t3tools/contracts/settings";

import { useGT, T } from "gt-react";
import { useState } from "react";
import { Input } from "../ui/input";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

function CaseGitDirectoryField({
  savedValue,
  mixed,
  onSave,
}: {
  readonly savedValue: string;
  readonly mixed: boolean;
  readonly onSave: (value: string) => void;
}) {
  const uebersetzen = useGT();
  const searchableSetting = useSearchableSetting();
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const displayValue = draft ?? savedValue;

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (!isValidFogBugzCaseGitDirectory(trimmed)) {
      setDraft(raw);
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft(null);
    if (trimmed !== savedValue) {
      onSave(trimmed);
    }
  };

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
          <Input
            aria-label={uebersetzen`Case-Git checkout folder`}
            aria-invalid={invalid || undefined}
            placeholder={mixed ? uebersetzen`Mixed` : uebersetzen`Separate per-thread checkouts`}
            value={displayValue}
            onChange={(event) => {
              const next = event.target.value;
              setDraft(next);
              if (invalid && isValidFogBugzCaseGitDirectory(next)) {
                setInvalid(false);
              }
            }}
            onBlur={() => {
              if (draft !== null) {
                commit(draft);
              }
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                commit(displayValue);
              } else if (event.key === "Escape" && (draft !== null || invalid)) {
                // Discard uncommitted edits without bubbling Escape to close Settings.
                event.preventDefault();
                event.stopPropagation();
                setDraft(null);
                setInvalid(false);
              }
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

export function FogBugzCaseGitSettings() {
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["fogbugzCaseGitDirectory"]);
  const savedValue = mixed ? "" : settings.fogbugzCaseGitDirectory;
  return (
    <CaseGitDirectoryField
      key={mixed ? "__mixed__" : `value:${savedValue}`}
      savedValue={savedValue}
      mixed={mixed}
      onSave={(fogbugzCaseGitDirectory) => update({ fogbugzCaseGitDirectory })}
    />
  );
}

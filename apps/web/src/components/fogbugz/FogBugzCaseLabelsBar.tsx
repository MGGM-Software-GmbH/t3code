import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FogBugzEditTarget, type FogBugzLabel } from "@t3tools/contracts/fogbugz";

import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { fogbugzEnvironment } from "~/state/fogbugz";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { FogBugzLabelPill } from "./FogBugzLabelPill";

export function FogBugzCaseLabelsBar({
  environmentId,
  target,
  labels,
  canChangeLabels,
  disabled,
  onAddLabel,
  onRemoveLabel,
}: {
  environmentId: EnvironmentId;
  target: typeof FogBugzEditTarget.Type;
  labels: ReadonlyArray<FogBugzLabel>;
  canChangeLabels: boolean;
  disabled: boolean;
  onAddLabel: (labelId: number) => void;
  onRemoveLabel: (labelId: number) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const options = useEnvironmentQuery(
    open
      ? fogbugzEnvironment.caseOptions({
          environmentId,
          input: { ...target, field: "labels" },
        })
      : null,
  );

  if (labels.length === 0 && !canChangeLabels) return null;

  const activeIds = new Set(labels.map((label) => label.id).filter((id): id is number => !!id));
  const activeNames = new Set(labels.map((label) => label.name.toLowerCase()));
  const normalizedFilter = filter.trim().toLowerCase();
  const choices = (options.data ?? []).filter(
    (option) =>
      !normalizedFilter ||
      option.name.toLowerCase().includes(normalizedFilter) ||
      (option.description ?? "").toLowerCase().includes(normalizedFilter),
  );

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {labels.map((label) => (
        <FogBugzLabelPill
          key={label.id ?? label.name}
          label={label}
          size="sm"
          onRemove={
            canChangeLabels && label.id !== undefined ? () => onRemoveLabel(label.id!) : undefined
          }
          removeDisabled={disabled}
          removeAriaLabel={gt`Remove label ${{ name: label.name }}`}
        />
      ))}
      {canChangeLabels && (
        <Popover
          open={open}
          onOpenChange={(nextOpen) => {
            setOpen(nextOpen);
            if (!nextOpen) setFilter("");
          }}
        >
          <PopoverTrigger
            disabled={disabled}
            render={<Button size="xs" variant="outline" />}
            aria-label={gt`Edit labels`}
          >
            <PlusIcon aria-hidden className="size-3" />
            <T>Labels</T>
          </PopoverTrigger>
          <PopoverPopup align="start" width="sm" padding="compact">
            <div className="space-y-2 px-1">
              <Input
                size="sm"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={gt`Filter labels…`}
                aria-label={gt`Filter labels`}
              />
              {options.error && (
                <p role="alert" className="px-1 text-xs text-destructive">
                  {options.error}
                </p>
              )}
              {options.isPending && !options.data && (
                <p className="px-1 text-xs text-muted-foreground">
                  <T>Loading…</T>
                </p>
              )}
              {!options.isPending && !options.error && choices.length === 0 && (
                <p className="px-1 text-xs text-muted-foreground">
                  <T>No matching labels</T>
                </p>
              )}
              {choices.length > 0 && (
                <ul className="max-h-60 space-y-1 overflow-y-auto py-0.5">
                  {choices.map((option) => {
                    const checked =
                      activeIds.has(option.id) || activeNames.has(option.name.toLowerCase());
                    return (
                      <li key={option.id}>
                        <button
                          type="button"
                          disabled={disabled}
                          aria-pressed={checked}
                          onClick={() =>
                            checked ? onRemoveLabel(option.id) : onAddLabel(option.id)
                          }
                          className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1 text-left text-xs outline-none not-disabled:hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09] disabled:pointer-events-none disabled:opacity-50"
                        >
                          <CheckboxMark checked={checked} />
                          <FogBugzLabelPill
                            label={{
                              name: option.name,
                              color: option.color ?? "",
                              description: option.description,
                              mggmOnly: option.mggmOnly,
                            }}
                            size="xs"
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </PopoverPopup>
        </Popover>
      )}
    </div>
  );
}

import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FogBugzEditTarget } from "@t3tools/contracts/fogbugz";

import { T, useGT } from "gt-react";
import { BellPlusIcon } from "lucide-react";
import { useState } from "react";
import { fogbugzEnvironment } from "~/state/fogbugz";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface SelectedNotifyPerson {
  readonly id: number;
  readonly name: string;
  readonly mggmUser?: boolean | undefined;
}

export function FogBugzNotifyPicker({
  environmentId,
  target,
  latestEventId,
  internalEvent,
  selected,
  disabled,
  disabledReason,
  onToggle,
}: {
  environmentId: EnvironmentId;
  target: typeof FogBugzEditTarget.Type;
  latestEventId: number;
  internalEvent: boolean;
  selected: ReadonlyArray<SelectedNotifyPerson>;
  disabled: boolean;
  disabledReason?: string | null | undefined;
  onToggle: (person: SelectedNotifyPerson) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const options = useEnvironmentQuery(
    open && !disabled
      ? fogbugzEnvironment.caseOptions({
          environmentId,
          input: {
            ...target,
            field: "notify",
            latestEventId,
            ...(internalEvent ? { intern: true } : {}),
          },
        })
      : null,
  );

  const selectedIds = new Set(selected.map((person) => person.id));
  const normalizedFilter = filter.trim().toLowerCase();
  const choices = (options.data ?? []).filter(
    (option) => !normalizedFilter || option.name.toLowerCase().includes(normalizedFilter),
  );

  const tooltipLabel = disabledReason
    ? disabledReason
    : selected.length > 0
      ? gt`Notify additional users (${{ count: selected.length }} selected)`
      : gt`Notify additional users`;

  const triggerButton = (
    <Button
      type="button"
      variant={open || selected.length > 0 ? "secondary" : "ghost"}
      size="icon-sm"
      disabled={disabled}
      aria-label={gt`Notify additional users`}
      aria-pressed={open || selected.length > 0}
    >
      <BellPlusIcon aria-hidden className="size-4" />
    </Button>
  );

  if (disabled) {
    return (
      <SharedTooltipTrigger
        label={tooltipLabel}
        render={<span className="inline-flex" tabIndex={disabledReason ? 0 : undefined} />}
      >
        {triggerButton}
      </SharedTooltipTrigger>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setFilter("");
      }}
    >
      <SharedTooltipTrigger
        label={tooltipLabel}
        render={<PopoverTrigger render={triggerButton} />}
      />
      <PopoverPopup align="start" side="top" width="sm" padding="compact">
        <div className="space-y-2 px-1">
          <Input
            size="sm"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={gt`Filter users…`}
            aria-label={gt`Filter users to notify`}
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
              <T>No matching users</T>
            </p>
          )}
          {choices.length > 0 && (
            <ul className="max-h-60 space-y-0.5 overflow-y-auto py-0.5">
              {choices.map((option) => {
                const checked = selectedIds.has(option.id);
                return (
                  <li key={option.id}>
                    <button
                      type="button"
                      aria-pressed={checked}
                      onClick={() => {
                        onToggle({
                          id: option.id,
                          name: option.name,
                          mggmUser: option.mggmUser,
                        });
                        setFilter("");
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1 text-left text-xs text-foreground outline-none hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09]"
                    >
                      <CheckboxMark checked={checked} />
                      <span className="min-w-0 flex-1 truncate">{option.name}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

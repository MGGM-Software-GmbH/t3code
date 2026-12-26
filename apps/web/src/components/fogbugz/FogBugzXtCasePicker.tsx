import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FogBugzEditTarget } from "@t3tools/contracts/fogbugz";

import { T, useGT } from "gt-react";
import { ChevronDownIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { fogbugzEnvironment } from "~/state/fogbugz";
import { useDebouncedValue } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

export interface SelectedXtCaseOption {
  readonly id: number;
  readonly name: string;
  readonly xtProjectUuid?: string | undefined;
  readonly xtProjectName?: string | undefined;
}

export function FogBugzXtCasePicker({
  environmentId,
  target,
  latestEventId,
  currentId,
  currentTitle,
  staged,
  disabled,
  refreshCase,
  onSelect,
}: {
  environmentId: EnvironmentId;
  target: typeof FogBugzEditTarget.Type;
  latestEventId: number;
  currentId: number | null;
  currentTitle?: string | undefined;
  staged: boolean;
  disabled: boolean;
  refreshCase: () => void;
  onSelect: (option: SelectedXtCaseOption | null) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query.trim(), 180);

  const options = useEnvironmentQuery(
    open
      ? fogbugzEnvironment.caseOptions({
          environmentId,
          input: {
            ...target,
            field: "xtCase",
            latestEventId,
            ...(debouncedQuery ? { query: debouncedQuery } : {}),
          },
        })
      : null,
  );
  const choices = options.isPending || options.error ? null : options.data;
  const triggerLabel =
    currentId !== null ? gt`XT case: #${{ id: currentId }}` : gt`XT case: ${{ value: gt`None` }}`;
  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setQuery("");
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        render={<Button size="xs" variant="outline" className="max-w-full shrink-0" />}
      >
        {staged && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-fogbugz-link" />}
        <span className="max-w-44 truncate">{triggerLabel}</span>
        <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
      </PopoverTrigger>
      <PopoverPopup align="start" width="md" padding="compact">
        <div className="space-y-2">
          <div className="flex items-center gap-1.5">
            <SearchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <Input
                size="sm"
                maxLength={128}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={gt`Search case # or title…`}
                aria-label={gt`Search XT case`}
              />
            </div>
          </div>

          {currentId !== null && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                onSelect(null);
                setOpen(false);
                setQuery("");
              }}
              className="flex w-full cursor-pointer items-center gap-1.5 rounded-sm px-2 py-1 text-left text-xs text-muted-foreground outline-none not-disabled:hover:bg-foreground/[0.09] not-disabled:hover:text-foreground focus-visible:bg-foreground/[0.09] focus-visible:text-foreground disabled:cursor-default disabled:opacity-55"
            >
              <XIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">
                {currentTitle
                  ? gt`Remove XT case (#${{ id: currentId }} ${{ title: currentTitle }})`
                  : gt`Remove XT case (#${{ id: currentId }})`}
              </span>
            </button>
          )}

          <div className="max-h-56 space-y-0.5 overflow-y-auto">
            {options.error ? (
              <button
                type="button"
                onClick={() => {
                  refreshCase();
                  options.refresh();
                }}
                className="w-full cursor-pointer rounded-sm px-2 py-1.5 text-left text-xs text-destructive outline-none hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09]"
              >
                {options.error} · <T>Retry</T>
              </button>
            ) : options.isPending ? (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                <T>Loading…</T>
              </p>
            ) : choices && choices.length === 0 ? (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                <T>No matching XT cases</T>
              </p>
            ) : (
              choices?.map((option) => {
                const isCurrent = currentId === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    disabled={disabled || isCurrent}
                    onClick={() => {
                      onSelect({
                        id: option.id,
                        name: option.name,
                        xtProjectUuid: option.xtProjectUuid,
                        xtProjectName: option.xtProjectName,
                      });
                      setOpen(false);
                      setQuery("");
                    }}
                    className="flex w-full cursor-pointer flex-col gap-0.5 rounded-sm px-2 py-1.5 text-left text-xs outline-none not-disabled:hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09] disabled:cursor-default disabled:opacity-55"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="shrink-0 font-mono text-muted-foreground">#{option.id}</span>
                      <span className="min-w-0 truncate font-medium text-foreground/90">
                        {option.name}
                      </span>
                    </div>
                    <span
                      className={
                        option.xtProjectName
                          ? "truncate text-2xs text-muted-foreground"
                          : "truncate text-2xs text-warning"
                      }
                    >
                      {option.xtProjectName ?? gt`No XT project assigned`}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

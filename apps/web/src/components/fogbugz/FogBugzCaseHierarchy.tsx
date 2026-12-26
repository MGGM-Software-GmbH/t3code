import { type FogBugzCaseRelationSummary } from "@t3tools/contracts/fogbugz";

import { T, Var, useGT } from "gt-react";
import { ChevronRightIcon, CornerDownRightIcon, Link2Icon, LockIcon } from "lucide-react";
import { FogBugzCategoryIcon } from "./FogBugzCategoryIcon";

function RelationLink({
  item,
  baseUrl,
  onOpenCase,
}: {
  item: FogBugzCaseRelationSummary;
  baseUrl: string;
  onOpenCase?: ((caseId: number) => void) | undefined;
}) {
  const gt = useGT();
  const label = item.readable && item.title ? item.title : gt`Restricted case`;
  const content = (
    <>
      {item.readable && item.categoryId !== undefined && item.categoryIconType !== undefined ? (
        <FogBugzCategoryIcon
          item={{
            categoryId: item.categoryId,
            categoryName: item.categoryName ?? "",
            categoryIconType: item.categoryIconType,
          }}
        />
      ) : (
        <LockIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="shrink-0 font-mono text-muted-foreground">#{item.id}</span>
      <span className={item.open ? "min-w-0 truncate" : "min-w-0 truncate line-through opacity-75"}>
        {label}
      </span>
      {item.readable && item.status && (
        <span className="shrink-0 text-muted-foreground">· {item.status}</span>
      )}
      {item.intern && (
        <span className="shrink-0 rounded-sm bg-fogbugz-event-internal-header px-1 text-2xs font-medium">
          <T>Internal</T>
        </span>
      )}
    </>
  );

  if (!item.readable) {
    return (
      <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs text-muted-foreground">
        {content}
      </span>
    );
  }
  if (onOpenCase) {
    return (
      <button
        type="button"
        onClick={() => onOpenCase(item.id)}
        className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left text-xs text-foreground hover:underline"
      >
        {content}
      </button>
    );
  }
  return (
    <a
      href={new URL(`default.asp?${item.id}`, baseUrl).href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs text-foreground hover:underline"
    >
      {content}
    </a>
  );
}

export function FogBugzCaseHierarchy({
  baseUrl,
  parent,
  subcases,
  related,
  duplicates,
  duplicateOf,
  onOpenCase,
}: {
  baseUrl: string;
  parent?: FogBugzCaseRelationSummary | undefined;
  subcases?: ReadonlyArray<FogBugzCaseRelationSummary> | undefined;
  related?: ReadonlyArray<FogBugzCaseRelationSummary> | undefined;
  duplicates?: ReadonlyArray<FogBugzCaseRelationSummary> | undefined;
  duplicateOf?: FogBugzCaseRelationSummary | undefined;
  onOpenCase?: ((caseId: number) => void) | undefined;
}) {
  const openSubcases = (subcases ?? []).filter((item) => item.open);
  const closedSubcases = (subcases ?? []).filter((item) => !item.open);
  const hasAny =
    parent !== undefined ||
    (subcases?.length ?? 0) > 0 ||
    (related?.length ?? 0) > 0 ||
    (duplicates?.length ?? 0) > 0 ||
    duplicateOf !== undefined;

  if (!hasAny) return null;

  return (
    <div
      data-slot="fogbugz-case-hierarchy"
      className="mt-2 space-y-1.5 rounded-sm border border-border bg-foreground/[0.025] px-2.5 py-1.5 text-xs dark:border-foreground/[0.15] dark:bg-foreground/[0.045]"
    >
      {parent && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="shrink-0 font-medium text-muted-foreground">
            <T>Parent case:</T>
          </span>
          <RelationLink item={parent} baseUrl={baseUrl} onOpenCase={onOpenCase} />
        </div>
      )}
      {duplicateOf && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="shrink-0 font-medium text-muted-foreground">
            <T>Duplicate of:</T>
          </span>
          <RelationLink item={duplicateOf} baseUrl={baseUrl} onOpenCase={onOpenCase} />
        </div>
      )}
      {(openSubcases.length > 0 || closedSubcases.length > 0) && (
        <details className="group/subcases">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon
              aria-hidden
              className="size-3 shrink-0 transition-transform group-open/subcases:rotate-90"
            />
            <CornerDownRightIcon aria-hidden className="size-3.5 shrink-0" />
            <span>
              {closedSubcases.length > 0 ? (
                <T>
                  Subcases (<Var>{openSubcases.length}</Var> open,{" "}
                  <Var>{closedSubcases.length}</Var> closed)
                </T>
              ) : (
                <T>
                  Subcases (<Var>{openSubcases.length}</Var> open)
                </T>
              )}
            </span>
          </summary>
          <div className="mt-1.5 space-y-1">
            {openSubcases.length > 0 && (
              <ul className="space-y-1 pl-4">
                {openSubcases.map((child) => (
                  <li key={child.id} className="min-w-0">
                    <RelationLink item={child} baseUrl={baseUrl} onOpenCase={onOpenCase} />
                  </li>
                ))}
              </ul>
            )}
            {closedSubcases.length > 0 &&
              (openSubcases.length === 0 ? (
                <ul className="space-y-1 pl-4">
                  {closedSubcases.map((child) => (
                    <li key={child.id} className="min-w-0">
                      <RelationLink item={child} baseUrl={baseUrl} onOpenCase={onOpenCase} />
                    </li>
                  ))}
                </ul>
              ) : (
                <details className="group/closed pl-4">
                  <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                    <ChevronRightIcon
                      aria-hidden
                      className="size-3 transition-transform group-open/closed:rotate-90"
                    />
                    <T>
                      Show <Var>{closedSubcases.length}</Var> closed subcases
                    </T>
                  </summary>
                  <ul className="mt-1 space-y-1 pl-3">
                    {closedSubcases.map((child) => (
                      <li key={child.id} className="min-w-0">
                        <RelationLink item={child} baseUrl={baseUrl} onOpenCase={onOpenCase} />
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
          </div>
        </details>
      )}
      {related && related.length > 0 && (
        <details className="group/related">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon
              aria-hidden
              className="size-3 shrink-0 transition-transform group-open/related:rotate-90"
            />
            <Link2Icon aria-hidden className="size-3.5 shrink-0" />
            <span>
              <T>Related cases</T> ({related.length})
            </span>
          </summary>
          <ul className="mt-1.5 space-y-1 pl-4">
            {related.map((item) => (
              <li key={item.id} className="min-w-0">
                <RelationLink item={item} baseUrl={baseUrl} onOpenCase={onOpenCase} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {duplicates && duplicates.length > 0 && (
        <details className="group/duplicates">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon
              aria-hidden
              className="size-3 shrink-0 transition-transform group-open/duplicates:rotate-90"
            />
            <span>
              <T>Duplicates</T> ({duplicates.length})
            </span>
          </summary>
          <ul className="mt-1.5 space-y-1 pl-4">
            {duplicates.map((item) => (
              <li key={item.id} className="min-w-0">
                <RelationLink item={item} baseUrl={baseUrl} onOpenCase={onOpenCase} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

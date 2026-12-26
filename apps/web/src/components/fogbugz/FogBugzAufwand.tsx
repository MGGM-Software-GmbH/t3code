import { type FogBugzAufwand as Aufwand } from "@t3tools/contracts/fogbugz";

import { useGT, useLocale } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const EFFORT_WARNING_OVERRUN_NUMERATOR = 11;
const EFFORT_WARNING_OVERRUN_DENOMINATOR = 10;
const EFFORT_THRESHOLD_EPSILON = 1e-9;

export type EffortOverrunTone = "warning" | "error" | null;

export interface EffortBarSegments {
  hasFill: boolean;
  totalPercent: number;
  priorFillPercent: number;
  monthFillPercent: number;
  baseFillPercent: number;
  warningFillPercent: number;
  errorFillPercent: number;
  targetPercent: number | null;
  tone: EffortOverrunTone;
}

export function computeEffortBarSegments({
  target,
  actual,
  currentMonth = 0,
  scale,
}: {
  target: number;
  actual: number;
  currentMonth?: number;
  scale: number;
}): EffortBarSegments {
  const safeScale = Math.max(0, scale);
  const safeTarget = Math.max(0, target);
  const safeActual = Math.max(0, actual);
  const safeMonth = Math.min(safeActual, Math.max(0, currentMonth));
  const hasFill = safeActual > 0 && safeScale > 0;
  const toPercent = (value: number) =>
    safeScale > 0 ? Math.min(100, Math.max(0, (value * 100) / safeScale)) : 0;

  if (safeTarget <= 0) {
    const priorFillPercent = hasFill ? ((safeActual - safeMonth) * 100) / safeActual : 0;
    const baseFillPercent = hasFill ? 100 : 0;
    return {
      hasFill,
      totalPercent: toPercent(safeActual),
      priorFillPercent,
      monthFillPercent: Math.max(0, baseFillPercent - priorFillPercent),
      baseFillPercent,
      warningFillPercent: 0,
      errorFillPercent: 0,
      targetPercent: null,
      tone: null,
    };
  }

  // Use integer 11/10 scaling with a small epsilon so exact 110% stays in the warning band.
  const epsilon = Math.max(1, safeTarget) * EFFORT_THRESHOLD_EPSILON;
  const warningLimit =
    (safeTarget * EFFORT_WARNING_OVERRUN_NUMERATOR) / EFFORT_WARNING_OVERRUN_DENOMINATOR;
  const hasWarningOverrun = safeActual - safeTarget > epsilon;
  const hasErrorOverrun = safeActual - warningLimit > epsilon;
  const tone: EffortOverrunTone = hasErrorOverrun ? "error" : hasWarningOverrun ? "warning" : null;

  if (!hasFill) {
    return {
      hasFill: false,
      totalPercent: 0,
      priorFillPercent: 0,
      monthFillPercent: 0,
      baseFillPercent: 0,
      warningFillPercent: 0,
      errorFillPercent: 0,
      targetPercent: toPercent(safeTarget),
      tone: null,
    };
  }

  const toFillPercent = (value: number) => Math.min(100, Math.max(0, (value * 100) / safeActual));
  const baseValue = hasWarningOverrun ? safeTarget : safeActual;
  const priorWithinTarget = Math.min(safeActual - safeMonth, baseValue);
  const priorFillPercent = toFillPercent(priorWithinTarget);
  const baseFillPercent = hasWarningOverrun ? toFillPercent(baseValue) : 100;
  const monthFillPercent = Math.max(0, baseFillPercent - priorFillPercent);
  const warningEndFillPercent = hasErrorOverrun ? toFillPercent(warningLimit) : 100;
  const warningFillPercent = hasWarningOverrun
    ? Math.max(0, warningEndFillPercent - baseFillPercent)
    : 0;
  const errorFillPercent = hasErrorOverrun ? Math.max(0, 100 - warningEndFillPercent) : 0;

  return {
    hasFill: true,
    totalPercent: toPercent(safeActual),
    priorFillPercent,
    monthFillPercent,
    baseFillPercent,
    warningFillPercent,
    errorFillPercent,
    targetPercent: toPercent(safeTarget),
    tone,
  };
}

export function FogBugzAufwand({ aufwand }: { aufwand: typeof Aufwand.Type }) {
  const gt = useGT();
  const locale = useLocale();
  const zahl = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const stunden = (wert: number) => gt`${{ hours: zahl.format(wert) }} h`;
  const skala = Math.max(
    aufwand.hrsBillableEst,
    aufwand.hrsCurrEst,
    aufwand.hrsXtTotal,
    aufwand.hrsXtBillable,
  );
  const zeilen = [
    {
      titel: gt`Customer approval`,
      buchung: gt`Billable XT hours`,
      soll: aufwand.hrsBillableEst,
      ist: aufwand.hrsXtBillable,
      monat: aufwand.hrsXtCurrentMonthBillable,
      rest: gt`Remaining budget`,
    },
    {
      titel: gt`Total estimate`,
      buchung: gt`Total XT hours`,
      soll: aufwand.hrsCurrEst,
      ist: aufwand.hrsXtTotal,
      monat: aufwand.hrsXtCurrentMonthTotal,
      rest: gt`Remaining effort`,
    },
  ];
  return (
    <div
      data-slot="fogbugz-aufwand"
      className="mt-2 grid grid-cols-1 items-start gap-2 text-xs tabular-nums @md:grid-cols-2"
    >
      {zeilen.map(({ titel, buchung, soll, ist, monat, rest }, index) => {
        const prozent = (wert: number, basis: number) =>
          zahl.format(basis > 0 ? Math.round((wert * 100) / basis) : 0) + "%";
        const offen = Math.max(0, soll - ist);
        const segments = computeEffortBarSegments({
          target: soll,
          actual: ist,
          currentMonth: monat,
          scale: skala,
        });
        const details = (
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-left">
            <dt>{titel}</dt>
            <dd>{stunden(soll)}</dd>
            <dt>{buchung}</dt>
            <dd>{stunden(ist)}</dd>
            <dt className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2 rounded-sm bg-info" />
              {gt`Of which this month`}
            </dt>
            <dd>{stunden(monat)}</dd>
            <dt>{rest}</dt>
            <dd>
              {stunden(offen)} {index === 1 && offen > 0 ? "(" + prozent(offen, soll) + ")" : ""}
            </dd>
            {ist > soll && (
              <>
                <dt>{gt`Over target`}</dt>
                <dd
                  className={
                    segments.tone === "error"
                      ? "text-destructive"
                      : segments.tone === "warning"
                        ? "text-warning-foreground"
                        : undefined
                  }
                >
                  {stunden(ist - soll)} {soll > 0 && "(" + prozent(ist - soll, soll) + ")"}
                </dd>
              </>
            )}
            {index === 0 && (
              <>
                <dt>{gt`Billable share`}</dt>
                <dd>{prozent(ist, aufwand.hrsXtTotal)}</dd>
              </>
            )}
            {index === 0 && aufwand.sAbrechnungsregeln && (
              <>
                <dt className="col-span-2 font-medium">{gt`Billing rules`}</dt>
                <dd className="col-span-2 whitespace-pre-wrap wrap-anywhere">
                  {aufwand.sAbrechnungsregeln}
                </dd>
              </>
            )}
          </dl>
        );
        return (
          <details
            key={titel}
            className="group rounded-sm border border-border bg-foreground/[0.025] px-2.5 py-1.5 dark:border-foreground/[0.15] dark:bg-foreground/[0.045]"
          >
            <SharedTooltipTrigger
              side="bottom"
              label={details}
              render={
                <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1.5 rounded-sm focus-visible:outline-2" />
              }
            >
              <span className="truncate font-medium text-foreground/80">{titel}</span>
              <span
                className={
                  segments.tone === "error"
                    ? "text-destructive"
                    : segments.tone === "warning"
                      ? "text-warning-foreground"
                      : "text-muted-foreground"
                }
              >
                {stunden(ist)} / {stunden(soll)}
              </span>
              <ChevronDownIcon
                aria-hidden
                className="size-3 text-muted-foreground transition-transform group-open:rotate-180"
              />
              <span
                aria-hidden="true"
                className="relative col-span-3 flex h-1.5 overflow-hidden rounded-full bg-foreground/[0.10] dark:bg-foreground/[0.12]"
              >
                {segments.hasFill && (
                  <span
                    className="flex h-full overflow-hidden rounded-full"
                    style={{ width: `${segments.totalPercent}%` }}
                  >
                    {segments.priorFillPercent > 0 && (
                      <span
                        data-segment="prior"
                        className="h-full shrink-0 bg-info/55"
                        style={{ width: `${segments.priorFillPercent}%` }}
                      />
                    )}
                    {segments.monthFillPercent > 0 && (
                      <span
                        data-segment="month"
                        className="h-full shrink-0 bg-info"
                        style={{ width: `${segments.monthFillPercent}%` }}
                      />
                    )}
                    {segments.warningFillPercent > 0 && (
                      <span
                        data-segment="warning"
                        className="h-full shrink-0 bg-warning"
                        style={{ width: `${segments.warningFillPercent}%` }}
                      />
                    )}
                    {segments.errorFillPercent > 0 && (
                      <span
                        data-segment="error"
                        className="h-full shrink-0 bg-error"
                        style={{ width: `${segments.errorFillPercent}%` }}
                      />
                    )}
                  </span>
                )}
                {segments.targetPercent !== null && (
                  <span
                    data-segment="target"
                    className="absolute inset-y-0 border-r-2 border-foreground/75"
                    style={{ right: `${100 - segments.targetPercent}%` }}
                  />
                )}
              </span>
            </SharedTooltipTrigger>
            <div className="mt-2 border-t border-border/75 pt-2 dark:border-foreground/[0.09]">
              {details}
            </div>
          </details>
        );
      })}
    </div>
  );
}

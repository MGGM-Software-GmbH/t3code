import type { FogBugzAufwand as Aufwand } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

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
  const anteil = (wert: number) =>
    skala > 0 ? Math.min(100, Math.max(0, (100 * wert) / skala)) : 0;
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
                <dd className={ist > soll * 1.15 ? "text-destructive" : undefined}>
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
                  soll > 0 && ist > soll * 1.15 ? "text-destructive" : "text-muted-foreground"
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
                <span
                  className="rounded-l-full bg-info/55"
                  style={{ width: anteil(ist - monat) + "%" }}
                />
                <span
                  className="bg-info"
                  style={{ width: anteil(ist) - anteil(ist - monat) + "%" }}
                />
                {soll > 0 && (
                  <span
                    className="absolute inset-y-0 border-r-2 border-foreground/75"
                    style={{ right: 100 - anteil(soll) + "%" }}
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

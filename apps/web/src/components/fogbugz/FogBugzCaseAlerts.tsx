import type { FogBugzCaseContext, FogBugzUpdateInput } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ChevronRightIcon,
  ClipboardCheckIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { FogBugzLabelPill } from "./FogBugzLabelPill";

type ApplyMetadataChange = Extract<
  typeof FogBugzUpdateInput.Type.change,
  { kind: "applyMetadata" }
>;

export function FogBugzCaseAlerts({
  context,
  canEdit,
  disabled,
  stagedXtWarning,
  onApplyMetadata,
}: {
  context: FogBugzCaseContext;
  canEdit: boolean;
  disabled: boolean;
  stagedXtWarning?: string | null | undefined;
  onApplyMetadata: (change: ApplyMetadataChange) => void;
}) {
  const gt = useGT();
  const hinweise = context.hinweise;

  const redMessages: string[] = [];
  if (hinweise?.zielfehler) redMessages.push(hinweise.zielfehler);
  if (context.xtZielFehler && context.xtZielFehler !== hinweise?.zielfehler) {
    redMessages.push(context.xtZielFehler);
  }
  if (stagedXtWarning && !redMessages.includes(stagedXtWarning)) {
    redMessages.push(stagedXtWarning);
  }
  if (hinweise?.zuordnungFehlt && hinweise.zuordnungText) redMessages.push(hinweise.zuordnungText);

  const yellowMessages: string[] = [];
  if (hinweise?.freigabeFehlt && hinweise.freigabeText) yellowMessages.push(hinweise.freigabeText);
  if (hinweise?.bugAbrechenbar && hinweise.bugText) yellowMessages.push(hinweise.bugText);
  if (hinweise?.mehrGesamt) yellowMessages.push(hinweise.mehrGesamt);
  if (hinweise?.mehrFreigabe) yellowMessages.push(hinweise.mehrFreigabe);

  const suggestion = hinweise?.metadatenVorschlag;
  const werte = suggestion?.werte;
  const katalog = suggestion?.katalog;
  const currentLabels = context.labels ?? context.case.labels ?? [];
  const currentLabelIds = new Set(
    currentLabels.map((label) => label.id).filter((id): id is number => id !== undefined),
  );

  interface SuggestionRow {
    readonly key: string;
    readonly fieldLabel: string;
    readonly currentText: string;
    readonly suggestedText?: string;
    readonly suggestedLabels?: ReadonlyArray<{
      id?: number;
      name: string;
      color: string;
      description?: string;
      mggmOnly?: boolean;
    }>;
    readonly differs: boolean;
    readonly applyChange: ApplyMetadataChange;
  }

  const rows: SuggestionRow[] = [];
  if (werte) {
    if (werte.falltitel) {
      const differs = werte.falltitel !== context.case.title;
      rows.push({
        key: "title",
        fieldLabel: gt("Title"),
        currentText: context.case.title,
        suggestedText: werte.falltitel,
        differs,
        applyChange: { kind: "applyMetadata", title: werte.falltitel },
      });
    }
    if (werte.kategorie && werte.kategorie > 0) {
      const suggestedName = katalog?.kategorien?.[String(werte.kategorie)] ?? `#${werte.kategorie}`;
      const differs = werte.kategorie !== context.case.categoryId;
      rows.push({
        key: "category",
        fieldLabel: gt("Category"),
        currentText: context.case.categoryName,
        suggestedText: suggestedName,
        differs,
        applyChange: { kind: "applyMetadata", categoryId: werte.kategorie },
      });
    }
    if (werte.bereich && werte.bereich > 0) {
      const suggestedName = katalog?.bereiche?.[String(werte.bereich)] ?? `#${werte.bereich}`;
      const differs = werte.bereich !== context.case.areaId;
      rows.push({
        key: "area",
        fieldLabel: gt("Area"),
        currentText: context.bereich ?? gt("None"),
        suggestedText: suggestedName,
        differs,
        applyChange: { kind: "applyMetadata", areaId: werte.bereich },
      });
    }
    if (werte.prioritaet && werte.prioritaet > 0) {
      const suggestedName =
        katalog?.prioritaeten?.[String(werte.prioritaet)] ??
        gt("Prio {id}", { id: werte.prioritaet });
      const differs = werte.prioritaet !== context.case.priorityId;
      rows.push({
        key: "priority",
        fieldLabel: gt("Priority"),
        currentText:
          context.case.priorityId !== undefined
            ? `${context.case.priorityId} · ${context.case.priority}`
            : context.case.priority,
        suggestedText: suggestedName,
        differs,
        applyChange: { kind: "applyMetadata", priorityId: werte.prioritaet },
      });
    }
    if (werte.xtProjekt) {
      const suggestedName = katalog?.xtProjekte?.[werte.xtProjekt] ?? werte.xtProjekt;
      const effectiveXtProjectId = context.effectiveXtProjectId ?? context.xtProjectId;
      const effectiveXtProjectName = context.effectiveXtProjectName ?? context.xtProjectName;
      const differs = werte.xtProjekt.toLowerCase() !== (effectiveXtProjectId ?? "").toLowerCase();
      rows.push({
        key: "xtProject",
        fieldLabel: gt("XT project"),
        currentText: effectiveXtProjectName ?? gt("None"),
        suggestedText: suggestedName,
        differs,
        applyChange: { kind: "applyMetadata", xtProjectUuid: werte.xtProjekt },
      });
    }
    if (werte.labels && werte.labels.length > 0) {
      const missingIds = werte.labels.filter((labelId) => !currentLabelIds.has(labelId));
      const suggestedLabels = werte.labels.map(
        (labelId) =>
          katalog?.labels?.[String(labelId)] ?? {
            id: labelId,
            name: `#${labelId}`,
            color: "",
          },
      );
      rows.push({
        key: "labels",
        fieldLabel: gt("Labels"),
        currentText: currentLabels.map((label) => label.name).join(", ") || gt("None"),
        suggestedLabels,
        differs: missingIds.length > 0,
        applyChange: { kind: "applyMetadata", addLabelIds: missingIds },
      });
    }
  }

  const differingRows = rows.filter((row) => row.differs);
  const missingAllLabelIds = (werte?.labels ?? []).filter(
    (labelId) => !currentLabelIds.has(labelId),
  );
  const applyAllChange: ApplyMetadataChange = {
    kind: "applyMetadata",
    ...(werte?.falltitel && werte.falltitel !== context.case.title
      ? { title: werte.falltitel }
      : {}),
    ...(werte?.kategorie && werte.kategorie !== context.case.categoryId
      ? { categoryId: werte.kategorie }
      : {}),
    ...(werte?.bereich && werte.bereich !== context.case.areaId ? { areaId: werte.bereich } : {}),
    ...(werte?.prioritaet && werte.prioritaet !== context.case.priorityId
      ? { priorityId: werte.prioritaet }
      : {}),
    ...(werte?.xtProjekt &&
    werte.xtProjekt.toLowerCase() !==
      (context.effectiveXtProjectId ?? context.xtProjectId ?? "").toLowerCase()
      ? { xtProjectUuid: werte.xtProjekt }
      : {}),
    ...(missingAllLabelIds.length > 0 ? { addLabelIds: missingAllLabelIds } : {}),
  };

  if (redMessages.length === 0 && yellowMessages.length === 0 && !hinweise?.erstpruefung) {
    return null;
  }

  const stateDescription =
    hinweise?.metadatenZustand === "vorgemerkt"
      ? gt("Metadata review is queued.")
      : hinweise?.metadatenZustand === "in Bearbeitung"
        ? gt("Metadata suggestions are currently being generated.")
        : hinweise?.metadatenZustand === "gescheitert"
          ? gt("Automatic metadata review failed.")
          : hinweise?.metadatenZustand === "ohne Empfehlung"
            ? gt("Automatic review produced no changes.")
            : gt("Initial review pending for externally opened case.");

  return (
    <div className="mt-3 space-y-2 text-xs">
      {redMessages.length > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-sm border border-fogbugz-alert-error-border bg-fogbugz-alert-error-bg px-3 py-2 text-foreground/90"
        >
          <AlertCircleIcon aria-hidden className="size-4 shrink-0 text-destructive" />
          <ul className="space-y-1 leading-4">
            {redMessages.map((text) => (
              <li key={text} className="font-medium">
                {text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {yellowMessages.length > 0 && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-sm border border-fogbugz-alert-warn-border bg-fogbugz-alert-warn-bg px-3 py-2 text-foreground/90"
        >
          <AlertTriangleIcon aria-hidden className="size-4 shrink-0 text-warning" />
          <ul className="space-y-1 leading-4">
            {yellowMessages.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </div>
      )}
      {hinweise?.erstpruefung && (
        <details
          open={hinweise.metadatenZustand === "vorhanden" && rows.length > 0}
          className="group rounded-sm border border-fogbugz-alert-warn-border bg-fogbugz-alert-warn-bg px-3 py-2 text-foreground/90"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium">
            <span className="inline-flex items-center gap-1.5">
              <ChevronRightIcon
                aria-hidden
                className="size-3.5 transition-transform group-open:rotate-90"
              />
              <ClipboardCheckIcon aria-hidden className="size-3.5 text-warning" />
              <T>Initial review &amp; metadata suggestions</T>
            </span>
            {canEdit && differingRows.length > 0 && (
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onApplyMetadata(applyAllChange);
                }}
              >
                <T>Apply all</T>
              </Button>
            )}
          </summary>
          <div className="mt-2">
            {hinweise.metadatenZustand === "vorhanden" && rows.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-fogbugz-alert-warn-border/60 text-muted-foreground">
                      <th className="py-1 pr-2 font-medium">
                        <T>Field</T>
                      </th>
                      <th className="py-1 pr-2 font-medium">
                        <T>Current</T>
                      </th>
                      <th className="py-1 pr-2 font-medium">
                        <T>Suggestion</T>
                      </th>
                      {canEdit && <th className="py-1 text-right font-medium" />}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr
                        key={row.key}
                        className="border-b border-fogbugz-alert-warn-border/35 last:border-b-0"
                      >
                        <td className="py-1.5 pr-2 align-top font-medium whitespace-nowrap">
                          {row.fieldLabel}
                        </td>
                        <td className="py-1.5 pr-2 align-top text-muted-foreground wrap-anywhere">
                          {row.currentText}
                        </td>
                        <td className="py-1.5 pr-2 align-top wrap-anywhere">
                          {row.suggestedLabels ? (
                            <div className="flex flex-wrap gap-1">
                              {row.suggestedLabels.map((label) => (
                                <FogBugzLabelPill
                                  key={label.id ?? label.name}
                                  label={label}
                                  size="xs"
                                />
                              ))}
                            </div>
                          ) : (
                            <span className={row.differs ? "font-medium" : "text-muted-foreground"}>
                              {row.suggestedText}
                            </span>
                          )}
                        </td>
                        {canEdit && (
                          <td className="py-1.5 text-right align-top whitespace-nowrap">
                            {row.differs ? (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={disabled}
                                onClick={() => onApplyMetadata(row.applyChange)}
                              >
                                <T>Apply</T>
                              </Button>
                            ) : (
                              <span className="text-muted-foreground">
                                <T>Matches</T>
                              </span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-muted-foreground">{stateDescription}</p>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FogBugzAttachmentUpload, type FogBugzEditTarget } from "@t3tools/contracts/fogbugz";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { subscribeLocalStorageKey } from "../../hooks/useLocalStorage";
import { resolveStorage } from "../../lib/storage";
import type { SelectedNotifyPerson } from "./FogBugzNotifyPicker";

export interface StagedCaseChanges {
  readonly title?: string | undefined;
  readonly category?: { readonly id: number; readonly name: string } | undefined;
  readonly priority?: { readonly id: number; readonly name: string } | undefined;
  readonly status?:
    | { readonly id: number; readonly name: string; readonly resolved?: boolean | undefined }
    | undefined;
  readonly assignee?: { readonly id: number; readonly name: string } | undefined;
  readonly area?: { readonly id: number; readonly name: string } | undefined;
  readonly milestone?: { readonly id: number; readonly name: string } | undefined;
  readonly xtProject?: { readonly uuid: string | null; readonly name: string } | undefined;
  readonly xtCase?:
    | {
        readonly id: number | null;
        readonly name?: string | undefined;
        readonly xtProjectUuid?: string | undefined;
        readonly xtProjectName?: string | undefined;
      }
    | undefined;
  readonly operation?: "close" | "reopen" | undefined;
  readonly notify?: ReadonlyArray<SelectedNotifyPerson> | undefined;
}

export interface FogBugzEventEditDraft {
  readonly body: string;
  readonly ohneMail: boolean;
}

export interface FogBugzCaseDraft {
  readonly body: string;
  readonly staged: StagedCaseChanges;
  readonly commentInternal: boolean;
  readonly commentNoEmail: boolean;
  readonly titleEditDraft: string | null;
  readonly eventEdits: Readonly<Record<string, FogBugzEventEditDraft>>;
}

export interface PendingFogBugzAttachment extends FogBugzAttachmentUpload {
  readonly id: string;
  readonly size: number;
  readonly inlineImage?: boolean | undefined;
  readonly previewUrl?: string | undefined;
}

export interface InFlightFogBugzUpload {
  readonly id: number;
  readonly generation: number;
  readonly slots: number;
  readonly bytes: number;
  readonly names: ReadonlyArray<string>;
}

export const EMPTY_STAGED_CASE_CHANGES: StagedCaseChanges = {};
export const EMPTY_PENDING_ATTACHMENTS: ReadonlyArray<PendingFogBugzAttachment> = [];
const EMPTY_EVENT_EDITS: Readonly<Record<string, FogBugzEventEditDraft>> = {};

const EMPTY_CASE_DRAFT: FogBugzCaseDraft = {
  body: "",
  staged: EMPTY_STAGED_CASE_CHANGES,
  commentInternal: false,
  commentNoEmail: false,
  titleEditDraft: null,
  eventEdits: EMPTY_EVENT_EDITS,
};

const FOGBUGZ_CASE_DRAFTS_STORAGE_KEY = "t3code:fogbugz-case-drafts:v1";

let nextUploadId = 0;

/**
 * Keys drafts by environment, connection, server URL, person, and case id so drafts survive
 * thread/tab switches and different project scopes without leaking across reconnected accounts.
 */
export function fogbugzCaseDraftKey(
  environmentId: EnvironmentId,
  target: Pick<typeof FogBugzEditTarget.Type, "connectionId" | "baseUrl" | "personId" | "caseId">,
): string {
  return JSON.stringify([
    environmentId,
    target.connectionId,
    target.baseUrl.toLowerCase(),
    target.personId,
    target.caseId,
  ]);
}

function draftKeyBelongsToEnvironment(key: string, environmentId: EnvironmentId): boolean {
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) && parsed[0] === environmentId;
  } catch {
    return false;
  }
}

export function revokeAttachmentPreviewUrl(url: string | undefined): void {
  if (!url) return;
  if (typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

function revokeRemovedPreviewUrls(
  previous: ReadonlyArray<PendingFogBugzAttachment> | undefined,
  next: ReadonlyArray<PendingFogBugzAttachment>,
): void {
  if (!previous || previous.length === 0) return;
  const kept = new Set<string>();
  for (const item of next) {
    if (item.previewUrl) kept.add(item.previewUrl);
  }
  for (const item of previous) {
    if (item.previewUrl && !kept.has(item.previewUrl)) {
      revokeAttachmentPreviewUrl(item.previewUrl);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseIdNameOption(
  value: unknown,
): { readonly id: number; readonly name: string } | undefined {
  if (!isRecord(value)) return undefined;
  if (!isPositiveInt(value.id) || typeof value.name !== "string") return undefined;
  return { id: value.id, name: value.name };
}

function normalizeStagedChanges(staged: StagedCaseChanges): StagedCaseChanges {
  const notify = staged.notify && staged.notify.length > 0 ? staged.notify : undefined;
  const next: {
    title?: string;
    category?: { readonly id: number; readonly name: string };
    priority?: { readonly id: number; readonly name: string };
    status?: {
      readonly id: number;
      readonly name: string;
      readonly resolved?: boolean | undefined;
    };
    assignee?: { readonly id: number; readonly name: string };
    area?: { readonly id: number; readonly name: string };
    milestone?: { readonly id: number; readonly name: string };
    xtProject?: { readonly uuid: string | null; readonly name: string };
    xtCase?: {
      readonly id: number | null;
      readonly name?: string | undefined;
      readonly xtProjectUuid?: string | undefined;
      readonly xtProjectName?: string | undefined;
    };
    operation?: "close" | "reopen";
    notify?: ReadonlyArray<SelectedNotifyPerson>;
  } = {};
  if (staged.title !== undefined) next.title = staged.title;
  if (staged.category !== undefined) next.category = staged.category;
  if (staged.priority !== undefined) next.priority = staged.priority;
  if (staged.status !== undefined) next.status = staged.status;
  if (staged.assignee !== undefined) next.assignee = staged.assignee;
  if (staged.area !== undefined) next.area = staged.area;
  if (staged.milestone !== undefined) next.milestone = staged.milestone;
  if (staged.xtProject !== undefined) next.xtProject = staged.xtProject;
  if (staged.xtCase !== undefined) next.xtCase = staged.xtCase;
  if (staged.operation !== undefined) next.operation = staged.operation;
  if (notify !== undefined) next.notify = notify;
  return Object.keys(next).length === 0 ? EMPTY_STAGED_CASE_CHANGES : next;
}

function hasStagedChanges(staged: StagedCaseChanges): boolean {
  return (
    staged.title !== undefined ||
    staged.category !== undefined ||
    staged.priority !== undefined ||
    staged.status !== undefined ||
    staged.assignee !== undefined ||
    staged.area !== undefined ||
    staged.milestone !== undefined ||
    staged.xtProject !== undefined ||
    staged.xtCase !== undefined ||
    staged.operation !== undefined ||
    (staged.notify !== undefined && staged.notify.length > 0)
  );
}

function isCaseDraftEmpty(draft: FogBugzCaseDraft): boolean {
  return (
    draft.body === "" &&
    !hasStagedChanges(draft.staged) &&
    !draft.commentInternal &&
    !draft.commentNoEmail &&
    draft.titleEditDraft === null &&
    Object.keys(draft.eventEdits).length === 0
  );
}

function restoreStagedChanges(value: unknown): StagedCaseChanges {
  if (!isRecord(value)) return EMPTY_STAGED_CASE_CHANGES;
  const title = typeof value.title === "string" ? value.title : undefined;
  const category = parseIdNameOption(value.category);
  const priority = parseIdNameOption(value.priority);
  const rawStatus = parseIdNameOption(value.status);
  const status =
    rawStatus !== undefined
      ? {
          ...rawStatus,
          ...(isRecord(value.status) && typeof value.status.resolved === "boolean"
            ? { resolved: value.status.resolved }
            : {}),
        }
      : undefined;
  const assignee = parseIdNameOption(value.assignee);
  const area = parseIdNameOption(value.area);
  const milestone = parseIdNameOption(value.milestone);
  const xtProject =
    isRecord(value.xtProject) &&
    (value.xtProject.uuid === null || typeof value.xtProject.uuid === "string") &&
    typeof value.xtProject.name === "string"
      ? { uuid: value.xtProject.uuid, name: value.xtProject.name }
      : undefined;
  const xtCase =
    isRecord(value.xtCase) && (value.xtCase.id === null || isPositiveInt(value.xtCase.id))
      ? {
          id: value.xtCase.id,
          ...(typeof value.xtCase.name === "string" ? { name: value.xtCase.name } : {}),
          ...(typeof value.xtCase.xtProjectUuid === "string"
            ? { xtProjectUuid: value.xtCase.xtProjectUuid }
            : {}),
          ...(typeof value.xtCase.xtProjectName === "string"
            ? { xtProjectName: value.xtCase.xtProjectName }
            : {}),
        }
      : undefined;
  const operation =
    value.operation === "close" || value.operation === "reopen" ? value.operation : undefined;
  const notify: SelectedNotifyPerson[] = [];
  if (Array.isArray(value.notify)) {
    for (const item of value.notify) {
      const parsed = parseIdNameOption(item);
      if (!parsed) continue;
      notify.push({
        ...parsed,
        ...(isRecord(item) && typeof item.mggmUser === "boolean"
          ? { mggmUser: item.mggmUser }
          : {}),
      });
    }
  }
  return normalizeStagedChanges({
    title,
    category,
    priority,
    status,
    assignee,
    area,
    milestone,
    xtProject,
    xtCase,
    operation,
    notify: notify.length > 0 ? notify : undefined,
  });
}

function restoreEventEdits(value: unknown): Readonly<Record<string, FogBugzEventEditDraft>> {
  if (!isRecord(value)) return EMPTY_EVENT_EDITS;
  const next: Record<string, FogBugzEventEditDraft> = {};
  for (const [eventKey, entry] of Object.entries(value)) {
    if (!/^[1-9]\d*$/.test(eventKey) || !isRecord(entry)) continue;
    if (typeof entry.body !== "string") continue;
    next[eventKey] = {
      body: entry.body,
      ohneMail: typeof entry.ohneMail === "boolean" ? entry.ohneMail : false,
    };
  }
  return Object.keys(next).length === 0 ? EMPTY_EVENT_EDITS : next;
}

function restoreCaseDrafts(persisted: unknown): Readonly<Record<string, FogBugzCaseDraft>> {
  if (!isRecord(persisted) || !isRecord(persisted.drafts)) return {};
  const drafts: Record<string, FogBugzCaseDraft> = {};
  for (const [key, raw] of Object.entries(persisted.drafts)) {
    if (!isRecord(raw)) continue;
    const draft: FogBugzCaseDraft = {
      body: typeof raw.body === "string" ? raw.body : "",
      staged: restoreStagedChanges(raw.staged),
      commentInternal: typeof raw.commentInternal === "boolean" ? raw.commentInternal : false,
      commentNoEmail: typeof raw.commentNoEmail === "boolean" ? raw.commentNoEmail : false,
      titleEditDraft: typeof raw.titleEditDraft === "string" ? raw.titleEditDraft : null,
      eventEdits: restoreEventEdits(raw.eventEdits),
    };
    if (!isCaseDraftEmpty(draft)) {
      drafts[key] = draft;
    }
  }
  return drafts;
}

function browserStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

interface FogBugzCaseDraftStoreState {
  readonly drafts: Readonly<Record<string, FogBugzCaseDraft>>;
  readonly attachmentsByKey: Readonly<Record<string, ReadonlyArray<PendingFogBugzAttachment>>>;
  readonly inFlightUploadsByKey: Readonly<Record<string, ReadonlyArray<InFlightFogBugzUpload>>>;
  readonly generationByKey: Readonly<Record<string, number>>;
  readonly submittingByKey: Readonly<Record<string, boolean>>;
  readonly savingEventEditsByKey: Readonly<Record<string, Readonly<Record<string, boolean>>>>;
  readonly getBody: (key: string) => string;
  readonly getAttachments: (key: string) => ReadonlyArray<PendingFogBugzAttachment>;
  readonly getGeneration: (key: string) => number;
  readonly getInFlightUploadSummary: (key: string) => {
    readonly count: number;
    readonly slots: number;
    readonly bytes: number;
    readonly names: ReadonlySet<string>;
  };
  readonly setBody: (key: string, body: string) => void;
  readonly updateStaged: (
    key: string,
    updater: (current: StagedCaseChanges) => StagedCaseChanges,
  ) => void;
  readonly setCommentInternal: (key: string, checked: boolean) => void;
  readonly setCommentNoEmail: (key: string, checked: boolean) => void;
  readonly setTitleEditDraft: (key: string, draft: string | null) => void;
  readonly setEventEdit: (key: string, eventId: number, edit: FogBugzEventEditDraft) => void;
  readonly clearEventEdit: (key: string, eventId: number) => void;
  readonly setAttachments: (
    key: string,
    attachments: ReadonlyArray<PendingFogBugzAttachment>,
  ) => void;
  readonly beginInFlightUpload: (
    key: string,
    generation: number,
    upload: Omit<InFlightFogBugzUpload, "id" | "generation">,
  ) => number;
  readonly endInFlightUpload: (key: string, uploadId: number) => void;
  readonly setSubmitting: (key: string, submitting: boolean) => void;
  readonly setEventEditSaving: (key: string, eventId: number, saving: boolean) => void;
  readonly clearComposerDraft: (key: string) => void;
  readonly clearEnvironment: (environmentId: EnvironmentId) => void;
  readonly reset: () => void;
}

function updateDraftEntry(
  drafts: Readonly<Record<string, FogBugzCaseDraft>>,
  key: string,
  updater: (current: FogBugzCaseDraft) => FogBugzCaseDraft,
): Readonly<Record<string, FogBugzCaseDraft>> {
  const current = drafts[key] ?? EMPTY_CASE_DRAFT;
  const next = updater(current);
  if (isCaseDraftEmpty(next)) {
    if (!(key in drafts)) return drafts;
    const { [key]: _removed, ...rest } = drafts;
    return rest;
  }
  return { ...drafts, [key]: next };
}

export function selectActiveReadingFilesCount(
  state: Pick<FogBugzCaseDraftStoreState, "inFlightUploadsByKey" | "generationByKey">,
  key: string,
): number {
  const uploads = state.inFlightUploadsByKey[key];
  if (!uploads || uploads.length === 0) return 0;
  const generation = state.generationByKey[key] ?? 0;
  let count = 0;
  for (const upload of uploads) {
    if (upload.generation === generation) count += 1;
  }
  return count;
}

export const useFogBugzCaseDraftStore = create<FogBugzCaseDraftStoreState>()(
  persist(
    (set, get) => ({
      drafts: {},
      attachmentsByKey: {},
      inFlightUploadsByKey: {},
      generationByKey: {},
      submittingByKey: {},
      savingEventEditsByKey: {},
      getBody: (key) => get().drafts[key]?.body ?? "",
      getAttachments: (key) => get().attachmentsByKey[key] ?? EMPTY_PENDING_ATTACHMENTS,
      getGeneration: (key) => get().generationByKey[key] ?? 0,
      getInFlightUploadSummary: (key) => {
        const state = get();
        const generation = state.generationByKey[key] ?? 0;
        const uploads = state.inFlightUploadsByKey[key] ?? [];
        let count = 0;
        let slots = 0;
        let bytes = 0;
        const names = new Set<string>();
        for (const upload of uploads) {
          if (upload.generation !== generation) continue;
          count += 1;
          slots += upload.slots;
          bytes += upload.bytes;
          for (const name of upload.names) names.add(name);
        }
        return { count, slots, bytes, names };
      },
      setBody: (key, body) =>
        set((state) => ({
          drafts: updateDraftEntry(state.drafts, key, (current) => ({ ...current, body })),
        })),
      updateStaged: (key, updater) =>
        set((state) => ({
          drafts: updateDraftEntry(state.drafts, key, (current) => ({
            ...current,
            staged: normalizeStagedChanges(updater(current.staged)),
          })),
        })),
      setCommentInternal: (key, commentInternal) =>
        set((state) => ({
          drafts: updateDraftEntry(state.drafts, key, (current) => ({
            ...current,
            commentInternal,
          })),
        })),
      setCommentNoEmail: (key, commentNoEmail) =>
        set((state) => ({
          drafts: updateDraftEntry(state.drafts, key, (current) => ({
            ...current,
            commentNoEmail,
          })),
        })),
      setTitleEditDraft: (key, titleEditDraft) =>
        set((state) => ({
          drafts: updateDraftEntry(state.drafts, key, (current) => ({
            ...current,
            titleEditDraft,
          })),
        })),
      setEventEdit: (key, eventId, edit) =>
        set((state) => ({
          drafts: updateDraftEntry(state.drafts, key, (current) => ({
            ...current,
            eventEdits: { ...current.eventEdits, [String(eventId)]: edit },
          })),
        })),
      clearEventEdit: (key, eventId) =>
        set((state) => ({
          drafts: updateDraftEntry(state.drafts, key, (current) => {
            const eventKey = String(eventId);
            if (!(eventKey in current.eventEdits)) return current;
            const { [eventKey]: _removed, ...rest } = current.eventEdits;
            return {
              ...current,
              eventEdits: Object.keys(rest).length === 0 ? EMPTY_EVENT_EDITS : rest,
            };
          }),
        })),
      setAttachments: (key, attachments) =>
        set((state) => {
          revokeRemovedPreviewUrls(state.attachmentsByKey[key], attachments);
          if (attachments.length === 0) {
            if (!(key in state.attachmentsByKey)) return state;
            const { [key]: _removed, ...rest } = state.attachmentsByKey;
            return { attachmentsByKey: rest };
          }
          return {
            attachmentsByKey: { ...state.attachmentsByKey, [key]: attachments },
          };
        }),
      beginInFlightUpload: (key, generation, upload) => {
        const id = ++nextUploadId;
        set((state) => ({
          inFlightUploadsByKey: {
            ...state.inFlightUploadsByKey,
            [key]: [...(state.inFlightUploadsByKey[key] ?? []), { id, generation, ...upload }],
          },
        }));
        return id;
      },
      endInFlightUpload: (key, uploadId) =>
        set((state) => {
          const existing = state.inFlightUploadsByKey[key];
          if (!existing) return state;
          const remaining = existing.filter((entry) => entry.id !== uploadId);
          if (remaining.length === existing.length) return state;
          if (remaining.length === 0) {
            const { [key]: _removed, ...rest } = state.inFlightUploadsByKey;
            return { inFlightUploadsByKey: rest };
          }
          return {
            inFlightUploadsByKey: { ...state.inFlightUploadsByKey, [key]: remaining },
          };
        }),
      setSubmitting: (key, submitting) =>
        set((state) => {
          if (!submitting) {
            if (!(key in state.submittingByKey)) return state;
            const { [key]: _removed, ...rest } = state.submittingByKey;
            return { submittingByKey: rest };
          }
          return {
            submittingByKey: { ...state.submittingByKey, [key]: true },
          };
        }),
      setEventEditSaving: (key, eventId, saving) =>
        set((state) => {
          const eventKey = String(eventId);
          const current = state.savingEventEditsByKey[key];
          if (!saving) {
            if (!current || !(eventKey in current)) return state;
            const { [eventKey]: _removed, ...restEvents } = current;
            if (Object.keys(restEvents).length === 0) {
              const { [key]: _removedKey, ...restKeys } = state.savingEventEditsByKey;
              return { savingEventEditsByKey: restKeys };
            }
            return {
              savingEventEditsByKey: { ...state.savingEventEditsByKey, [key]: restEvents },
            };
          }
          return {
            savingEventEditsByKey: {
              ...state.savingEventEditsByKey,
              [key]: { ...current, [eventKey]: true },
            },
          };
        }),
      clearComposerDraft: (key) =>
        set((state) => {
          revokeRemovedPreviewUrls(state.attachmentsByKey[key], EMPTY_PENDING_ATTACHMENTS);
          const { [key]: _removedAtt, ...restAttachments } = state.attachmentsByKey;
          const { [key]: _removedUploads, ...restUploads } = state.inFlightUploadsByKey;
          const { [key]: _removedSubmit, ...restSubmitting } = state.submittingByKey;
          return {
            drafts: updateDraftEntry(state.drafts, key, (current) => ({
              ...current,
              body: "",
              staged: EMPTY_STAGED_CASE_CHANGES,
              commentInternal: false,
              commentNoEmail: false,
            })),
            attachmentsByKey: restAttachments,
            inFlightUploadsByKey: restUploads,
            submittingByKey: restSubmitting,
            generationByKey: {
              ...state.generationByKey,
              [key]: (state.generationByKey[key] ?? 0) + 1,
            },
          };
        }),
      clearEnvironment: (environmentId) =>
        set((state) => {
          const drafts: Record<string, FogBugzCaseDraft> = {};
          for (const [key, value] of Object.entries(state.drafts)) {
            if (!draftKeyBelongsToEnvironment(key, environmentId)) drafts[key] = value;
          }
          const attachmentsByKey: Record<string, ReadonlyArray<PendingFogBugzAttachment>> = {};
          for (const [key, value] of Object.entries(state.attachmentsByKey)) {
            if (draftKeyBelongsToEnvironment(key, environmentId)) {
              revokeRemovedPreviewUrls(value, EMPTY_PENDING_ATTACHMENTS);
            } else {
              attachmentsByKey[key] = value;
            }
          }
          const inFlightUploadsByKey: Record<string, ReadonlyArray<InFlightFogBugzUpload>> = {};
          for (const [key, value] of Object.entries(state.inFlightUploadsByKey)) {
            if (!draftKeyBelongsToEnvironment(key, environmentId))
              inFlightUploadsByKey[key] = value;
          }
          const submittingByKey: Record<string, boolean> = {};
          for (const [key, value] of Object.entries(state.submittingByKey)) {
            if (!draftKeyBelongsToEnvironment(key, environmentId)) submittingByKey[key] = value;
          }
          const savingEventEditsByKey: Record<string, Readonly<Record<string, boolean>>> = {};
          for (const [key, value] of Object.entries(state.savingEventEditsByKey)) {
            if (!draftKeyBelongsToEnvironment(key, environmentId))
              savingEventEditsByKey[key] = value;
          }
          const generationByKey: Record<string, number> = { ...state.generationByKey };
          for (const key of new Set([
            ...Object.keys(state.drafts),
            ...Object.keys(state.attachmentsByKey),
            ...Object.keys(state.inFlightUploadsByKey),
            ...Object.keys(state.generationByKey),
          ])) {
            if (draftKeyBelongsToEnvironment(key, environmentId)) {
              generationByKey[key] = (generationByKey[key] ?? 0) + 1;
            }
          }
          return {
            drafts,
            attachmentsByKey,
            inFlightUploadsByKey,
            submittingByKey,
            savingEventEditsByKey,
            generationByKey,
          };
        }),
      reset: () =>
        set((state) => {
          for (const items of Object.values(state.attachmentsByKey)) {
            revokeRemovedPreviewUrls(items, EMPTY_PENDING_ATTACHMENTS);
          }
          return {
            drafts: {},
            attachmentsByKey: {},
            inFlightUploadsByKey: {},
            generationByKey: {},
            submittingByKey: {},
            savingEventEditsByKey: {},
          };
        }),
    }),
    {
      name: FOGBUGZ_CASE_DRAFTS_STORAGE_KEY,
      storage: createJSONStorage(() => resolveStorage(browserStorage())),
      partialize: ({ drafts }) => ({ drafts }),
      merge: (persisted, current) => ({
        ...current,
        drafts: restoreCaseDrafts(persisted),
      }),
    },
  ),
);

const storageKey = useFogBugzCaseDraftStore.persist?.getOptions().name;
if (typeof window !== "undefined" && storageKey) {
  const unsubscribe = subscribeLocalStorageKey(storageKey, () => {
    void useFogBugzCaseDraftStore.persist?.rehydrate();
  });
  import.meta.hot?.dispose(unsubscribe);
}

export function clearFogBugzCaseDraftsEnvironment(environmentId: EnvironmentId): void {
  useFogBugzCaseDraftStore.getState().clearEnvironment(environmentId);
}

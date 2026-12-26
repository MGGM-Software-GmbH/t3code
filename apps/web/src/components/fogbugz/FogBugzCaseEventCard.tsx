import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type FogBugzCaseEvent,
  type FogBugzCaseEventAttachment,
  type FogBugzCaseNotificationEvent,
} from "@t3tools/contracts/fogbugz";

import { decodeHTML } from "entities";
import { msg, T, Var, useGT, useMessages } from "gt-react";
import {
  BellIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ImageIcon,
  LockIcon,
  LockOpenIcon,
  PaperclipIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  RotateCwIcon,
  SmilePlusIcon,
  Undo2Icon,
} from "lucide-react";
import { useRef, useState } from "react";
import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { formatGermanTimestamp } from "~/timestampFormat";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import {
  fogbugzAttachmentAssetResource,
  isAttachmentReferencedInline,
  isInlineDisplayableImageFileName,
} from "./fogbugzAttachments";
import { useFogBugzCaseDraftStore } from "./fogbugzCaseDraftStore";
import { FogBugzMarkdownBody } from "./FogBugzMarkdownBody";
import { FogBugzMarkdownToolbar } from "./FogBugzMarkdownToolbar";

const FOGBUGZ_REACTIONS = [
  { key: "+1", emoji: "👍", label: msg("Thumbs up") },
  { key: "-1", emoji: "👎", label: msg("Thumbs down") },
  { key: "laugh", emoji: "😄", label: msg("Laugh") },
  { key: "hooray", emoji: "🎉", label: msg("Hooray") },
  { key: "confused", emoji: "😕", label: msg("Confused") },
  { key: "heart", emoji: "❤️", label: msg("Heart") },
  { key: "rocket", emoji: "🚀", label: msg("Rocket") },
  { key: "eyes", emoji: "👀", label: msg("Eyes") },
] as const;

const REACTION_EMOJI_BY_KEY = new Map<string, string>(
  FOGBUGZ_REACTIONS.map((item) => [item.key, item.emoji]),
);

function FogBugzDownloadAttachmentLink({
  attachment,
  environmentId,
}: {
  readonly attachment: FogBugzCaseEventAttachment;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const resource = fogbugzAttachmentAssetResource(attachment, "attachment");
  const assetUrl = useAssetUrlState(environmentId, resource);
  const refreshAssetUrl = useAssetUrlRefresh(environmentId, resource);

  if (assetUrl._tag === "Success") {
    return (
      <a
        href={assetUrl.url}
        download={attachment.fileName}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex h-6 max-w-full items-center gap-1 rounded-sm border border-border/80 bg-background px-2 text-foreground leading-none hover:bg-accent"
      >
        <PaperclipIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        <span className="min-w-0 overflow-x-clip overflow-y-visible text-ellipsis whitespace-nowrap [text-box:trim-both_cap_alphabetic]">
          {attachment.fileName}
        </span>
      </a>
    );
  }
  if (assetUrl._tag === "Failure") {
    return (
      <SharedTooltipTrigger
        label={gt`Could not prepare download. Click to retry.`}
        render={
          <button
            type="button"
            onClick={refreshAssetUrl}
            className="inline-flex h-6 max-w-full cursor-pointer items-center gap-1 rounded-sm border border-destructive/45 bg-background px-2 text-muted-foreground leading-none hover:bg-accent hover:text-foreground"
          />
        }
      >
        <RotateCwIcon aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 overflow-x-clip overflow-y-visible text-ellipsis whitespace-nowrap [text-box:trim-both_cap_alphabetic]">
          {attachment.fileName}
        </span>
      </SharedTooltipTrigger>
    );
  }
  return (
    <span
      role="status"
      aria-label={gt`Preparing ${{ name: attachment.fileName }}`}
      className="inline-flex h-6 max-w-full items-center gap-1 rounded-sm border border-border/60 bg-background/70 px-2 text-muted-foreground leading-none"
    >
      <PaperclipIcon aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 overflow-x-clip overflow-y-visible text-ellipsis whitespace-nowrap [text-box:trim-both_cap_alphabetic]">
        {attachment.fileName}
      </span>
    </span>
  );
}

function FogBugzStandaloneImageAttachment({
  attachment,
  environmentId,
  onImageExpand,
}: {
  readonly attachment: FogBugzCaseEventAttachment;
  readonly environmentId: EnvironmentId;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}) {
  const gt = useGT();
  const inlineResource = fogbugzAttachmentAssetResource(attachment, "inline");
  const downloadResource = fogbugzAttachmentAssetResource(attachment, "attachment");
  const inlineUrlState = useAssetUrlState(environmentId, inlineResource);
  const refreshInlineUrl = useAssetUrlRefresh(environmentId, inlineResource);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const src = inlineUrlState._tag === "Success" ? inlineUrlState.url : null;
  const failed = inlineUrlState._tag === "Failure" || (src !== null && failedSrc === src);

  if (failed) {
    return (
      <div className="inline-flex max-w-full items-center gap-1">
        <FogBugzDownloadAttachmentLink attachment={attachment} environmentId={environmentId} />
        <SharedTooltipTrigger
          label={gt`Retry image preview`}
          render={
            <button
              type="button"
              aria-label={gt`Retry image preview for ${{ name: attachment.fileName }}`}
              onClick={() => {
                setFailedSrc(null);
                refreshInlineUrl();
              }}
              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm border border-border/80 bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
            />
          }
        >
          <RotateCwIcon aria-hidden className="size-3" />
        </SharedTooltipTrigger>
      </div>
    );
  }

  const openExpanded = () => {
    if (!src || !onImageExpand) return;
    onImageExpand({
      images: [
        {
          src,
          name: attachment.fileName,
          actionsSource: {
            kind: "image",
            name: attachment.fileName,
            src,
            asset: { environmentId, resource: downloadResource },
          },
        },
      ],
      index: 0,
    });
  };

  return (
    <figure className="inline-flex max-w-full flex-col overflow-hidden rounded-sm border border-border/80 bg-background/90">
      {src !== null ? (
        onImageExpand ? (
          <button
            type="button"
            onClick={openExpanded}
            aria-label={gt`Preview ${{ name: attachment.fileName }}`}
            className="block max-w-full cursor-zoom-in bg-muted/20 text-left focus-visible:outline-2 focus-visible:outline-ring"
          >
            <img
              src={src}
              alt={attachment.fileName}
              decoding="async"
              loading="lazy"
              draggable={false}
              className="block max-h-72 max-w-full object-contain"
              onError={() => setFailedSrc(src)}
            />
          </button>
        ) : (
          <a
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            className="block max-w-full bg-muted/20"
          >
            <img
              src={src}
              alt={attachment.fileName}
              decoding="async"
              loading="lazy"
              draggable={false}
              className="block max-h-72 max-w-full object-contain"
              onError={() => setFailedSrc(src)}
            />
          </a>
        )
      ) : (
        <div
          role="status"
          aria-label={gt`Loading image`}
          className="flex h-24 w-44 items-center justify-center bg-muted/30 text-muted-foreground"
        >
          <ImageIcon aria-hidden className="size-5 opacity-60" />
        </div>
      )}
      <figcaption className="flex min-w-0 items-center justify-between gap-2 border-t border-border/60 bg-muted/35 px-2 py-1 text-2xs text-muted-foreground">
        <span className="min-w-0 truncate">{attachment.fileName}</span>
        {src !== null && (
          <SharedTooltipTrigger
            label={gt`Download ${{ name: attachment.fileName }}`}
            render={
              <a
                href={src}
                download={attachment.fileName}
                aria-label={gt`Download ${{ name: attachment.fileName }}`}
                className="inline-flex size-4 shrink-0 items-center justify-center rounded-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              />
            }
          >
            <DownloadIcon aria-hidden className="size-3" />
          </SharedTooltipTrigger>
        )}
      </figcaption>
    </figure>
  );
}

export function FogBugzCaseEventCard({
  draftKey,
  event,
  caseAttachments,
  caseUrl,
  baseUrl,
  environmentId,
  variant = "normal",
  highlighted = false,
  canWrite,
  mggmView,
  allowEventReactions,
  notification,
  disabled,
  domId,
  onOpenCase,
  onImageExpand,
  onJumpToPinned,
  onEditEvent,
  onToggleReaction,
  onTogglePin,
  onToggleInternal,
  onConfirmNotification,
  onRestoreNotification,
}: {
  draftKey: string;
  event: FogBugzCaseEvent;
  caseAttachments?: ReadonlyArray<FogBugzCaseEventAttachment> | undefined;
  caseUrl: string;
  baseUrl: string;
  environmentId?: EnvironmentId | undefined;
  variant?: "normal" | "pinned";
  highlighted?: boolean;
  canWrite: boolean;
  mggmView: boolean;
  allowEventReactions: boolean;
  notification?: FogBugzCaseNotificationEvent | undefined;
  disabled: boolean;
  domId?: string | undefined;
  onOpenCase?: ((caseId: number, eventId?: number) => void) | undefined;
  onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  onJumpToPinned?: (() => void) | undefined;
  onEditEvent: (body: string, ohneMail: boolean) => Promise<boolean>;
  onToggleReaction: (reactionKey: string) => void;
  onTogglePin: (pinned: boolean) => void;
  onToggleInternal: (intern: boolean) => void;
  onConfirmNotification: (snapshot: string) => void;
  onRestoreNotification: (snapshot: string) => void;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const eventKey = String(event.id);
  const editDraft = useFogBugzCaseDraftStore(
    (store) => store.drafts[draftKey]?.eventEdits[eventKey] ?? null,
  );
  const savingEdit = useFogBugzCaseDraftStore(
    (store) => store.savingEventEditsByKey[draftKey]?.[eventKey] ?? false,
  );
  const editing = editDraft !== null && Boolean(event.editable && canWrite);
  const draft = editDraft?.body ?? event.text;
  const ohneMail = editDraft?.ohneMail ?? false;
  const editLocked = disabled || savingEdit;
  const [editPreview, setEditPreview] = useState(false);
  const [copied, setCopied] = useState(false);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const [internalConfirmOpen, setInternalConfirmOpen] = useState(false);
  const cardRef = useRef<HTMLLIElement>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);
  const closingReactionAfterSelectRef = useRef(false);
  const closingInternalAfterConfirmRef = useRef(false);

  const retainCardFocus = () => {
    cardRef.current?.focus({ preventScroll: true });
  };

  const isPinnedCard = variant === "pinned";
  const cardToneClass = isPinnedCard
    ? "border-fogbugz-event-pinned-border bg-fogbugz-event-pinned-header"
    : event.intern
      ? "border-fogbugz-event-internal-border bg-fogbugz-event-internal-header"
      : "border-fogbugz-event-border bg-fogbugz-event-header";

  const copyEventLink = () => {
    const link = `${caseUrl}#BugEvent.${event.id}`;
    void writeTextToClipboard(link).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  };

  const startEdit = () => {
    setEditPreview(false);
    useFogBugzCaseDraftStore
      .getState()
      .setEventEdit(draftKey, event.id, { body: event.text, ohneMail: false });
  };

  const cancelEdit = () => {
    setEditPreview(false);
    useFogBugzCaseDraftStore.getState().clearEventEdit(draftKey, event.id);
  };

  const updateEditBody = (nextBody: string) => {
    const current = useFogBugzCaseDraftStore.getState().drafts[draftKey]?.eventEdits[eventKey];
    useFogBugzCaseDraftStore.getState().setEventEdit(draftKey, event.id, {
      body: nextBody,
      ohneMail: current?.ohneMail ?? false,
    });
  };

  const updateEditOhneMail = (nextOhneMail: boolean) => {
    const current = useFogBugzCaseDraftStore.getState().drafts[draftKey]?.eventEdits[eventKey];
    useFogBugzCaseDraftStore.getState().setEventEdit(draftKey, event.id, {
      body: current?.body ?? event.text,
      ohneMail: nextOhneMail,
    });
  };

  const saveEdit = async () => {
    const current = useFogBugzCaseDraftStore.getState().drafts[draftKey]?.eventEdits[eventKey];
    if (!current || editLocked) return;
    useFogBugzCaseDraftStore.getState().setEventEditSaving(draftKey, event.id, true);
    const ok = await onEditEvent(current.body, current.ohneMail);
    useFogBugzCaseDraftStore.getState().setEventEditSaving(draftKey, event.id, false);
    if (ok) {
      setEditPreview(false);
      useFogBugzCaseDraftStore.getState().clearEventEdit(draftKey, event.id);
    }
  };

  const isUnreadNotice = notification !== undefined && notification.readAt === null;
  const canUndoNotice =
    notification !== undefined &&
    notification.readAt !== null &&
    Boolean(notification.restoreSnapshot);
  const reactions = event.reactions ?? [];

  return (
    <li
      ref={cardRef}
      id={domId}
      tabIndex={-1}
      className={`rounded-sm border text-foreground outline-none transition-shadow ${cardToneClass} ${
        highlighted ? "ring-2 ring-fogbugz-link ring-offset-1 ring-offset-background" : ""
      }`}
    >
      <div className="px-3 py-2">
        <div className="flow-root text-sm leading-6 text-foreground/90">
          <div
            data-slot="fogbugz-event-actions"
            className="float-right -mt-0.5 -mb-1 ml-2 flex flex-wrap items-center justify-end gap-0.5 sm:mt-0 sm:-mb-0.5 sm:gap-1"
          >
            {allowEventReactions && event.canAddReaction && canWrite && (
              <Popover open={reactionPickerOpen} onOpenChange={setReactionPickerOpen}>
                <PopoverTrigger
                  disabled={disabled}
                  render={<Button variant="ghost" size="icon-xs" />}
                  aria-label={gt`Add reaction`}
                >
                  <SmilePlusIcon aria-hidden className="size-3.5" />
                </PopoverTrigger>
                <PopoverPopup
                  align="end"
                  padding="compact"
                  finalFocus={(closeType) => {
                    if (closingReactionAfterSelectRef.current) {
                      closingReactionAfterSelectRef.current = false;
                      retainCardFocus();
                      return false;
                    }
                    return closeType === "keyboard";
                  }}
                >
                  <div className="flex items-center gap-1">
                    {FOGBUGZ_REACTIONS.map((item) => {
                      const active = reactions.some((r) => r.key === item.key && r.mine);
                      const label = resolveMessage(item.label);
                      return (
                        <SharedTooltipTrigger
                          key={item.key}
                          label={label}
                          render={
                            <button
                              type="button"
                              disabled={disabled}
                              aria-label={label}
                              aria-pressed={active}
                              onClick={() => {
                                closingReactionAfterSelectRef.current = true;
                                setReactionPickerOpen(false);
                                retainCardFocus();
                                onToggleReaction(item.key);
                              }}
                              className={`flex size-7 cursor-pointer items-center justify-center rounded-sm text-base leading-none transition-colors hover:bg-accent ${
                                active ? "bg-fogbugz-link/15 ring-1 ring-fogbugz-link" : ""
                              }`}
                            />
                          }
                        >
                          <span aria-hidden className="leading-none">
                            {item.emoji}
                          </span>
                        </SharedTooltipTrigger>
                      );
                    })}
                  </div>
                </PopoverPopup>
              </Popover>
            )}
            {allowEventReactions &&
              reactions.map((reaction) => {
                const emoji = REACTION_EMOJI_BY_KEY.get(reaction.key) ?? reaction.key;
                const names = reaction.users.map((user) => user.name).join(", ");
                return (
                  <SharedTooltipTrigger
                    key={reaction.key}
                    label={names || reaction.key}
                    render={
                      <button
                        type="button"
                        disabled={disabled || !canWrite}
                        aria-pressed={reaction.mine}
                        aria-label={gt`Toggle reaction ${{ key: reaction.key }} (${{ count: reaction.count }})`}
                        onClick={() => {
                          retainCardFocus();
                          onToggleReaction(reaction.key);
                        }}
                        className={`inline-flex h-6 cursor-pointer items-center justify-center gap-1 rounded-full border px-2 text-xs leading-none tabular-nums transition-colors disabled:opacity-50 ${
                          reaction.mine
                            ? "border-fogbugz-link bg-fogbugz-link/15 font-medium text-foreground"
                            : "border-border bg-background/80 text-foreground/85 hover:bg-accent"
                        }`}
                      />
                    }
                  >
                    <span
                      aria-hidden
                      className="inline-flex items-center justify-center leading-none [text-box:trim-both_cap_alphabetic]"
                    >
                      {emoji}
                    </span>
                    <span className="[text-box:trim-both_cap_alphabetic]">{reaction.count}</span>
                  </SharedTooltipTrigger>
                );
              })}
            <SharedTooltipTrigger
              label={copied ? gt`Link copied` : gt`Copy link to event`}
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Copy link to event`}
                  onClick={copyEventLink}
                />
              }
            >
              {copied ? (
                <CheckIcon aria-hidden className="size-3.5 text-success" />
              ) : (
                <CopyIcon aria-hidden className="size-3.5" />
              )}
            </SharedTooltipTrigger>
            {event.canToggleInternal && canWrite && (
              <SharedTooltipTrigger
                label={event.intern ? gt`Make entry public` : gt`Mark entry internal`}
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label={event.intern ? gt`Make entry public` : gt`Mark entry internal`}
                    onClick={() => setInternalConfirmOpen(true)}
                  />
                }
              >
                {event.intern ? (
                  <LockOpenIcon aria-hidden className="size-3.5" />
                ) : (
                  <LockIcon aria-hidden className="size-3.5" />
                )}
              </SharedTooltipTrigger>
            )}
            {event.canTogglePin && canWrite && (
              <SharedTooltipTrigger
                label={event.angepinnt ? gt`Unpin entry` : gt`Pin entry`}
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label={event.angepinnt ? gt`Unpin entry` : gt`Pin entry`}
                    onClick={() => {
                      retainCardFocus();
                      onTogglePin(!event.angepinnt);
                    }}
                  />
                }
              >
                {event.angepinnt ? (
                  <PinOffIcon aria-hidden className="size-3.5" />
                ) : (
                  <PinIcon aria-hidden className="size-3.5" />
                )}
              </SharedTooltipTrigger>
            )}
            {event.editable && canWrite && !editing && (
              <SharedTooltipTrigger
                label={gt`Edit entry`}
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label={gt`Edit entry`}
                    onClick={startEdit}
                  />
                }
              >
                <PencilIcon aria-hidden className="size-3.5" />
              </SharedTooltipTrigger>
            )}
          </div>

          {isPinnedCard && (
            <span className="-mt-0.5 mr-1.5 inline-flex h-4.5 items-center gap-1 rounded-sm bg-fogbugz-link/15 px-1.5 align-middle text-2xs leading-none font-medium text-fogbugz-link">
              <PinIcon aria-hidden className="size-3 shrink-0" />
              <span className="[text-box:trim-both_cap_alphabetic]">
                <T>Pinned</T>
              </span>
            </span>
          )}
          {event.intern && (
            <span className="-mt-0.5 mr-1.5 inline-flex h-4.5 items-center gap-1 rounded-sm bg-warning/20 px-1.5 align-middle text-2xs leading-none font-semibold">
              <LockIcon aria-hidden className="size-3 shrink-0" />
              <span className="[text-box:trim-both_cap_alphabetic]">
                <T>Internal</T>
              </span>
            </span>
          )}
          <strong className="mr-2 wrap-anywhere font-semibold text-foreground/90">
            {event.evtDescription
              ? decodeHTML(event.evtDescription)
              : [event.verb, event.author].filter(Boolean).join(" · ")}
          </strong>
          {event.createdAt && (
            <time
              dateTime={event.createdAt}
              className="mr-1.5 inline-block text-xs text-foreground/75 tabular-nums"
            >
              {formatGermanTimestamp(event.createdAt, { includeWeekday: false })}
            </time>
          )}
          {event.ohneMail && (
            <span className="mr-1.5 inline-block text-xs text-muted-foreground">
              ({gt`No email`})
            </span>
          )}
          {event.revisedAt && (
            <span className="mr-1.5 inline text-xs text-muted-foreground">
              ·{" "}
              {gt`Edited by ${{ name: event.revisedBy ?? gt`Unknown` }} · ${{ date: formatGermanTimestamp(event.revisedAt, { includeWeekday: false }) }}`}
            </span>
          )}
          {!isPinnedCard && event.angepinnt && onJumpToPinned && (
            <button
              type="button"
              onClick={onJumpToPinned}
              className="inline-flex cursor-pointer items-center gap-1 align-baseline text-xs text-fogbugz-link hover:underline"
            >
              <PinIcon aria-hidden className="size-3" />
              <T>Pinned above</T>
            </button>
          )}
        </div>

        {event.changes && (
          <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-xs leading-relaxed text-foreground/85">
            {event.changes}
          </p>
        )}

        {isUnreadNotice && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-fogbugz-notice-unread-border bg-fogbugz-notice-unread-bg px-2.5 py-1.5 text-xs">
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <BellIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
              <span className="font-medium">
                {gt`Notified ${{ date: formatGermanTimestamp(notification.notifiedAt, { includeWeekday: false }) }}`}
              </span>
              {notification.actor && (
                <span className="text-muted-foreground">· {notification.actor}</span>
              )}
              {notification.reasonLabel && (
                <span className="text-muted-foreground">· {notification.reasonLabel.trim()}</span>
              )}
            </div>
            {notification.snapshot && canWrite && (
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => {
                  retainCardFocus();
                  onConfirmNotification(notification.snapshot!);
                }}
              >
                <CheckIcon aria-hidden className="size-3 text-success" />
                <T>Confirm</T>
              </Button>
            )}
          </div>
        )}

        {canUndoNotice && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border/70 bg-background/60 px-2.5 py-1.5 text-xs text-muted-foreground">
            <span>
              <T>
                Notification confirmed{" "}
                <Var>{formatGermanTimestamp(notification.readAt!, { includeWeekday: false })}</Var>
              </T>
            </span>
            {canWrite && (
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() => {
                  retainCardFocus();
                  onRestoreNotification(notification.restoreSnapshot!);
                }}
              >
                <Undo2Icon aria-hidden className="size-3" />
                <T>Undo</T>
              </Button>
            )}
          </div>
        )}
      </div>

      {editing ? (
        <div
          className="space-y-2 rounded-b-sm border-t border-dotted border-fogbugz-event-border bg-fogbugz-event-body px-3 py-2.5"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
              e.preventDefault();
              if (!e.repeat && !editLocked) void saveEdit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancelEdit();
            }
          }}
        >
          <div className="overflow-hidden rounded-md border border-input bg-background">
            <FogBugzMarkdownToolbar
              value={draft}
              onChange={updateEditBody}
              textareaRef={editTextareaRef}
              preview={editPreview}
              onTogglePreview={() => setEditPreview((current) => !current)}
              disabled={editLocked}
            />
            {editPreview ? (
              <div className="min-h-28 max-h-72 overflow-y-auto px-3 py-2 text-sm">
                {draft.trim() ? (
                  <FogBugzMarkdownBody
                    text={draft}
                    baseUrl={baseUrl}
                    environmentId={environmentId}
                    eventAttachments={event.attachments}
                    caseAttachments={caseAttachments}
                    onImageExpand={onImageExpand}
                  />
                ) : (
                  <p className="text-muted-foreground">
                    <T>Nothing to preview.</T>
                  </p>
                )}
              </div>
            ) : (
              <textarea
                ref={editTextareaRef}
                value={draft}
                onChange={(e) => updateEditBody(e.target.value)}
                rows={5}
                maxLength={65_536}
                disabled={editLocked}
                aria-label={gt`Edit entry text`}
                className="min-h-28 w-full resize-y bg-transparent px-3 py-2 text-sm text-foreground outline-none wrap-anywhere disabled:opacity-64"
              />
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              {mggmView && (
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                  <Switch
                    size="sm"
                    checked={ohneMail}
                    onCheckedChange={updateEditOhneMail}
                    disabled={editLocked}
                    aria-label={gt`No email`}
                  />
                  <span>
                    <T>No email</T>
                  </span>
                </label>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button size="xs" variant="ghost" disabled={editLocked} onClick={cancelEdit}>
                <T>Cancel</T>
              </Button>
              <Button size="xs" disabled={editLocked} onClick={() => void saveEdit()}>
                <T>Save</T>
              </Button>
            </div>
          </div>
        </div>
      ) : (
        event.text && (
          <div className="rounded-b-sm border-t border-dotted border-fogbugz-event-border bg-fogbugz-event-body px-3 py-2.5 text-sm leading-relaxed">
            <FogBugzMarkdownBody
              text={event.text}
              baseUrl={baseUrl}
              environmentId={environmentId}
              eventAttachments={event.attachments}
              caseAttachments={caseAttachments}
              onOpenCase={onOpenCase}
              onImageExpand={onImageExpand}
            />
          </div>
        )
      )}

      {(() => {
        const rawAttachments = event.attachments ?? [];
        const visibleAttachments = rawAttachments.filter(
          (attachment) => !isAttachmentReferencedInline(event.text, attachment, baseUrl),
        );
        if (visibleAttachments.length === 0) return null;
        const standaloneImages = visibleAttachments.filter((attachment) =>
          isInlineDisplayableImageFileName(attachment.fileName),
        );
        const fileAttachments = visibleAttachments.filter(
          (attachment) => !isInlineDisplayableImageFileName(attachment.fileName),
        );
        return (
          <div className="space-y-2 rounded-b-sm border-t border-dotted border-fogbugz-event-border bg-fogbugz-event-body/75 px-3 py-2 text-xs">
            {standaloneImages.length > 0 && environmentId && (
              <div className="flex flex-wrap items-start gap-2.5">
                {standaloneImages.map((attachment) => (
                  <FogBugzStandaloneImageAttachment
                    key={attachment.url}
                    attachment={attachment}
                    environmentId={environmentId}
                    onImageExpand={onImageExpand}
                  />
                ))}
              </div>
            )}
            {(fileAttachments.length > 0 || (standaloneImages.length > 0 && !environmentId)) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {(environmentId ? fileAttachments : visibleAttachments).map((attachment) =>
                  environmentId ? (
                    <FogBugzDownloadAttachmentLink
                      key={attachment.url}
                      attachment={attachment}
                      environmentId={environmentId}
                    />
                  ) : (
                    <span
                      key={attachment.url}
                      className="inline-flex h-6 max-w-full items-center gap-1 rounded-sm border border-border/60 bg-background/70 px-2 text-muted-foreground leading-none"
                    >
                      <PaperclipIcon aria-hidden className="size-3 shrink-0" />
                      <span className="min-w-0 overflow-x-clip overflow-y-visible text-ellipsis whitespace-nowrap [text-box:trim-both_cap_alphabetic]">
                        {attachment.fileName}
                      </span>
                    </span>
                  ),
                )}
              </div>
            )}
          </div>
        );
      })()}

      {internalConfirmOpen && (
        <Dialog open onOpenChange={setInternalConfirmOpen}>
          <DialogPopup
            finalFocus={(closeType) => {
              if (closingInternalAfterConfirmRef.current) {
                closingInternalAfterConfirmRef.current = false;
                retainCardFocus();
                return false;
              }
              return closeType === "keyboard";
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {event.intern ? <T>Make entry public?</T> : <T>Mark entry internal?</T>}
              </DialogTitle>
              <DialogDescription>
                {event.intern ? (
                  <T>External users with access to this case will be able to read this entry.</T>
                ) : (
                  <T>This entry will only remain visible to internal MGGM users.</T>
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setInternalConfirmOpen(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                onClick={() => {
                  closingInternalAfterConfirmRef.current = true;
                  setInternalConfirmOpen(false);
                  retainCardFocus();
                  onToggleInternal(!event.intern);
                }}
              >
                <T>Confirm</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </li>
  );
}

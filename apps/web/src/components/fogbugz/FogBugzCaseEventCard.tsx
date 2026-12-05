import { parseFogBugzCaseUrl } from "@t3tools/client-runtime/issue-links";
import type { FogBugzCaseEvent, FogBugzCaseNotificationEvent } from "@t3tools/contracts";
import { decodeHTML } from "entities";
import { msg, T, Var, useGT, useMessages } from "gt-react";
import {
  BellIcon,
  CheckIcon,
  CopyIcon,
  LockIcon,
  LockOpenIcon,
  PaperclipIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SmilePlusIcon,
  Undo2Icon,
} from "lucide-react";
import { Fragment, useState } from "react";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { formatGermanTimestamp } from "~/timestampFormat";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
import { Textarea } from "../ui/textarea";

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

const URL_TOKEN_PATTERN = /(https?:\/\/[^\s<>()]+[^\s<>().,;:!?"'\]])/gi;

function splitTextIntoLinkTokens(
  text: string,
): Array<{ readonly key: string; readonly value: string; readonly isUrl: boolean }> {
  const tokens: Array<{ readonly key: string; readonly value: string; readonly isUrl: boolean }> =
    [];
  let cursor = 0;
  for (const match of text.matchAll(URL_TOKEN_PATTERN)) {
    const start = match.index ?? 0;
    const value = match[0];
    if (start > cursor) {
      tokens.push({ key: `t-${cursor}`, value: text.slice(cursor, start), isUrl: false });
    }
    tokens.push({ key: `u-${start}-${value}`, value, isUrl: true });
    cursor = start + value.length;
  }
  if (cursor < text.length) {
    tokens.push({ key: `t-${cursor}`, value: text.slice(cursor), isUrl: false });
  }
  return tokens;
}

function EventBodyText({
  text,
  baseUrl,
  onOpenCase,
}: {
  text: string;
  baseUrl: string;
  onOpenCase?: ((caseId: number) => void) | undefined;
}) {
  const tokens = splitTextIntoLinkTokens(text);
  return (
    <p className="rounded-b-sm border-t border-dotted border-fogbugz-event-border bg-fogbugz-event-body px-3 py-2.5 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
      {tokens.map((token) => {
        if (!token.isUrl) return <Fragment key={token.key}>{token.value}</Fragment>;
        const parsedFogBugz = onOpenCase ? parseFogBugzCaseUrl(token.value, baseUrl) : null;
        if (parsedFogBugz && onOpenCase) {
          return (
            <button
              key={token.key}
              type="button"
              onClick={() => onOpenCase(parsedFogBugz.caseId)}
              className="inline cursor-pointer text-fogbugz-link underline underline-offset-2 hover:opacity-80"
            >
              {token.value}
            </button>
          );
        }
        return (
          <a
            key={token.key}
            href={token.value}
            target="_blank"
            rel="noopener noreferrer"
            className="text-fogbugz-link underline underline-offset-2 hover:opacity-80"
          >
            {token.value}
          </a>
        );
      })}
    </p>
  );
}

export function FogBugzCaseEventCard({
  event,
  caseUrl,
  baseUrl,
  variant = "normal",
  highlighted = false,
  canWrite,
  mggmView,
  allowEventReactions,
  notification,
  disabled,
  domId,
  onOpenCase,
  onJumpToPinned,
  onEditEvent,
  onToggleReaction,
  onTogglePin,
  onToggleInternal,
  onConfirmNotification,
  onRestoreNotification,
}: {
  event: FogBugzCaseEvent;
  caseUrl: string;
  baseUrl: string;
  variant?: "normal" | "pinned";
  highlighted?: boolean;
  canWrite: boolean;
  mggmView: boolean;
  allowEventReactions: boolean;
  notification?: FogBugzCaseNotificationEvent | undefined;
  disabled: boolean;
  domId?: string | undefined;
  onOpenCase?: ((caseId: number) => void) | undefined;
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
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(event.text);
  const [ohneMail, setOhneMail] = useState(false);
  const [copied, setCopied] = useState(false);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const [internalConfirmOpen, setInternalConfirmOpen] = useState(false);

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
    setDraft(event.text);
    setOhneMail(false);
    setEditing(true);
  };

  const saveEdit = async () => {
    const ok = await onEditEvent(draft, ohneMail);
    if (ok) setEditing(false);
  };

  const isUnreadNotice = notification !== undefined && notification.readAt === null;
  const canUndoNotice =
    notification !== undefined &&
    notification.readAt !== null &&
    Boolean(notification.restoreSnapshot);
  const reactions = event.reactions ?? [];

  return (
    <li
      id={domId}
      className={`rounded-sm border text-foreground transition-shadow ${cardToneClass} ${
        highlighted ? "ring-2 ring-fogbugz-link ring-offset-1 ring-offset-background" : ""
      }`}
    >
      <div className="px-3 py-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {isPinnedCard && (
              <span className="inline-flex items-center gap-1 rounded-sm bg-fogbugz-link/15 px-1.5 py-0.5 text-2xs font-medium text-fogbugz-link">
                <PinIcon aria-hidden className="size-3" />
                <T>Pinned</T>
              </span>
            )}
            {event.intern && (
              <span className="inline-flex items-center gap-1 rounded-sm bg-warning/20 px-1.5 py-0.5 text-2xs font-semibold">
                <LockIcon aria-hidden className="size-3" />
                <T>Internal</T>
              </span>
            )}
            <strong className="wrap-anywhere text-sm font-semibold">
              {event.evtDescription
                ? decodeHTML(event.evtDescription)
                : [event.verb, event.author].filter(Boolean).join(" · ")}
            </strong>
            {event.createdAt && (
              <time dateTime={event.createdAt} className="text-xs text-foreground/75 tabular-nums">
                {formatGermanTimestamp(event.createdAt, { includeWeekday: false })}
              </time>
            )}
            {event.ohneMail && (
              <span className="text-xs text-muted-foreground">({gt("No email")})</span>
            )}
            {event.revisedAt && (
              <span className="text-xs text-muted-foreground">
                ·{" "}
                {gt("Edited by {name} · {date}", {
                  name: event.revisedBy ?? gt("Unknown"),
                  date: formatGermanTimestamp(event.revisedAt, { includeWeekday: false }),
                })}
              </span>
            )}
            {!isPinnedCard && event.angepinnt && onJumpToPinned && (
              <button
                type="button"
                onClick={onJumpToPinned}
                className="inline-flex cursor-pointer items-center gap-1 text-xs text-fogbugz-link hover:underline"
              >
                <PinIcon aria-hidden className="size-3" />
                <T>Pinned above</T>
              </button>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1">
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
                        aria-label={gt("Toggle reaction {key} ({count})", {
                          key: reaction.key,
                          count: reaction.count,
                        })}
                        onClick={() => onToggleReaction(reaction.key)}
                        className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs tabular-nums transition-colors disabled:opacity-50 ${
                          reaction.mine
                            ? "border-fogbugz-link bg-fogbugz-link/15 font-medium text-foreground"
                            : "border-border bg-background/80 text-foreground/85 hover:bg-accent"
                        }`}
                      />
                    }
                  >
                    <span aria-hidden>{emoji}</span>
                    <span>{reaction.count}</span>
                  </SharedTooltipTrigger>
                );
              })}
            {allowEventReactions && event.canAddReaction && canWrite && (
              <Popover open={reactionPickerOpen} onOpenChange={setReactionPickerOpen}>
                <PopoverTrigger
                  disabled={disabled}
                  render={<Button variant="ghost" size="icon-xs" />}
                  aria-label={gt("Add reaction")}
                >
                  <SmilePlusIcon aria-hidden className="size-3.5" />
                </PopoverTrigger>
                <PopoverPopup align="end" padding="compact">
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
                                setReactionPickerOpen(false);
                                onToggleReaction(item.key);
                              }}
                              className={`flex size-7 cursor-pointer items-center justify-center rounded-sm text-base transition-colors hover:bg-accent ${
                                active ? "bg-fogbugz-link/15 ring-1 ring-fogbugz-link" : ""
                              }`}
                            />
                          }
                        >
                          {item.emoji}
                        </SharedTooltipTrigger>
                      );
                    })}
                  </div>
                </PopoverPopup>
              </Popover>
            )}
            <SharedTooltipTrigger
              label={copied ? gt("Link copied") : gt("Copy link to event")}
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt("Copy link to event")}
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
            {event.editable && canWrite && !editing && (
              <SharedTooltipTrigger
                label={gt("Edit entry")}
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label={gt("Edit entry")}
                    onClick={startEdit}
                  />
                }
              >
                <PencilIcon aria-hidden className="size-3.5" />
              </SharedTooltipTrigger>
            )}
            {event.canTogglePin && canWrite && (
              <SharedTooltipTrigger
                label={event.angepinnt ? gt("Unpin entry") : gt("Pin entry")}
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label={event.angepinnt ? gt("Unpin entry") : gt("Pin entry")}
                    onClick={() => onTogglePin(!event.angepinnt)}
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
            {event.canToggleInternal && canWrite && (
              <SharedTooltipTrigger
                label={event.intern ? gt("Make entry public") : gt("Mark entry internal")}
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label={event.intern ? gt("Make entry public") : gt("Mark entry internal")}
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
          </div>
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
                {gt("Notified {date}", {
                  date: formatGermanTimestamp(notification.notifiedAt, { includeWeekday: false }),
                })}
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
                onClick={() => onConfirmNotification(notification.snapshot!)}
              >
                <CheckIcon aria-hidden className="size-3 text-success" />
                <T>Confirm</T>
              </Button>
            )}
          </div>
        )}

        {canUndoNotice && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border/70 bg-background/60 px-2.5 py-1 text-xs text-muted-foreground">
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
                onClick={() => onRestoreNotification(notification.restoreSnapshot!)}
              >
                <Undo2Icon aria-hidden className="size-3" />
                <T>Undo</T>
              </Button>
            )}
          </div>
        )}
      </div>

      {editing ? (
        <div className="space-y-2 rounded-b-sm border-t border-dotted border-fogbugz-event-border bg-fogbugz-event-body px-3 py-2.5">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={5}
            disabled={disabled}
            aria-label={gt("Edit entry text")}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              {mggmView && (
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                  <Checkbox
                    checked={ohneMail}
                    onCheckedChange={(checked) => setOhneMail(checked === true)}
                    disabled={disabled}
                  />
                  <T>No email</T>
                </label>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() => setEditing(false)}
              >
                <T>Cancel</T>
              </Button>
              <Button size="xs" disabled={disabled} onClick={() => void saveEdit()}>
                <T>Save</T>
              </Button>
            </div>
          </div>
        </div>
      ) : (
        event.text && <EventBodyText text={event.text} baseUrl={baseUrl} onOpenCase={onOpenCase} />
      )}

      {event.attachments && event.attachments.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-dotted border-fogbugz-event-border bg-fogbugz-event-body/75 px-3 py-1.5 text-xs">
          {event.attachments.map((attachment) => (
            <a
              key={attachment.url}
              href={attachment.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-full items-center gap-1 rounded-sm border bg-background px-2 py-0.5 text-foreground hover:bg-accent"
            >
              <PaperclipIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{attachment.fileName}</span>
            </a>
          ))}
        </div>
      )}

      {internalConfirmOpen && (
        <Dialog open onOpenChange={setInternalConfirmOpen}>
          <DialogPopup>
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
                  setInternalConfirmOpen(false);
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

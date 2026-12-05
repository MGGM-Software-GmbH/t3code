import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  FogBugzAttachmentUpload,
  FogBugzEditTarget,
  ProjectId,
} from "@t3tools/contracts";
import { msg, T, useGT } from "gt-react";
import {
  ArrowUpIcon,
  BellIcon,
  LockIcon,
  LockOpenIcon,
  MailIcon,
  MailXIcon,
  PaperclipIcon,
  PenLineIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { m } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { TextFieldSpeechControls, useTextFieldSpeech } from "~/speech/useTextFieldSpeech";
import { ComposerSurface } from "../chat/ComposerSurface";
import { ContextChip, ContextChipAction, ContextChipLabel } from "../ContextChip";
import { readableFailure } from "../pullRequest/pullRequestDetail.logic";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { FogBugzMarkdownBody } from "./FogBugzMarkdownBody";
import { FogBugzMarkdownToolbar } from "./FogBugzMarkdownToolbar";
import { FogBugzNotifyPicker, type SelectedNotifyPerson } from "./FogBugzNotifyPicker";

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const MAX_ATTACHMENTS = 10;
const MAX_COMMENT_LENGTH = 65_536;
const SAFE_ATTACHMENT_NAME = /^(?!\.\.?$)[^/\\\x00-\x1f\x7f]+$/;

export interface StagedCaseChangeChip {
  readonly key: string;
  readonly kind?: "change" | "notify" | undefined;
  readonly label: string;
  readonly onRemove: () => void;
}

export interface PendingFogBugzAttachment extends FogBugzAttachmentUpload {
  readonly id: string;
  readonly size: number;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIndex = result.indexOf(",");
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
    };
    reader.onerror = () => reject(new Error("Could not read file."));
    reader.readAsDataURL(file);
  });
}

export function FogBugzCommentComposer({
  environmentId,
  projectId,
  target,
  latestEventId,
  baseUrl,
  ownerKey,
  blocked,
  mggmView,
  canComment,
  canNotify,
  notifyRecipients,
  onToggleNotify,
  stagedChips,
  internalChecked,
  internalDisabledReason,
  onInternalChange,
  noEmailChecked,
  onNoEmailChange,
  post,
}: {
  environmentId: EnvironmentId;
  projectId?: ProjectId | undefined;
  target: typeof FogBugzEditTarget.Type;
  latestEventId: number;
  baseUrl: string;
  ownerKey: string;
  blocked: string | null;
  mggmView: boolean;
  canComment: boolean;
  canNotify: boolean;
  notifyRecipients: ReadonlyArray<SelectedNotifyPerson>;
  onToggleNotify: (person: SelectedNotifyPerson) => void;
  stagedChips: ReadonlyArray<StagedCaseChangeChip>;
  internalChecked: boolean;
  internalDisabledReason: string | null;
  onInternalChange: (checked: boolean) => void;
  noEmailChecked: boolean;
  onNoEmailChange: (checked: boolean) => void;
  post: (input: {
    body: string;
    attachments: ReadonlyArray<FogBugzAttachmentUpload>;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
}) {
  const gt = useGT();
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState<ReadonlyArray<PendingFogBugzAttachment>>([]);
  const [readingFilesCount, setReadingFilesCount] = useState(0);
  const [showToolbar, setShowToolbar] = useState(false);
  const [preview, setPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentSeq = useRef(0);
  const uploadGenerationRef = useRef(0);

  const locked = blocked !== null || submitting;
  const commentControlsLocked = locked || !canComment;
  const speech = useTextFieldSpeech({
    environmentId,
    projectId,
    ownerKey,
    text: body,
    textareaRef,
    onTextChange: setBody,
    disabled: commentControlsLocked,
  });

  const hasContent =
    (canComment && (body.trim().length > 0 || attachments.length > 0)) || stagedChips.length > 0;

  const submit = async (text: string) => {
    const canSend =
      (canComment && (text.trim().length > 0 || attachments.length > 0)) || stagedChips.length > 0;
    if (!canSend || locked || readingFilesCount > 0) return;
    setSubmitting(true);
    const result = await post({
      body: canComment ? text : "",
      attachments: canComment
        ? attachments.map(({ name, mimeType, contentBase64 }) => ({
            name,
            mimeType,
            contentBase64,
          }))
        : [],
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title:
          stagedChips.length > 0
            ? m(msg("The case changes could not be saved"))
            : m(msg("The comment could not be posted")),
        description: readableFailure(
          squashAtomCommandFailure(result),
          m(msg("The tracker refused it.")),
        ),
      });
      return;
    }
    uploadGenerationRef.current += 1;
    setBody("");
    setAttachments([]);
    setPreview(false);
  };

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !canComment) return;
    const files = Array.from(fileList);
    if (fileInputRef.current) fileInputRef.current.value = "";
    const remainingSlots = MAX_ATTACHMENTS - attachments.length;
    if (remainingSlots <= 0) {
      toastManager.add({
        type: "error",
        title: gt("Attachment limit reached"),
        description: gt("At most {count} files can be attached per update.", {
          count: MAX_ATTACHMENTS,
        }),
      });
      return;
    }
    if (files.length > remainingSlots) {
      toastManager.add({
        type: "error",
        title: gt("Attachment limit reached"),
        description: gt("Only {count} more files could be added (maximum {max}).", {
          count: remainingSlots,
          max: MAX_ATTACHMENTS,
        }),
      });
    }
    const generation = uploadGenerationRef.current;
    setReadingFilesCount((count) => count + 1);
    const next: PendingFogBugzAttachment[] = [];
    let totalBytes = attachments.reduce((sum, item) => sum + item.size, 0);
    for (const file of files.slice(0, remainingSlots)) {
      const trimmedName = file.name.trim();
      if (
        trimmedName.length === 0 ||
        trimmedName.length > 255 ||
        !SAFE_ATTACHMENT_NAME.test(trimmedName)
      ) {
        toastManager.add({
          type: "error",
          title: gt("Invalid file name"),
          description: file.name,
        });
        continue;
      }
      if (file.size === 0) {
        toastManager.add({
          type: "error",
          title: gt("Empty file skipped"),
          description: file.name,
        });
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        toastManager.add({
          type: "error",
          title: gt("File too large"),
          description: gt("{name} exceeds the 25 MB limit.", { name: file.name }),
        });
        continue;
      }
      if (totalBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
        toastManager.add({
          type: "error",
          title: gt("Total attachment size exceeded"),
          description: gt("{name} exceeds the 50 MB total upload limit.", { name: file.name }),
        });
        continue;
      }
      const contentBase64 = await readFileAsBase64(file).catch(() => null);
      if (uploadGenerationRef.current !== generation) {
        setReadingFilesCount((count) => Math.max(0, count - 1));
        return;
      }
      if (!contentBase64) {
        toastManager.add({
          type: "error",
          title: gt("Could not read file"),
          description: file.name,
        });
        continue;
      }
      const rawMime = file.type.trim();
      const mimeType =
        rawMime.length > 0 && rawMime.length <= 255 ? rawMime : "application/octet-stream";
      totalBytes += file.size;
      next.push({
        id: `att-${++attachmentSeq.current}`,
        name: trimmedName,
        mimeType,
        contentBase64,
        size: file.size,
      });
    }
    setReadingFilesCount((count) => Math.max(0, count - 1));
    if (next.length > 0 && uploadGenerationRef.current === generation) {
      let skippedByConcurrentLimit = false;
      setAttachments((current) => {
        const merged = [...current];
        let currentTotalBytes = merged.reduce((sum, item) => sum + item.size, 0);
        for (const candidate of next) {
          if (
            merged.length >= MAX_ATTACHMENTS ||
            currentTotalBytes + candidate.size > MAX_TOTAL_ATTACHMENT_BYTES
          ) {
            skippedByConcurrentLimit = true;
            continue;
          }
          merged.push(candidate);
          currentTotalBytes += candidate.size;
        }
        return merged;
      });
      if (skippedByConcurrentLimit) {
        toastManager.add({
          type: "error",
          title: gt("Attachment limit reached"),
          description: gt("Some files were skipped to stay within upload limits."),
        });
      }
    }
  };

  const submitAfterDictation = () => speech.submitAfterDictation((text) => void submit(text));
  const submitDisabled =
    speech.preparing ||
    readingFilesCount > 0 ||
    (!hasContent && !speech.blocksSubmission) ||
    locked;

  const placeholder =
    blocked ??
    (!canComment
      ? gt("Submit the staged changes below")
      : stagedChips.length > 0
        ? gt("Optional comment for the staged changes…")
        : gt("Leave a comment"));

  const visibleAttachments = canComment ? attachments : [];
  const internalDisabled = locked || internalDisabledReason !== null;

  return (
    <div className="shrink-0 px-3 pt-2">
      <ComposerSurface.Shell className="pointer-events-auto">
        <ComposerSurface.Host>
          <form
            className="relative z-10 flex flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              submitAfterDictation();
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.shiftKey) {
                event.preventDefault();
                if (!event.repeat) submitAfterDictation();
              }
            }}
          >
            {(stagedChips.length > 0 || visibleAttachments.length > 0) && (
              <div
                data-testid="fogbugz-composer-chips"
                className="flex flex-wrap items-center gap-1.5 border-b border-border/50 px-3 py-2 text-xs"
              >
                {stagedChips.map((chip) => (
                  <SharedTooltipTrigger
                    key={chip.key}
                    label={chip.label}
                    render={
                      <span className="inline-flex h-6 max-w-full items-center rounded-md border border-border/75 bg-muted/45 px-2" />
                    }
                  >
                    <ContextChip kind="citation">
                      {chip.kind === "notify" && <BellIcon aria-hidden />}
                      <ContextChipLabel className="max-w-56 self-center overflow-y-visible [text-box:trim-both_cap_alphabetic]">
                        {chip.label}
                      </ContextChipLabel>
                      <ContextChipAction
                        disabled={locked}
                        aria-label={gt("Remove {label}", { label: chip.label })}
                        onClick={chip.onRemove}
                      >
                        <XIcon aria-hidden />
                      </ContextChipAction>
                    </ContextChip>
                  </SharedTooltipTrigger>
                ))}
                {visibleAttachments.map((attachment) => {
                  const attachmentLabel = `${attachment.name} (${formatFileSize(attachment.size)})`;
                  return (
                    <SharedTooltipTrigger
                      key={attachment.id}
                      label={attachmentLabel}
                      render={
                        <span className="inline-flex h-6 max-w-full items-center rounded-md border border-border/75 bg-muted/45 px-2" />
                      }
                    >
                      <ContextChip kind="file">
                        <PaperclipIcon aria-hidden />
                        <ContextChipLabel className="max-w-48 self-center overflow-y-visible [text-box:trim-both_cap_alphabetic]">
                          {attachmentLabel}
                        </ContextChipLabel>
                        <ContextChipAction
                          disabled={locked}
                          aria-label={gt("Remove attachment {name}", { name: attachment.name })}
                          onClick={() =>
                            setAttachments((current) =>
                              current.filter((item) => item.id !== attachment.id),
                            )
                          }
                        >
                          <XIcon aria-hidden />
                        </ContextChipAction>
                      </ContextChip>
                    </SharedTooltipTrigger>
                  );
                })}
              </div>
            )}

            {showToolbar && canComment && (
              <FogBugzMarkdownToolbar
                value={body}
                onChange={setBody}
                textareaRef={textareaRef}
                preview={preview}
                onTogglePreview={() => setPreview((current) => !current)}
                disabled={commentControlsLocked || speech.freezesEditor}
              />
            )}

            {preview && canComment ? (
              <div className="max-h-64 min-h-[2lh] overflow-y-auto px-3.5 pt-3 pb-2 text-sm">
                {body.trim() ? (
                  <FogBugzMarkdownBody
                    text={body}
                    baseUrl={baseUrl}
                    environmentId={environmentId}
                  />
                ) : (
                  <p className="text-muted-foreground">
                    <T>Nothing to preview.</T>
                  </p>
                )}
              </div>
            ) : (
              <textarea
                ref={textareaRef}
                rows={2}
                maxLength={MAX_COMMENT_LENGTH}
                className="field-sizing-content max-h-64 min-h-[2lh] w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-base text-foreground outline-none wrap-anywhere placeholder:text-muted-foreground/70 disabled:opacity-64 sm:text-sm"
                aria-label={gt("Add a comment")}
                placeholder={placeholder}
                value={body}
                disabled={commentControlsLocked}
                readOnly={speech.freezesEditor}
                onChange={(event) => setBody(event.target.value)}
              />
            )}

            <input
              ref={fileInputRef}
              type="file"
              multiple
              disabled={commentControlsLocked}
              className="hidden"
              aria-label={gt("Attach files")}
              onChange={(event) => void handleFilesSelected(event.target.files)}
            />

            <div className="flex flex-wrap items-center gap-2 px-2.5 pb-2.5">
              <div className="flex items-center gap-1">
                <SharedTooltipTrigger
                  label={gt("Attach files")}
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={commentControlsLocked}
                      aria-label={gt("Attach files")}
                      onClick={() => fileInputRef.current?.click()}
                    />
                  }
                >
                  <PaperclipIcon aria-hidden className="size-4" />
                </SharedTooltipTrigger>
                {canNotify && (
                  <FogBugzNotifyPicker
                    environmentId={environmentId}
                    target={target}
                    latestEventId={latestEventId}
                    internalEvent={internalDisabledReason ? false : internalChecked}
                    selected={notifyRecipients}
                    disabled={locked || noEmailChecked}
                    disabledReason={
                      noEmailChecked
                        ? gt(
                            "Additional notifications are disabled while email notifications are suppressed",
                          )
                        : null
                    }
                    onToggle={onToggleNotify}
                  />
                )}
                <SharedTooltipTrigger
                  label={
                    showToolbar ? gt("Hide formatting toolbar") : gt("Show formatting toolbar")
                  }
                  render={
                    <Button
                      type="button"
                      variant={showToolbar && canComment ? "secondary" : "ghost"}
                      size="icon-sm"
                      disabled={commentControlsLocked}
                      aria-label={gt("Toggle formatting toolbar")}
                      aria-pressed={showToolbar && canComment}
                      onClick={() => {
                        if (showToolbar) setPreview(false);
                        setShowToolbar((current) => !current);
                      }}
                    />
                  }
                >
                  <PenLineIcon aria-hidden className="size-4" />
                </SharedTooltipTrigger>
              </div>

              {mggmView && (
                <div className="ml-auto flex items-center gap-2.5 pr-1 text-muted-foreground">
                  <SharedTooltipTrigger
                    label={
                      internalDisabledReason ??
                      (internalChecked
                        ? gt("Internal entry (MGGM only)")
                        : gt("Internal entry (currently public)"))
                    }
                    render={
                      <label
                        tabIndex={internalDisabledReason ? 0 : undefined}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          internalDisabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                        )}
                      />
                    }
                  >
                    <Switch
                      size="sm"
                      checked={internalDisabledReason ? false : internalChecked}
                      onCheckedChange={onInternalChange}
                      disabled={internalDisabled}
                      aria-label={gt("Internal")}
                    />
                    {internalDisabledReason || !internalChecked ? (
                      <LockOpenIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    ) : (
                      <LockIcon aria-hidden className="size-3.5 text-warning" />
                    )}
                  </SharedTooltipTrigger>
                  <SharedTooltipTrigger
                    label={
                      noEmailChecked
                        ? gt("No email notifications will be sent")
                        : gt("Suppress email notifications")
                    }
                    render={
                      <label
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          locked ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                        )}
                      />
                    }
                  >
                    <Switch
                      size="sm"
                      checked={noEmailChecked}
                      onCheckedChange={onNoEmailChange}
                      disabled={locked}
                      aria-label={gt("No email")}
                    />
                    {noEmailChecked ? (
                      <MailXIcon aria-hidden className="size-3.5 text-warning" />
                    ) : (
                      <MailIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    )}
                  </SharedTooltipTrigger>
                </div>
              )}

              <div className={cn("flex items-center gap-2", !mggmView && "ml-auto")}>
                <button
                  type="submit"
                  className="order-last flex size-8 items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-xs transition-all duration-150 enabled:cursor-pointer enabled:shadow-message-action/24 enabled:inset-shadow-control-highlight hover:scale-105 hover:bg-message-action-hover active:shadow-none active:inset-shadow-control-pressed disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none"
                  disabled={submitDisabled}
                  aria-label={
                    submitting
                      ? gt("Saving changes")
                      : stagedChips.length > 0
                        ? gt("Submit changes")
                        : gt("Comment", { $context: "verb, posts the comment" })
                  }
                >
                  {submitting || readingFilesCount > 0 ? (
                    <Spinner size="sm" aria-hidden />
                  ) : (
                    <ArrowUpIcon aria-hidden className="size-4" />
                  )}
                </button>
              </div>
              <TextFieldSpeechControls speech={speech} disabled={commentControlsLocked} />
            </div>
          </form>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
      {/* The chat composer's bottom inset, so the two cards line up side by side. */}
      <div
        aria-hidden
        className="h-[calc(env(safe-area-inset-bottom)+1rem)] sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]"
      />
    </div>
  );
}

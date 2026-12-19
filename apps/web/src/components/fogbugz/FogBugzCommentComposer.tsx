import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  FogBugzAttachmentUpload,
  FogBugzCaseEventAttachment,
  FogBugzEditTarget,
  ProjectId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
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
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type Ref,
} from "react";
import { cn } from "~/lib/utils";
import { TextFieldSpeechControls, useTextFieldSpeech } from "~/speech/useTextFieldSpeech";
import { ComposerSurface } from "../chat/ComposerSurface";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { splitTransferredFiles } from "../chat/workspaceFileDrop";
import { ContextChip, ContextChipAction, ContextChipLabel } from "../ContextChip";
import { readableFailure } from "../pullRequest/pullRequestDetail.logic";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { createPendingImagePreviewUrl } from "./fogbugzAttachments";
import { FogBugzMarkdownBody } from "./FogBugzMarkdownBody";
import { FogBugzMarkdownToolbar } from "./FogBugzMarkdownToolbar";
import { FogBugzNotifyPicker, type SelectedNotifyPerson } from "./FogBugzNotifyPicker";

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const MAX_ATTACHMENTS = 10;
const MAX_COMMENT_LENGTH = 65_536;
const SAFE_ATTACHMENT_NAME = /^(?!\.\.?$)[^/\\\x00-\x1f\x7f]+$/;
const INLINE_IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/bmp": ".bmp",
  "image/gif": ".gif",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/svg+xml": ".svg",
  "image/webp": ".webp",
};
const SUPPORTED_INLINE_IMAGE_EXT = /\.(jpe?g|png|gif|bmp|webp|svg)$/i;
const GENERIC_CLIPBOARD_IMAGE_NAME = /^(?:image|blob|pasted[-_ ]?image)(?:\.[a-z0-9]+)?$/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function inlineImageExtension(file: File): string | null {
  const mimeExt = INLINE_IMAGE_EXTENSIONS[file.type.trim().toLowerCase()];
  if (mimeExt) return mimeExt;
  const match = SUPPORTED_INLINE_IMAGE_EXT.exec(file.name.trim());
  return match ? `.${match[1]!.toLowerCase().replace("jpeg", "jpg")}` : null;
}

function currentTimestampMs(): number {
  return Date.now();
}

function buildInlineImageFileName(
  file: File,
  takenLower: Set<string>,
  timestamp: number,
): string | null {
  const ext = inlineImageExtension(file);
  if (!ext) return null;
  const rawName = file.name.trim();
  const useGeneratedStem =
    rawName.length === 0 ||
    GENERIC_CLIPBOARD_IMAGE_NAME.test(rawName) ||
    !SUPPORTED_INLINE_IMAGE_EXT.test(rawName);
  const rawStem = useGeneratedStem
    ? `screenshot-${timestamp}`
    : rawName.replace(SUPPORTED_INLINE_IMAGE_EXT, "");
  const cleanStem = rawStem
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  const stem = cleanStem.length > 0 ? cleanStem : `screenshot-${timestamp}`;
  let candidate = `${stem}${ext}`;
  let suffix = 2;
  while (takenLower.has(candidate.toLowerCase())) {
    candidate = `${stem}-${suffix}${ext}`;
    suffix += 1;
  }
  takenLower.add(candidate.toLowerCase());
  return candidate;
}

function stripInlineImageMarkdown(text: string, fileName: string): string {
  return text.replace(new RegExp(`!\\[[^\\]]*\\]\\(${escapeRegExp(fileName)}\\)\\n?`, "g"), "");
}

function isHtmlOnlyImage(html: string): boolean {
  if (!html || !/<img\b/i.test(html)) return false;
  const doc = new DOMParser().parseFromString(html, "text/html");
  return doc.querySelector("img") !== null && (doc.body.textContent?.trim().length ?? 0) === 0;
}

export interface FogBugzCommentComposerHandle {
  readonly addFiles: (files: ReadonlyArray<File>) => void;
}

export interface StagedCaseChangeChip {
  readonly key: string;
  readonly kind?: "change" | "notify" | undefined;
  readonly label: string;
  readonly onRemove: () => void;
}

export interface PendingFogBugzAttachment extends FogBugzAttachmentUpload {
  readonly id: string;
  readonly size: number;
  readonly inlineImage?: boolean | undefined;
  readonly previewUrl?: string | undefined;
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
  ref,
  environmentId,
  projectId,
  target,
  latestEventId,
  baseUrl,
  caseAttachments,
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
  onImageExpand,
  post,
}: {
  ref?: Ref<FogBugzCommentComposerHandle> | undefined;
  environmentId: EnvironmentId;
  projectId?: ProjectId | undefined;
  target: typeof FogBugzEditTarget.Type;
  latestEventId: number;
  baseUrl: string;
  caseAttachments?: ReadonlyArray<FogBugzCaseEventAttachment> | undefined;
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
  onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  post: (input: {
    body: string;
    attachments: ReadonlyArray<FogBugzAttachmentUpload>;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
}) {
  const gt = useGT();
  const m = useMessages();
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
  const latestBodyRef = useRef("");
  const latestAttachmentsRef = useRef<ReadonlyArray<PendingFogBugzAttachment>>([]);
  const inFlightNamesRef = useRef<Set<string>>(new Set());
  const inFlightSlotsRef = useRef(0);
  const inFlightBytesRef = useRef(0);
  const ownedPreviewUrlsRef = useRef<Set<string>>(new Set());

  const revokePreviewUrl = (url: string | undefined) => {
    if (!url || !ownedPreviewUrlsRef.current.has(url)) return;
    ownedPreviewUrlsRef.current.delete(url);
    if (typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Revokes owned browser blob object URLs when the composer unmounts.
  useEffect(() => {
    const owned = ownedPreviewUrlsRef.current;
    return () => {
      for (const url of owned) {
        if (typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(url);
        }
      }
      owned.clear();
    };
  }, [ownedPreviewUrlsRef]);

  const updateBody = (next: string) => {
    latestBodyRef.current = next;
    setBody(next);
  };

  const updateAttachments = (next: ReadonlyArray<PendingFogBugzAttachment>) => {
    const keptUrls = new Set(
      next.map((item) => item.previewUrl).filter((url): url is string => url !== undefined),
    );
    for (const previous of latestAttachmentsRef.current) {
      if (previous.previewUrl && !keptUrls.has(previous.previewUrl)) {
        revokePreviewUrl(previous.previewUrl);
      }
    }
    latestAttachmentsRef.current = next;
    setAttachments(next);
  };

  const locked = blocked !== null || submitting;
  const commentControlsLocked = locked || !canComment;
  const speech = useTextFieldSpeech({
    environmentId,
    projectId,
    ownerKey,
    text: body,
    textareaRef,
    onTextChange: updateBody,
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
    inFlightNamesRef.current.clear();
    inFlightSlotsRef.current = 0;
    inFlightBytesRef.current = 0;
    updateBody("");
    updateAttachments([]);
    setPreview(false);
  };

  const stageFiles = async (inputFiles: ReadonlyArray<File>) => {
    if (inputFiles.length === 0 || !canComment || locked) return;
    const files = Array.from(inputFiles);
    if (fileInputRef.current) fileInputRef.current.value = "";
    const currentAttachments = latestAttachmentsRef.current;
    const remainingSlots = MAX_ATTACHMENTS - (currentAttachments.length + inFlightSlotsRef.current);
    if (remainingSlots <= 0) {
      toastManager.add({
        type: "error",
        title: gt`Attachment limit reached`,
        description: gt`At most ${{ count: MAX_ATTACHMENTS }} files can be attached per update.`,
      });
      return;
    }
    if (files.length > remainingSlots) {
      toastManager.add({
        type: "error",
        title: gt`Attachment limit reached`,
        description: gt`Only ${{ count: remainingSlots }} more files could be added (maximum ${{ max: MAX_ATTACHMENTS }}).`,
      });
    }
    const generation = uploadGenerationRef.current;
    const accepted: Array<{ readonly file: File; readonly trimmedName: string }> = [];
    let totalBytes =
      currentAttachments.reduce((sum, item) => sum + item.size, 0) + inFlightBytesRef.current;
    for (const file of files.slice(0, remainingSlots)) {
      const trimmedName = file.name.trim();
      if (
        trimmedName.length === 0 ||
        trimmedName.length > 255 ||
        !SAFE_ATTACHMENT_NAME.test(trimmedName)
      ) {
        toastManager.add({
          type: "error",
          title: gt`Invalid file name`,
          description: file.name,
        });
        continue;
      }
      if (file.size === 0) {
        toastManager.add({
          type: "error",
          title: gt`Empty file skipped`,
          description: file.name,
        });
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        toastManager.add({
          type: "error",
          title: gt`File too large`,
          description: gt`${{ name: file.name }} exceeds the 25 MB limit.`,
        });
        continue;
      }
      if (totalBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
        toastManager.add({
          type: "error",
          title: gt`Total attachment size exceeded`,
          description: gt`${{ name: file.name }} exceeds the 50 MB total upload limit.`,
        });
        continue;
      }
      totalBytes += file.size;
      accepted.push({ file, trimmedName });
    }
    if (accepted.length === 0) return;
    const reservedBytes = accepted.reduce((sum, item) => sum + item.file.size, 0);
    inFlightSlotsRef.current += accepted.length;
    inFlightBytesRef.current += reservedBytes;
    setReadingFilesCount((count) => count + 1);
    const releaseReservation = () => {
      if (uploadGenerationRef.current === generation) {
        inFlightSlotsRef.current = Math.max(0, inFlightSlotsRef.current - accepted.length);
        inFlightBytesRef.current = Math.max(0, inFlightBytesRef.current - reservedBytes);
      }
      setReadingFilesCount((count) => Math.max(0, count - 1));
    };
    const next: PendingFogBugzAttachment[] = [];
    for (const { file, trimmedName } of accepted) {
      const contentBase64 = await readFileAsBase64(file).catch(() => null);
      if (uploadGenerationRef.current !== generation) {
        for (const pending of next) revokePreviewUrl(pending.previewUrl);
        releaseReservation();
        return;
      }
      if (!contentBase64) {
        toastManager.add({
          type: "error",
          title: gt`Could not read file`,
          description: file.name,
        });
        continue;
      }
      const rawMime = file.type.trim();
      const mimeType =
        rawMime.length > 0 && rawMime.length <= 255 ? rawMime : "application/octet-stream";
      const previewUrl = createPendingImagePreviewUrl(file, trimmedName);
      if (previewUrl) ownedPreviewUrlsRef.current.add(previewUrl);
      next.push({
        id: `att-${++attachmentSeq.current}`,
        name: trimmedName,
        mimeType,
        contentBase64,
        size: file.size,
        ...(previewUrl ? { previewUrl } : {}),
      });
    }
    releaseReservation();
    if (next.length > 0 && uploadGenerationRef.current === generation) {
      const merged = [...latestAttachmentsRef.current];
      let currentTotalBytes = merged.reduce((sum, item) => sum + item.size, 0);
      let skippedByConcurrentLimit = false;
      for (const candidate of next) {
        if (
          merged.length >= MAX_ATTACHMENTS ||
          currentTotalBytes + candidate.size > MAX_TOTAL_ATTACHMENT_BYTES
        ) {
          revokePreviewUrl(candidate.previewUrl);
          skippedByConcurrentLimit = true;
          continue;
        }
        merged.push(candidate);
        currentTotalBytes += candidate.size;
      }
      updateAttachments(merged);
      if (skippedByConcurrentLimit) {
        toastManager.add({
          type: "error",
          title: gt`Attachment limit reached`,
          description: gt`Some files were skipped to stay within upload limits.`,
        });
      }
    }
  };

  const stagePastedImages = async (
    inputFiles: ReadonlyArray<File>,
    selectionStart: number,
    selectionEnd: number,
    timestamp: number,
  ) => {
    if (inputFiles.length === 0 || commentControlsLocked || speech.freezesEditor) return;
    const currentAttachments = latestAttachmentsRef.current;
    const remainingSlots = MAX_ATTACHMENTS - (currentAttachments.length + inFlightSlotsRef.current);
    if (remainingSlots <= 0) {
      toastManager.add({
        type: "error",
        title: gt`Attachment limit reached`,
        description: gt`At most ${{ count: MAX_ATTACHMENTS }} files can be attached per update.`,
      });
      return;
    }
    if (inputFiles.length > remainingSlots) {
      toastManager.add({
        type: "error",
        title: gt`Attachment limit reached`,
        description: gt`Only ${{ count: remainingSlots }} more files could be added (maximum ${{ max: MAX_ATTACHMENTS }}).`,
      });
    }
    const takenLower = new Set<string>([
      ...currentAttachments.map((item) => item.name.toLowerCase()),
      ...inFlightNamesRef.current,
    ]);
    let totalBytes =
      currentAttachments.reduce((sum, item) => sum + item.size, 0) + inFlightBytesRef.current;
    const prepared: Array<{
      readonly file: File;
      readonly fileName: string;
      readonly markdown: string;
      readonly placeholderToken: string;
    }> = [];
    for (const file of inputFiles.slice(0, remainingSlots)) {
      if (file.size === 0) {
        toastManager.add({
          type: "error",
          title: gt`Empty file skipped`,
          description: file.name || gt`Pasted image`,
        });
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        toastManager.add({
          type: "error",
          title: gt`File too large`,
          description: gt`${{ name: file.name || gt`Pasted image` }} exceeds the 25 MB limit.`,
        });
        continue;
      }
      if (totalBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
        toastManager.add({
          type: "error",
          title: gt`Total attachment size exceeded`,
          description: gt`${{ name: file.name || gt`Pasted image` }} exceeds the 50 MB total upload limit.`,
        });
        continue;
      }
      const fileName = buildInlineImageFileName(file, takenLower, timestamp);
      if (!fileName || fileName.length > 255 || !SAFE_ATTACHMENT_NAME.test(fileName)) {
        toastManager.add({
          type: "error",
          title: gt`Invalid file name`,
          description: file.name || gt`Pasted image`,
        });
        continue;
      }
      const altText = fileName.replace(/\.[^/.]+$/, "");
      const markdown = `![${altText}](${fileName})`;
      const placeholderToken = `[Uploading ${fileName}… (${++attachmentSeq.current})]`;
      totalBytes += file.size;
      prepared.push({ file, fileName, markdown, placeholderToken });
    }
    if (prepared.length === 0) return;

    const currentText = latestBodyRef.current;
    const start = Math.max(0, Math.min(selectionStart, currentText.length));
    const end = Math.max(start, Math.min(selectionEnd, currentText.length));
    const insertedPlaceholders = prepared.map((item) => item.placeholderToken).join("\n");
    const insertedMarkdown = prepared.map((item) => item.markdown).join("\n");
    const baseLength = currentText.length - (end - start);
    if (
      baseLength + insertedPlaceholders.length > MAX_COMMENT_LENGTH ||
      baseLength + insertedMarkdown.length > MAX_COMMENT_LENGTH
    ) {
      toastManager.add({
        type: "error",
        title: gt`Comment too long`,
        description: gt`Remove some text before pasting another image.`,
      });
      return;
    }

    // Reserve exact cursor slot synchronously so typing during async file read keeps placement intact.
    updateBody(currentText.slice(0, start) + insertedPlaceholders + currentText.slice(end));
    const initialCaret = start + insertedPlaceholders.length;
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el || document.activeElement !== el) return;
      el.setSelectionRange(initialCaret, initialCaret);
    });

    const generation = uploadGenerationRef.current;
    const reservedBytes = prepared.reduce((sum, item) => sum + item.file.size, 0);
    inFlightSlotsRef.current += prepared.length;
    inFlightBytesRef.current += reservedBytes;
    for (const item of prepared) {
      inFlightNamesRef.current.add(item.fileName.toLowerCase());
    }
    setReadingFilesCount((count) => count + 1);
    const replaceToken = (token: string, replacement: string): boolean => {
      const latest = latestBodyRef.current;
      const index = latest.indexOf(token);
      if (index === -1) return false;
      const el = textareaRef.current;
      const caretBefore =
        el && document.activeElement === el
          ? { start: el.selectionStart, end: el.selectionEnd }
          : null;
      const nextText = latest.slice(0, index) + replacement + latest.slice(index + token.length);
      updateBody(nextText);
      if (caretBefore) {
        const delta = replacement.length - token.length;
        const nextStart =
          caretBefore.start >= index + token.length
            ? caretBefore.start + delta
            : caretBefore.start > index
              ? index + replacement.length
              : caretBefore.start;
        const nextEnd =
          caretBefore.end >= index + token.length
            ? caretBefore.end + delta
            : caretBefore.end > index
              ? index + replacement.length
              : caretBefore.end;
        window.requestAnimationFrame(() => {
          const targetEl = textareaRef.current;
          if (!targetEl || document.activeElement !== targetEl) return;
          targetEl.setSelectionRange(nextStart, nextEnd);
        });
      }
      return true;
    };
    const releaseReservation = () => {
      if (uploadGenerationRef.current === generation) {
        inFlightSlotsRef.current = Math.max(0, inFlightSlotsRef.current - prepared.length);
        inFlightBytesRef.current = Math.max(0, inFlightBytesRef.current - reservedBytes);
        for (const item of prepared) {
          inFlightNamesRef.current.delete(item.fileName.toLowerCase());
        }
      }
      setReadingFilesCount((count) => Math.max(0, count - 1));
    };
    for (const item of prepared) {
      const contentBase64 = await readFileAsBase64(item.file).catch(() => null);
      if (uploadGenerationRef.current !== generation) {
        releaseReservation();
        return;
      }
      if (!contentBase64) {
        replaceToken(item.placeholderToken, "");
        toastManager.add({
          type: "error",
          title: gt`Could not read file`,
          description: item.fileName,
        });
        continue;
      }
      if (!latestBodyRef.current.includes(item.placeholderToken)) {
        continue;
      }
      const merged = latestAttachmentsRef.current;
      const usedBytes = merged.reduce((sum, existing) => sum + existing.size, 0);
      if (
        merged.length >= MAX_ATTACHMENTS ||
        usedBytes + item.file.size > MAX_TOTAL_ATTACHMENT_BYTES
      ) {
        replaceToken(item.placeholderToken, "");
        toastManager.add({
          type: "error",
          title: gt`Attachment limit reached`,
          description: gt`Some files were skipped to stay within upload limits.`,
        });
        continue;
      }
      const rawMime = item.file.type.trim();
      const mimeType =
        rawMime.length > 0 && rawMime.length <= 255 ? rawMime : "application/octet-stream";
      const previewUrl = createPendingImagePreviewUrl(item.file, item.fileName);
      if (previewUrl) ownedPreviewUrlsRef.current.add(previewUrl);
      replaceToken(item.placeholderToken, item.markdown);
      updateAttachments([
        ...merged,
        {
          id: `att-${++attachmentSeq.current}`,
          name: item.fileName,
          mimeType,
          contentBase64,
          size: item.file.size,
          inlineImage: true,
          ...(previewUrl ? { previewUrl } : {}),
        },
      ]);
    }
    releaseReservation();
  };

  useImperativeHandle(ref, () => ({
    addFiles: (files) => {
      void stageFiles(files);
    },
  }));

  const handleTextareaPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (commentControlsLocked || speech.freezesEditor || !event.clipboardData) return;
    const { files, folders, unreadyImages } = splitTransferredFiles(event.clipboardData);
    if (unreadyImages > 0 && files.length === 0 && folders.length === 0) {
      event.preventDefault();
      toastManager.add({
        type: "error",
        title: gt`The pasted image has not finished copying. Paste again in a moment.`,
      });
      return;
    }
    if (files.length === 0 && folders.length === 0) return;
    const plainText = event.clipboardData.getData("text/plain");
    const html = event.clipboardData.getData("text/html");
    if (plainText.trim().length > 0 && !isHtmlOnlyImage(html)) return;

    event.preventDefault();
    if (folders.length > 0) {
      toastManager.add({
        type: "error",
        title: gt`Folders cannot be attached`,
        description: gt`Select or drop individual files instead.`,
      });
    }
    const inlineImages: File[] = [];
    const otherFiles: File[] = [];
    for (const file of files) {
      const trimmedType = file.type.trim();
      if (
        inlineImageExtension(file) !== null &&
        (trimmedType === "" || /^image\//i.test(trimmedType))
      ) {
        inlineImages.push(file);
      } else {
        otherFiles.push(file);
      }
    }
    if (otherFiles.length > 0) {
      void stageFiles(otherFiles);
    }
    if (inlineImages.length > 0) {
      const textarea = event.currentTarget;
      void stagePastedImages(
        inlineImages,
        textarea.selectionStart ?? latestBodyRef.current.length,
        textarea.selectionEnd ?? latestBodyRef.current.length,
        currentTimestampMs(),
      );
    }
  };

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    await stageFiles(Array.from(fileList));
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
      ? gt`Submit the staged changes below`
      : stagedChips.length > 0
        ? gt`Optional comment for the staged changes…`
        : gt`Leave a comment`);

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
                        aria-label={gt`Remove ${{ label: chip.label }}`}
                        onClick={chip.onRemove}
                      >
                        <XIcon aria-hidden />
                      </ContextChipAction>
                    </ContextChip>
                  </SharedTooltipTrigger>
                ))}
                {visibleAttachments.map((attachment) => {
                  const attachmentLabel = `${attachment.name} (${formatFileSize(attachment.size)})`;
                  const removeAttachment = () => {
                    updateAttachments(
                      latestAttachmentsRef.current.filter((item) => item.id !== attachment.id),
                    );
                    if (attachment.inlineImage) {
                      updateBody(stripInlineImageMarkdown(latestBodyRef.current, attachment.name));
                    }
                  };
                  if (attachment.previewUrl) {
                    const previewSrc = attachment.previewUrl;
                    return (
                      <SharedTooltipTrigger
                        key={attachment.id}
                        label={attachmentLabel}
                        render={
                          <span className="inline-flex h-11 max-w-full items-center gap-2 rounded-md border border-border/75 bg-muted/45 py-1 pr-2 pl-1" />
                        }
                      >
                        {onImageExpand ? (
                          <button
                            type="button"
                            aria-label={gt`Preview ${{ name: attachment.name }}`}
                            onClick={() =>
                              onImageExpand({
                                images: [
                                  {
                                    src: previewSrc,
                                    name: attachment.name,
                                    mimeType: attachment.mimeType,
                                  },
                                ],
                                index: 0,
                              })
                            }
                            className="size-8 shrink-0 cursor-zoom-in overflow-hidden rounded-xs border border-border/60 bg-background focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            <img
                              src={previewSrc}
                              alt={attachment.name}
                              draggable={false}
                              className="size-full object-cover"
                            />
                          </button>
                        ) : (
                          <span className="size-8 shrink-0 overflow-hidden rounded-xs border border-border/60 bg-background">
                            <img
                              src={previewSrc}
                              alt={attachment.name}
                              draggable={false}
                              className="size-full object-cover"
                            />
                          </span>
                        )}
                        <span className="max-w-44 min-w-0 truncate text-xs text-foreground">
                          {attachmentLabel}
                        </span>
                        <button
                          type="button"
                          disabled={locked}
                          aria-label={gt`Remove attachment ${{ name: attachment.name }}`}
                          onClick={removeAttachment}
                          className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                        >
                          <XIcon aria-hidden className="size-3" />
                        </button>
                      </SharedTooltipTrigger>
                    );
                  }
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
                          aria-label={gt`Remove attachment ${{ name: attachment.name }}`}
                          onClick={removeAttachment}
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
                onChange={updateBody}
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
                    caseAttachments={caseAttachments}
                    pendingAttachments={visibleAttachments}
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
                ref={textareaRef}
                rows={2}
                maxLength={MAX_COMMENT_LENGTH}
                className="field-sizing-content max-h-64 min-h-[2lh] w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-base text-foreground outline-none wrap-anywhere placeholder:text-muted-foreground/70 disabled:opacity-64 sm:text-sm"
                aria-label={gt`Add a comment`}
                placeholder={placeholder}
                value={body}
                disabled={commentControlsLocked}
                readOnly={speech.freezesEditor}
                onChange={(event) => updateBody(event.target.value)}
                onPaste={handleTextareaPaste}
              />
            )}

            <input
              ref={fileInputRef}
              type="file"
              multiple
              disabled={commentControlsLocked}
              className="hidden"
              aria-label={gt`Attach files`}
              onChange={(event) => void handleFilesSelected(event.target.files)}
            />

            <div className="flex flex-wrap items-center gap-2 px-2.5 pb-2.5">
              <div className="flex items-center gap-1">
                <SharedTooltipTrigger
                  label={gt`Attach files`}
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={commentControlsLocked}
                      aria-label={gt`Attach files`}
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
                        ? gt`Additional notifications are disabled while email notifications are suppressed`
                        : null
                    }
                    onToggle={onToggleNotify}
                  />
                )}
                <SharedTooltipTrigger
                  label={showToolbar ? gt`Hide formatting toolbar` : gt`Show formatting toolbar`}
                  render={
                    <Button
                      type="button"
                      variant={showToolbar && canComment ? "secondary" : "ghost"}
                      size="icon-sm"
                      disabled={commentControlsLocked}
                      aria-label={gt`Toggle formatting toolbar`}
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
                        ? gt`Internal entry (MGGM only)`
                        : gt`Internal entry (currently public)`)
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
                      aria-label={gt`Internal`}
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
                        ? gt`No email notifications will be sent`
                        : gt`Suppress email notifications`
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
                      aria-label={gt`No email`}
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
                      ? gt`Saving changes`
                      : stagedChips.length > 0
                        ? gt`Submit changes`
                        : gt`Comment`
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

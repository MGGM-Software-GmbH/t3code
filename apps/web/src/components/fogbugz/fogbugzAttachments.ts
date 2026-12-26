import { FOGBUGZ_ATTACHMENT_ASSET, type AssetResource } from "@t3tools/contracts/assets";
import { type FogBugzCaseEventAttachment } from "@t3tools/contracts/fogbugz";

const SAFE_RASTER_IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|bmp|webp|avif)$/i;
const DOCUMENT_OR_SCRIPT_EXTENSION = /\.(?:html?|xhtml|svgz?|xml|m?js|cjs)$/i;
const SAFE_RASTER_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/bmp",
  "image/webp",
  "image/avif",
]);
const ATTACHMENT_SCHEME_PATTERN = /^attachment:([1-9]\d{0,9})$/i;
const POSITIVE_INT32_PATTERN = /^[1-9]\d{0,9}$/;
const ALLOWED_DOWNLOAD_PG_TYPES = new Set([
  "pgFile",
  "pgDBAttachment",
  "pgWikiAttachment",
  "pgAttachment",
]);

export type FogBugzAttachmentAssetResource = Extract<
  AssetResource,
  { readonly _tag: typeof FOGBUGZ_ATTACHMENT_ASSET }
>;

export interface PendingFogBugzPreviewAttachment {
  readonly name: string;
  readonly mimeType: string;
  readonly previewUrl?: string | undefined;
}

export type ResolvedFogBugzMarkdownImage =
  | {
      readonly kind: "pending";
      readonly previewUrl: string;
      readonly fileName: string;
    }
  | {
      readonly kind: "remote-image";
      readonly attachment: FogBugzCaseEventAttachment;
    }
  | {
      readonly kind: "remote-download";
      readonly attachment: FogBugzCaseEventAttachment;
    };

export function isInlineDisplayableImageFileName(fileName: string): boolean {
  const trimmed = fileName.trim();
  if (!trimmed || DOCUMENT_OR_SCRIPT_EXTENSION.test(trimmed)) return false;
  return SAFE_RASTER_IMAGE_EXTENSION.test(trimmed);
}

function isSafePendingRasterImage(attachment: {
  readonly name: string;
  readonly mimeType: string;
}): boolean {
  const name = attachment.name.trim();
  if (!name || DOCUMENT_OR_SCRIPT_EXTENSION.test(name)) return false;
  const mime = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (SAFE_RASTER_IMAGE_MIME_TYPES.has(mime)) return true;
  return (
    (mime === "" || mime === "application/octet-stream") && SAFE_RASTER_IMAGE_EXTENSION.test(name)
  );
}

export function createPendingImagePreviewUrl(file: File, fileName: string): string | undefined {
  if (!isSafePendingRasterImage({ name: fileName, mimeType: file.type })) return undefined;
  if (typeof URL.createObjectURL !== "function") return undefined;
  return URL.createObjectURL(file);
}

function parsePositiveInt32(raw: string | null | undefined): number | undefined {
  if (!raw || !POSITIVE_INT32_PATTERN.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 0x7fff_ffff ? parsed : undefined;
}

function extractFogBugzAttachmentId(attachment: FogBugzCaseEventAttachment): number | undefined {
  if (attachment.attachmentId !== undefined) return attachment.attachmentId;
  try {
    const parsed = new URL(attachment.url.replaceAll("&amp;", "&"));
    return parsePositiveInt32(parsed.searchParams.get("ixAttachment"));
  } catch {
    return undefined;
  }
}

export function fogbugzAttachmentAssetResource(
  attachment: FogBugzCaseEventAttachment,
  disposition: "inline" | "attachment",
): FogBugzAttachmentAssetResource {
  const trimmedName = attachment.fileName.trim().slice(0, 255);
  return {
    _tag: FOGBUGZ_ATTACHMENT_ASSET,
    url: attachment.url.replaceAll("&amp;", "&"),
    ...(trimmedName.length > 0 ? { fileName: trimmedName } : {}),
    disposition,
  };
}

function safeDecodeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeBareFileTarget(raw: string): string | null {
  let cleaned = raw.trim();
  if (cleaned.startsWith("<") && cleaned.endsWith(">")) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  cleaned = cleaned.split("#", 1)[0]?.trim() ?? "";
  if (cleaned.startsWith("./")) cleaned = cleaned.slice(2);
  if (!cleaned || cleaned.includes(":") || cleaned.includes("/") || cleaned.includes("\\")) {
    return null;
  }
  if (cleaned === "." || cleaned === "..") return null;
  return cleaned;
}

function fileNameMatches(target: string, candidateName: string): boolean {
  const lowerCandidate = candidateName.trim().toLowerCase();
  if (!lowerCandidate) return false;
  if (target.toLowerCase() === lowerCandidate) return true;
  return safeDecodeUriComponent(target).toLowerCase() === lowerCandidate;
}

function parseSameOriginDownloadUrl(
  src: string,
  baseUrl: string,
): { readonly url: string; readonly attachmentId?: number; readonly fileName?: string } | null {
  try {
    const base = new URL(baseUrl);
    if (base.protocol !== "http:" && base.protocol !== "https:") return null;
    const parsed = new URL(src.trim().replaceAll("&amp;", "&"), base);
    const downloadPath = new URL("default.asp", base).pathname;
    if (
      parsed.origin !== base.origin ||
      parsed.pathname !== downloadPath ||
      parsed.searchParams.get("pg") !== "pgDownload"
    ) {
      return null;
    }
    const pgType = parsed.searchParams.get("pgType");
    if (!pgType || !ALLOWED_DOWNLOAD_PG_TYPES.has(pgType)) return null;
    const attachmentId = parsePositiveInt32(parsed.searchParams.get("ixAttachment"));
    const fileName = parsed.searchParams.get("sFileName")?.trim() || undefined;
    parsed.searchParams.delete("token");
    parsed.searchParams.delete("sTicket");
    return {
      url: parsed.href,
      ...(attachmentId !== undefined ? { attachmentId } : {}),
      ...(fileName !== undefined ? { fileName } : {}),
    };
  } catch {
    return null;
  }
}

function findAttachmentById(
  id: number,
  eventAttachments: ReadonlyArray<FogBugzCaseEventAttachment>,
  caseAttachments: ReadonlyArray<FogBugzCaseEventAttachment>,
): FogBugzCaseEventAttachment | undefined {
  return (
    eventAttachments.find((item) => extractFogBugzAttachmentId(item) === id) ??
    caseAttachments.find((item) => extractFogBugzAttachmentId(item) === id)
  );
}

function findAttachmentByFileName(
  target: string,
  eventAttachments: ReadonlyArray<FogBugzCaseEventAttachment>,
  caseAttachments: ReadonlyArray<FogBugzCaseEventAttachment>,
): FogBugzCaseEventAttachment | undefined {
  return (
    eventAttachments.find((item) => fileNameMatches(target, item.fileName)) ??
    caseAttachments.find((item) => fileNameMatches(target, item.fileName))
  );
}

export function resolveFogBugzMarkdownImage(
  src: string,
  options: {
    readonly baseUrl: string;
    readonly eventAttachments?: ReadonlyArray<FogBugzCaseEventAttachment> | undefined;
    readonly caseAttachments?: ReadonlyArray<FogBugzCaseEventAttachment> | undefined;
    readonly pendingAttachments?: ReadonlyArray<PendingFogBugzPreviewAttachment> | undefined;
  },
): ResolvedFogBugzMarkdownImage | null {
  const trimmed = src.trim();
  if (!trimmed) return null;
  const eventAttachments = options.eventAttachments ?? [];
  const caseAttachments = options.caseAttachments ?? [];
  const pendingAttachments = options.pendingAttachments ?? [];

  const schemeMatch = ATTACHMENT_SCHEME_PATTERN.exec(trimmed);
  if (schemeMatch) {
    const attachmentId = parsePositiveInt32(schemeMatch[1]);
    if (attachmentId === undefined) return null;
    const matched = findAttachmentById(attachmentId, eventAttachments, caseAttachments);
    if (!matched) return null;
    return isInlineDisplayableImageFileName(matched.fileName)
      ? { kind: "remote-image", attachment: matched }
      : { kind: "remote-download", attachment: matched };
  }

  const bareTarget = normalizeBareFileTarget(trimmed);
  if (bareTarget !== null) {
    const pending = pendingAttachments.find((item) => fileNameMatches(bareTarget, item.name));
    if (pending) {
      if (pending.previewUrl && isSafePendingRasterImage(pending)) {
        return { kind: "pending", previewUrl: pending.previewUrl, fileName: pending.name };
      }
      return null;
    }
    const matched = findAttachmentByFileName(bareTarget, eventAttachments, caseAttachments);
    if (!matched) return null;
    return isInlineDisplayableImageFileName(matched.fileName)
      ? { kind: "remote-image", attachment: matched }
      : { kind: "remote-download", attachment: matched };
  }

  if (/^https?:\/\//i.test(trimmed) || /^\/?default\.asp\?/i.test(trimmed)) {
    const parsed = parseSameOriginDownloadUrl(trimmed, options.baseUrl);
    if (!parsed) return null;
    const matched =
      (parsed.attachmentId !== undefined
        ? findAttachmentById(parsed.attachmentId, eventAttachments, caseAttachments)
        : undefined) ??
      (parsed.fileName
        ? findAttachmentByFileName(parsed.fileName, eventAttachments, caseAttachments)
        : undefined) ??
      (parsed.fileName
        ? ({
            fileName: parsed.fileName,
            url: parsed.url,
            ...(parsed.attachmentId !== undefined ? { attachmentId: parsed.attachmentId } : {}),
          } satisfies FogBugzCaseEventAttachment)
        : undefined);
    if (!matched) return null;
    return isInlineDisplayableImageFileName(matched.fileName)
      ? { kind: "remote-image", attachment: matched }
      : { kind: "remote-download", attachment: matched };
  }

  return null;
}

function stripMarkdownCode(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLength = 0;

  for (const line of lines) {
    const trimmedStart = line.replace(/^[ \t]{0,3}/, "");
    if (fenceChar === null) {
      const openMatch = /^(`{3,}|~{3,})/.exec(trimmedStart);
      if (openMatch) {
        const marker = openMatch[1]!;
        const markerChar = marker[0] as "`" | "~";
        // Backtick info strings cannot contain backticks in CommonMark.
        if (markerChar === "~" || !trimmedStart.slice(marker.length).includes("`")) {
          fenceChar = markerChar;
          fenceLength = marker.length;
          continue;
        }
      }
      kept.push(line);
    } else {
      const closePattern = fenceChar === "`" ? /^`+[ \t]*$/ : /^~+[ \t]*$/;
      const runLength = trimmedStart.match(fenceChar === "`" ? /^`+/ : /^~+/)?.[0].length ?? 0;
      if (closePattern.test(trimmedStart) && runLength >= fenceLength) {
        fenceChar = null;
        fenceLength = 0;
      }
    }
  }

  const withoutFences = kept.join("\n");
  let output = "";
  let index = 0;
  while (index < withoutFences.length) {
    if (withoutFences[index] === "`") {
      let runEnd = index;
      while (runEnd < withoutFences.length && withoutFences[runEnd] === "`") {
        runEnd += 1;
      }
      const tickRun = withoutFences.slice(index, runEnd);
      const closeIndex = withoutFences.indexOf(tickRun, runEnd);
      if (closeIndex !== -1) {
        index = closeIndex + tickRun.length;
        output += " ";
        continue;
      }
      output += tickRun;
      index = runEnd;
      continue;
    }
    output += withoutFences[index];
    index += 1;
  }
  return output;
}

function extractInlineImageTargets(markdown: string): ReadonlyArray<string> {
  const cleaned = stripMarkdownCode(markdown);
  const targets: string[] = [];
  let index = 0;
  while (index < cleaned.length) {
    const bang = cleaned.indexOf("![", index);
    if (bang === -1) break;
    if (bang > 0 && cleaned[bang - 1] === "\\") {
      index = bang + 2;
      continue;
    }
    let cursor = bang + 2;
    let bracketDepth = 1;
    while (cursor < cleaned.length && bracketDepth > 0) {
      const ch = cleaned[cursor];
      if (ch === "\\") {
        cursor += 2;
        continue;
      }
      if (ch === "[") bracketDepth += 1;
      else if (ch === "]") bracketDepth -= 1;
      cursor += 1;
    }
    if (bracketDepth !== 0 || cleaned[cursor] !== "(") {
      index = bang + 2;
      continue;
    }
    cursor += 1;
    while (cursor < cleaned.length && (cleaned[cursor] === " " || cleaned[cursor] === "\t")) {
      cursor += 1;
    }
    if (cursor >= cleaned.length) break;
    if (cleaned[cursor] === "<") {
      const angleEnd = cleaned.indexOf(">", cursor + 1);
      if (angleEnd === -1) {
        index = cursor + 1;
        continue;
      }
      targets.push(cleaned.slice(cursor + 1, angleEnd).trim());
      index = angleEnd + 1;
      continue;
    }
    const targetStart = cursor;
    let parenDepth = 0;
    while (cursor < cleaned.length) {
      const ch = cleaned[cursor]!;
      if (ch === "\\") {
        cursor += 2;
        continue;
      }
      if (ch === "(") {
        parenDepth += 1;
      } else if (ch === ")") {
        if (parenDepth === 0) break;
        parenDepth -= 1;
      } else if (/\s/.test(ch)) {
        break;
      }
      cursor += 1;
    }
    const rawTarget = cleaned.slice(targetStart, cursor).trim();
    if (rawTarget) targets.push(rawTarget);
    index = cursor + 1;
  }
  return targets;
}

/**
 * Mirrors FogBugz `dlgBugEditing.was` duplicate suppression: only safe raster images that actually
 * render inline in the event body are omitted from the bottom attachment strip.
 */
export function isAttachmentReferencedInline(
  markdownText: string,
  attachment: FogBugzCaseEventAttachment,
  baseUrl: string,
): boolean {
  if (!markdownText || !isInlineDisplayableImageFileName(attachment.fileName)) return false;
  const attachmentId = extractFogBugzAttachmentId(attachment);
  const targets = extractInlineImageTargets(markdownText);
  for (const rawTarget of targets) {
    const schemeMatch = ATTACHMENT_SCHEME_PATTERN.exec(rawTarget);
    if (schemeMatch) {
      if (attachmentId !== undefined && parsePositiveInt32(schemeMatch[1]) === attachmentId) {
        return true;
      }
      continue;
    }
    const bare = normalizeBareFileTarget(rawTarget);
    if (bare !== null && fileNameMatches(bare, attachment.fileName)) {
      return true;
    }
    if (/^https?:\/\//i.test(rawTarget) || /^\/?default\.asp\?/i.test(rawTarget)) {
      const parsed = parseSameOriginDownloadUrl(rawTarget, baseUrl);
      if (parsed && attachmentId !== undefined && parsed.attachmentId === attachmentId) {
        return true;
      }
    }
  }
  return false;
}

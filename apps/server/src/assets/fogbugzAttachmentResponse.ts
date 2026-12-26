import * as Effect from "effect/Effect";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { FogBugzService } from "../fogbugz/FogBugzService.ts";

const NO_STORE = "private, no-store";
const SANDBOX_CSP = "default-src 'none'; sandbox";
const DOWNLOAD_MIME_TYPE_PATTERN = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/;
const DOCUMENT_OR_SCRIPT_MIME_PATTERN =
  /^(?:text\/html|application\/xhtml\+xml)$|(?:\/xml(?:$|-)|\+xml$)|(?:javascript|ecmascript)/i;
const DOCUMENT_OR_SCRIPT_EXTENSION_PATTERN = /\.(?:html?|xhtml|svgz?|xml|m?js|cjs)$/i;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const GIF87_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const;
const GIF89_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;

function startsWithBytes(bytes: Uint8Array, signature: ReadonlyArray<number>, offset = 0): boolean {
  if (bytes.byteLength < offset + signature.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[offset + index] !== signature[index]) return false;
  }
  return true;
}

function detectSafeRasterImageMime(bytes: Uint8Array): string | null {
  if (startsWithBytes(bytes, PNG_SIGNATURE)) return "image/png";
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (startsWithBytes(bytes, GIF87_SIGNATURE) || startsWithBytes(bytes, GIF89_SIGNATURE)) {
    return "image/gif";
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp";
  }
  if (
    bytes.byteLength >= 12 &&
    startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46], 0) &&
    startsWithBytes(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "image/webp";
  }
  if (
    bytes.byteLength >= 12 &&
    startsWithBytes(bytes, [0x66, 0x74, 0x79, 0x70], 4) &&
    (startsWithBytes(bytes, [0x61, 0x76, 0x69, 0x66], 8) ||
      startsWithBytes(bytes, [0x61, 0x76, 0x69, 0x73], 8))
  ) {
    return "image/avif";
  }
  return null;
}

function buildContentDisposition(kind: "inline" | "attachment", fileName?: string): string {
  if (!fileName) return kind;
  const sanitized = fileName.toWellFormed().replace(/[\p{Cc}"\\/]/gu, "_");
  if (!sanitized) return kind;
  const asciiFallback = sanitized.replace(/[^\u0020-\u007e]/g, "_");
  const needsExtended = asciiFallback !== sanitized;
  const extendedName = encodeURIComponent(sanitized).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${asciiFallback}"${
    needsExtended ? `; filename*=UTF-8''${extendedName}` : ""
  }`;
}

function resolveSafeDownloadMime(upstreamContentType: string, fileName?: string): string {
  const upstreamBase = upstreamContentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const candidate =
    upstreamBase && upstreamBase !== "application/octet-stream"
      ? upstreamBase
      : fileName
        ? Option.getOrElse(Mime.getType(fileName), () => "application/octet-stream").toLowerCase()
        : "application/octet-stream";
  if (
    !DOWNLOAD_MIME_TYPE_PATTERN.test(candidate) ||
    DOCUMENT_OR_SCRIPT_MIME_PATTERN.test(candidate)
  ) {
    return "application/octet-stream";
  }
  return candidate;
}

export const fogbugzAttachmentResponse = Effect.fn(
  "FogBugzAttachmentResponse.fogbugzAttachmentResponse",
)(function* (asset: {
  readonly url: string;
  readonly fileName?: string;
  readonly disposition: "inline" | "attachment";
}) {
  const baseHeaders: Record<string, string> = {
    "cache-control": NO_STORE,
    "x-content-type-options": "nosniff",
    "content-security-policy": SANDBOX_CSP,
  };
  const fogbugz = yield* FogBugzService;
  const result = yield* fogbugz.downloadAttachment(asset.url).pipe(
    Effect.tapError((error) =>
      Effect.logWarning("Failed to fetch FogBugz attachment.", {
        host: URL.canParse(asset.url) ? new URL(asset.url).host : undefined,
        code: error.code,
      }),
    ),
    Effect.catchTags({
      FogBugzError: (error) =>
        Effect.succeed({
          kind:
            error.code === "authentication" || error.code === "connection_required"
              ? ("not_found" as const)
              : ("upstream_error" as const),
        }),
    }),
  );

  if (result.kind !== "ok") {
    const status =
      result.kind === "invalid"
        ? 400
        : result.kind === "not_found"
          ? 404
          : result.kind === "too_large"
            ? 413
            : 502;
    return HttpServerResponse.empty({ status, headers: baseHeaders });
  }

  const upstreamBase = result.contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const fileName = asset.fileName ?? result.fileName;
  const isDocumentType =
    DOCUMENT_OR_SCRIPT_MIME_PATTERN.test(upstreamBase) ||
    (fileName !== undefined && DOCUMENT_OR_SCRIPT_EXTENSION_PATTERN.test(fileName));
  const sniffedRasterMime =
    asset.disposition === "inline" && !isDocumentType
      ? detectSafeRasterImageMime(result.bytes)
      : null;

  if (sniffedRasterMime !== null) {
    return HttpServerResponse.uint8Array(result.bytes, {
      status: 200,
      contentType: sniffedRasterMime,
      headers: {
        ...baseHeaders,
        "content-disposition": buildContentDisposition("inline", fileName),
      },
    });
  }

  const downloadMime = resolveSafeDownloadMime(result.contentType, fileName);
  return HttpServerResponse.uint8Array(result.bytes, {
    status: 200,
    contentType: downloadMime,
    headers: {
      ...baseHeaders,
      "content-disposition": buildContentDisposition("attachment", fileName),
    },
  });
});

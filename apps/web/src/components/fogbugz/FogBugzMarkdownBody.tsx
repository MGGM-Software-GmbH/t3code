import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FogBugzCaseEventAttachment } from "@t3tools/contracts/fogbugz";
import { parseFogBugzCaseUrl } from "@t3tools/client-runtime/issue-links";

import type { MouseEvent } from "react";
import type { MarkdownExtensions } from "~/markdown/wordsHast";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import ChatMarkdown, {
  MarkdownImageResolverContext,
  type MarkdownResolvedImage,
} from "../ChatMarkdown";
import {
  fogbugzAttachmentAssetResource,
  resolveFogBugzMarkdownImage,
  type PendingFogBugzPreviewAttachment,
} from "./fogbugzAttachments";

const FOGBUGZ_MARKDOWN_EXTENSIONS: MarkdownExtensions = {
  highlight: true,
};

export function FogBugzMarkdownBody({
  text,
  baseUrl,
  environmentId,
  eventAttachments,
  caseAttachments,
  pendingAttachments,
  className,
  onOpenCase,
  onImageExpand,
}: {
  text: string;
  baseUrl: string;
  environmentId?: EnvironmentId | undefined;
  eventAttachments?: ReadonlyArray<FogBugzCaseEventAttachment> | undefined;
  caseAttachments?: ReadonlyArray<FogBugzCaseEventAttachment> | undefined;
  pendingAttachments?: ReadonlyArray<PendingFogBugzPreviewAttachment> | undefined;
  className?: string | undefined;
  onOpenCase?: ((caseId: number, eventId?: number) => void) | undefined;
  onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
}) {
  const handleLinkClick = (event: MouseEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      !onOpenCase ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const anchor = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[href]");
    if (!anchor) return;
    const parsed = parseFogBugzCaseUrl(anchor.href, baseUrl);
    if (!parsed) return;
    event.preventDefault();
    event.stopPropagation();
    onOpenCase(parsed.caseId, parsed.eventId);
  };

  const resolveImage = (src: string): MarkdownResolvedImage | null => {
    const resolved = resolveFogBugzMarkdownImage(src, {
      baseUrl,
      eventAttachments,
      caseAttachments,
      pendingAttachments,
    });
    if (!resolved) return null;
    if (resolved.kind === "pending") {
      return {
        kind: "direct",
        src: resolved.previewUrl,
        fileName: resolved.fileName,
      };
    }
    if (!environmentId) return null;
    if (resolved.kind === "remote-image") {
      return {
        kind: "asset",
        environmentId,
        resource: fogbugzAttachmentAssetResource(resolved.attachment, "inline"),
        fileName: resolved.attachment.fileName,
      };
    }
    return {
      kind: "download",
      environmentId,
      resource: fogbugzAttachmentAssetResource(resolved.attachment, "attachment"),
      fileName: resolved.attachment.fileName,
    };
  };

  return (
    <div onClick={handleLinkClick} className={className}>
      <MarkdownImageResolverContext value={resolveImage}>
        <ChatMarkdown
          text={text}
          cwd={undefined}
          environmentId={environmentId}
          lineBreaks
          parseRawHtml={false}
          extensions={FOGBUGZ_MARKDOWN_EXTENSIONS}
          onImageExpand={onImageExpand}
        />
      </MarkdownImageResolverContext>
    </div>
  );
}

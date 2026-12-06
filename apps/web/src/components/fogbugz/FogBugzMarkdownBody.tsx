import { parseFogBugzCaseUrl } from "@t3tools/client-runtime/issue-links";
import type { EnvironmentId } from "@t3tools/contracts";
import type { MouseEvent } from "react";
import type { MarkdownExtensions } from "~/markdown/wordsHast";
import ChatMarkdown from "../ChatMarkdown";

const FOGBUGZ_MARKDOWN_EXTENSIONS: MarkdownExtensions = {
  highlight: true,
};

export function FogBugzMarkdownBody({
  text,
  baseUrl,
  environmentId,
  className,
  onOpenCase,
}: {
  text: string;
  baseUrl: string;
  environmentId?: EnvironmentId | undefined;
  className?: string | undefined;
  onOpenCase?: ((caseId: number, eventId?: number) => void) | undefined;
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

  return (
    <div onClick={handleLinkClick} className={className}>
      <ChatMarkdown
        text={text}
        cwd={undefined}
        environmentId={environmentId}
        lineBreaks
        parseRawHtml={false}
        extensions={FOGBUGZ_MARKDOWN_EXTENSIONS}
      />
    </div>
  );
}

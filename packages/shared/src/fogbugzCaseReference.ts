const MAX_FOGBUGZ_CASE_ID = 2_147_483_647;
const FENCED_CODE_BLOCK_RE =
  /(^|\r?\n)[ \t]*(`{3,}|~{3,})[^\r\n]*[\s\S]*?(?:\r?\n[ \t]*\2[ \t]*(?=\r?\n|$)|$)/g;
const INLINE_CODE_RE = /(`+)[\s\S]*?\1/g;
const MARKDOWN_LINK_RE = /\[([^\]\r\n]+)\]\((https?:\/\/[^\s)<>]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/gi;
const BARE_URL_RE = /https?:\/\/[^\s<>()[\]"']+/gi;
const TRAILING_URL_PUNCTUATION_RE = /[.,;:!?]+$/;
const CASE_KEYWORD_RE =
  /(?<![\p{L}\p{N}_/\\.-])(fogbugz(?:\s+(?:case|fall|ticket))?(?:\s*[-:#]\s*|\s+)|(?:fallnummer|fall-?nr\.?)(?:\s*[-:#]\s*|\s+)|(?:fall|case)(?:\s*[:#]\s*|\s+#?)|fb(?:\s*[-:#]\s*|\s*))([1-9]\d{0,9})(?![\p{L}\p{N}_]|\.\d)/giu;
const PLAIN_FALL_OR_CASE_RE = /^(?:fall|case)\s+$/i;
const NON_CASE_PHRASE_PREFIX_RE =
  /(?<![\p{L}\p{N}_])(?:auf\s+(?:jeden|keinen)|in\s+(?:jedem|keinem|diesem|jenem|einem|dem|welchem|manchem|any|this|that|each|every|no)|für\s+den|for\s+(?:the|this|that))\s+$/iu;

export interface FogBugzCaseLink {
  readonly caseId: number;
  readonly eventId?: number;
  readonly host: string;
}

export function parseFogBugzEventFragment(url: string | undefined): number | undefined {
  if (!url) return undefined;
  try {
    const hash = new URL(url).hash.replace(/^#/, "");
    const match = /^(?:BugEvent\.|bugevent_)?(\d+)$/i.exec(hash);
    if (!match) return undefined;
    const eventId = Number(match[1]);
    return Number.isSafeInteger(eventId) && eventId > 0 ? eventId : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Parses a FogBugz case link belonging to the connected `baseUrl` (default.asp?<id>,
 * default.asp?...&ixBug=<id>, or f/cases/<id>), rejecting other origins or path prefixes.
 */
export function parseFogBugzCaseUrl(url: string, baseUrl: string): FogBugzCaseLink | null {
  try {
    const target = new URL(url);
    const base = new URL(baseUrl);
    if (target.origin.toLowerCase() !== base.origin.toLowerCase()) return null;
    const basePrefix = base.pathname.replace(/\/*$/, "/");
    if (!target.pathname.toLowerCase().startsWith(basePrefix.toLowerCase())) return null;
    const relativePath = target.pathname.slice(basePrefix.length).replace(/^\/+/, "");

    let rawCaseId: string | null = null;
    if (/^default\.asp$/i.test(relativePath)) {
      const bareQuery = target.search.slice(1);
      const bareMatch = /^(\d+)$/.exec(bareQuery);
      if (bareMatch) {
        rawCaseId = bareMatch[1]!;
      } else {
        const pg = (target.searchParams.get("pg") ?? "").toLowerCase();
        if (!pg || pg === "pgeditbug") {
          const ixBug = target.searchParams.get("ixBug") ?? target.searchParams.get("ixbug");
          if (ixBug && /^\d+$/.test(ixBug)) rawCaseId = ixBug;
        }
      }
    } else {
      const fCasesMatch = /^f\/cases\/(\d+)(?:\/|$)/i.exec(relativePath);
      if (fCasesMatch) rawCaseId = fCasesMatch[1]!;
    }

    if (!rawCaseId) return null;
    const caseId = Number(rawCaseId);
    if (!Number.isSafeInteger(caseId) || caseId <= 0 || caseId > MAX_FOGBUGZ_CASE_ID) return null;
    const eventId = parseFogBugzEventFragment(url);
    return {
      caseId,
      ...(eventId !== undefined ? { eventId } : {}),
      host: `fogbugz:${baseUrl}`,
    };
  } catch {
    return null;
  }
}

function collectKeywordCaseIds(text: string, ids: Set<number>): void {
  for (const match of text.matchAll(CASE_KEYWORD_RE)) {
    const prefix = match[1]!;
    const rawId = match[2]!;
    const index = match.index ?? 0;
    if (
      PLAIN_FALL_OR_CASE_RE.test(prefix) &&
      NON_CASE_PHRASE_PREFIX_RE.test(text.slice(0, index))
    ) {
      continue;
    }
    const caseId = Number(rawId);
    if (Number.isSafeInteger(caseId) && caseId > 0 && caseId <= MAX_FOGBUGZ_CASE_ID) {
      ids.add(caseId);
    }
  }
}

/**
 * Returns the sole explicit FogBugz case number referenced in prompt prose outside code spans.
 * Returns null when no explicit reference is found or when multiple distinct case IDs appear.
 */
export function extractSingleFogBugzCaseId(text: string, baseUrl: string): number | null {
  const withoutCode = text.replace(FENCED_CODE_BLOCK_RE, " ").replace(INLINE_CODE_RE, " ");
  const ids = new Set<number>();

  // Strip all links after inspecting FogBugz targets so labels or paths to other hosts cannot match.
  const withoutMarkdownLinks = withoutCode.replace(
    MARKDOWN_LINK_RE,
    (_full, label: string, rawUrl: string) => {
      const parsed = parseFogBugzCaseUrl(rawUrl, baseUrl);
      if (parsed !== null) {
        ids.add(parsed.caseId);
        collectKeywordCaseIds(label, ids);
      }
      return " ";
    },
  );

  const prose = withoutMarkdownLinks.replace(BARE_URL_RE, (rawUrl) => {
    const cleaned = rawUrl.replace(TRAILING_URL_PUNCTUATION_RE, "");
    const parsed = parseFogBugzCaseUrl(cleaned, baseUrl);
    if (parsed !== null) {
      ids.add(parsed.caseId);
    }
    return " ";
  });

  collectKeywordCaseIds(prose, ids);
  if (ids.size !== 1) return null;
  return ids.values().next().value ?? null;
}

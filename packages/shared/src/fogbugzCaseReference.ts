const MAX_FOGBUGZ_CASE_ID = 2_147_483_647;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const INDENTED_CODE_LINE_RE = /^(?: {0,3}\t| {4})/;
const MARKDOWN_LINK_RE = /\[([^\]\r\n]+)\]\((https?:\/\/[^\s)<>]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/gi;
const BARE_URL_RE = /https?:\/\/[^\s<>()[\]"']+/gi;
const TRAILING_URL_PUNCTUATION_RE = /[.,;:!?]+$/;
const CASE_KEYWORD_RE =
  /(?<![\p{L}\p{N}_/\\.-])(fogbugz(?:\s+(?:case|fall|ticket))?(?:\s*[-:#]\s*|\s+)|(?:fallnummer|fall-?nr\.?)(?:\s*[-:#]\s*|\s+)|(?:fall|case)(?:\s*[:#]\s*|\s+#?)|fb(?:\s*[-:#]\s*|\s*))([1-9]\d{0,9})(?![\p{L}\p{N}_]|\.\d)/giu;
const CHAINED_CASE_ID_RE =
  /^\s*(?:,|\/|&|\bund\b|\band\b|\boder\b|\bor\b|\bbis\b|\bto\b|[-–—])\s*#?([1-9]\d{0,9})(?![\p{L}\p{N}_]|\.\d)/iu;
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

function isClosingFence(line: string, char: "`" | "~", minLength: number): boolean {
  const trimmedIndent = line.replace(/^ {0,3}/, "");
  let count = 0;
  while (count < trimmedIndent.length && trimmedIndent[count] === char) {
    count += 1;
  }
  return count >= minLength && /^[ \t]*$/.test(trimmedIndent.slice(count));
}

function stripMarkdownCodeBlocks(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept: Array<string> = [];
  let fence: { readonly char: "`" | "~"; readonly length: number } | null = null;
  let inIndentedBlock = false;
  let previousBlank = true;

  for (const line of lines) {
    if (fence !== null) {
      if (isClosingFence(line, fence.char, fence.length)) {
        fence = null;
        previousBlank = false;
      }
      kept.push(" ");
      continue;
    }
    const isBlank = /^[ \t]*$/.test(line);
    if (inIndentedBlock) {
      if (isBlank || INDENTED_CODE_LINE_RE.test(line)) {
        previousBlank = isBlank;
        kept.push(" ");
        continue;
      }
      inIndentedBlock = false;
    }
    const openMatch = FENCE_OPEN_RE.exec(line);
    if (openMatch) {
      const marker = openMatch[1]!;
      const info = openMatch[2]!;
      const char = marker[0] as "`" | "~";
      if (char === "~" || !info.includes("`")) {
        fence = { char, length: marker.length };
        kept.push(" ");
        continue;
      }
    }
    if (previousBlank && !isBlank && INDENTED_CODE_LINE_RE.test(line)) {
      inIndentedBlock = true;
      previousBlank = false;
      kept.push(" ");
      continue;
    }
    previousBlank = isBlank;
    kept.push(line);
  }
  return kept.join("\n");
}

function stripInlineCodeSpans(text: string): string {
  let result = "";
  let index = 0;
  while (index < text.length) {
    if (text[index] !== "`") {
      result += text[index];
      index += 1;
      continue;
    }
    let openEnd = index;
    while (openEnd < text.length && text[openEnd] === "`") {
      openEnd += 1;
    }
    const tickLength = openEnd - index;
    let cursor = openEnd;
    let matchedEnd = -1;
    while (cursor < text.length) {
      if (text[cursor] !== "`") {
        cursor += 1;
        continue;
      }
      let closeEnd = cursor;
      while (closeEnd < text.length && text[closeEnd] === "`") {
        closeEnd += 1;
      }
      if (closeEnd - cursor === tickLength) {
        matchedEnd = closeEnd;
        break;
      }
      cursor = closeEnd;
    }
    if (matchedEnd !== -1) {
      result += " ";
      index = matchedEnd;
    } else {
      result += text.slice(index, openEnd);
      index = openEnd;
    }
  }
  return result;
}

function addValidCaseId(rawId: string, ids: Set<number>): void {
  const caseId = Number(rawId);
  if (Number.isSafeInteger(caseId) && caseId > 0 && caseId <= MAX_FOGBUGZ_CASE_ID) {
    ids.add(caseId);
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
    addValidCaseId(rawId, ids);
    let offset = index + match[0].length;
    while (offset < text.length) {
      const chained = CHAINED_CASE_ID_RE.exec(text.slice(offset));
      if (!chained) break;
      addValidCaseId(chained[1]!, ids);
      offset += chained[0].length;
    }
  }
}

/**
 * Returns the sole explicit FogBugz case number referenced in prompt prose outside code spans.
 * Returns null when no explicit reference is found or when multiple distinct case IDs appear.
 */
export function extractSingleFogBugzCaseId(text: string, baseUrl: string): number | null {
  const withoutCode = stripInlineCodeSpans(stripMarkdownCodeBlocks(text));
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

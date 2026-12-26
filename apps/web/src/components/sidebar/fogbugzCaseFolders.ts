import { type FogBugzCase } from "@t3tools/contracts/fogbugz";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  resolveSidebarThreadActivityTimestamp,
  type FogBugzThreadFallZuordnung,
  type SidebarSection,
} from "../Sidebar.logic";

export const EMPTY_FOGBUGZ_THREAD_FALL_MAP: ReadonlyMap<string, FogBugzThreadFallZuordnung> =
  new Map();

export function normalizeFogBugzOrigin(baseUrl: string | null | undefined): string | null {
  if (!baseUrl) return null;
  try {
    const parsed = new URL(baseUrl);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return null;
  }
}

export function sameFogBugzThreadFallMap(
  left: ReadonlyMap<string, FogBugzThreadFallZuordnung>,
  right: ReadonlyMap<string, FogBugzThreadFallZuordnung>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, entry] of right) {
    const other = left.get(key);
    if (
      other === undefined ||
      other.fallKey !== entry.fallKey ||
      other.fall.id !== entry.fall.id ||
      other.fall.title !== entry.fall.title ||
      other.fall.projectName !== entry.fall.projectName ||
      other.fall.status !== entry.fall.status ||
      other.fall.priorityId !== entry.fall.priorityId ||
      other.fall.categoryId !== entry.fall.categoryId ||
      other.fall.categoryName !== entry.fall.categoryName ||
      other.fall.categoryIconType !== entry.fall.categoryIconType
    ) {
      return false;
    }
  }
  return true;
}

export interface FogBugzFallOrdnerOutline {
  readonly id: string;
  readonly fallKey: string;
  readonly fall: FogBugzCase;
  readonly section: SidebarSection;
  readonly scope: string;
  readonly members: readonly EnvironmentThreadShell[];
  readonly latestActivityAt: string;
  readonly partial: boolean;
  readonly active: boolean;
  readonly collapsed: boolean;
}

const startsCollapsed = (section: SidebarSection) => section === "snoozed" || section === "settled";

function collapseKey(section: SidebarSection, fallKey: string): string {
  return startsCollapsed(section) ? `${section}:${fallKey}` : fallKey;
}

const EMPTY_FOGBUGZ_OUTLINES: {
  readonly byThreadKey: ReadonlyMap<string, FogBugzFallOrdnerOutline>;
  readonly byId: ReadonlyMap<string, FogBugzFallOrdnerOutline>;
} = {
  byThreadKey: new Map(),
  byId: new Map(),
};

export function buildFogBugzCaseFolderOutlines(input: {
  readonly sections: ReadonlyArray<{
    readonly scope: string;
    readonly section: SidebarSection;
    readonly threads: readonly EnvironmentThreadShell[];
  }>;
  readonly fallByThreadKey: ReadonlyMap<string, FogBugzThreadFallZuordnung>;
  readonly toggled: ReadonlySet<string>;
  readonly activeKey: string | null;
  readonly settledThreads: readonly EnvironmentThreadShell[];
  readonly now: number;
}): {
  readonly byThreadKey: ReadonlyMap<string, FogBugzFallOrdnerOutline>;
  readonly byId: ReadonlyMap<string, FogBugzFallOrdnerOutline>;
} {
  if (input.fallByThreadKey.size === 0) {
    return EMPTY_FOGBUGZ_OUTLINES;
  }
  const byThreadKey = new Map<string, FogBugzFallOrdnerOutline>();
  const byId = new Map<string, FogBugzFallOrdnerOutline>();

  const settledCountsByFallKey = new Map<string, number>();
  for (const thread of input.settledThreads) {
    if (thread.group) continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const zuordnung = input.fallByThreadKey.get(key);
    if (!zuordnung) continue;
    settledCountsByFallKey.set(
      zuordnung.fallKey,
      (settledCountsByFallKey.get(zuordnung.fallKey) ?? 0) + 1,
    );
  }

  for (const { scope, section, threads } of input.sections) {
    const grouped = new Map<
      string,
      {
        readonly fall: FogBugzCase;
        readonly members: EnvironmentThreadShell[];
        readonly keys: string[];
      }
    >();
    for (const thread of threads) {
      if (thread.group) continue;
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      const zuordnung = input.fallByThreadKey.get(key);
      if (!zuordnung) continue;
      const existing = grouped.get(zuordnung.fallKey);
      if (existing) {
        existing.members.push(thread);
        existing.keys.push(key);
      } else {
        grouped.set(zuordnung.fallKey, {
          fall: zuordnung.fall,
          members: [thread],
          keys: [key],
        });
      }
    }
    for (const [fallKey, entry] of grouped) {
      if (entry.members.length < 2) continue;
      const id = `fall:${scope}:${fallKey}`;
      let latestMs = Number.NEGATIVE_INFINITY;
      for (const member of entry.members) {
        const ms = Date.parse(resolveSidebarThreadActivityTimestamp(member, input.now));
        if (ms > latestMs) latestMs = ms;
      }
      const outline: FogBugzFallOrdnerOutline = {
        id,
        fallKey,
        fall: entry.fall,
        section,
        scope,
        members: entry.members,
        latestActivityAt: new Date(Number.isFinite(latestMs) ? latestMs : input.now).toISOString(),
        partial:
          section === "settled" &&
          (settledCountsByFallKey.get(fallKey) ?? 0) > entry.members.length,
        active: input.activeKey !== null && entry.keys.includes(input.activeKey),
        collapsed: input.toggled.has(collapseKey(section, fallKey)) !== startsCollapsed(section),
      };
      byId.set(id, outline);
      for (const key of entry.keys) {
        byThreadKey.set(key, outline);
      }
    }
  }

  return { byThreadKey, byId };
}

const COLLAPSED_CASE_FOLDERS_KEY = "t3code:sidebar:collapsed-fogbugz-case-folders";
const CollapsedCaseFolderIds = Schema.Array(Schema.String);
const MAX_COLLAPSED_CASE_FOLDERS = 200;
const NO_COLLAPSED_CASE_FOLDERS: ReadonlyArray<string> = [];

/**
 * Manages collapse state and outlines for MGGM FogBugz case folders in the sidebar.
 * Kept as a dedicated hook so React Compiler can memoize maps cleanly across renders.
 */
export function useSidebarFogBugzCaseFolders(input: {
  readonly sections: ReadonlyArray<{
    readonly scope: string;
    readonly section: SidebarSection;
    readonly threads: readonly EnvironmentThreadShell[];
  }>;
  readonly fallByThreadKey: ReadonlyMap<string, FogBugzThreadFallZuordnung>;
  readonly routeKey: string | null;
  readonly threadKeys: readonly string[];
  readonly settledThreads: readonly EnvironmentThreadShell[];
  readonly now: number;
}) {
  const { routeKey, threadKeys } = input;
  const [stored, setStored] = useLocalStorage(
    COLLAPSED_CASE_FOLDERS_KEY,
    NO_COLLAPSED_CASE_FOLDERS,
    CollapsedCaseFolderIds,
  );
  const toggleFallOrdner = (section: SidebarSection, fallKey: string) => {
    const key = collapseKey(section, fallKey);
    setStored((ids) =>
      ids.includes(key)
        ? ids.filter((id) => id !== key)
        : [...ids, key].slice(-MAX_COLLAPSED_CASE_FOLDERS),
    );
  };
  const { byThreadKey: fallOrdnerByThreadKey, byId: fallOrdnerById } =
    buildFogBugzCaseFolderOutlines({
      sections: input.sections,
      fallByThreadKey: input.fallByThreadKey,
      toggled: new Set(stored),
      activeKey: routeKey,
      settledThreads: input.settledThreads,
      now: input.now,
    });
  return {
    fallOrdnerByThreadKey,
    fallOrdnerById,
    toggleFallOrdner,
    orderedThreadKeys:
      fallOrdnerByThreadKey.size === 0
        ? threadKeys
        : threadKeys.filter(
            (key) => key === routeKey || !fallOrdnerByThreadKey.get(key)?.collapsed,
          ),
  };
}

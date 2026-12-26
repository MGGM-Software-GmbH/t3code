import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "../../lib/storage";
import {
  clearFogBugzCaseDraftsEnvironment,
  fogbugzCaseDraftKey,
  useFogBugzCaseDraftStore,
  type PendingFogBugzAttachment,
} from "./fogbugzCaseDraftStore";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

function makeKey(
  caseId: number,
  options: {
    environmentId?: EnvironmentId;
    connectionId?: string;
    baseUrl?: string;
    personId?: number;
  } = {},
): string {
  return fogbugzCaseDraftKey(options.environmentId ?? ENV_A, {
    connectionId: options.connectionId ?? "conn-1",
    baseUrl: options.baseUrl ?? "https://fogbugz.example/FogBugz/",
    personId: options.personId ?? 7,
    caseId,
  });
}

function makeAttachment(id: string, previewUrl?: string): PendingFogBugzAttachment {
  return {
    id,
    name: `${id}.png`,
    mimeType: "image/png",
    contentBase64: "AQID",
    size: 3,
    inlineImage: true,
    ...(previewUrl ? { previewUrl } : {}),
  };
}

describe("fogbugzCaseDraftStore", () => {
  beforeEach(() => {
    useFogBugzCaseDraftStore.getState().reset();
  });

  it("keys drafts case-insensitively by baseUrl and isolates connections, accounts, environments, and cases", () => {
    expect(makeKey(100, { baseUrl: "https://FogBugz.Example/FogBugz/" })).toBe(
      makeKey(100, { baseUrl: "https://fogbugz.example/fogbugz/" }),
    );
    expect(makeKey(100, { connectionId: "conn-1" })).not.toBe(
      makeKey(100, { connectionId: "conn-2" }),
    );
    expect(makeKey(100, { personId: 7 })).not.toBe(makeKey(100, { personId: 8 }));
    expect(makeKey(100, { environmentId: ENV_A })).not.toBe(makeKey(100, { environmentId: ENV_B }));
    expect(makeKey(100)).not.toBe(makeKey(101));
  });

  it("prunes empty drafts and preserves event edits and unconfirmed title edits when clearing a submitted composer", () => {
    const key = makeKey(100);
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      const store = useFogBugzCaseDraftStore.getState();
      store.setBody(key, "Unsent comment");
      store.updateStaged(key, () => ({
        title: "Staged title",
        priority: { id: 1, name: "1 - Must Fix" },
        notify: [{ id: 9, name: "Sonja Kaiser", mggmUser: true }],
      }));
      store.setCommentInternal(key, true);
      store.setCommentNoEmail(key, true);
      store.setTitleEditDraft(key, "In-progress title edit");
      store.setEventEdit(key, 902, { body: "Edited event text", ohneMail: true });
      store.setAttachments(key, [makeAttachment("att-1", "blob:preview-1")]);

      useFogBugzCaseDraftStore.getState().clearComposerDraft(key);

      const afterSubmit = useFogBugzCaseDraftStore.getState();
      expect(afterSubmit.getBody(key)).toBe("");
      expect(afterSubmit.getAttachments(key)).toEqual([]);
      expect(afterSubmit.getGeneration(key)).toBe(1);
      expect(revokeSpy).toHaveBeenCalledWith("blob:preview-1");
      expect(afterSubmit.drafts[key]).toEqual({
        body: "",
        staged: {},
        commentInternal: false,
        commentNoEmail: false,
        titleEditDraft: "In-progress title edit",
        eventEdits: { "902": { body: "Edited event text", ohneMail: true } },
      });

      afterSubmit.setTitleEditDraft(key, null);
      useFogBugzCaseDraftStore.getState().clearEventEdit(key, 902);
      expect(useFogBugzCaseDraftStore.getState().drafts[key]).toBeUndefined();
    } finally {
      revokeSpy.mockRestore();
    }
  });

  it("revokes only removed attachment preview URLs and clears only the target environment", () => {
    const keyA = makeKey(100, { environmentId: ENV_A });
    const keyB = makeKey(200, { environmentId: ENV_B });
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      const store = useFogBugzCaseDraftStore.getState();
      const first = makeAttachment("att-1", "blob:keep-1");
      const second = makeAttachment("att-2", "blob:remove-2");
      const envBAtt = makeAttachment("att-3", "blob:env-b");
      store.setBody(keyA, "Draft A");
      store.setAttachments(keyA, [first, second]);
      store.setBody(keyB, "Draft B");
      store.setAttachments(keyB, [envBAtt]);

      useFogBugzCaseDraftStore.getState().setAttachments(keyA, [first]);
      expect(revokeSpy).toHaveBeenCalledTimes(1);
      expect(revokeSpy).toHaveBeenCalledWith("blob:remove-2");

      clearFogBugzCaseDraftsEnvironment(ENV_A);
      expect(revokeSpy).toHaveBeenCalledWith("blob:keep-1");
      expect(revokeSpy).not.toHaveBeenCalledWith("blob:env-b");
      expect(useFogBugzCaseDraftStore.getState().drafts[keyA]).toBeUndefined();
      expect(useFogBugzCaseDraftStore.getState().drafts[keyB]?.body).toBe("Draft B");
      expect(useFogBugzCaseDraftStore.getState().getAttachments(keyB)).toEqual([envBAtt]);
    } finally {
      revokeSpy.mockRestore();
    }
  });

  it("persists text, staged changes, switches, title edits, and event edits across reloads without persisting binary attachments", async () => {
    vi.stubGlobal("localStorage", createMemoryStorage());
    vi.resetModules();
    try {
      const before = await import("./fogbugzCaseDraftStore");
      const key = makeKey(300);
      const store = before.useFogBugzCaseDraftStore.getState();
      store.setBody(key, "Persisted body");
      store.updateStaged(key, () => ({
        category: { id: 2, name: "Feature" },
        status: { id: 21, name: "Feature Done", resolved: true },
        xtCase: { id: 250, name: "Umbrella", xtProjectUuid: "{XT-250}", xtProjectName: "Client" },
        notify: [{ id: 9, name: "Sonja Kaiser", mggmUser: true }],
      }));
      store.setCommentInternal(key, true);
      store.setCommentNoEmail(key, true);
      store.setTitleEditDraft(key, "Unconfirmed title");
      store.setEventEdit(key, 901, { body: "Edited history event", ohneMail: true });
      store.setAttachments(key, [makeAttachment("att-1", "blob:transient")]);

      vi.resetModules();
      const after = await import("./fogbugzCaseDraftStore");
      const restored = after.useFogBugzCaseDraftStore.getState();

      expect(restored.drafts[key]).toEqual({
        body: "Persisted body",
        staged: {
          category: { id: 2, name: "Feature" },
          status: { id: 21, name: "Feature Done", resolved: true },
          xtCase: { id: 250, name: "Umbrella", xtProjectUuid: "{XT-250}", xtProjectName: "Client" },
          notify: [{ id: 9, name: "Sonja Kaiser", mggmUser: true }],
        },
        commentInternal: true,
        commentNoEmail: true,
        titleEditDraft: "Unconfirmed title",
        eventEdits: { "901": { body: "Edited history event", ohneMail: true } },
      });
      expect(restored.getAttachments(key)).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("rehydrates cross-tab storage updates and handles storage clear", async () => {
    const storageKey = "t3code:fogbugz-case-drafts:v1";
    const sharedStorage = createMemoryStorage();
    vi.stubGlobal("localStorage", sharedStorage);
    vi.stubGlobal("window", new EventTarget());
    vi.resetModules();
    try {
      const thisTab = await import("./fogbugzCaseDraftStore");
      vi.resetModules();
      const otherTab = await import("./fogbugzCaseDraftStore");
      const keyA = makeKey(100);
      const keyB = makeKey(200);

      otherTab.useFogBugzCaseDraftStore.getState().setBody(keyB, "Draft from tab B");
      window.dispatchEvent(Object.assign(new Event("storage"), { key: storageKey }));

      thisTab.useFogBugzCaseDraftStore.getState().setBody(keyA, "Draft from tab A");
      expect(thisTab.useFogBugzCaseDraftStore.getState().getBody(keyB)).toBe("Draft from tab B");
      expect(thisTab.useFogBugzCaseDraftStore.getState().getBody(keyA)).toBe("Draft from tab A");

      sharedStorage.removeItem(storageKey);
      window.dispatchEvent(Object.assign(new Event("storage"), { key: null }));
      expect(thisTab.useFogBugzCaseDraftStore.getState().drafts).toEqual({});
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});

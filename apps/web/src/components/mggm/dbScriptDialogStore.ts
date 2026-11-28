import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";

export type DbScriptDialogTarget = {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  threadId?: ThreadId;
  kind: "update" | "hotfix";
  sourcePath?: string;
  sql?: string;
  scriptName?: string;
  description?: string;
  author?: string;
  caseNumber?: string;
};

export const useDbScriptDialog = create<{
  target: DbScriptDialogTarget | null;
  open: (target: DbScriptDialogTarget) => void;
  close: () => void;
}>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}));

export const openDbScriptDialog = (target: DbScriptDialogTarget) =>
  useDbScriptDialog.getState().open(target);

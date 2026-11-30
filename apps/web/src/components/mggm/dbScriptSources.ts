import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

type ScriptProject = { id: ProjectId; environmentId: EnvironmentId; workspaceRoot: string };

// Die Datei kann aus einem übergeordneten Workspace geöffnet sein; das Ziel bleibt ein registriertes Anwendungsprojekt.
export function resolveDbScriptFileProject(
  projects: readonly ScriptProject[],
  environmentId: EnvironmentId,
  absolutePath: string,
) {
  const file = absolutePath.replaceAll("\\", "/");
  for (const project of [...projects].sort(
    (left, right) => right.workspaceRoot.length - left.workspaceRoot.length,
  )) {
    if (project.environmentId !== environmentId) continue;
    const root = project.workspaceRoot.replaceAll("\\", "/").replace(/\/$/, "");
    const profile = root.split("/").at(-1)?.toUpperCase() ?? "";
    if (["OPS", "OMS", "KLIMM", "PU"].includes(profile) && file.startsWith(`${root}/`)) {
      return { project, profile, relativePath: file.slice(root.length + 1) };
    }
  }
  return null;
}

type SelectionPosition = { readonly line: number; readonly character: number };
type TextEditor = {
  getText(): string;
  getViewState(): { selections?: readonly { start: SelectionPosition; end: SelectionPosition }[] };
};

// Editorpositionen und Text stammen aus demselben aktuellen Puffer, nicht aus dem gespeicherten Dateistand.
export function selectedDbScriptEditorText(editor: TextEditor): string | null {
  const selections = editor.getViewState().selections;
  if (selections?.length !== 1) return null;
  const text = editor.getText();
  const lines = text.split(/\r\n|\r|\n/);
  const starts = [
    0,
    ...Array.from(text.matchAll(/\r\n|\r|\n/g), (match) => match.index + match[0].length),
  ];
  const offset = ({ line, character }: SelectionPosition) =>
    Number.isInteger(line) &&
    Number.isInteger(character) &&
    line >= 0 &&
    character >= 0 &&
    line < lines.length &&
    character <= lines[line]!.length
      ? starts[line]! + character
      : null;
  const start = offset(selections[0]!.start);
  const end = offset(selections[0]!.end);
  if (start === null || end === null || start === end) return null;
  return text.slice(Math.min(start, end), Math.max(start, end));
}

// Native Auswahlen in der schreibgeschützten Vorschau liegen innerhalb des Shadow-DOMs.
export function dbScriptSelectionWithin(root: HTMLElement, node: Node | null): boolean {
  if (!node) return false;
  if (root.contains(node)) return true;
  const tree = node.getRootNode();
  return tree instanceof ShadowRoot && dbScriptSelectionWithin(root, tree.host);
}

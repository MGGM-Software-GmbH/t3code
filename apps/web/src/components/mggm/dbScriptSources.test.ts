import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { resolveDbScriptFileProject, selectedDbScriptEditorText } from "./dbScriptSources";

it("ordnet Dateien dem passendsten registrierten Projekt desselben Environments zu", () => {
  const environmentId = EnvironmentId.make("local");
  const projects = [
    { id: ProjectId.make("ops"), environmentId, workspaceRoot: "/workspace/OPS" },
    { id: ProjectId.make("pu"), environmentId, workspaceRoot: "/workspace/OPS/PU" },
  ];
  expect(
    resolveDbScriptFileProject(projects, environmentId, "/workspace/OPS/PU/draft.txt")?.project.id,
  ).toBe("pu");
  expect(
    resolveDbScriptFileProject(projects, EnvironmentId.make("other"), "/workspace/OPS/draft.sql"),
  ).toBeNull();
  expect(
    resolveDbScriptFileProject(projects, environmentId, "/workspace/OPS-other/draft.sql"),
  ).toBeNull();
});

describe("SQL-Auswahl aus dem aktuellen Editorpuffer", () => {
  it("verwendet UTF-16-Zeichenpositionen auch innerhalb einer Zeile", () => {
    expect(
      selectedDbScriptEditorText({
        getText: () => "select '😀ä';",
        getViewState: () => ({
          selections: [{ start: { line: 0, character: 8 }, end: { line: 0, character: 10 } }],
        }),
      }),
    ).toBe("😀");
  });
  it.each(["\n", "\r\n", "\r"])("erhält Auswahl und UTF-16-Positionen bei %j", (newline) => {
    const text = `-- 😀${newline}select 'ä😀';${newline}select 2;`;
    const start = { line: 1, character: 0 };
    const end = { line: 2, character: 0 };
    for (const selection of [
      { start, end },
      { start: end, end: start },
    ]) {
      expect(
        selectedDbScriptEditorText({
          getText: () => text,
          getViewState: () => ({ selections: [selection] }),
        }),
      ).toBe(`select 'ä😀';${newline}`);
    }
  });
  it("weist leere, ungültige und mehrfache Auswahlen zurück", () => {
    const point = { line: 0, character: 0 };
    const range = { start: point, end: { line: 0, character: 9 } };
    for (const selections of [
      [],
      [range, range],
      [{ start: point, end: point }],
      [{ start: point, end: { line: 9, character: 0 } }],
      [{ start: point, end: { line: 0, character: 100 } }],
    ]) {
      expect(
        selectedDbScriptEditorText({
          getText: () => "select 1;",
          getViewState: () => ({ selections }),
        }),
      ).toBeNull();
    }
  });
});

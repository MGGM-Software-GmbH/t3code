import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { render } from "../../../test/render";
import { DbScriptCodeBlockAction, DbScriptCodeBlockContext } from "./DbScriptCodeBlockAction";
import { useDbScriptDialog } from "./dbScriptDialogStore";
import { useDbScriptSelectionMenu } from "./useDbScriptSelectionMenu";

const environmentId = EnvironmentId.make("sql-test");
const projectId = ProjectId.make("sql-project");
const threadId = ThreadId.make("sql-thread");
const fixtures = vi.hoisted(() => ({ root: "/fixtures/OPS" }));
const menu = vi.hoisted(() => ({ show: vi.fn(async () => "hotfix" as string | null) }));
vi.mock("../../localApi", () => ({ readLocalApi: () => ({ contextMenu: menu }) }));
vi.mock("../../state/entities", () => ({
  useThreadShell: () => ({ projectId, title: "Neues Feld" }),
  useProject: () => ({ id: projectId, workspaceRoot: fixtures.root }),
}));

function SelectionRegion() {
  const onContextMenu = useDbScriptSelectionMenu({ environmentId, threadId });
  return (
    <div onContextMenu={onContextMenu}>
      <p>select 1;</p>
      <p>select 2;</p>
    </div>
  );
}

it("übernimmt nur den markierten Chattext und hält ihn beim Menü-Fokuswechsel fest", async () => {
  fixtures.root = "/fixtures/OPS";
  menu.show.mockClear();
  menu.show.mockImplementation(async () => {
    window.getSelection()?.removeAllRanges();
    return "hotfix";
  });
  // Das Menü benötigt keinen Router, nur die native Textauswahl im gerenderten Bereich.
  await using screen = await render(<SelectionRegion />, { router: false });
  const paragraphs = screen.container.querySelectorAll("p");
  const range = document.createRange();
  range.selectNodeContents(paragraphs[1]!);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  await screen.getByText("select 2;", { exact: true }).click({ button: "right" });
  await vi.waitFor(() =>
    expect(useDbScriptDialog.getState().target).toMatchObject({
      projectId,
      threadId,
      kind: "hotfix",
      sql: "select 2;",
    }),
  );
  expect(menu.show).toHaveBeenCalledTimes(1);
  useDbScriptDialog.getState().close();
  await screen.getByText("select 1;", { exact: true }).click({ button: "right" });
  expect(menu.show).toHaveBeenCalledTimes(1);
});

it("übernimmt ausschließlich den gewählten SQL-Block samt Projekt und Vorschlägen", async () => {
  fixtures.root = "/fixtures/OPS";
  const code = "-- Auftragsflag\nalter table global.t_orders add active boolean;\n";
  await using screen = await render(
    <DbScriptCodeBlockContext value={{ environmentId, threadId }}>
      <DbScriptCodeBlockAction
        code={code}
        language="sql"
        fenceTitle="add_active.sql"
        isStreaming={false}
      />
    </DbScriptCodeBlockContext>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Update-Script erstellen" }).click();
  expect(useDbScriptDialog.getState().target).toEqual({
    environmentId,
    projectId,
    threadId,
    kind: "update",
    sql: code,
    scriptName: "add_active",
    description: "Auftragsflag",
  });
  await screen.getByRole("button", { name: "Hotfix erstellen", exact: true }).click();
  expect(useDbScriptDialog.getState().target).toMatchObject({
    kind: "hotfix",
    sql: code,
    projectId,
  });
  useDbScriptDialog.getState().close();
});

it.each([
  ["OPS", "sql", true, true],
  ["OPS", "text", false, true],
  ["Other", "sql", false, true],
  ["OPS", "sql", false, false],
])(
  "zeigt bei %s/%s/streaming=%s/assistant=%s keine Übernahmeaktion",
  async (project, language, streaming, assistant) => {
    fixtures.root = `/fixtures/${project}`;
    await using screen = await render(
      <DbScriptCodeBlockContext value={assistant ? { environmentId, threadId } : null}>
        <DbScriptCodeBlockAction
          code="select 1;"
          language={language}
          fenceTitle={null}
          isStreaming={streaming}
        />
      </DbScriptCodeBlockContext>,
      { router: false },
    );
    expect(screen.container.querySelector("button")).toBeNull();
  },
);

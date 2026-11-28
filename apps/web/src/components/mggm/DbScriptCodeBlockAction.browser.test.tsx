import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { render } from "../../../test/render";
import { DbScriptCodeBlockAction, DbScriptCodeBlockContext } from "./DbScriptCodeBlockAction";
import { useDbScriptDialog } from "./dbScriptDialogStore";

const environmentId = EnvironmentId.make("sql-test");
const projectId = ProjectId.make("sql-project");
const threadId = ThreadId.make("sql-thread");
const fixtures = vi.hoisted(() => ({ root: "/fixtures/OPS" }));
vi.mock("../../state/entities", () => ({
  useThreadShell: () => ({ projectId, title: "Neues Feld" }),
  useProject: () => ({ id: projectId, workspaceRoot: fixtures.root }),
}));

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

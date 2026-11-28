import { describe, expect, it } from "vite-plus/test";
import { nextNumber, renderScript, updateBody, validateBody } from "./scriptFormat.ts";

const metadata = {
  scriptName: "fix_example",
  description: "Müller's Änderung",
  author: "Test Entwickler",
  caseNumber: "",
};
const input = {
  kind: "update" as const,
  profile: "OPS" as const,
  label: "10000",
  body: "select 1;",
  date: "28.11.2026",
  metadata,
};

describe("MGGM SQL-Scriptformat", () => {
  it("vergibt Nummern numerisch und erhält die Stellenbreite", () => {
    expect(nextNumber(["update9999_test.sql", "update10000_test.sql"], "update")).toEqual({
      number: 10001,
      label: "10001",
      duplicateNumbers: [],
    });
    expect(nextNumber(["hotfix00009_test.sql"], "hotfix").label).toBe("00010");
    expect(nextNumber(["update01_first.sql", "update0001_second.sql"], "update")).toEqual({
      number: 2,
      label: "0002",
      duplicateNumbers: [1],
    });
    expect(
      nextNumber(
        ["hotfix2522_first.sql", "hotfix2522_second.sql", "hotfix2527_last.sql"],
        "hotfix",
      ),
    ).toEqual({ number: 2528, label: "2528", duplicateNumbers: [2522] });
    expect(() => nextNumber(["hotfix999999999999999999_invalid.sql"], "hotfix")).toThrow(
      "Ungültige Scriptnummer",
    );
  });
  it("erzeugt BOM, CRLF, Metadaten und quotierte Beschreibung", () => {
    const result = renderScript(input);
    expect(result.content.charCodeAt(0)).toBe(0xfeff);
    expect(result.content.slice(1)).not.toContain("\uFEFF");
    expect(result.content.replaceAll("\r\n", "")).not.toContain("\n");
    expect(result.content).toContain("Müller''s Änderung");
    expect(result.content).toContain("* FB-Fall:      -");
    expect(result.content).toContain("set constraints all immediate;");
  });
  it.each([
    "begin; select 1; commit;",
    "select 1; rollback;",
    "savepoint unsafe;",
    "start transaction;",
    "set transaction isolation level serializable;",
  ])("weist eigene Transaktionssteuerung zurück: %s", (body) => {
    expect(() => renderScript({ ...input, body })).toThrow("Transaktionsgrenzen");
  });
  it("unterscheidet PL/pgSQL-Blöcke, Kommentare und Literale von Transaktionsanweisungen", () => {
    expect(() =>
      renderScript({
        ...input,
        body: "-- begin;\nDO $body$ BEGIN PERFORM 1; END $body$; select 'commit;';",
      }),
    ).not.toThrow();
  });
  it.each([
    "INSERT INTO global.t_dbupdates(version,kommentar) values(1,'x');",
    'INSERT INTO "global"."t_dbupdates"(version,kommentar) values(1,\'x\');',
    "INSERT INTO [global].[t_dbupdates](version,kommentar) values(1,'x');",
  ])("erkennt Registrierungen auch bei quotierten Bezeichnern", (body) => {
    expect(() => validateBody(body, "OPS")).toThrow("Versionsregistrierung");
  });
  it("weist Dateinamen- und Headerinjektion zurück", () => {
    expect(() =>
      renderScript({ ...input, metadata: { ...metadata, scriptName: "../escape" } }),
    ).toThrow("snake_case");
    expect(() =>
      renderScript({ ...input, metadata: { ...metadata, description: "*/ select 1;" } }),
    ).toThrow("einzeilig");
  });
  it("konvertiert nur den terminalen Update-Footer und erhält den SQL-Inhalt", () => {
    const update = renderScript(input);
    const body = updateBody(update.content, update.filename, "OPS");
    const hotfix = renderScript({ ...input, kind: "hotfix", body, label: "2528" });
    expect(hotfix.content).toContain("hotfix2528_fix_example.sql");
    expect(hotfix.content).toContain("global.t_dbhotfixes(version, kommentar)");
    expect(hotfix.content).not.toContain("global.t_dbupdates");
    expect(hotfix.content.match(/set constraints all immediate;/g)).toHaveLength(1);
    expect(() => updateBody(update.content, "update9999_other.sql", "OPS")).toThrow("Dateinummer");
  });
  it("verwendet das MSSQL-Hotfixschema und die bestehende Sequenz", () => {
    const update = renderScript({ ...input, profile: "OMS" });
    const hotfix = renderScript({
      ...input,
      profile: "OMS",
      kind: "hotfix",
      body: updateBody(update.content, update.filename, "OMS"),
      label: "0031",
    });
    expect(hotfix.content).toContain("dbhotfixid, hotfix_nummer, database_version, kommentar");
    expect(hotfix.content).toContain("s_dbhotfixid");
    expect(hotfix.content).toContain("select max(version) from global.t_dbupdates");
    expect(hotfix.content).toContain("\r\nGO\r\n");
  });
  it("unterstützt den belegten alten MSSQL-Update-Footer", () => {
    const source =
      "select 1;\nGO\ndeclare @Updateid int\nexec @Updateid = global.f_sequence_nextval 's_dbupdateid'\nINSERT INTO global.t_dbupdates(dbupdateid, version, kommentar) VALUES (@Updateid, 7, 'Test')\ngo";
    expect(updateBody(source, "update0007_example.sql", "PU")).toBe("select 1;\nGO");
  });
  it("erfindet kein KLIMM-Hotfixformat, ermöglicht aber Updates", () => {
    expect(() => renderScript({ ...input, profile: "KLIMM" })).not.toThrow();
    expect(() => renderScript({ ...input, profile: "KLIMM", kind: "hotfix" })).toThrow(
      "noch nicht belegt",
    );
  });
});

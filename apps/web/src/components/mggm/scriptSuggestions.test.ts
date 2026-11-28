import { describe, expect, it } from "vite-plus/test";
import { suggestDbScriptMetadata } from "./scriptSuggestions";

describe("SQL-Metadatenvorschläge", () => {
  it("übernimmt einen gültigen Dateinamen und den Threadkontext", () => {
    expect(
      suggestDbScriptMetadata({
        sql: "select 1;",
        sourcePath: "database/Updates/update0123_add_flag.sql",
        title: "Flag für Aufträge",
      }),
    ).toEqual({ scriptName: "add_flag", description: "Flag für Aufträge" });
  });
  it("leitet einen Namen aus dem SQL-Objekt und die Beschreibung aus einem Kommentar ab", () => {
    expect(
      suggestDbScriptMetadata({
        sql: "-- Neues Flag für Aufträge\nalter table global.t_orders add active boolean;",
        title: "Anderer Kontext",
      }),
    ).toEqual({ scriptName: "alter_table_t_orders", description: "Neues Flag für Aufträge" });
  });
  it("erfindet ohne Objektbezug keinen Namen und begrenzt die Beschreibung", () => {
    expect(
      suggestDbScriptMetadata({
        sql: "select 1;",
        sourcePath: "../kein gültiger name.sql",
        title: "x".repeat(300),
      }),
    ).toEqual({ scriptName: "", description: "x".repeat(250) });
  });
  it("verhindert Headerumbrüche im Vorschlag", () => {
    expect(suggestDbScriptMetadata({ sql: "select 1;", title: "Titel\n*/" }).description).toBe(
      "Titel",
    );
  });
});

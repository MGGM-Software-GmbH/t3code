export function suggestDbScriptMetadata(input: {
  sql: string;
  sourcePath?: string;
  title?: string;
}) {
  const filename = (input.sourcePath ?? "").split(/[\\/]/).at(-1) ?? "";
  const fromFile = filename
    .replace(/^(?:update|hotfix)\d+_/i, "")
    .replace(/\.sql$/i, "")
    .toLowerCase();
  const object =
    /\b(create(?:\s+or\s+replace)?|alter|update|insert\s+into|delete\s+from)\s+(?:(table|function|procedure|view|index|trigger)\s+)?(?:if\s+(?:not\s+)?exists\s+)?(?:[a-z_][\w]*\.)?([a-z_][\w]*)/i.exec(
      input.sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " "),
    );
  const fromSql = object
    ? `${object[1]}_${object[2] ?? ""}_${object[3]}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/_+/g, "_")
    : "";
  const scriptName = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(fromFile)
    ? fromFile
    : fromSql.slice(0, 100).replace(/_$/, "");
  const comment = /^\s*--\s*(.+)/.exec(input.sql)?.[1];
  const description = (comment || input.title || fromFile.replaceAll("_", " "))
    .replace(/[\r\n\x00-\x1f]/g, " ")
    .replaceAll("*/", "")
    .trim()
    .slice(0, 250);
  return { scriptName, description };
}

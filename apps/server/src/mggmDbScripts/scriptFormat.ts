import { MggmDbScriptError } from "@t3tools/contracts";

export type ScriptProfile = "OPS" | "OMS" | "KLIMM" | "PU";
export type Metadata = {
  scriptName: string;
  description: string;
  author: string;
  caseNumber: string;
};

function scriptError(code: string, message: string): never {
  throw new MggmDbScriptError({ code, message });
}

// Verschachtelte Blockkommentare sind in beiden Projektdialekten zulässig, auch im Dateikopf.
function blockCommentEnd(sql: string, start: number): number {
  let depth = 1;
  let position = start + 2;
  while (position < sql.length) {
    if (sql.startsWith("/*", position)) {
      depth++;
      position += 2;
    } else if (sql.startsWith("*/", position)) {
      depth--;
      position += 2;
      if (depth === 0) return position;
    } else position++;
  }
  scriptError("SQL_TOKEN_UNTERMINATED", "SQL-Kommentar oder Literal ist nicht abgeschlossen.");
}

function quotedTokenEnd(
  sql: string,
  start: number,
  delimiter: string,
  backslashEscapes = false,
): number {
  let position = start + 1;
  while (position < sql.length) {
    if (backslashEscapes && sql[position] === "\\") position += 2;
    else if (sql[position] === delimiter) {
      if (sql[position + 1] === delimiter) position += 2;
      else return position + 1;
    } else position++;
  }
  scriptError("SQL_TOKEN_UNTERMINATED", "SQL-Kommentar oder Literal ist nicht abgeschlossen.");
}

// Kommentare und Literale maskieren, damit SQL-Inhalte keine Registrierungs- oder Transaktionsprüfung vortäuschen.
// Die UTF-16-Positionen bleiben für das unveränderte Ausschneiden des Update-Footers erhalten.
function sqlMask(sql: string, profile: ScriptProfile): string {
  const postgres = profile === "OPS" || profile === "KLIMM";
  const masked = sql.split("");
  function maskRange(start: number, end: number) {
    for (let position = start; position < end; position++) {
      if (sql[position] !== "\n" && sql[position] !== "\r") masked[position] = " ";
    }
  }
  let position = 0;
  while (position < sql.length) {
    const start = position;
    if (sql.startsWith("--", position)) {
      while (position < sql.length && sql[position] !== "\n" && sql[position] !== "\r") position++;
      maskRange(start, position);
    } else if (sql.startsWith("/*", position)) {
      position = blockCommentEnd(sql, position);
      maskRange(start, position);
    } else if (sql[position] === "'") {
      const escaped =
        postgres &&
        /[eE]/.test(sql[position - 1] ?? "") &&
        !/[\p{L}\p{N}_$]/u.test(sql[position - 2] ?? "");
      position = quotedTokenEnd(sql, position, "'", escaped);
      maskRange(start, position);
    } else if (sql[position] === '"' || (!postgres && sql[position] === "[")) {
      position = quotedTokenEnd(sql, position, sql[position] === "[" ? "]" : '"');
      if (/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(sql.slice(start + 1, position - 1))) {
        masked[start] = " ";
        masked[position - 1] = " ";
      } else maskRange(start, position);
    } else if (
      postgres &&
      sql[position] === "$" &&
      !/[\p{L}\p{N}_$]/u.test(sql[position - 1] ?? "")
    ) {
      const delimiter = /^\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/u.exec(sql.slice(position))?.[0];
      if (delimiter) {
        const end = sql.indexOf(delimiter, position + delimiter.length);
        if (end < 0)
          scriptError(
            "SQL_TOKEN_UNTERMINATED",
            "SQL-Kommentar oder Literal ist nicht abgeschlossen.",
          );
        position = end + delimiter.length;
        maskRange(start, position);
      } else position++;
    } else position++;
  }
  return masked.join("");
}

export function nextNumber(names: readonly string[], kind: "update" | "hotfix") {
  const pattern = new RegExp(`^${kind}(\\d+)_.*\\.sql$`, "i");
  const numbers = new Set<number>();
  const duplicateNumbers = new Set<number>();
  let maximum = 0;
  let width = 4;
  for (const name of names) {
    const match = pattern.exec(name);
    if (!match) continue;
    const number = Number(match[1]);
    if (!Number.isSafeInteger(number))
      scriptError("INVALID_SCRIPT_NUMBER", "Ungültige Scriptnummer im Zielverzeichnis.");
    // Bestehende Nummerndubletten melden, aber neue Nummern oberhalb des gesamten Bestands vergeben.
    if (numbers.has(number)) duplicateNumbers.add(number);
    numbers.add(number);
    maximum = Math.max(maximum, number);
    width = Math.max(width, match[1]!.length);
  }
  if (!Number.isSafeInteger(maximum + 1)) scriptError("INVALID_NUMBER", "Scriptnummer zu groß.");
  return {
    number: maximum + 1,
    label: String(maximum + 1).padStart(width, "0"),
    duplicateNumbers: [...duplicateNumbers].sort((left, right) => left - right),
  };
}

function validateMetadata(metadata: Metadata) {
  if (!/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(metadata.scriptName)) {
    scriptError(
      "INVALID_METADATA",
      "Scriptname muss englischer snake_case ohne Pfadbestandteile sein.",
    );
  }
  for (const value of [metadata.description, metadata.author]) {
    if (value.includes("/*") || value.includes("*/"))
      scriptError(
        "INVALID_METADATA",
        "Autor und Beschreibung dürfen keine SQL-Kommentarmarker enthalten.",
      );
    if (!value.trim() || /[\r\n\x00-\x1f]/.test(value)) {
      scriptError(
        "INVALID_METADATA",
        "Autor und Beschreibung sind erforderlich und müssen einzeilig sein.",
      );
    }
  }
  if (!/^(?:[1-9]\d*|-)?$/.test(metadata.caseNumber)) {
    scriptError("INVALID_METADATA", "Fallnummer muss eine positive Zahl oder leer sein.");
  }
}

export function validateBody(body: string, profile: ScriptProfile) {
  const mask = sqlMask(body, profile);
  if (!mask.trim()) scriptError("EMPTY_SQL", "SQL-Inhalt fehlt oder enthält nur Kommentare.");
  if (
    /\b(?:insert\s+into|update|delete\s+from)\s+global\s*\.\s*t_db(?:updates|hotfixes)\b/i.test(
      mask,
    )
  ) {
    scriptError(
      "REGISTRATION_IN_SOURCE",
      "Der SQL-Inhalt darf keinen eigenen Versionsregistrierungseintrag enthalten.",
    );
  }
  if (
    (profile === "OPS" || profile === "KLIMM") &&
    /(?:^|;)\s*(?:begin\b|start\s+transaction\b|commit\b|rollback\b|abort\b|end\b|savepoint\b|release\s+savepoint\b|prepare\s+transaction\b|set\s+(?:transaction|session\s+characteristics\s+as\s+transaction)\b)/i.test(
      mask,
    )
  ) {
    scriptError("TRANSACTION_IN_SOURCE", "Eigene SQL-Transaktionsgrenzen sind nicht zulässig.");
  }
  if (/^\s*\\/m.test(mask) || /^\s*:(?:r|!!)\b/im.test(mask)) {
    scriptError(
      "CLIENT_COMMAND_IN_SOURCE",
      "SQL-Clientbefehle sind in diesen Scripts nicht zulässig.",
    );
  }
}

// Nur den belegten abschließenden Update-Footer entfernen, niemals Vorkommen in SQL-Literalen ersetzen.
export function updateBody(content: string, filename: string, profile: ScriptProfile): string {
  const number = /^update(\d+)_.*\.sql$/i.exec(filename)?.[1];
  if (!number)
    scriptError("INVALID_UPDATE_SOURCE", "Die Quelle muss eine gespeicherte Update-Datei sein.");
  const text = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const registrations = [
    ...sqlMask(text, profile).matchAll(/\binsert\s+into\s+global\s*\.\s*t_dbupdates\b/gi),
  ];
  if (registrations.length !== 1)
    scriptError("INVALID_UPDATE_SOURCE", "Genau ein Update-Registrierungsfooter ist erforderlich.");
  const offset = registrations[0]!.index;
  const footer = text.slice(offset);
  const simple =
    /^insert\s+into\s+global\.t_dbupdates\s*\(\s*version\s*,\s*kommentar\s*\)\s*values\s*\(\s*(\d+)\s*,\s*'(?:''|[^'])*'\s*\)\s*;?\s*(?:go\s*)?$/i.exec(
      footer,
    );
  const legacy =
    /^insert\s+into\s+global\.t_dbupdates\s*\(\s*dbupdateid\s*,\s*version\s*,\s*kommentar\s*\)\s*values\s*\(\s*@updateid\s*,\s*(\d+)\s*,\s*'(?:''|[^'])*'\s*\)\s*;?\s*(?:go\s*)?$/i.exec(
      footer,
    );
  if (Number((simple ?? legacy)?.[1]) !== Number(number)) {
    scriptError(
      "INVALID_UPDATE_SOURCE",
      "Update-Footer und Dateinummer stimmen nicht überein oder das Format ist unbekannt.",
    );
  }
  let body = text.slice(0, offset);
  if (legacy) {
    const declaration =
      /declare\s+@updateid\s+int\s*;?\s*exec\s+@updateid\s*=\s*global\.f_sequence_nextval\s+'s_dbupdateid'\s*;?\s*$/i.exec(
        body,
      );
    if (!declaration || profile === "OPS" || profile === "KLIMM") {
      scriptError("INVALID_UPDATE_SOURCE", "Unbekannte MSSQL-Update-Registrierung.");
    }
    body = body.slice(0, declaration.index);
  }
  const headerStart = body.search(/\S/);
  if (headerStart >= 0 && body.startsWith("/*", headerStart)) {
    const headerEnd = blockCommentEnd(body, headerStart);
    if (/\*\s*Dateiname:/i.test(body.slice(headerStart, headerEnd))) body = body.slice(headerEnd);
  }
  validateBody(body, profile);
  return body.trim();
}

export function renderScript(input: {
  kind: "update" | "hotfix";
  profile: ScriptProfile;
  label: string;
  body: string;
  date: string;
  metadata: Metadata;
}) {
  validateMetadata(input.metadata);
  validateBody(input.body, input.profile);
  if (input.kind === "hotfix" && input.profile === "KLIMM") {
    scriptError(
      "SCRIPT_PROFILE_UNRESOLVED",
      "Das SQL-Hotfixformat für KLIMM ist noch nicht belegt. Es werden keine Datenbankstrukturen angelegt.",
    );
  }
  const { metadata, kind, label } = input;
  const filename = `${kind}${label}_${metadata.scriptName}.sql`;
  const postgres = input.profile === "OPS" || input.profile === "KLIMM";
  let body = input.body.trim().replace(/\r\n/g, "\n");
  if (
    postgres &&
    !/^\s*set\s+constraints\s+all\s+immediate\s*;/i.test(sqlMask(body, input.profile))
  ) {
    body = `-- Vorherige Updates im selben Transaktionsblock können verzögerte Constraint-Trigger hinterlassen.\nset constraints all immediate;\n\n${body}`;
  }
  const description = metadata.description.replaceAll("'", "''");
  const footer =
    kind === "hotfix" && !postgres
      ? `declare @HotfixID int\nexec @HotfixID = global.f_sequence_nextval 's_dbhotfixid'\n\nINSERT INTO global.t_dbhotfixes(dbhotfixid, hotfix_nummer, database_version, kommentar) VALUES (\n    @HotfixID,\n    ${Number(label)},\n    (select max(version) from global.t_dbupdates),\n    '${description}'\n);\nGO`
      : `INSERT INTO global.t_db${kind === "update" ? "updates" : "hotfixes"}(version, kommentar) VALUES (\n    ${Number(label)},\n    '${description}'\n);${postgres ? "" : "\nGO"}`;
  const header = `/* *****************************************************************************\n* Dateiname:    ${filename}\n* Autor:        ${metadata.author}\n* Firma:        MGGM Software GmbH\n* Datum:        ${input.date}\n* ${kind === "update" ? "Update" : "Hotfix"}-Nr.:   ${label}\n* FB-Fall:      ${metadata.caseNumber || "-"}\n* Beschreibung: ${metadata.description}\n**************************************************************************** */`;
  return {
    filename,
    content: `\uFEFF${header}\n\n${body}\n\n${postgres ? "" : "GO\n\n"}${footer}\n`.replace(
      /\n/g,
      "\r\n",
    ),
  };
}

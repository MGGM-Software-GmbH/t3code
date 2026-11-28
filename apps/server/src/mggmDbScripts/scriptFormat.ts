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

// Kommentare und Literale maskieren, damit SQL-Inhalte keine Registrierungs- oder Transaktionsprüfung vortäuschen.
function sqlMask(sql: string): string {
  return sql.replace(
    /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\[(?:\]\]|[^\]])*\]|(\$(?:[a-zA-Z_][a-zA-Z_0-9]*)?\$)[\s\S]*?\1/g,
    (value) =>
      /^"[a-zA-Z_][a-zA-Z_0-9]*"$|^\[[a-zA-Z_][a-zA-Z_0-9]*\]$/.test(value)
        ? ` ${value.slice(1, -1)} `
        : value.replace(/[^\n]/g, " "),
  );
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
    if (!value.trim() || /[\r\n\x00-\x1f]|\*\//.test(value)) {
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
  const mask = sqlMask(body);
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
    ...sqlMask(text).matchAll(/\binsert\s+into\s+global\s*\.\s*t_dbupdates\b/gi),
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
  const header = /^\s*\/\*[\s\S]*?\*\//.exec(body);
  if (header && /\*\s*Dateiname:/i.test(header[0])) body = body.slice(header[0].length);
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
  if (postgres && !/^\s*set\s+constraints\s+all\s+immediate\s*;/i.test(sqlMask(body))) {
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

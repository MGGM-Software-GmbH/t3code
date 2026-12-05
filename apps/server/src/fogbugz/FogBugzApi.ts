import {
  FogBugzArea,
  type FogBugzAufwand,
  type FogBugzCaseHinweise,
  type FogBugzCaseNotifications,
  type FogBugzCaseRelationSummary,
  type FogBugzLabel,
  FogBugzOperation,
  type FogBugzOptionsInput,
  type FogBugzOption,
  FogBugzCase,
  FogBugzError,
  FogBugzId,
  FogBugzProject,
} from "@t3tools/contracts";
import { isPrivateNetworkHost, normalizeHostname } from "@t3tools/shared/hostClassification";
import * as NodeNet from "node:net";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { SaxesParser } from "saxes";

type XmlNode = {
  name: string;
  text: string;
  children: XmlNode[];
  attributes: Record<string, string>;
};
const decodeId = Schema.decodeSync(FogBugzId);
const decodeProject = Schema.decodeSync(FogBugzProject);
const decodeArea = Schema.decodeSync(FogBugzArea);
const decodeCase = Schema.decodeSync(FogBugzCase);
const isFogBugzError = Schema.is(FogBugzError);
const decodeCaseGitRepository = Schema.decodeUnknownSync(
  Schema.Struct({
    repositoryId: Schema.String.check(
      Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
    ),
    canWrite: Schema.Boolean,
    limits: Schema.Struct({
      fileBytes: FogBugzId,
      groupBytes: FogBugzId,
      groupFiles: FogBugzId,
      repositoryBytes: FogBugzId,
    }),
  }),
);
const CaseState = Schema.Struct({
  id: FogBugzId,
  projectId: FogBugzId,
  areaId: FogBugzId,
  resolved: Schema.Boolean,
  open: Schema.Boolean,
  assignedTo: Schema.Int,
  eventId: FogBugzId,
  openedAt: Schema.NullOr(Schema.String),
});
const decodeCaseState = Schema.decodeSync(CaseState);
const Assignment = Schema.Struct({
  id: FogBugzId,
  verb: Schema.String,
  assignedTo: Schema.Int,
  createdAt: Schema.NullOr(Schema.String),
});
const decodeAssignment = Schema.decodeSync(Assignment);

function responseError(code: string | undefined) {
  if (code === "9") return new FogBugzError({ code: "case_conflict" });
  if (code === "6") return new FogBugzError({ code: "case_action" });
  return new FogBugzError({
    code:
      code === "27"
        ? "unsupported"
        : ["1", "2", "3"].includes(code ?? "")
          ? "authentication"
          : "access",
  });
}

function parseXml(xml: string, allowError = false, command?: string): XmlNode {
  const document: XmlNode = { name: "document", text: "", children: [], attributes: {} };
  const stack = [document];
  const parser = new SaxesParser();
  parser.on("doctype", () => {
    throw new FogBugzError({ code: "response" });
  });
  parser.on("opentag", (tag) => {
    const node = { name: tag.name, text: "", children: [], attributes: tag.attributes };
    stack[stack.length - 1]!.children.push(node);
    stack.push(node);
  });
  const text = (value: string) => {
    stack[stack.length - 1]!.text += value;
  };
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("closetag", () => {
    stack.pop();
  });
  parser.write(xml).close();
  const root = document.children[0];
  if (document.children.length !== 1 || root?.name !== "response")
    throw new FogBugzError({ code: "response" });
  const error = root.children.find((node) => node.name === "error");
  if (error && !allowError) {
    if (command === "search" && error.attributes.code === "10")
      throw new FogBugzError({ code: "invalid_query" });
    throw responseError(error.attributes.code);
  }
  return root;
}

function child(node: XmlNode, name: string): XmlNode {
  const found = node.children.find((value) => value.name === name);
  if (!found) throw new FogBugzError({ code: "response" });
  return found;
}
const value = (node: XmlNode, name: string) => child(node, name).text;
const feld = (node: XmlNode, name: string) =>
  node.children.find((field) => field.name === name)?.text;

function parseLabels(item: XmlNode): ReadonlyArray<FogBugzLabel> | undefined {
  const labels = item.children
    .find((node) => node.name === "labels")
    ?.children.filter((node) => node.name === "label" && node.attributes.name)
    .map((node) => {
      const parsedId = Number(node.attributes.ixCaseLabel);
      return {
        ...(Number.isSafeInteger(parsedId) && parsedId > 0 ? { id: id(String(parsedId)) } : {}),
        name: node.attributes.name!,
        color: node.attributes.color ?? "",
        ...(node.attributes.description ? { description: node.attributes.description } : {}),
        ...(node.attributes.mggmOnly === "1" ? { mggmOnly: true } : {}),
      };
    });
  return labels?.length ? labels : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function parseRelationSummary(raw: unknown): FogBugzCaseRelationSummary | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const caseId = asPositiveInt(obj.ixBug);
  if (caseId === undefined) return null;
  const readable = obj.fReadable === true;
  const open = obj.fOpen === true;
  const categoryId = asNumber(obj.ixCategory);
  const categoryIconType = asNumber(obj.nIconType);
  const projectId = asPositiveInt(obj.ixProject);
  return {
    id: id(String(caseId)),
    readable,
    open,
    ...(asString(obj.sTitle) !== undefined ? { title: asString(obj.sTitle)! } : {}),
    ...(asString(obj.sStatus) !== undefined ? { status: asString(obj.sStatus)! } : {}),
    ...(categoryId !== undefined ? { categoryId: Math.trunc(categoryId) } : {}),
    ...(asString(obj.sCategory) !== undefined ? { categoryName: asString(obj.sCategory)! } : {}),
    ...(categoryIconType !== undefined ? { categoryIconType: Math.trunc(categoryIconType) } : {}),
    ...(projectId !== undefined ? { projectId: id(String(projectId)) } : {}),
    ...(asString(obj.sProject) !== undefined ? { projectName: asString(obj.sProject)! } : {}),
    ...(obj.fInternal === true ? { intern: true } : {}),
  };
}

function parseRelationList(raw: unknown): ReadonlyArray<FogBugzCaseRelationSummary> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .map(parseRelationSummary)
    .filter((item): item is FogBugzCaseRelationSummary => item !== null);
  return list.length ? list : undefined;
}

const NAIVE_UTC_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/;

// FogBugz CaseNotificationReader emits naive UTC ISO timestamps without a trailing Z.
function normalizeUtcTimestamp(value: string): string {
  const trimmed = value.trim();
  return NAIVE_UTC_ISO_PATTERN.test(trimmed) ? `${trimmed}Z` : trimmed;
}

function parseNotifications(raw: unknown): FogBugzCaseNotifications | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const rawServerNow = asString(obj.serverNow);
  if (!rawServerNow || !Array.isArray(obj.events)) return undefined;
  const serverNow = normalizeUtcTimestamp(rawServerNow);
  const events = obj.events.flatMap((entry) => {
    const row = asRecord(entry);
    const eventId = row ? asPositiveInt(row.event) : undefined;
    const rawNotifiedAt = row ? asString(row.notified) : undefined;
    const reason = row ? asNumber(row.reason) : undefined;
    const reasonLabel = row ? asString(row.reasonLabel) : undefined;
    if (!row || eventId === undefined || !rawNotifiedAt || reason === undefined || !reasonLabel)
      return [];
    const rawOldest = asString(row.oldest);
    const rawRead = asString(row.read);
    const rawUndoUntil = asString(row.undoUntil);
    return [
      {
        eventId: id(String(eventId)),
        notifiedAt: normalizeUtcTimestamp(rawNotifiedAt),
        oldestAt: rawOldest ? normalizeUtcTimestamp(rawOldest) : null,
        readAt: rawRead ? normalizeUtcTimestamp(rawRead) : null,
        actor: asString(row.actor) ?? null,
        original: asString(row.original) ?? null,
        reason: Math.trunc(reason),
        reasonLabel,
        ...(asString(row.snapshot) ? { snapshot: asString(row.snapshot)! } : {}),
        ...(rawUndoUntil ? { undoUntil: normalizeUtcTimestamp(rawUndoUntil) } : {}),
        ...(asString(row.restoreSnapshot)
          ? { restoreSnapshot: asString(row.restoreSnapshot)! }
          : {}),
      },
    ];
  });
  return {
    serverNow,
    ...(asString(obj.caseSnapshot) ? { caseSnapshot: asString(obj.caseSnapshot)! } : {}),
    events,
  };
}

function parseStringRecord(raw: unknown): Record<string, string> | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === "string") result[key] = val;
  }
  return Object.keys(result).length ? result : undefined;
}

function parseLabelRecord(raw: unknown): Record<string, FogBugzLabel> | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const result: Record<string, FogBugzLabel> = {};
  for (const [key, val] of Object.entries(obj)) {
    const item = asRecord(val);
    const name = item ? asString(item.name) : undefined;
    if (!item || !name) continue;
    const labelId = asPositiveInt(item.id);
    result[key] = {
      ...(labelId !== undefined ? { id: id(String(labelId)) } : {}),
      name,
      color: asString(item.color) ?? "",
      ...(asString(item.description) ? { description: asString(item.description)! } : {}),
      ...(item.mggmOnly === true ? { mggmOnly: true } : {}),
    };
  }
  return Object.keys(result).length ? result : undefined;
}

function parseHinweise(raw: unknown): FogBugzCaseHinweise | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const rawSuggestion = asRecord(obj.metadatenVorschlag);
  const rawWerte = rawSuggestion ? asRecord(rawSuggestion.werte) : null;
  const rawKatalog = rawSuggestion ? asRecord(rawSuggestion.katalog) : null;
  const labelIds = Array.isArray(rawWerte?.labels)
    ? rawWerte.labels
        .map((entry) => asPositiveInt(Number(entry)))
        .filter((entry): entry is number => entry !== undefined)
        .map((entry) => id(String(entry)))
    : undefined;
  const kategorien = rawKatalog ? parseStringRecord(rawKatalog.kategorien) : undefined;
  const bereiche = rawKatalog ? parseStringRecord(rawKatalog.bereiche) : undefined;
  const xtProjekte = rawKatalog ? parseStringRecord(rawKatalog.xtProjekte) : undefined;
  const prioritaeten = rawKatalog ? parseStringRecord(rawKatalog.prioritaeten) : undefined;
  const labels = rawKatalog ? parseLabelRecord(rawKatalog.labels) : undefined;
  const katalog =
    kategorien || bereiche || xtProjekte || prioritaeten || labels
      ? {
          ...(kategorien ? { kategorien } : {}),
          ...(bereiche ? { bereiche } : {}),
          ...(xtProjekte ? { xtProjekte } : {}),
          ...(prioritaeten ? { prioritaeten } : {}),
          ...(labels ? { labels } : {}),
        }
      : undefined;
  const vorschlagId = rawSuggestion ? asNumber(rawSuggestion.vorschlagId) : undefined;
  const erstellt = rawSuggestion ? asString(rawSuggestion.erstellt) : undefined;
  const metadatenVorschlag =
    rawSuggestion && rawWerte
      ? {
          ...(vorschlagId !== undefined ? { vorschlagId: Math.trunc(vorschlagId) } : {}),
          ...(erstellt ? { erstellt } : {}),
          werte: {
            ...(rawWerte.falltitel !== undefined
              ? { falltitel: asString(rawWerte.falltitel) ?? null }
              : {}),
            ...(rawWerte.kategorie !== undefined
              ? {
                  kategorie:
                    asNumber(rawWerte.kategorie) !== undefined
                      ? Math.trunc(asNumber(rawWerte.kategorie)!)
                      : null,
                }
              : {}),
            ...(rawWerte.bereich !== undefined
              ? {
                  bereich:
                    asNumber(rawWerte.bereich) !== undefined
                      ? Math.trunc(asNumber(rawWerte.bereich)!)
                      : null,
                }
              : {}),
            ...(rawWerte.xtProjekt !== undefined
              ? { xtProjekt: asString(rawWerte.xtProjekt) ?? null }
              : {}),
            ...(rawWerte.prioritaet !== undefined
              ? {
                  prioritaet:
                    asNumber(rawWerte.prioritaet) !== undefined
                      ? Math.trunc(asNumber(rawWerte.prioritaet)!)
                      : null,
                }
              : {}),
            ...(labelIds ? { labels: labelIds } : {}),
          },
          ...(katalog ? { katalog } : {}),
        }
      : undefined;

  return {
    zielfehler: asString(obj.zielfehler) ?? "",
    zuordnungFehlt: obj.zuordnungFehlt === true,
    zuordnungText: asString(obj.zuordnungText) ?? "",
    freigabeFehlt: obj.freigabeFehlt === true,
    freigabeText: asString(obj.freigabeText) ?? "",
    bugAbrechenbar: obj.bugAbrechenbar === true,
    bugText: asString(obj.bugText) ?? "",
    mehrGesamt: asString(obj.mehrGesamt) ?? "",
    mehrFreigabe: asString(obj.mehrFreigabe) ?? "",
    erstpruefung: obj.erstpruefung === true,
    metadatenZustand: asString(obj.metadatenZustand) ?? "",
    ...(metadatenVorschlag ? { metadatenVorschlag } : {}),
  };
}

function parseFallDetailJson(item: XmlNode): Record<string, unknown> | null {
  const raw = feld(item, "falldetail");
  if (!raw) return null;
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    throw new FogBugzError({ code: "response" });
  }
}

function fallAufwand(item: XmlNode) {
  const daten = item.children.find((node) => node.name === "fallaufwand");
  if (!daten) return undefined;
  const stunden = (name: string) => {
    const text = value(daten, name).trim();
    const zahl = Number(text);
    if (!text || !Number.isFinite(zahl)) throw new FogBugzError({ code: "response" });
    return zahl;
  };
  return {
    hrsBillableEst: stunden("hrsBillableEst"),
    hrsCurrEst: stunden("hrsCurrEst"),
    hrsXtTotal: stunden("hrsXtTotal"),
    hrsXtBillable: stunden("hrsXtBillable"),
    hrsXtCurrentMonthTotal: stunden("hrsXtCurrentMonthTotal"),
    hrsXtCurrentMonthBillable: stunden("hrsXtCurrentMonthBillable"),
    ...(feld(daten, "sAbrechnungsregeln")
      ? { sAbrechnungsregeln: value(daten, "sAbrechnungsregeln") }
      : {}),
  } satisfies typeof FogBugzAufwand.Type;
}
const id = (text: string) => decodeId(Number(text));
function boolean(text: string): boolean {
  if (text === "1" || text.toLowerCase() === "true") return true;
  if (text === "0" || text.toLowerCase() === "false") return false;
  throw new FogBugzError({ code: "response" });
}

function caseEditing(item: XmlNode): Pick<FogBugzCase, "editing"> {
  const operations = item.attributes.operations;
  const latest = item.children.find((field) => field.name === "ixBugEventLatest");
  const status = item.children.find((field) => field.name === "ixStatus");
  if (operations === undefined || !latest || !status) return {};
  return {
    editing: {
      operations: operations.split(",").filter(Schema.is(FogBugzOperation)),
      latestEventId: id(latest.text),
      statusId: id(status.text),
    },
  };
}

export function normalizeFogBugzUrl(input: string): string {
  try {
    const url = new URL(input);
    const local =
      url.hostname === "localhost" ||
      (NodeNet.isIP(normalizeHostname(url.hostname)) !== 0 && isPrivateNetworkHost(url.hostname));
    if (
      (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error();
    return url.href.replace(/\/*$/, "/");
  } catch {
    throw new FogBugzError({ code: "url" });
  }
}

export class FogBugzApi {
  readonly baseUrl: string;
  readonly fetch: typeof globalThis.fetch;
  constructor(baseUrl: string, fetch: typeof globalThis.fetch = globalThis.fetch) {
    this.baseUrl = baseUrl;
    this.fetch = fetch;
  }

  private async request(
    parameters: Record<string, string>,
    receiveHeaders?: (headers: Headers) => void,
    allowError = false,
  ): Promise<XmlNode> {
    let response: Response;
    try {
      response = await this.fetch(new URL("api.asp", this.baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(parameters),
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new FogBugzError({ code: "network" });
    }
    if (response.status === 401 || response.status === 403)
      throw new FogBugzError({ code: "authentication" });
    if (!response.ok) throw new FogBugzError({ code: "network" });
    receiveHeaders?.(response.headers);
    try {
      // Bound untrusted responses before parsing or retaining case text.
      const reader = response.body?.getReader();
      if (!reader) throw new FogBugzError({ code: "response" });
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > 4_000_000) {
          await reader.cancel();
          throw new FogBugzError({ code: "response" });
        }
        chunks.push(chunk.value);
      }
      return parseXml(Buffer.concat(chunks).toString("utf8"), allowError, parameters.cmd);
    } catch (error) {
      if (isFogBugzError(error)) throw error;
      throw new FogBugzError({ code: "response" });
    }
  }

  async login(username: string, password: string) {
    const response = await this.request({ cmd: "logon", email: username, password });
    const token = value(response, "token");
    if (!token) throw new FogBugzError({ code: "authentication" });
    return token;
  }

  async logout(token: string) {
    await this.request({ cmd: "logoff", token });
  }

  async capabilities(token: string) {
    const projects = await this.request({ cmd: "listProjects", token, includeProjectGroups: "1" });
    child(projects, "projects");
    // Missing credentials exercise the browser command's POST guard without creating a session.
    const browser = await this.request({ cmd: "browserSession" }, undefined, true);
    const browserError = child(browser, "error").attributes.code;
    if (browserError !== "10" && browserError !== "3" && browserError !== "27")
      throw new FogBugzError({ code: "response" });
    // Zero cannot identify a case, so this probes dispatch without provisioning file storage.
    const repository = await this.request(
      { cmd: "caseGitRepository", token, ixBug: "0" },
      undefined,
      true,
    );
    const repositoryError = child(repository, "error").attributes.code;
    if (["1", "2", "3"].includes(repositoryError ?? ""))
      throw new FogBugzError({ code: "authentication" });
    if (repositoryError !== "13" && repositoryError !== "27" && repositoryError !== "90")
      throw new FogBugzError({ code: "response" });
    return {
      projectGroups: projects.children.some((node) => node.name === "projectGroups"),
      browserSession: browserError === "10",
      caseGit: repositoryError !== "27",
    };
  }

  async caseGitRepository(token: string, caseId: number) {
    const response = await this.request(
      { cmd: "caseGitRepository", token, ixBug: String(caseId) },
      undefined,
      true,
    );
    const error = response.children.find((node) => node.name === "error");
    if (error) {
      // FogBugz uses code 13 for both disabled project storage and missing case-file access.
      if (error.attributes.code === "13") throw new FogBugzError({ code: "case_git_unavailable" });
      throw responseError(error.attributes.code);
    }
    try {
      return decodeCaseGitRepository(JSON.parse(value(response, "caseGit")));
    } catch {
      throw new FogBugzError({ code: "response" });
    }
  }

  async browserSession(token: string, personId: number) {
    let sessionCookie: string | undefined;
    const response = await this.request({ cmd: "browserSession", token }, (headers) => {
      sessionCookie = headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith("fbToken="))
        ?.split(";", 1)[0]
        ?.slice("fbToken=".length);
    });
    if (id(value(child(response, "session"), "ixPerson")) !== personId || !sessionCookie)
      throw new FogBugzError({ code: "authentication" });
    return sessionCookie;
  }

  async person(token: string) {
    const person = child(await this.request({ cmd: "viewPerson", token }), "person");
    return { id: id(value(person, "ixPerson")), name: value(person, "sFullName") };
  }

  async projects(token: string, requireGroups = false) {
    const response = await this.request({ cmd: "listProjects", token, includeProjectGroups: "1" });
    const projects = child(response, "projects");
    const groups = response.children.find((node) => node.name === "projectGroups");
    if (!groups && requireGroups) throw new FogBugzError({ code: "project_groups_unsupported" });
    const memberships = groups?.children ?? [];
    return projects.children
      .filter((node) => node.name === "project")
      .map((project) =>
        decodeProject({
          id: id(value(project, "ixProject")),
          name: value(project, "sProject"),
          groups: memberships
            .filter((item) => id(value(item, "ixProject")) === id(value(project, "ixProject")))
            .map((item) => ({
              id: id(value(item, "ixProjectGroup")),
              name: value(item, "sProjectGroup"),
            })),
        }),
      );
  }

  async areas(token: string, projectId: number) {
    const areas = child(
      await this.request({ cmd: "listAreas", token, ixProject: String(projectId) }),
      "areas",
    );
    return areas.children
      .filter((node) => node.name === "area")
      .map((area) => {
        if (id(value(area, "ixProject")) !== projectId)
          throw new FogBugzError({ code: "response" });
        return decodeArea({ id: id(value(area, "ixArea")), name: value(area, "sArea") });
      });
  }

  async cases(token: string, ...abfragen: [string, ...string[]]) {
    const categories = child(await this.request({ cmd: "listCategories", token }), "categories");
    const antworten = await Promise.all(
      abfragen.map((abfrage) =>
        this.request({
          cmd: "search",
          token,
          q: abfrage,
          max: "201",
          includeReadNotifications: "1",
          cols:
            (/^\d+$/.test(abfrage) ? "ixBugEventLatest,ixStatus," : "") +
            "ixBug,sTitle,ixProject,ixArea,sProject,sStatus,fOpen,ixPersonAssignedTo,sPersonAssignedTo,ixPriority,sPriority,ixCategory,sCategory,dtOpened,dtCaseNotified,dtLastUpdated,labels",
        }),
      ),
    );
    const faelle = new Map<number, XmlNode>();
    for (const antwort of antworten) {
      for (const eintrag of child(antwort, "cases").children) {
        if (eintrag.name === "case") faelle.set(id(value(eintrag, "ixBug")), eintrag);
      }
    }
    return Array.from(faelle, ([fallnummer, item]) => {
      const labels = parseLabels(item);
      return decodeCase({
        id: fallnummer,
        ...caseEditing(item),
        title: value(item, "sTitle"),
        projectId: id(value(item, "ixProject")),
        areaId: id(value(item, "ixArea")),
        projectName: value(item, "sProject"),
        status: value(item, "sStatus"),
        open: boolean(value(item, "fOpen")),
        assignedTo: Number(value(item, "ixPersonAssignedTo")),
        assignedToName: value(item, "sPersonAssignedTo"),
        priority: value(item, "sPriority"),
        priorityId: id(value(item, "ixPriority")),
        categoryId: id(value(item, "ixCategory")),
        categoryName: value(item, "sCategory"),
        categoryIconType: Number(
          value(childCategory(categories, value(item, "ixCategory")), "nIconType"),
        ),
        openedAt: timestamp(item.children.find((node) => node.name === "dtOpened")?.text ?? ""),
        notifiedAt: timestamp(
          item.children.find((node) => node.name === "dtCaseNotified")?.text ?? "",
        ),
        updatedAt: timestamp(value(item, "dtLastUpdated")),
        ...(labels ? { labels } : {}),
      });
    });
  }

  async caseOptions(
    token: string,
    item: FogBugzCase,
    field: typeof FogBugzOptionsInput.Type.field,
    personId: number,
  ): Promise<ReadonlyArray<typeof FogBugzOption.Type>> {
    const actions = item.editing?.operations;
    const requiresOpen = field !== "labels" && field !== "xtProject";
    if (
      (requiresOpen && !item.open) ||
      !actions?.includes(field === "assignee" ? "assign" : "edit")
    ) {
      throw new FogBugzError({ code: "case_action" });
    }
    if (field === "assignee") {
      const result = await this.request({
        cmd: "listEligiblePeople",
        token,
        ixBug: String(item.id),
        ixProject: String(item.projectId),
        purpose: "assign",
      });
      // FogBugz silently ignores assignments away from an internal owner by an external user.
      if (
        item.assignedTo > 0 &&
        personId > 1 &&
        item.assignedTo !== personId &&
        !boolean(value(result, "fCanEditInternalFields"))
      ) {
        const people = child(
          await this.request({
            cmd: "listPeople",
            token,
            fIncludeActive: "1",
            fIncludeDeleted: "1",
            fIncludeNormal: "1",
            fIncludeVirtual: "1",
            fIncludeCommunity: "1",
          }),
          "people",
        );
        const owner = people.children.find(
          (person) =>
            person.name === "person" && Number(value(person, "ixPerson")) === item.assignedTo,
        );
        if (!owner || boolean(value(owner, "fMGGMUser"))) return [];
      }
      return child(result, "people")
        .children.filter((node) => node.name === "person")
        .map((person) => ({ id: id(value(person, "ixPerson")), name: value(person, "sFullName") }));
    }
    if (field === "priority") {
      const result = await this.request({ cmd: "listPriorities", token });
      return child(result, "priorities")
        .children.filter((node) => node.name === "priority")
        .map((node) => {
          const priorityId = id(value(node, "ixPriority"));
          return { id: priorityId, name: `${priorityId} - ${value(node, "sPriority")}` };
        })
        .sort((left, right) => left.id - right.id);
    }
    if (field === "category") {
      const result = await this.request({ cmd: "listCategories", token });
      return child(result, "categories")
        .children.filter(
          (node) =>
            node.name === "category" &&
            !(feld(node, "fDeleted") && boolean(value(node, "fDeleted"))),
        )
        .map((node) => ({ id: id(value(node, "ixCategory")), name: value(node, "sCategory") }))
        .sort((left, right) => left.id - right.id);
    }
    if (field === "area") {
      return await this.areas(token, item.projectId);
    }
    if (field === "milestone") {
      const result = await this.request({
        cmd: "listFixFors",
        token,
        ixProject: String(item.projectId),
      });
      return child(result, "fixfors")
        .children.filter(
          (node) =>
            node.name === "fixfor" && !(feld(node, "fDeleted") && boolean(value(node, "fDeleted"))),
        )
        .map((node) => ({ id: id(value(node, "ixFixFor")), name: value(node, "sFixFor") }));
    }
    if (field === "labels") {
      const result = await this.request({
        cmd: "listLabels",
        token,
        ixProject: String(item.projectId),
      });
      return child(result, "labels")
        .children.filter((node) => node.name === "label" && node.attributes.name)
        .map((node) => ({
          id: id(node.attributes.ixCaseLabel ?? ""),
          name: node.attributes.name!,
          color: node.attributes.color ?? "",
          ...(node.attributes.description ? { description: node.attributes.description } : {}),
          ...(node.attributes.mggmOnly === "1" ? { mggmOnly: true } : {}),
        }));
    }
    if (field === "xtProject") {
      const result = await this.request({
        cmd: "listCaseXtProjects",
        token,
        ixProject: String(item.projectId),
      });
      return child(result, "xtProjects")
        .children.filter((node) => node.name === "xtProject" && node.attributes.uuid)
        .map((node, index) => ({
          id: id(String(index + 1)),
          name: node.attributes.name ?? node.attributes.uuid!,
          value: node.attributes.uuid!,
        }));
    }
    const result = await this.request({
      cmd: "listStatuses",
      token,
      ixCategory: String(item.categoryId),
    });
    return child(result, "statuses")
      .children.filter(
        (node) =>
          node.name === "status" &&
          !boolean(value(node, "fDeleted")) &&
          Number(value(node, "ixCategory")) === item.categoryId,
      )
      .map((status) => ({
        id: id(value(status, "ixStatus")),
        name: value(status, "sStatus"),
        resolved: boolean(value(status, "fResolved")),
        order: Number(value(status, "iOrder")),
      }))
      .filter((status) => !status.resolved || actions.includes("resolve"))
      .sort(
        (left, right) =>
          Number(left.resolved) - Number(right.resolved) ||
          left.order - right.order ||
          left.id - right.id,
      )
      .map(({ id, name, resolved }) => ({ id, name, resolved }));
  }

  async updateCaseLabels(
    token: string,
    caseId: number,
    operation: "add" | "remove",
    labelIds: ReadonlyArray<number>,
  ) {
    if (labelIds.length === 0) return;
    await this.request({
      cmd: operation === "add" ? "addLabelsToCase" : "removeLabelsFromCase",
      token,
      ixBug: String(caseId),
      ixCaseLabels: labelIds.join(","),
      cols: "ixBug",
    });
  }

  async editBugEvent(
    token: string,
    eventId: number,
    body: string,
    ixEdit?: number,
    ohneMail?: boolean,
  ) {
    await this.request({
      cmd: "editBugEvent",
      token,
      ixBugEvent: String(eventId),
      s: body,
      ...(ixEdit !== undefined ? { ixEdit: String(ixEdit) } : {}),
      ...(ohneMail ? { fSuppressNotificationEmails: "1" } : {}),
    });
  }

  async toggleBugEventReaction(token: string, eventId: number, reaction: string) {
    await this.request({
      cmd: "toggleBugEventReaction",
      token,
      ixBugEvent: String(eventId),
      sReaction: reaction,
    });
  }

  async toggleBugEventPin(token: string, eventId: number, pinned: boolean) {
    await this.request({
      cmd: "toggleBugEventPin",
      token,
      ixBugEvent: String(eventId),
      fPinned: pinned ? "1" : "0",
    });
  }

  async toggleBugEventInternal(token: string, eventId: number, intern: boolean) {
    await this.request({
      cmd: "toggleBugEventInternal",
      token,
      ixBugEvent: String(eventId),
      fInternal: intern ? "1" : "0",
    });
  }

  async confirmCaseNotification(token: string, caseId: number, eventId: number, snapshot: string) {
    await this.request({
      cmd: "confirmCaseNotification",
      token,
      ixBug: String(caseId),
      ixBugEvent: String(eventId),
      snapshot,
    });
  }

  async restoreCaseNotification(token: string, caseId: number, eventId: number, snapshot: string) {
    await this.request({
      cmd: "restoreCaseNotification",
      token,
      ixBug: String(caseId),
      ixBugEvent: String(eventId),
      snapshot,
    });
  }

  async writeCase(
    token: string,
    item: FogBugzCase,
    latestEventId: number,
    operation: typeof FogBugzOperation.Type,
    fields: Record<string, string>,
  ) {
    if (!item.editing?.operations.includes(operation))
      throw new FogBugzError({ code: "case_action" });
    const result = await this.request({
      cmd: operation,
      token,
      ixBug: String(item.id),
      ixBugEvent: String(latestEventId),
      cols: "ixBug,ixBugEventLatest,ixStatus,ixPersonAssignedTo,fOpen",
      ...fields,
    });
    const updated = child(result, "case");
    if (id(value(updated, "ixBug")) !== item.id) throw new FogBugzError({ code: "response" });
    // FogBugz can accept an edit while ignoring an assignee its user cannot change.
    if (
      id(value(updated, "ixBugEventLatest")) <= latestEventId ||
      (fields.ixPersonAssignedTo &&
        value(updated, "ixPersonAssignedTo") !== fields.ixPersonAssignedTo) ||
      (fields.ixStatus && value(updated, "ixStatus") !== fields.ixStatus) ||
      (operation === "close" && boolean(value(updated, "fOpen"))) ||
      (operation === "reopen" && !boolean(value(updated, "fOpen")))
    )
      throw new FogBugzError({ code: "case_action" });
  }

  async issueLabels(token: string, projectId: number) {
    const labels = child(
      await this.request({ cmd: "listLabels", token, ixProject: String(projectId) }),
      "labels",
    );
    return labels.children
      .filter((node) => node.name === "label")
      .map(({ attributes }) => {
        if (!attributes.name) throw new FogBugzError({ code: "response" });
        return {
          name: attributes.name,
          description: attributes.description || null,
          color: attributes.color || null,
        };
      });
  }

  async issueAssignees(token: string) {
    const people = child(await this.request({ cmd: "listPeople", token }), "people");
    return people.children
      .filter((node) => node.name === "person")
      .map((person) => ({
        login: value(person, "sFullName"),
        name: null,
        id: String(id(value(person, "ixPerson"))),
        avatarUrl: null,
      }));
  }

  async caseDetails(token: string, caseId: number, mitFallkopf = true) {
    const cases = child(
      await this.request({
        cmd: "search",
        token,
        q: String(caseId),
        cols: mitFallkopf
          ? "ixBug,events,sArea,ixFixFor,sFixFor,labels,fInternal,noticeCount,dtCaseNotified,dtCaseNotifiedFirst,fallaufwand,falldetail"
          : "ixBug,events",
        max: "1",
        eventsOrder: "asc",
        eventsLimit: "0",
      }),
      "cases",
    );
    const item = cases.children.find(
      (node) => node.name === "case" && id(value(node, "ixBug")) === caseId,
    );
    if (!item) throw new FogBugzError({ code: "access" });
    const fallDetail = mitFallkopf ? parseFallDetailJson(item) : null;
    const eventsMeta = fallDetail ? asRecord(fallDetail.eventsMeta) : null;
    const events = child(item, "events")
      .children.filter((node) => node.name === "event")
      .map((event) => {
        const eventId = id(value(event, "ixBugEvent"));
        const meta = eventsMeta ? asRecord(eventsMeta[String(eventId)]) : null;
        const verb = event.children.find((field) => field.name === "sVerb")?.text;
        const evtDescription = event.children.find(
          (field) => field.name === "evtDescription",
        )?.text;
        const changes = event.children.find((field) => field.name === "sChanges")?.text;
        const attachments = event.children
          .find((field) => field.name === "rgAttachments")
          ?.children.filter((att) => att.name === "attachment")
          .map((att) => {
            const fileName = feld(att, "sFileName") ?? "";
            const rawUrl = feld(att, "sURL") ?? "";
            if (!fileName || !rawUrl) return null;
            try {
              return { fileName, url: new URL(rawUrl, this.baseUrl).href };
            } catch {
              return null;
            }
          })
          .filter((att): att is { fileName: string; url: string } => att !== null);
        const rawReactions = meta && Array.isArray(meta.reactions) ? meta.reactions : undefined;
        const reactions = rawReactions?.flatMap((entry) => {
          const obj = asRecord(entry);
          const key = obj ? asString(obj.key) : undefined;
          const count = obj ? asNumber(obj.count) : undefined;
          if (!obj || !key || count === undefined) return [];
          const users = Array.isArray(obj.users)
            ? obj.users.flatMap((u) => {
                const userObj = asRecord(u);
                const userId = userObj ? asPositiveInt(userObj.id) : undefined;
                const userName = userObj ? asString(userObj.name) : undefined;
                if (!userObj || userId === undefined || !userName) return [];
                return [{ id: id(String(userId)), name: userName, dt: asString(userObj.dt) ?? "" }];
              })
            : [];
          return [{ key, count: Math.trunc(count), mine: obj.mine === true, users }];
        });
        const pinned =
          (meta ? meta.fPinned === true : false) ||
          Boolean(feld(event, "fPinned") && boolean(value(event, "fPinned")));
        const emailOverride = meta ? asString(meta.sEmailOverride) : undefined;
        const pinOrder = meta ? asNumber(meta.nPinOrder) : undefined;
        const pinnedAt = meta ? asString(meta.dtPinned) : undefined;
        const ixEdit = meta ? asNumber(meta.ixEdit) : undefined;
        const revisedAt = meta ? asString(meta.dtRevised) : undefined;
        const revisedBy = meta ? asString(meta.sRevisedBy) : undefined;
        const format = meta ? asString(meta.sFormat) : undefined;
        return {
          id: eventId,
          author: value(event, "sPerson"),
          createdAt: timestamp(value(event, "dt")),
          text: emailOverride ?? value(event, "s"),
          ...(verb ? { verb } : {}),
          ...(evtDescription ? { evtDescription } : {}),
          ...(changes ? { changes } : {}),
          ...(feld(event, "fInternal") && boolean(value(event, "fInternal"))
            ? { intern: true }
            : {}),
          ...(pinned ? { angepinnt: true } : {}),
          ...(pinOrder !== undefined ? { pinOrder: Math.trunc(pinOrder) } : {}),
          ...(pinnedAt ? { pinnedAt } : {}),
          ...(meta && asBoolean(meta.fCanTogglePin) !== undefined
            ? { canTogglePin: meta.fCanTogglePin === true }
            : {}),
          ...(meta && asBoolean(meta.fCanToggleInternal) !== undefined
            ? { canToggleInternal: meta.fCanToggleInternal === true }
            : {}),
          ...(meta && asBoolean(meta.fEditable) !== undefined
            ? { editable: meta.fEditable === true }
            : {}),
          ...(meta && meta.fEmail === true ? { isEmail: true } : {}),
          ...(format ? { format } : {}),
          ...(ixEdit !== undefined ? { ixEdit: Math.trunc(ixEdit) } : {}),
          ...(revisedAt ? { revisedAt } : {}),
          ...(revisedBy ? { revisedBy } : {}),
          ...(meta && asBoolean(meta.fCanAddReaction) !== undefined
            ? { canAddReaction: meta.fCanAddReaction === true }
            : {}),
          ...(reactions ? { reactions } : {}),
          ...(attachments?.length ? { attachments } : {}),
          ...(feld(event, "fSuppressNotificationEmails") &&
          boolean(value(event, "fSuppressNotificationEmails"))
            ? { ohneMail: true }
            : {}),
        };
      });
    const aufwand = fallAufwand(item);
    const labels = parseLabels(item);
    const anzahl = Number(feld(item, "noticeCount"));
    const datum = timestamp(feld(item, "dtCaseNotified") ?? "");
    const rawMilestoneId = Number(feld(item, "ixFixFor"));
    const parent = fallDetail ? parseRelationSummary(fallDetail.parent) : null;
    const subcases = fallDetail ? parseRelationList(fallDetail.subcases) : undefined;
    const related = fallDetail ? parseRelationList(fallDetail.related) : undefined;
    const duplicates = fallDetail ? parseRelationList(fallDetail.duplicates) : undefined;
    const duplicateOf = fallDetail ? parseRelationSummary(fallDetail.duplicateOf) : null;
    const notifications = fallDetail ? parseNotifications(fallDetail.notifications) : undefined;
    const hinweise = fallDetail ? parseHinweise(fallDetail.hinweise) : undefined;
    const tags =
      fallDetail && Array.isArray(fallDetail.tags)
        ? fallDetail.tags.filter((tag): tag is string => typeof tag === "string" && tag.length > 0)
        : undefined;
    const xtFallId = fallDetail ? asPositiveInt(fallDetail.ixXtFall) : undefined;
    return {
      events,
      ...(feld(item, "sArea") ? { bereich: value(item, "sArea") } : {}),
      ...(rawMilestoneId > 1 && feld(item, "sFixFor")
        ? { teilprojekt: value(item, "sFixFor"), milestoneId: id(String(rawMilestoneId)) }
        : {}),
      ...(feld(item, "fInternal") && boolean(value(item, "fInternal")) ? { intern: true } : {}),
      ...(labels?.length ? { labels } : {}),
      ...(anzahl > 0 && datum
        ? {
            benachrichtigung: {
              anzahl,
              datum,
              seit: timestamp(feld(item, "dtCaseNotifiedFirst") ?? ""),
            },
          }
        : {}),
      ...(aufwand ? { aufwand } : {}),
      ...(fallDetail && asBoolean(fallDetail.fMostRecentEventFirst) !== undefined
        ? { mostRecentEventFirst: fallDetail.fMostRecentEventFirst === true }
        : {}),
      ...(fallDetail && asBoolean(fallDetail.fMggmView) !== undefined
        ? { mggmView: fallDetail.fMggmView === true }
        : {}),
      ...(fallDetail && asBoolean(fallDetail.fCanChangeLabels) !== undefined
        ? { canChangeLabels: fallDetail.fCanChangeLabels === true }
        : {}),
      ...(fallDetail && asBoolean(fallDetail.fAllowEventReactions) !== undefined
        ? { allowEventReactions: fallDetail.fAllowEventReactions === true }
        : {}),
      ...(fallDetail && asBoolean(fallDetail.fCaseNotificationsEnabled) !== undefined
        ? { caseNotificationsEnabled: fallDetail.fCaseNotificationsEnabled === true }
        : {}),
      ...(fallDetail && asString(fallDetail.dtDue) ? { dueAt: asString(fallDetail.dtDue)! } : {}),
      ...(fallDetail && asString(fallDetail.sCustomerEmail)
        ? { correspondent: asString(fallDetail.sCustomerEmail)! }
        : {}),
      ...(fallDetail && asString(fallDetail.sVersion)
        ? { version: asString(fallDetail.sVersion)! }
        : {}),
      ...(fallDetail && asString(fallDetail.sCustom1Name)
        ? { custom1Name: asString(fallDetail.sCustom1Name)! }
        : {}),
      ...(fallDetail && asString(fallDetail.sComputer)
        ? { computer: asString(fallDetail.sComputer)! }
        : {}),
      ...(fallDetail && asString(fallDetail.sCustom2Name)
        ? { custom2Name: asString(fallDetail.sCustom2Name)! }
        : {}),
      ...(tags?.length ? { tags } : {}),
      ...(fallDetail && asString(fallDetail.uuidXtProject)
        ? { xtProjectId: asString(fallDetail.uuidXtProject)! }
        : {}),
      ...(fallDetail && asString(fallDetail.sXtProject)
        ? { xtProjectName: asString(fallDetail.sXtProject)! }
        : {}),
      ...(xtFallId !== undefined ? { xtFallId: id(String(xtFallId)) } : {}),
      ...(parent ? { parent } : {}),
      ...(subcases ? { subcases } : {}),
      ...(related ? { related } : {}),
      ...(duplicates ? { duplicates } : {}),
      ...(duplicateOf ? { duplicateOf } : {}),
      ...(notifications ? { notifications } : {}),
      ...(hinweise ? { hinweise } : {}),
    };
  }

  async fallReleases(token: string, caseId: number) {
    const response = await this.request(
      { cmd: "listCaseReleases", token, ixBug: String(caseId) },
      undefined,
      true,
    );
    const error = response.children.find((node) => node.name === "error");
    if (error) {
      if (
        error.attributes.code === "27" ||
        ["RELEASE_DISABLED", "RELEASE_ACCESS_DENIED", "RELEASE_PROJECT_DISABLED"].includes(
          error.attributes.type ?? "",
        )
      )
        return [];
      throw responseError(error.attributes.code);
    }
    const result = child(response, "releaseResult");
    const intern = boolean(value(result, "internal"));
    return result.children
      .filter((node) => node.name === "releases" && node.children.length > 0)
      .map((node) => ({
        name: value(node, "sName"),
        testDatum: value(node, "dtTestReleasePlannedLabel"),
        live: intern
          ? value(
              node,
              feld(node, "dtLiveReleased") ? "dtLiveReleasedLabel" : "dtLiveReleasePlannedLabel",
            )
          : (feld(node, "sCustomerLiveWeek") ?? ""),
        ...(intern
          ? {
              intern: {
                risiko: Number(value(node, "nrisk")),
                teststand: Number(value(node, "nteststate")),
                verantwortlich: value(node, "sTestOwner"),
              },
            }
          : {}),
      }));
  }

  async caseStates(token: string, query: string) {
    const statuses = child(
      await this.request({ cmd: "listStatuses", token, fResolved: "1" }),
      "statuses",
    );
    const resolved = new Set(statuses.children.map((status) => id(value(status, "ixStatus"))));
    const cases = child(
      await this.request({
        cmd: "search",
        token,
        q: query,
        max: "201",
        cols: "ixBug,ixProject,ixArea,ixStatus,fOpen,ixPersonAssignedTo,ixBugEventLatest,dtOpened",
      }),
      "cases",
    );
    return cases.children
      .filter((node) => node.name === "case")
      .map((item) =>
        decodeCaseState({
          id: id(value(item, "ixBug")),
          projectId: id(value(item, "ixProject")),
          areaId: id(value(item, "ixArea")),
          resolved: resolved.has(id(value(item, "ixStatus"))),
          open: boolean(value(item, "fOpen")),
          assignedTo: Number(value(item, "ixPersonAssignedTo")),
          eventId: id(value(item, "ixBugEventLatest")),
          openedAt: timestamp(value(item, "dtOpened")),
        }),
      );
  }

  async assignmentEvents(token: string, caseId: number) {
    const cases = child(
      await this.request({
        cmd: "search",
        token,
        q: String(caseId),
        cols: "ixBug,events",
        max: "1",
        eventsOrder: "asc",
        eventsLimit: "0",
      }),
      "cases",
    );
    const item = cases.children.find((node) => id(value(node, "ixBug")) === caseId);
    if (!item) throw new FogBugzError({ code: "access" });
    return child(item, "events")
      .children.filter((node) => node.name === "event")
      .map((event) =>
        decodeAssignment({
          id: id(value(event, "ixBugEvent")),
          verb: value(event, "sVerb"),
          assignedTo: Number(value(event, "ixPersonAssignedTo")),
          createdAt: timestamp(value(event, "dt")),
        }),
      );
  }
}

export type FogBugzCaseState = Awaited<ReturnType<FogBugzApi["caseStates"]>>[number];

function childCategory(categories: XmlNode, categoryId: string): XmlNode {
  const category = categories.children.find((item) => value(item, "ixCategory") === categoryId);
  if (!category) throw new FogBugzError({ code: "response" });
  return category;
}

function timestamp(value: string): string | null {
  if (!value) return null;
  const date = DateTime.make(value);
  if (Option.isNone(date)) throw new FogBugzError({ code: "response" });
  return DateTime.formatIso(date.value);
}

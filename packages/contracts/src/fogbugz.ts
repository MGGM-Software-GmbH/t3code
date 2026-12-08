import * as Schema from "effect/Schema";
import { CommandId, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { IssueInvolvement, IssueListSort, IssueListInput } from "./issue.ts";

export const FogBugzId = Schema.Int.check(Schema.isGreaterThan(0));
export const FogBugzProjectGroup = Schema.Struct({ id: FogBugzId, name: Schema.String });
export const FogBugzArea = Schema.Struct({ id: FogBugzId, name: Schema.String });
export const FogBugzProject = Schema.Struct({
  id: FogBugzId,
  name: Schema.String,
  groups: Schema.Array(FogBugzProjectGroup),
});
export const FogBugzCapabilities = Schema.Struct({
  projectGroups: Schema.Boolean,
  browserSession: Schema.Boolean,
  caseGit: Schema.Boolean,
});
export const FogBugzConnection = Schema.Struct({
  id: Schema.String,
  baseUrl: Schema.String,
  username: Schema.String,
  personId: FogBugzId,
  personName: Schema.String,
  authenticated: Schema.Boolean,
  capabilities: Schema.optionalKey(FogBugzCapabilities),
});
export type FogBugzConnection = typeof FogBugzConnection.Type;
export const FogBugzProjectLink = Schema.Struct({
  projectId: ProjectId,
  fogbugzProjectId: Schema.NullOr(FogBugzId),
  fogbugzProjectGroupId: Schema.NullOr(FogBugzId),
  fogbugzAreaId: Schema.optionalKey(Schema.NullOr(FogBugzId)),
});
export const FogBugzStatus = Schema.Struct({
  connection: Schema.NullOr(FogBugzConnection),
  projects: Schema.Array(FogBugzProjectLink),
  compatibilityError: Schema.optionalKey(Schema.String),
});
export const FogBugzOperation = Schema.Literals([
  "edit",
  "assign",
  "resolve",
  "reactivate",
  "close",
  "reopen",
]);
export const FogBugzLabel = Schema.Struct({
  id: Schema.optionalKey(FogBugzId),
  name: Schema.String,
  color: Schema.String,
  description: Schema.optionalKey(Schema.String),
  mggmOnly: Schema.optionalKey(Schema.Boolean),
});
export type FogBugzLabel = typeof FogBugzLabel.Type;
export const FogBugzCaseEventAttachment = Schema.Struct({
  fileName: Schema.String,
  url: Schema.String,
  attachmentId: Schema.optionalKey(FogBugzId),
});
export type FogBugzCaseEventAttachment = typeof FogBugzCaseEventAttachment.Type;
export const FogBugzReactionUser = Schema.Struct({
  id: FogBugzId,
  name: Schema.String,
  dt: Schema.String,
});
export const FogBugzReaction = Schema.Struct({
  key: Schema.String,
  count: Schema.Int,
  mine: Schema.Boolean,
  users: Schema.Array(FogBugzReactionUser),
});
export const FogBugzCaseRelationSummary = Schema.Struct({
  id: FogBugzId,
  readable: Schema.Boolean,
  open: Schema.Boolean,
  title: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  categoryId: Schema.optionalKey(Schema.Int),
  categoryName: Schema.optionalKey(Schema.String),
  categoryIconType: Schema.optionalKey(Schema.Int),
  projectId: Schema.optionalKey(FogBugzId),
  projectName: Schema.optionalKey(Schema.String),
  intern: Schema.optionalKey(Schema.Boolean),
});
export type FogBugzCaseRelationSummary = typeof FogBugzCaseRelationSummary.Type;
export const FogBugzCaseNotificationEvent = Schema.Struct({
  eventId: FogBugzId,
  notifiedAt: Schema.String,
  oldestAt: Schema.NullOr(Schema.String),
  readAt: Schema.NullOr(Schema.String),
  actor: Schema.NullOr(Schema.String),
  original: Schema.NullOr(Schema.String),
  reason: Schema.Int,
  reasonLabel: Schema.String,
  snapshot: Schema.optionalKey(Schema.String),
  undoUntil: Schema.optionalKey(Schema.String),
  restoreSnapshot: Schema.optionalKey(Schema.String),
});
export type FogBugzCaseNotificationEvent = typeof FogBugzCaseNotificationEvent.Type;
export const FogBugzCaseNotifications = Schema.Struct({
  serverNow: Schema.String,
  caseSnapshot: Schema.optionalKey(Schema.String),
  events: Schema.Array(FogBugzCaseNotificationEvent),
});
export type FogBugzCaseNotifications = typeof FogBugzCaseNotifications.Type;
export const FogBugzMetadataSuggestion = Schema.Struct({
  vorschlagId: Schema.optionalKey(Schema.Int),
  erstellt: Schema.optionalKey(Schema.String),
  werte: Schema.Struct({
    falltitel: Schema.optionalKey(Schema.NullOr(Schema.String)),
    kategorie: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    bereich: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    xtProjekt: Schema.optionalKey(Schema.NullOr(Schema.String)),
    prioritaet: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    labels: Schema.optionalKey(Schema.Array(FogBugzId)),
  }),
  katalog: Schema.optionalKey(
    Schema.Struct({
      kategorien: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      bereiche: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      xtProjekte: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      prioritaeten: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      labels: Schema.optionalKey(Schema.Record(Schema.String, FogBugzLabel)),
    }),
  ),
});
export type FogBugzMetadataSuggestion = typeof FogBugzMetadataSuggestion.Type;
export const FogBugzCaseHinweise = Schema.Struct({
  zielfehler: Schema.String,
  zuordnungFehlt: Schema.Boolean,
  zuordnungText: Schema.String,
  freigabeFehlt: Schema.Boolean,
  freigabeText: Schema.String,
  bugAbrechenbar: Schema.Boolean,
  bugText: Schema.String,
  mehrGesamt: Schema.String,
  mehrFreigabe: Schema.String,
  erstpruefung: Schema.Boolean,
  metadatenZustand: Schema.String,
  metadatenVorschlag: Schema.optionalKey(FogBugzMetadataSuggestion),
});
export type FogBugzCaseHinweise = typeof FogBugzCaseHinweise.Type;
const FogBugzAccount = Schema.Struct({
  connectionId: Schema.String,
  baseUrl: Schema.String,
  personId: FogBugzId,
});
export const FogBugzEditTarget = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  caseId: FogBugzId,
  ...FogBugzAccount.fields,
});
export const FogBugzThreadTarget = Schema.Struct({
  projectId: ProjectId,
  caseId: FogBugzId,
  ...FogBugzAccount.fields,
});
export const FogBugzOptionsInput = Schema.Struct({
  ...FogBugzEditTarget.fields,
  field: Schema.Literals([
    "status",
    "assignee",
    "priority",
    "category",
    "area",
    "milestone",
    "labels",
    "xtProject",
    "xtCase",
    "notify",
  ]),
  latestEventId: Schema.optionalKey(FogBugzId),
  query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  categoryId: Schema.optionalKey(FogBugzId),
  intern: Schema.optionalKey(Schema.Boolean),
});
export const FogBugzOption = Schema.Struct({
  id: FogBugzId,
  name: Schema.String,
  resolved: Schema.optionalKey(Schema.Boolean),
  value: Schema.optionalKey(Schema.String),
  color: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  mggmOnly: Schema.optionalKey(Schema.Boolean),
  mggmUser: Schema.optionalKey(Schema.Boolean),
  xtProjectUuid: Schema.optionalKey(Schema.String),
  xtProjectName: Schema.optionalKey(Schema.String),
});
export const FogBugzAttachmentUpload = Schema.Struct({
  name: TrimmedNonEmptyString.check(
    Schema.isMaxLength(255),
    Schema.isPattern(/^(?!\.\.?$)[^/\\\x00-\x1f\x7f]+$/),
  ),
  mimeType: Schema.String.check(Schema.isMaxLength(255)),
  contentBase64: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(35_000_000)),
});
export type FogBugzAttachmentUpload = typeof FogBugzAttachmentUpload.Type;
const MAX_FOGBUGZ_ATTACHMENTS_BASE64_CHARS = 70_000_000;
export const FogBugzUpdateInput = Schema.Struct({
  ...FogBugzEditTarget.fields,
  latestEventId: Schema.optionalKey(FogBugzId),
  change: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("submitChanges"),
      body: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(65_536))),
      intern: Schema.optionalKey(Schema.Boolean),
      ohneMail: Schema.optionalKey(Schema.Boolean),
      notifyPersonIds: Schema.optionalKey(Schema.Array(FogBugzId).check(Schema.isMaxLength(50))),
      attachments: Schema.optionalKey(
        Schema.Array(FogBugzAttachmentUpload).check(
          Schema.isMaxLength(10),
          Schema.makeFilter(
            (attachments) =>
              attachments.reduce((sum, item) => sum + item.contentBase64.length, 0) <=
              MAX_FOGBUGZ_ATTACHMENTS_BASE64_CHARS,
            { expected: "attachments within 50 MiB total upload limit" },
          ),
        ),
      ),
      title: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
      categoryId: Schema.optionalKey(FogBugzId),
      priorityId: Schema.optionalKey(FogBugzId),
      statusId: Schema.optionalKey(FogBugzId),
      personId: Schema.optionalKey(FogBugzId),
      areaId: Schema.optionalKey(FogBugzId),
      milestoneId: Schema.optionalKey(FogBugzId),
      xtProjectUuid: Schema.optionalKey(
        Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
      ),
      xtFallId: Schema.optionalKey(Schema.NullOr(FogBugzId)),
      operation: Schema.optionalKey(Schema.Literals(["close", "reopen"])),
    }),
    Schema.Struct({
      kind: Schema.Literal("comment"),
      body: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(65_536)),
      intern: Schema.optionalKey(Schema.Boolean),
      ohneMail: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.Struct({ kind: Schema.Literal("assign"), personId: FogBugzId }),
    Schema.Struct({ kind: Schema.Literal("status"), statusId: FogBugzId }),
    Schema.Struct({ kind: Schema.Literals(["close", "reopen"]) }),
    Schema.Struct({
      kind: Schema.Literal("title"),
      title: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
    }),
    Schema.Struct({ kind: Schema.Literal("priority"), priorityId: FogBugzId }),
    Schema.Struct({ kind: Schema.Literal("category"), categoryId: FogBugzId }),
    Schema.Struct({ kind: Schema.Literal("area"), areaId: FogBugzId }),
    Schema.Struct({ kind: Schema.Literal("milestone"), milestoneId: FogBugzId }),
    Schema.Struct({ kind: Schema.Literal("xtProject"), uuid: Schema.NullOr(Schema.String) }),
    Schema.Struct({ kind: Schema.Literal("internal"), intern: Schema.Boolean }),
    Schema.Struct({
      kind: Schema.Literal("applyMetadata"),
      title: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
      categoryId: Schema.optionalKey(FogBugzId),
      areaId: Schema.optionalKey(FogBugzId),
      priorityId: Schema.optionalKey(FogBugzId),
      xtProjectUuid: Schema.optionalKey(Schema.String),
      addLabelIds: Schema.optionalKey(Schema.Array(FogBugzId)),
    }),
    Schema.Struct({ kind: Schema.Literal("addLabel"), labelId: FogBugzId }),
    Schema.Struct({ kind: Schema.Literal("removeLabel"), labelId: FogBugzId }),
    Schema.Struct({
      kind: Schema.Literal("editEvent"),
      eventId: FogBugzId,
      body: Schema.String.check(Schema.isMaxLength(65_536)),
      ixEdit: Schema.optionalKey(Schema.Int),
      ohneMail: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.Struct({
      kind: Schema.Literal("toggleReaction"),
      eventId: FogBugzId,
      reaction: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(32)),
    }),
    Schema.Struct({
      kind: Schema.Literal("togglePin"),
      eventId: FogBugzId,
      pinned: Schema.Boolean,
    }),
    Schema.Struct({
      kind: Schema.Literal("toggleInternal"),
      eventId: FogBugzId,
      intern: Schema.Boolean,
    }),
    Schema.Struct({
      kind: Schema.Literal("confirmNotification"),
      eventId: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      snapshot: TrimmedNonEmptyString,
    }),
    Schema.Struct({
      kind: Schema.Literal("restoreNotification"),
      eventId: FogBugzId,
      snapshot: TrimmedNonEmptyString,
    }),
  ]),
});
export const FogBugzCase = Schema.Struct({
  id: FogBugzId,
  title: Schema.String,
  projectId: FogBugzId,
  areaId: Schema.optionalKey(FogBugzId),
  projectName: Schema.String,
  status: Schema.String,
  editing: Schema.optionalKey(
    Schema.Struct({
      operations: Schema.Array(FogBugzOperation),
      latestEventId: FogBugzId,
      statusId: FogBugzId,
    }),
  ),
  open: Schema.Boolean,
  assignedTo: Schema.Int,
  assignedToName: Schema.String,
  priority: Schema.String,
  priorityId: Schema.optionalKey(FogBugzId),
  categoryId: Schema.Int,
  categoryName: Schema.String,
  categoryIconType: Schema.Int,
  openedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  notifiedAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(Schema.String),
  labels: Schema.optionalKey(Schema.Array(FogBugzLabel)),
});
export type FogBugzCase = typeof FogBugzCase.Type;
export const FogBugzCaseEvent = Schema.Struct({
  id: FogBugzId,
  author: Schema.String,
  createdAt: Schema.NullOr(Schema.String),
  text: Schema.String,
  eventType: Schema.optionalKey(Schema.Int),
  verb: Schema.optionalKey(Schema.String),
  evtDescription: Schema.optionalKey(Schema.String),
  changes: Schema.optionalKey(Schema.String),
  intern: Schema.optionalKey(Schema.Boolean),
  ohneMail: Schema.optionalKey(Schema.Boolean),
  angepinnt: Schema.optionalKey(Schema.Boolean),
  pinOrder: Schema.optionalKey(Schema.Int),
  pinnedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  canTogglePin: Schema.optionalKey(Schema.Boolean),
  canToggleInternal: Schema.optionalKey(Schema.Boolean),
  editable: Schema.optionalKey(Schema.Boolean),
  isEmail: Schema.optionalKey(Schema.Boolean),
  format: Schema.optionalKey(Schema.String),
  ixEdit: Schema.optionalKey(Schema.Int),
  revisedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  revisedBy: Schema.optionalKey(Schema.String),
  canAddReaction: Schema.optionalKey(Schema.Boolean),
  reactions: Schema.optionalKey(Schema.Array(FogBugzReaction)),
  attachments: Schema.optionalKey(Schema.Array(FogBugzCaseEventAttachment)),
});
export type FogBugzCaseEvent = typeof FogBugzCaseEvent.Type;
export const FogBugzAufwand = Schema.Struct({
  hrsBillableEst: Schema.Finite,
  hrsCurrEst: Schema.Finite,
  hrsXtTotal: Schema.Finite,
  hrsXtBillable: Schema.Finite,
  hrsXtCurrentMonthTotal: Schema.Finite,
  hrsXtCurrentMonthBillable: Schema.Finite,
  sAbrechnungsregeln: Schema.optionalKey(Schema.String),
});
export const FogBugzCaseContext = Schema.Struct({
  case: FogBugzCase,
  url: Schema.String,
  events: Schema.Array(FogBugzCaseEvent),
  bereich: Schema.optionalKey(Schema.String),
  teilprojekt: Schema.optionalKey(Schema.String),
  milestoneId: Schema.optionalKey(FogBugzId),
  intern: Schema.optionalKey(Schema.Boolean),
  labels: Schema.optionalKey(Schema.Array(FogBugzLabel)),
  benachrichtigung: Schema.optionalKey(
    Schema.Struct({ anzahl: Schema.Int, datum: Schema.String, seit: Schema.NullOr(Schema.String) }),
  ),
  aufwand: Schema.optionalKey(FogBugzAufwand),
  mostRecentEventFirst: Schema.optionalKey(Schema.Boolean),
  mggmView: Schema.optionalKey(Schema.Boolean),
  canChangeLabels: Schema.optionalKey(Schema.Boolean),
  allowEventReactions: Schema.optionalKey(Schema.Boolean),
  caseNotificationsEnabled: Schema.optionalKey(Schema.Boolean),
  dueAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  correspondent: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  custom1Name: Schema.optionalKey(Schema.String),
  computer: Schema.optionalKey(Schema.String),
  custom2Name: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  xtProjectId: Schema.optionalKey(Schema.String),
  xtProjectName: Schema.optionalKey(Schema.String),
  xtFallId: Schema.optionalKey(FogBugzId),
  xtFallTitle: Schema.optionalKey(Schema.String),
  xtZielFehler: Schema.optionalKey(Schema.String),
  effectiveXtProjectId: Schema.optionalKey(Schema.String),
  effectiveXtProjectName: Schema.optionalKey(Schema.String),
  showXtStartButton: Schema.optionalKey(Schema.Boolean),
  canStartXtTimer: Schema.optionalKey(Schema.Boolean),
  xtStartUnavailableReason: Schema.optionalKey(Schema.String),
  parent: Schema.optionalKey(FogBugzCaseRelationSummary),
  subcases: Schema.optionalKey(Schema.Array(FogBugzCaseRelationSummary)),
  related: Schema.optionalKey(Schema.Array(FogBugzCaseRelationSummary)),
  duplicates: Schema.optionalKey(Schema.Array(FogBugzCaseRelationSummary)),
  duplicateOf: Schema.optionalKey(FogBugzCaseRelationSummary),
  notifications: Schema.optionalKey(FogBugzCaseNotifications),
  hinweise: Schema.optionalKey(FogBugzCaseHinweise),
  linkedProjectId: Schema.optionalKey(ProjectId),
  releases: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        testDatum: Schema.String,
        live: Schema.String,
        intern: Schema.optionalKey(
          Schema.Struct({
            risiko: Schema.Int,
            teststand: Schema.Int,
            verantwortlich: Schema.String,
          }),
        ),
      }),
    ),
  ),
  releaseFehler: Schema.optionalKey(Schema.Boolean),
  projektVerknuepfungen: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: ThreadId,
        // Only expose a thread title for links to the requested case.
        titel: Schema.NullOr(Schema.String),
      }),
    ),
  ),
});
export type FogBugzCaseContext = typeof FogBugzCaseContext.Type;
export const FogBugzCaseContextInput = Schema.Union([
  Schema.Struct({ threadId: ThreadId, caseId: FogBugzId }),
  Schema.Struct({
    projectId: Schema.optionalKey(ProjectId),
    caseId: FogBugzId,
    account: Schema.optionalKey(FogBugzAccount),
    mitFallkopf: Schema.optionalKey(Schema.Boolean),
  }),
]);
export const FogBugzThreadXtStart = Schema.Struct({
  show: Schema.Boolean,
  canStart: Schema.Boolean,
  projectName: Schema.optionalKey(Schema.String),
  unavailableReason: Schema.optionalKey(Schema.String),
});
export const FogBugzThreadLink = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  caseId: FogBugzId,
  title: Schema.String,
  url: Schema.String,
  aufwand: Schema.optionalKey(FogBugzAufwand),
  xtStart: Schema.optionalKey(FogBugzThreadXtStart),
  caseGitEnabled: Schema.optionalKey(Schema.Boolean),
});
const FogBugzNonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const FogBugzActiveXtTimer = Schema.Struct({
  active: Schema.Boolean,
  serverNow: Schema.String,
  uuidXtTime: Schema.optionalKey(Schema.String),
  uuidXtProject: Schema.optionalKey(Schema.String),
  clientName: Schema.optionalKey(Schema.String),
  projectPath: Schema.optionalKey(Schema.String),
  projectLabel: Schema.optionalKey(Schema.String),
  secondsActive: Schema.optionalKey(FogBugzNonNegativeInt),
  minutesToday: Schema.optionalKey(FogBugzNonNegativeInt),
  syncConfirmed: Schema.optionalKey(Schema.Boolean),
  paused: Schema.optionalKey(Schema.Boolean),
  activeTimers: Schema.optionalKey(FogBugzNonNegativeInt),
  stopUnavailableReason: Schema.optionalKey(Schema.String),
  caseId: Schema.optionalKey(FogBugzId),
  caseTitle: Schema.optionalKey(Schema.String),
});
export type FogBugzActiveXtTimer = typeof FogBugzActiveXtTimer.Type;
export const FogBugzStartXtTimerInput = Schema.Struct({
  ...FogBugzEditTarget.fields,
  requestId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
});
export const FogBugzStopXtTimerInput = Schema.Struct({
  ...FogBugzAccount.fields,
  uuidXtTime: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export const FogBugzCaseGitCheckout = Schema.Struct({
  caseId: FogBugzId,
  repositoryId: Schema.String,
  cwd: Schema.String,
  canWrite: Schema.Boolean,
  syncIssue: Schema.optional(Schema.String),
});
export const FogBugzCaseGitState = Schema.Struct({
  checkout: FogBugzCaseGitCheckout,
  revision: Schema.String,
  paths: Schema.Array(Schema.String),
});
export const FogBugzCaseGitInput = Schema.Struct({
  threadId: ThreadId,
  action: Schema.Union([
    Schema.Struct({ type: Schema.Literal("status") }),
    Schema.Struct({
      type: Schema.Literal("commit"),
      revision: TrimmedNonEmptyString,
      message: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
    }),
    Schema.Struct({ type: Schema.Literal("revert"), revision: TrimmedNonEmptyString }),
  ]),
});
export const FogBugzCaseFilesInput = Schema.Struct({
  threadId: ThreadId,
  action: Schema.Union([
    Schema.Struct({ type: Schema.Literal("create-file"), path: TrimmedNonEmptyString }),
    Schema.Struct({ type: Schema.Literal("create-directory"), path: TrimmedNonEmptyString }),
    Schema.Struct({ type: Schema.Literal("delete"), path: TrimmedNonEmptyString }),
    Schema.Struct({
      type: Schema.Literal("upload"),
      files: Schema.Array(
        Schema.Struct({
          path: TrimmedNonEmptyString,
          attachmentId: Schema.NullOr(TrimmedNonEmptyString),
        }),
      ).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    }),
  ]),
});
export const FogBugzThreadCase = Schema.Struct({
  threadId: ThreadId,
  case: FogBugzCase,
});
export const FogBugzCaseList = Schema.Struct({
  cases: Schema.Array(FogBugzCase),
  threads: Schema.Array(FogBugzThreadLink),
  truncated: Schema.Boolean,
  projects: Schema.Array(
    Schema.Struct({
      projectId: ProjectId,
      fogbugzProjectId: FogBugzId,
      fogbugzAreaId: Schema.optionalKey(Schema.NullOr(FogBugzId)),
    }),
  ),
});
export const FogBugzConnectInput = Schema.Struct({
  baseUrl: TrimmedNonEmptyString,
  username: TrimmedNonEmptyString,
  password: Schema.String.check(Schema.isMaxLength(4096)),
});
export const FogBugzCasesInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(200)),
  state: Schema.Literals(["open", "closed", "all"]),
  assignedToMe: Schema.Boolean,
  issueFilters: Schema.optionalKey(
    Schema.Struct({
      involvement: IssueInvolvement,
      sort: IssueListSort,
      labels: IssueListInput.fields.labels,
      assignee: IssueListInput.fields.assignee,
      excludeProjectIds: IssueListInput.fields.excludeProjectIds,
    }),
  ),
  projectId: Schema.optionalKey(ProjectId),
});
export const FogBugzLinkThreadInput = Schema.Union([
  Schema.Struct({ threadId: ThreadId, caseId: Schema.NullOr(FogBugzId) }),
  Schema.Struct({ threadId: ThreadId, fall: FogBugzThreadTarget }),
]);
export const FogBugzCreateThreadInput = Schema.Struct({
  commandId: CommandId,
  threadId: ThreadId,
  projectId: ProjectId,
  caseId: FogBugzId,
  modelSelection: ModelSelection,
});

const messages = {
  invalid_query: "FogBugz cannot search for this text or label.",
  case_conflict: "The case has changed. Refresh it before submitting again.",
  case_action: "This action or selection is unavailable for this case.",
  unsupported:
    "This FogBugz version does not support this integration feature. Check Settings > MGGM for details.",
  project_groups_unsupported:
    "This FogBugz version does not support project groups. Existing links are preserved. Update FogBugz or explicitly link a single project.",
  case_git_changed:
    "Case files changed since confirmation. Review the current changes and try again.",
  case_files_path:
    "Use a relative case file path without reserved names, traversal, or symbolic links.",
  case_files_exists: "The destination already exists. Choose another name or delete it first.",
  case_files_readonly: "This FogBugz account cannot change case files.",
  case_files_busy: "Wait for the agent's turn to finish before changing case files.",
  case_files_limit: "The case file size, upload group, or repository limit would be exceeded.",
  case_files_io: "Could not change case files. Refresh the files and try again.",
  case_git_unavailable:
    "Case Git files are unavailable. The FogBugz project may have file storage disabled, or this account may lack access to it.",
  connection_required: "Configure FogBugz in Settings > MGGM first.",
  authentication: "FogBugz sign-in failed or expired. Sign in again in Settings > MGGM.",
  network: "Could not reach the FogBugz API.",
  response: "FogBugz returned an invalid API response.",
  access: "The FogBugz case or project is not accessible to this account.",
  url: "Use an HTTPS base URL without credentials, a query, or a fragment. HTTP is allowed for localhost and private IP addresses.",
  storage: "Could not save or load the FogBugz integration.",
  mcp_registration: "Could not register the FogBugz MCP server in this environment's settings.",
  project: "Link this T3 project to the case's FogBugz project first.",
  area: "The FogBugz area must belong to the directly linked project. Project groups cannot be restricted to an area.",
  case_area: "This case is outside the FogBugz area linked to this T3 project.",
  thread: "Could not create or load the T3 thread.",
  thread_link_conflict:
    "Choose an active thread in this project that is not linked to another FogBugz case.",
  case_git:
    "Could not prepare the case Git checkout. Check the case file storage, permissions, and Git connection.",
} as const;
export class FogBugzError extends Schema.TaggedError<FogBugzError>()("FogBugzError", {
  code: Schema.Literals(Object.keys(messages) as Array<keyof typeof messages>),
}) {
  override get message() {
    return messages[this.code];
  }
}

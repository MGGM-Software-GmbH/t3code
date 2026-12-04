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
const FogBugzAccount = Schema.Struct({
  connectionId: Schema.String,
  baseUrl: Schema.String,
  personId: FogBugzId,
});
export const FogBugzEditTarget = Schema.Struct({
  projectId: ProjectId,
  caseId: FogBugzId,
  ...FogBugzAccount.fields,
});
export const FogBugzOptionsInput = Schema.Struct({
  ...FogBugzEditTarget.fields,
  field: Schema.Literals(["status", "assignee"]),
  latestEventId: Schema.optionalKey(FogBugzId),
});
export const FogBugzOption = Schema.Struct({
  id: FogBugzId,
  name: Schema.String,
  resolved: Schema.optionalKey(Schema.Boolean),
});
export const FogBugzUpdateInput = Schema.Struct({
  ...FogBugzEditTarget.fields,
  latestEventId: FogBugzId,
  change: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("comment"),
      body: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(65_536)),
    }),
    Schema.Struct({ kind: Schema.Literal("assign"), personId: FogBugzId }),
    Schema.Struct({ kind: Schema.Literal("status"), statusId: FogBugzId }),
    Schema.Struct({ kind: Schema.Literals(["close", "reopen"]) }),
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
});
export type FogBugzCase = typeof FogBugzCase.Type;
export const FogBugzCaseEvent = Schema.Struct({
  id: FogBugzId,
  author: Schema.String,
  createdAt: Schema.NullOr(Schema.String),
  text: Schema.String,
  verb: Schema.optionalKey(Schema.String),
  evtDescription: Schema.optionalKey(Schema.String),
  changes: Schema.optionalKey(Schema.String),
  intern: Schema.optionalKey(Schema.Boolean),
  ohneMail: Schema.optionalKey(Schema.Boolean),
  angepinnt: Schema.optionalKey(Schema.Boolean),
});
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
  intern: Schema.optionalKey(Schema.Boolean),
  labels: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, color: Schema.String })),
  ),
  benachrichtigung: Schema.optionalKey(
    Schema.Struct({ anzahl: Schema.Int, datum: Schema.String, seit: Schema.NullOr(Schema.String) }),
  ),
  aufwand: Schema.optionalKey(FogBugzAufwand),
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
    projectId: ProjectId,
    caseId: FogBugzId,
    account: Schema.optionalKey(FogBugzAccount),
    mitFallkopf: Schema.optionalKey(Schema.Boolean),
  }),
]);
export const FogBugzThreadLink = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  caseId: FogBugzId,
  title: Schema.String,
  url: Schema.String,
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
  Schema.Struct({ threadId: ThreadId, fall: FogBugzEditTarget }),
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

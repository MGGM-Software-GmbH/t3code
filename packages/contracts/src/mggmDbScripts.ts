import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

const Text = Schema.String.check(Schema.isMaxLength(1_048_576));
export class MggmDbScriptError extends Schema.TaggedError<MggmDbScriptError>()(
  "MggmDbScriptError",
  { code: Schema.String, message: Schema.String },
) {}
export const MggmDbProjectInput = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
});
export const MggmDbContext = Schema.Struct({
  projectName: Schema.String,
  root: Schema.String,
  dialect: Schema.Literals(["postgresql", "mssql"]),
  updateDirectory: Schema.String,
  hotfixDirectory: Schema.String,
  hotfixCreationReason: Schema.NullOr(Schema.String),
  executionReason: Schema.String,
  batchExists: Schema.Boolean,
  caseId: Schema.NullOr(Schema.Number),
});
export const MggmDbPreviewInput = Schema.Struct({
  ...MggmDbProjectInput.fields,
  kind: Schema.Literals(["update", "hotfix"]),
  sourcePath: Schema.String.check(Schema.isMaxLength(4096)),
  sql: Text,
  scriptName: Schema.String.check(Schema.isMaxLength(100)),
  description: Schema.String.check(Schema.isMaxLength(250)),
  author: Schema.String.check(Schema.isMaxLength(120)),
  caseNumber: Schema.String.check(Schema.isMaxLength(20)),
});
export const MggmDbPreview = Schema.Struct({
  id: Schema.String,
  number: Schema.Number,
  relativePath: Schema.String,
  content: Text,
  hash: Schema.String,
});
export const MggmDbCreateInput = Schema.Struct({
  ...MggmDbProjectInput.fields,
  previewId: Schema.String,
  hash: Schema.String,
});
export const MggmDbReadInput = Schema.Struct({
  ...MggmDbProjectInput.fields,
  relativePath: Schema.String.check(Schema.isMaxLength(4096)),
});
export const MggmDbSource = Schema.Struct({ content: Text });

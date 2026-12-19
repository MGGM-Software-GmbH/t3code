import * as Schema from "effect/Schema";

/** Cache contents and expiry policy remain owned by pd-secrets. */
export const PdSecretsStatus = Schema.Struct({
  state: Schema.Literals(["not-installed", "connected", "disconnected"]),
});
export type PdSecretsStatus = typeof PdSecretsStatus.Type;

const Password = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
  // PTY input must reject terminal controls and line breaks.
  Schema.isPattern(/^[^\x00-\x1f\x7f]+$/),
);
export const PdSecretsLoginInput = Schema.Struct({
  password: Schema.RedactedFromValue(Password, { label: "pd-secrets password" }),
});
export type PdSecretsLoginInput = typeof PdSecretsLoginInput.Type;

export const PdSecretsRespondInput = Schema.Struct({
  flowId: Schema.String,
  code: Schema.RedactedFromValue(Schema.String.check(Schema.isPattern(/^\d{6,8}$/)), {
    label: "pd-secrets TOTP",
  }),
});
export type PdSecretsRespondInput = typeof PdSecretsRespondInput.Type;

export const PdSecretsLoginResult = Schema.Union([
  Schema.Struct({ phase: Schema.Literal("connected") }),
  Schema.Struct({ phase: Schema.Literal("totp"), flowId: Schema.String }),
]);
export type PdSecretsLoginResult = typeof PdSecretsLoginResult.Type;

export const PdSecretsMaintenanceResult = Schema.Struct({
  status: Schema.Literals(["ran", "disabled", "missing-default", "disconnected"]),
});
export type PdSecretsMaintenanceResult = typeof PdSecretsMaintenanceResult.Type;

const FAILURE_MESSAGES = {
  not_installed: "pd-secrets is not installed on this environment.",
  check_failed: "Could not check pd-secrets on this environment.",
  busy: "Another pd-secrets sign-in or maintenance run is already in progress on this environment.",
  login_failed: "pd-secrets sign-in failed. Check your password, TOTP code, and server connection.",
  post_login_failed:
    "pd-secrets is connected, but the post-login script failed. Check the maintenance script in Settings → MGGM on this environment.",
  maintenance_failed:
    "The workplace maintenance script failed. Check the script path and pd-secrets status in Settings → MGGM on this environment.",
  configuration: "pd-secrets did not request a password. Configure pd-secrets in a terminal first.",
  expired: "This pd-secrets sign-in expired. Start sign-in again.",
  cancelled: "pd-secrets sign-in was cancelled.",
  browser_disabled: "Browser sign-in via pd-secrets is disabled in Settings → MGGM.",
  browser_origin_denied:
    "This browser credential is not allowed at the requested origin. Check the URL field of its Password Depot entry.",
  browser_url_unavailable:
    "Could not read the Password Depot URL field. Include url in pd-secrets config and refresh its cache.",
  browser_cache_disconnected:
    "The pd-secrets cache is disconnected or expired. Sign in to pd-secrets again before filling browser credentials.",
  browser_timeout:
    "Reading browser credentials from pd-secrets timed out. Check its connection and try again.",
  credential_failed:
    "Could not read the requested browser credentials from pd-secrets. Check its connection and the USERNAME/PASSWORD mappings.",
} as const;

/** CLI output can contain credentials and must never become an RPC error. */
export class PdSecretsError extends Schema.TaggedError<PdSecretsError>()("PdSecretsError", {
  reason: Schema.Literals(Object.keys(FAILURE_MESSAGES) as Array<keyof typeof FAILURE_MESSAGES>),
}) {
  override get message(): string {
    return FAILURE_MESSAGES[this.reason];
  }
}

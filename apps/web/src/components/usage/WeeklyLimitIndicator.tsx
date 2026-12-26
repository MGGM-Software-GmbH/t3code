import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useGT, useMessages, T, Var } from "gt-react";
import { useAtomValue } from "@effect/atom-react";

import {
  antigravityGeminiWeeklyWindows,
  collectLimitAccounts,
  monthlyLimitWindow,
  remainingPercent,
  summarizeMonthlyLimit,
  summarizeWeeklyLimits,
  shouldShowWeeklyLimit,
  type LimitAccount,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { collectLimitNotices, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import { useState, type ReactElement } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { formatGermanTimestamp } from "../../timestampFormat";
import { AntigravityIcon } from "../Icons";
import { ComposerControl } from "../chat/ComposerControl";
import { providerClients } from "../settings/providerDriverMeta";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { UsageIndicatorDetails } from "./UsageIndicatorDetails";
import { resetExpiringSoon } from "./resetCreditExpiry";
import { readUsagePagePreferences, saveUsagePagePreferences } from "./usagePagePreferences";

const EMPTY_NOTICES: readonly string[] = [];

/** Keep the expiry attached to its account and the local timestamp on one line. */
function BankedResetExpiry({
  credits,
  now,
}: {
  readonly credits: LimitAccount["limits"]["resetCredits"];
  readonly now: number;
}) {
  const uebersetzen = useGT();
  return (
    <div className="flex flex-wrap gap-x-1 text-muted-foreground">
      <span className="whitespace-nowrap">
        <T>Next banked reset expiry: </T>
      </span>
      <span className="whitespace-nowrap">
        {credits?.availableCount === 0 ? (
          "none"
        ) : credits?.nextExpiresAt ? (
          <>
            <T>
              <time
                dateTime={credits.nextExpiresAt}
                className={
                  resetExpiringSoon(credits.nextExpiresAt, now)
                    ? "text-reset-expiry-foreground"
                    : undefined
                }
              >
                <Var>{formatGermanTimestamp(credits.nextExpiresAt)}</Var>
              </time>
              <Var> </Var>
              (local time)
            </T>
          </>
        ) : (
          uebersetzen`not reported`
        )}
      </span>
    </div>
  );
}

function accountName(account: LimitAccount) {
  return (
    account.displayName ?? providerClients.get(account.driver)?.label ?? String(account.driver)
  );
}

/** Each inner arc is one day; a partial arc shows time elapsed in the current day. */
function dayArc(start: number, end: number) {
  const point = (angle: number) => {
    const radians = ((angle - 90) * Math.PI) / 180;
    return `${16 + 10.8 * Math.cos(radians)} ${16 + 10.8 * Math.sin(radians)}`;
  };
  return `M ${point(start)} A 10.8 10.8 0 0 1 ${point(end)}`;
}

function filterPresentationsByDriver(
  presentations: LimitPresentations,
  predicate: (driver: LimitAccount["driver"]) => boolean,
  includeUnscopedHubNotices: boolean,
): LimitPresentations {
  const filtered = new Map<
    EnvironmentId,
    LimitPresentations extends ReadonlyMap<EnvironmentId, infer V> ? V : never
  >();
  for (const [environmentId, presentation] of presentations) {
    const serverConfig = presentation.serverConfig;
    filtered.set(environmentId, {
      ...presentation,
      serverConfig: serverConfig
        ? {
            ...serverConfig,
            providers: serverConfig.providers.filter(
              (provider) =>
                predicate(provider.driver) &&
                (provider.driver !== "antigravity" || provider.auth.status === "authenticated"),
            ),
            ...(serverConfig.usageLimitSources
              ? {
                  usageLimitSources: serverConfig.usageLimitSources.flatMap((source) => {
                    if (source.accounts.length === 0) {
                      return includeUnscopedHubNotices ? [source] : [];
                    }
                    const matching = source.accounts.filter((account) => predicate(account.driver));
                    return matching.length > 0 ? [{ ...source, accounts: matching }] : [];
                  }),
                }
              : {}),
          }
        : null,
    });
  }
  return filtered;
}

/** A static, neutral quota glyph; it reads snapshots and never requests a provider refresh. */
function WeeklyLimitIndicator({
  accounts,
  notices = EMPTY_NOTICES,
  title,
  render,
  onNavigate,
  model,
  providerBadge,
  autoRedeemAtWeeklyLimit = false,
}: {
  readonly accounts: readonly LimitAccount[];
  readonly notices?: readonly string[];
  readonly title: string;
  readonly render: ReactElement;
  readonly onNavigate?: () => void;
  readonly model?: string | undefined;
  readonly providerBadge?: "antigravity" | undefined;
  readonly autoRedeemAtWeeklyLimit?: boolean;
}) {
  const uebersetzen = useGT();
  const [openedAt, setOpenedAt] = useState(() => Date.now());
  const minute = useNowMinute();
  const now = Math.max(openedAt, Date.parse(`${minute}:00.000Z`));
  const summary = summarizeWeeklyLimits(accounts, now, { model });
  const percent = summary.remainingPercent;
  const banked = summary.bankedResets;
  const expiringSoon = resetExpiringSoon(summary.nextCreditExpiresAt, now);
  const elapsedDays = summary.elapsedDays;
  const isAntigravityOnly =
    accounts.length > 0 && accounts.every((account) => account.driver === "antigravity");
  const showAntigravityBadge = providerBadge === "antigravity" && !banked;
  const singleMember = summary.members.length === 1 ? summary.members[0]! : null;
  const extraGeminiWindows =
    singleMember?.account.driver === "antigravity"
      ? antigravityGeminiWeeklyWindows(singleMember.account.limits).filter(
          (window) => window.id !== singleMember.window.id,
        )
      : [];
  const label = `${title}: ${percent === null ? "unavailable" : `${percent}% remaining`}`;
  const time = formatGermanTimestamp;
  const navigate = useNavigate();
  return (
    <UsageIndicatorDetails
      wide
      render={render}
      label={label}
      onOpen={() => setOpenedAt(Date.now())}
      actionLabel={uebersetzen`Usage details`}
      desktopHint={uebersetzen`Click for usage details.`}
      onActivate={() => {
        saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "limits" });
        onNavigate?.();
        void navigate({ to: "/usage" });
      }}
      glyph={
        <span
          aria-hidden="true"
          className="inline-flex size-8 shrink-0 items-center justify-center text-muted-foreground"
        >
          {/* Keep the ring aligned with its label instead of inheriting negative icon margins. */}
          <svg viewBox="0 0 32 32" className="size-8" fill="none" data-composer-control-icon>
            <circle
              cx="16"
              cy="16"
              r="14.5"
              strokeWidth="2.2"
              className="stroke-current opacity-25"
            />
            {percent !== null ? (
              <circle
                cx="16"
                cy="16"
                r="14.5"
                pathLength="100"
                strokeWidth="2.2"
                strokeDasharray={`${percent} 100`}
                transform="rotate(-90 16 16)"
                className="stroke-current"
              />
            ) : null}
            {elapsedDays !== null
              ? Array.from({ length: 7 }, (_, day) => {
                  const start = (day * 360) / 7 + 3;
                  const end = ((day + 1) * 360) / 7 - 3;
                  const fraction = Math.max(0, Math.min(1, elapsedDays - day));
                  return (
                    <g key={day}>
                      <path
                        d={dayArc(start, end)}
                        strokeWidth="1.15"
                        className="stroke-current opacity-25"
                      />
                      {fraction > 0 ? (
                        <path
                          d={dayArc(start, start + (end - start) * fraction)}
                          strokeWidth="1.15"
                          className="stroke-current opacity-85"
                        />
                      ) : null}
                    </g>
                  );
                })
              : null}
            <text
              x="16"
              y={banked || showAntigravityBadge ? 15.6 : 18.8}
              textAnchor="middle"
              className="fill-current text-4xs font-medium tabular-nums"
            >
              {percent === null ? "?" : `${percent}%`}
            </text>
            {banked ? (
              <text
                x="16"
                y="23.5"
                textAnchor="middle"
                className={cn(
                  "fill-current text-5xs font-medium tabular-nums",
                  autoRedeemAtWeeklyLimit
                    ? "text-info-foreground"
                    : expiringSoon && "text-reset-expiry-foreground",
                )}
              >
                +{banked}
              </text>
            ) : showAntigravityBadge ? (
              <AntigravityIcon
                x={12.5}
                y={17.3}
                width={7}
                height={7}
                data-provider-badge="antigravity"
              />
            ) : null}
          </svg>
        </span>
      }
    >
      <div className="flex max-h-[calc(100dvh-5rem)] flex-col gap-2 overflow-y-auto text-left">
        <div className="font-medium">{title}</div>
        <div>
          {summary.capacityUnavailable
            ? uebersetzen`Combined percentage unavailable: plan capacities are unknown or not comparable.`
            : percent === null
              ? uebersetzen`No account-wide seven-day limit reported.`
              : uebersetzen`${{ wert1: percent }}% remaining`}
          {summary.members.length > 1 && !summary.capacityUnavailable && !isAntigravityOnly
            ? uebersetzen` · ${{ wert1: summary.members.length }} accounts, weighted by plan allowance`
            : null}
        </div>
        {singleMember?.account.driver === "antigravity" ? (
          <div className="text-muted-foreground">{singleMember.window.label}</div>
        ) : null}
        <div>
          {summary.elapsedDays === null
            ? uebersetzen`Weekly period elapsed: not reported`
            : uebersetzen`Weekly period elapsed: ${{ wert1: summary.elapsedDays.toFixed(1) }} of 7 days${{
                wert2:
                  summary.members.length > 1
                    ? ` (average of ${summary.reportedPeriods} accounts)`
                    : "",
              }}`}
          {summary.reportedPeriods < summary.members.length
            ? uebersetzen`; ${{ wert1: summary.members.length - summary.reportedPeriods }} periods not reported.`
            : null}
        </div>
        {!isAntigravityOnly || banked !== null ? (
          <div>
            {banked === null
              ? uebersetzen`Banked resets: not reported`
              : uebersetzen`Banked resets${{ wert1: accounts.length > 1 ? " (total)" : "" }}: ${{ wert2: banked }}`}
            {banked !== null && summary.unreportedResetCredits > 0
              ? uebersetzen`; ${{ wert1: summary.unreportedResetCredits }} accounts not reported.`
              : null}
            {summary.members.length === 1 ? (
              <BankedResetExpiry
                credits={summary.members[0]!.account.limits.resetCredits}
                now={now}
              />
            ) : null}
          </div>
        ) : null}
        <div>
          {summary.nextResetAt && Date.parse(summary.nextResetAt) <= now
            ? uebersetzen`Reported reset ${{ wert1: time(summary.nextResetAt) }}; awaiting updated limits.`
            : uebersetzen`Next regular reset: ${{ wert1: summary.nextResetAt ? time(summary.nextResetAt) : "not reported" }} (local time)`}
        </div>
        {extraGeminiWindows.length > 0 ? (
          <div className="flex flex-col gap-1">
            {extraGeminiWindows.map((window) => (
              <div key={window.id} className="flex flex-col gap-0.5">
                <span>
                  {window.label}:{" "}
                  <span className="whitespace-nowrap tabular-nums">
                    {uebersetzen`${{ wert1: remainingPercent(window) }}% remaining`}
                  </span>
                </span>
                <span className="text-muted-foreground">
                  {window.resetsAt
                    ? uebersetzen`Reset ${{ wert1: time(window.resetsAt) }}`
                    : uebersetzen`Reset not reported`}
                </span>
              </div>
            ))}
          </div>
        ) : null}
        {summary.members.length > 1 ? (
          summary.members.map(({ account, window, remainingPercent, elapsedDays, capacity }) => (
            <div
              key={account.key}
              role="group"
              aria-label={accountName(account)}
              className="flex flex-col gap-0.5"
            >
              <span>
                {accountName(account)}{" "}
                <span className="whitespace-nowrap tabular-nums">
                  <T>
                    (<Var>{remainingPercent}</Var>% remaining)
                  </T>
                </span>
              </span>
              <span className="text-muted-foreground">
                {account.driver === "antigravity" ? (
                  window.label
                ) : (
                  <>
                    {account.plan ? `${account.plan} · ` : ""}
                    {capacity === null
                      ? uebersetzen`Plan capacity unknown`
                      : uebersetzen`${{ wert1: capacity }}× Plus allowance`}
                  </>
                )}
              </span>
              <span className="text-muted-foreground">
                {window.resetsAt
                  ? uebersetzen`Reset ${{ wert1: time(window.resetsAt) }}`
                  : uebersetzen`Reset not reported`}
              </span>
              <span className="text-muted-foreground">
                {elapsedDays === null
                  ? uebersetzen`Period not reported`
                  : uebersetzen`${{ wert1: elapsedDays.toFixed(1) }} of 7 days elapsed`}
                {account.limits.resetCredits
                  ? uebersetzen` · ${{ wert1: account.limits.resetCredits.availableCount }} banked resets`
                  : ""}
              </span>
              {!isAntigravityOnly || account.limits.resetCredits ? (
                <BankedResetExpiry credits={account.limits.resetCredits} now={now} />
              ) : null}
            </div>
          ))
        ) : summary.members[0] ? (
          <div className="text-muted-foreground">
            {summary.members[0].account.plan ? <div>{summary.members[0].account.plan}</div> : null}
            <div>
              {summary.members[0].account.environments
                .map((environment) => environment.label)
                .join(", ") || summary.members[0].account.sourceLabel}
            </div>
          </div>
        ) : null}
        {summary.missing.map((account) => (
          <div key={account.key}>
            <T>
              <Var>{accountName(account)}</Var>: weekly limit unavailable
            </T>
          </div>
        ))}
        {notices.map((notice) => (
          <div key={notice}>{notice}</div>
        ))}
        <div className="text-muted-foreground">
          <T>
            Outer ring: weekly allowance remaining. Inner segments: seven days elapsed. +N: banked
            resets.
          </T>
        </div>
        <div className="text-muted-foreground">
          {summary.oldestCheckedAt
            ? uebersetzen`Updated ${{ wert1: time(summary.oldestCheckedAt) }}${{ wert2: summary.members.length > 1 ? " (oldest report)" : "" }}. `
            : null}
        </div>
      </div>
    </UsageIndicatorDetails>
  );
}

/** All connected accounts share the same deduplication and cache as the Limits page. */
export function SidebarWeeklyLimit() {
  const uebersetzen = useGT();
  const resolve = useMessages();
  const { isMobile, setOpenMobile } = useSidebar();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const primaryPresentations = filterPresentationsByDriver(
    presentations,
    (driver) => driver !== "antigravity",
    true,
  );
  const antigravityPresentations = filterPresentationsByDriver(
    presentations,
    (driver) => driver === "antigravity",
    false,
  );
  const primaryAccounts = collectLimitAccounts(primaryPresentations);
  const primaryNotices = collectLimitNotices(primaryPresentations, resolve);
  const antigravityAccounts = collectLimitAccounts(antigravityPresentations);
  const antigravityNotices = collectLimitNotices(antigravityPresentations, resolve);
  const showAntigravity = summarizeWeeklyLimits(antigravityAccounts).remainingPercent !== null;
  const showPrimary = primaryAccounts.length > 0 || primaryNotices.length > 0 || !showAntigravity;
  const closeMobileSidebar = () => {
    if (isMobile) setOpenMobile(false);
  };
  return (
    <>
      {showPrimary ? (
        <SidebarMenuItem className="shrink-0">
          <WeeklyLimitIndicator
            accounts={primaryAccounts}
            notices={primaryNotices}
            title={uebersetzen`Weekly limit, all accounts`}
            render={<SidebarMenuButton size="icon" />}
            onNavigate={closeMobileSidebar}
          />
        </SidebarMenuItem>
      ) : null}
      {showAntigravity ? (
        <SidebarMenuItem className="shrink-0">
          <WeeklyLimitIndicator
            accounts={antigravityAccounts}
            notices={antigravityNotices}
            providerBadge="antigravity"
            title={uebersetzen`Weekly limit, ${{ wert1: "Gemini (Antigravity)" }}`}
            render={<SidebarMenuButton size="icon" data-sidebar-antigravity-weekly-limit />}
            onNavigate={closeMobileSidebar}
          />
        </SidebarMenuItem>
      ) : null}
    </>
  );
}

/** Composer-only monthly quota ring matching the Codex weekly ring geometry. */
function MonthlyLimitIndicator({
  provider,
  environmentLabel,
  title,
  render,
}: {
  readonly provider: ServerProvider;
  readonly environmentLabel: string;
  readonly title: string;
  readonly render: ReactElement;
}) {
  const uebersetzen = useGT();
  const navigate = useNavigate();
  const [openedAt, setOpenedAt] = useState(() => Date.now());
  const minute = useNowMinute();
  const now = Math.max(openedAt, Date.parse(`${minute}:00.000Z`));
  const limits = provider.usageLimits;
  const summary = limits ? summarizeMonthlyLimit(limits, now) : null;
  if (summary === null) return null;
  const percent = summary.remainingPercent;
  const elapsedPercent = summary.elapsedShare === null ? null : summary.elapsedShare * 100;
  const label = `${title}: ${percent}% remaining`;
  const time = formatGermanTimestamp;
  const isComposerOnly = limits?.composerOnly === true;
  const openUsage = isComposerOnly
    ? undefined
    : () => {
        saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "limits" });
        void navigate({ to: "/usage" });
      };
  return (
    <UsageIndicatorDetails
      wide
      render={render}
      label={label}
      onOpen={() => setOpenedAt(Date.now())}
      actionLabel={isComposerOnly ? undefined : uebersetzen`Usage details`}
      desktopHint={isComposerOnly ? undefined : uebersetzen`Click for usage details.`}
      onActivate={openUsage}
      glyph={
        <span
          aria-hidden="true"
          className="inline-flex size-8 shrink-0 items-center justify-center text-muted-foreground"
        >
          {/* Keep the ring aligned with its label instead of inheriting negative icon margins. */}
          <svg viewBox="0 0 32 32" className="size-8" fill="none" data-composer-control-icon>
            <circle
              cx="16"
              cy="16"
              r="14.5"
              strokeWidth="2.2"
              className="stroke-current opacity-25"
            />
            <circle
              cx="16"
              cy="16"
              r="14.5"
              pathLength="100"
              strokeWidth="2.2"
              strokeDasharray={`${percent} 100`}
              transform="rotate(-90 16 16)"
              className="stroke-current"
            />
            {elapsedPercent !== null ? (
              <>
                <circle
                  cx="16"
                  cy="16"
                  r="10.8"
                  strokeWidth="1.15"
                  className="stroke-current opacity-25"
                  data-monthly-elapsed-track
                />
                {elapsedPercent > 0 ? (
                  <circle
                    cx="16"
                    cy="16"
                    r="10.8"
                    pathLength="100"
                    strokeWidth="1.15"
                    strokeDasharray={`${elapsedPercent} 100`}
                    transform="rotate(-90 16 16)"
                    className="stroke-current opacity-85"
                    data-monthly-elapsed-arc
                  />
                ) : null}
              </>
            ) : null}
            <text
              x="16"
              y="18.8"
              textAnchor="middle"
              className="fill-current text-4xs font-medium tabular-nums"
            >
              {`${percent}%`}
            </text>
          </svg>
        </span>
      }
    >
      <div className="flex max-h-[calc(100dvh-5rem)] flex-col gap-2 overflow-y-auto text-left">
        <div className="font-medium">{title}</div>
        <div>{uebersetzen`${{ wert1: percent }}% remaining`}</div>
        <div>
          {summary.elapsedDays === null || summary.totalDays === null
            ? uebersetzen`Monthly period elapsed: not reported`
            : uebersetzen`Monthly period elapsed: ${{ wert1: summary.elapsedDays.toFixed(1) }} of ${{ wert2: Math.round(summary.totalDays) }} days`}
        </div>
        <div>
          {summary.nextResetAt && Date.parse(summary.nextResetAt) <= now
            ? uebersetzen`Reported reset ${{ wert1: time(summary.nextResetAt) }}; awaiting updated limits.`
            : uebersetzen`Next regular reset: ${{ wert1: summary.nextResetAt ? time(summary.nextResetAt) : "not reported" }} (local time)`}
        </div>
        {summary.extraWindows.length > 0 ? (
          <div className="flex flex-col gap-1">
            {summary.extraWindows.map((window) => (
              <div key={window.id} className="flex flex-col gap-0.5">
                <span>
                  {window.label}:{" "}
                  <span className="whitespace-nowrap tabular-nums">
                    {uebersetzen`${{ wert1: remainingPercent(window) }}% remaining`}
                  </span>
                </span>
                <span className="text-muted-foreground">
                  {window.resetsAt
                    ? uebersetzen`Reset ${{ wert1: time(window.resetsAt) }}`
                    : uebersetzen`Reset not reported`}
                </span>
              </div>
            ))}
          </div>
        ) : null}
        <div className="text-muted-foreground">
          {provider.auth.label ? <div>{provider.auth.label}</div> : null}
          {environmentLabel ? <div>{environmentLabel}</div> : null}
        </div>
        <div className="text-muted-foreground">
          <T>Outer ring: monthly allowance remaining. Inner ring: monthly period elapsed.</T>
        </div>
        <div className="text-muted-foreground">
          {uebersetzen`Updated ${{ wert1: time(summary.checkedAt) }}${{ wert2: "" }}. `}
        </div>
      </div>
    </UsageIndicatorDetails>
  );
}

/** Resolve the selected instance in its own environment, even when instance ids repeat elsewhere. */
export function ComposerWeeklyLimit({
  environmentId,
  instanceId,
  model,
  size,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly model?: string | undefined;
  readonly size: "sm" | "xs";
}) {
  const uebersetzen = useGT();
  const resolve = useMessages();
  const autoRedeemAtWeeklyLimit = useEnvironmentSettings(
    environmentId,
    (settings) => settings.mggmCodexAutoRedeemAtWeeklyLimit,
  );
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const presentation = presentations.get(environmentId);
  const provider = presentation?.serverConfig?.providers.find(
    (provider) => provider.instanceId === instanceId,
  );
  const providerLabel =
    provider?.displayName ??
    (provider ? providerClients.get(provider.driver)?.label : undefined) ??
    instanceId;
  if (
    provider &&
    provider.enabled &&
    provider.installed &&
    isProviderAvailable(provider) &&
    provider.auth.status !== "unauthenticated" &&
    provider.usageLimits?.composerOnly === true &&
    monthlyLimitWindow(provider.usageLimits) !== null
  ) {
    return (
      <MonthlyLimitIndicator
        provider={provider}
        environmentLabel={presentation?.entry.target.label ?? ""}
        title={uebersetzen`Monthly limit, ${{ wert1: providerLabel }}`}
        render={<ComposerControl size={size} className="px-1" data-composer-weekly-limit />}
      />
    );
  }
  const accounts =
    presentation && provider
      ? collectLimitAccounts(
          new Map([[environmentId, { ...presentation, serverConfig: { providers: [provider] } }]]),
        )
      : [];
  const notice = provider?.usageLimits ? limitsNotice(provider.usageLimits, resolve) : null;
  if (
    !provider ||
    !shouldShowWeeklyLimit(provider, model) ||
    (provider.driver === "antigravity" &&
      (provider.auth.status !== "authenticated" || accounts.length === 0))
  ) {
    return null;
  }
  return (
    <WeeklyLimitIndicator
      accounts={accounts}
      model={model}
      autoRedeemAtWeeklyLimit={provider.driver === "codex" && autoRedeemAtWeeklyLimit}
      notices={notice ? [notice] : []}
      title={uebersetzen`Weekly limit, ${{ wert1: providerLabel }}`}
      render={<ComposerControl size={size} className="px-1" data-composer-weekly-limit />}
    />
  );
}

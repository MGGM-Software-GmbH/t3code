import { useGT } from "gt-react";
import { LockIcon, XIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

interface FogBugzLabelStyleTokens {
  readonly backgroundColor: string;
  readonly color: string;
  readonly borderColor: string;
}

function roundLikeFogBugz(value: number): number {
  return Math.floor(value + 0.5);
}

function clampPercent(value: number): number {
  const rounded = roundLikeFogBugz(value);
  if (rounded < 5) return 5;
  if (rounded > 95) return 95;
  return rounded;
}

/**
 * Computes CSS `light-dark(...)` pill styles matching FogBugz `CCaseLabel.CaseLabelColors`.
 * Preserves high contrast tinted background, border, and foreground text for any 6-hex label color.
 */
function fogbugzLabelPillColors(rawColor: string | null | undefined): FogBugzLabelStyleTokens {
  const hex = (rawColor ?? "").trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) {
    return {
      backgroundColor: "light-dark(rgba(100, 116, 139, 0.16), rgba(148, 163, 184, 0.20))",
      color: "light-dark(hsl(215, 25%, 20%), hsl(215, 20%, 82%))",
      borderColor: "light-dark(hsl(215, 25%, 20%), hsl(215, 20%, 82%))",
    };
  }
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);

  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = ((max + min) / 2) * 100;

  let h = 0;
  let s = 0;
  if (delta > 0) {
    s = (delta / (1 - Math.abs(2 * (l / 100) - 1))) * 100;
    if (max === rn) {
      h = 60 * (((gn - bn) / delta) % 6);
    } else if (max === gn) {
      h = 60 * ((bn - rn) / delta + 2);
    } else {
      h = 60 * ((rn - gn) / delta + 4);
    }
    if (h < 0) h += 360;
  }

  const perceivedLightness = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255;
  const lightenBy = (0.6 - perceivedLightness) * 100;

  const hInt = roundLikeFogBugz(h) % 360;
  const sInt = Math.max(0, Math.min(100, roundLikeFogBugz(s)));
  const lightTextLightness = Math.min(20, clampPercent(l - lightenBy));
  const darkTextLightness = Math.max(80, clampPercent(l + lightenBy));
  const stroke = `light-dark(hsl(${hInt}, ${sInt}%, ${lightTextLightness}%), hsl(${hInt}, ${sInt}%, ${darkTextLightness}%))`;
  return {
    backgroundColor: `light-dark(rgba(${r}, ${g}, ${b}, 0.18), rgba(${r}, ${g}, ${b}, 0.20))`,
    color: stroke,
    borderColor: stroke,
  };
}

export function FogBugzLabelPill({
  label,
  size = "sm",
  onRemove,
  removeDisabled,
  removeAriaLabel,
}: {
  label: {
    readonly name: string;
    readonly color: string;
    readonly description?: string | undefined;
    readonly mggmOnly?: boolean | undefined;
  };
  size?: "xs" | "sm";
  onRemove?: (() => void) | undefined;
  removeDisabled?: boolean | undefined;
  removeAriaLabel?: string | undefined;
}) {
  const gt = useGT();
  const colors = fogbugzLabelPillColors(label.color);
  const style: CSSProperties = {
    backgroundColor: colors.backgroundColor,
    color: colors.color,
    borderColor: colors.borderColor,
  };
  const pill = (
    <span
      style={style}
      className={
        size === "xs"
          ? "inline-flex h-4.5 max-w-full items-center gap-1 rounded-full border px-1.5 text-2xs leading-none font-medium"
          : "inline-flex h-5.5 max-w-full items-center gap-1 rounded-full border px-2 text-xs leading-none font-medium"
      }
    >
      {label.mggmOnly && <LockIcon aria-hidden className="size-2.5 shrink-0 opacity-85" />}
      <span className="min-w-0 overflow-x-clip overflow-y-visible text-ellipsis whitespace-nowrap [text-box:trim-both_cap_alphabetic]">
        {label.name}
      </span>
      {onRemove && (
        <button
          type="button"
          disabled={removeDisabled}
          aria-label={removeAriaLabel ?? gt("Remove {name}", { name: label.name })}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          className="ml-0.5 inline-flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-full opacity-75 transition-opacity hover:bg-black/10 hover:opacity-100 disabled:pointer-events-none disabled:opacity-40 dark:hover:bg-white/15"
        >
          <XIcon aria-hidden className="size-2.5" />
        </button>
      )}
    </span>
  );
  if (label.description) {
    return <SharedTooltipTrigger render={pill} label={label.description} />;
  }
  return pill;
}

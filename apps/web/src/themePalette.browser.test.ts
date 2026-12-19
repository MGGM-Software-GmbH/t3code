import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { setTheme } from "./hooks/useTheme";
import { getStandardThemeColors, getThemeColorsForMode, getThemeDefinition } from "./themePalette";

function paintColor(color: string, background: readonly number[] = [0, 0, 0]): number[] {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d")!;
  context.fillStyle = `rgb(${background.join(", ")})`;
  context.fillRect(0, 0, 1, 1);
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
}

function paintedChannels(variable: string, canvas: readonly number[] = [0, 0, 0]): number[] {
  const probe = document.createElement("div");
  probe.style.backgroundColor = `var(${variable})`;
  document.body.append(probe);
  try {
    return paintColor(getComputedStyle(probe).backgroundColor, canvas);
  } finally {
    probe.remove();
  }
}

describe("standard painted theme colors", () => {
  it("match the chip and active sidebar surfaces index.css paints", () => {
    const root = document.documentElement;
    try {
      for (const appearance of ["light", "dark"] as const) {
        root.classList.toggle("dark", appearance === "dark");
        const colors = getStandardThemeColors(appearance);
        const canvas = paintedChannels("--background");
        for (const [variable, role] of [
          ["--background", "canvas"],
          ["--card", "surface"],
          ["--surface-raised", "surfaceRaised"],
          ["--sidebar-row-active", "sidebarRowActive"],
        ] as const) {
          const expected = paintColor(colors[role]);
          const painted = paintedChannels(variable, canvas);
          expected.forEach((channel, index) => {
            expect(Math.abs(channel - painted[index]!), `${appearance} ${role}`).toBeLessThan(1.5);
          });
        }
      }
    } finally {
      root.classList.remove("dark");
    }
  });

  it("paints MGGM dark sidebar and user message foregrounds with the theme text color", () => {
    using stack = new DisposableStack();
    setTheme("mggm-dark");
    stack.defer(() => {
      setTheme("system");
    });

    const mggmColors = getThemeColorsForMode(getThemeDefinition("mggm-dark")!, "dark")!;
    const expectedText = paintColor(mggmColors.text);
    const canvas = paintedChannels("--background");
    const sidebar = paintedChannels("--sidebar");
    const messageSurface = paintedChannels("--message-surface");

    for (const [variable, background] of [
      ["--contrast-foreground", canvas],
      ["--contrast-sidebar-foreground", sidebar],
      ["--contrast-message-foreground", messageSurface],
    ] as const) {
      const painted = paintedChannels(variable, background);
      expectedText.forEach((channel, index) => {
        expect(Math.abs(channel - painted[index]!), `${variable}[${index}]`).toBeLessThan(1.5);
      });
    }
  });
});

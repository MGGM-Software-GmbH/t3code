import { describe, expect, it } from "vite-plus/test";
import { applyMarkdownTransform } from "./FogBugzMarkdownToolbar";

describe("applyMarkdownTransform", () => {
  it("wraps empty and non-empty selections cleanly", () => {
    expect(
      applyMarkdownTransform("Hello world", 6, 11, {
        kind: "wrap",
        prefix: "**",
        suffix: "**",
        placeholder: "bold",
      }),
    ).toEqual({ nextValue: "Hello **world**", nextStart: 8, nextEnd: 13 });

    expect(
      applyMarkdownTransform("", 0, 0, {
        kind: "wrap",
        prefix: "==",
        suffix: "==",
        placeholder: "highlighted",
      }),
    ).toEqual({ nextValue: "==highlighted==", nextStart: 2, nextEnd: 13 });
  });

  it("prefixes lines at start, middle, leading newline, and across multi-line selections without corrupting text", () => {
    // Collapsed cursor at start of a non-empty line prefixes the existing line instead of gluing a placeholder.
    expect(
      applyMarkdownTransform("Hello world", 0, 0, {
        kind: "line",
        prefix: "## ",
        placeholder: "Heading",
      }),
    ).toEqual({ nextValue: "## Hello world", nextStart: 3, nextEnd: 3 });

    // Collapsed cursor at position 0 with a leading newline inserts on the empty first line without duplicating "\n".
    expect(
      applyMarkdownTransform("\nSecond line", 0, 0, {
        kind: "line",
        prefix: "## ",
        placeholder: "Heading",
      }),
    ).toEqual({ nextValue: "## Heading\nSecond line", nextStart: 3, nextEnd: 10 });

    // Collapsed cursor mid-line prefixes the whole line and keeps cursor after the shifted offset.
    expect(
      applyMarkdownTransform("First\nSecond line", 10, 10, {
        kind: "line",
        prefix: "- [ ] ",
        placeholder: "Task",
      }),
    ).toEqual({ nextValue: "First\n- [ ] Second line", nextStart: 16, nextEnd: 16 });

    // Multi-line selection prefixes every selected line.
    expect(
      applyMarkdownTransform("One\nTwo", 0, 7, {
        kind: "line",
        prefix: "- ",
        placeholder: "Item",
      }),
    ).toEqual({ nextValue: "- One\n- Two", nextStart: 0, nextEnd: 11 });
  });

  it("keeps block fences and horizontal rules valid when inserted at start or mid-line", () => {
    expect(
      applyMarkdownTransform("before after", 6, 6, {
        kind: "block",
        prefix: "```mermaid\n",
        suffix: "\n```",
        placeholder: "flowchart TD",
      }),
    ).toEqual({
      nextValue: "before\n```mermaid\nflowchart TD\n```\n after",
      nextStart: 18,
      nextEnd: 30,
    });

    expect(
      applyMarkdownTransform("", 0, 0, {
        kind: "block",
        prefix: "---\n",
        suffix: "",
        placeholder: "",
      }),
    ).toEqual({
      nextValue: "---\n",
      nextStart: 4,
      nextEnd: 4,
    });
  });
});

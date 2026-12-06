import { useGT } from "gt-react";
import {
  BoldIcon,
  Code2Icon,
  CodeIcon,
  EyeIcon,
  Heading2Icon,
  HighlighterIcon,
  ItalicIcon,
  Link2Icon,
  ListChecksIcon,
  ListIcon,
  ListOrderedIcon,
  MinusIcon,
  PenLineIcon,
  QuoteIcon,
  StrikethroughIcon,
  WorkflowIcon,
} from "lucide-react";
import type { RefObject } from "react";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface MarkdownActionSpec {
  readonly kind: "wrap" | "line" | "block";
  readonly prefix: string;
  readonly suffix?: string;
  readonly placeholder: string;
}

export function applyMarkdownTransform(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  spec: MarkdownActionSpec,
): { readonly nextValue: string; readonly nextStart: number; readonly nextEnd: number } {
  const start = Math.max(0, Math.min(selectionStart, value.length));
  const end = Math.max(start, Math.min(selectionEnd, value.length));
  const selected = value.slice(start, end);
  if (spec.kind === "wrap") {
    const suffix = spec.suffix ?? spec.prefix;
    const content = selected || spec.placeholder;
    const inserted = `${spec.prefix}${content}${suffix}`;
    const nextValue = value.slice(0, start) + inserted + value.slice(end);
    const nextStart = start + spec.prefix.length;
    return { nextValue, nextStart, nextEnd: nextStart + content.length };
  }
  if (spec.kind === "line") {
    const lineStart = start === 0 ? 0 : value.lastIndexOf("\n", start - 1) + 1;
    if (start === end) {
      const nextBreak = value.indexOf("\n", start);
      const lineEnd = nextBreak === -1 ? value.length : nextBreak;
      const lineText = value.slice(lineStart, lineEnd);
      if (lineText.length === 0) {
        const inserted = `${spec.prefix}${spec.placeholder}`;
        const nextValue = value.slice(0, lineStart) + inserted + value.slice(lineEnd);
        const nextStart = lineStart + spec.prefix.length;
        return { nextValue, nextStart, nextEnd: nextStart + spec.placeholder.length };
      }
      const inserted = `${spec.prefix}${lineText}`;
      const nextValue = value.slice(0, lineStart) + inserted + value.slice(lineEnd);
      const nextCursor = start + spec.prefix.length;
      return { nextValue, nextStart: nextCursor, nextEnd: nextCursor };
    }
    const block = value.slice(lineStart, end);
    const prefixed = block
      .split("\n")
      .map((line) => `${spec.prefix}${line}`)
      .join("\n");
    const nextValue = value.slice(0, lineStart) + prefixed + value.slice(end);
    return { nextValue, nextStart: lineStart, nextEnd: lineStart + prefixed.length };
  }
  const needsLeadingBreak = start > 0 && value[start - 1] !== "\n";
  const lead = needsLeadingBreak ? "\n" : "";
  const content = selected || spec.placeholder;
  const suffix = spec.suffix ?? "";
  const needsTrailingBreak = end < value.length && value[end] !== "\n" && !suffix.endsWith("\n");
  const trail = needsTrailingBreak ? "\n" : "";
  const inserted = `${lead}${spec.prefix}${content}${suffix}${trail}`;
  const nextValue = value.slice(0, start) + inserted + value.slice(end);
  const nextStart = start + lead.length + spec.prefix.length;
  return { nextValue, nextStart, nextEnd: nextStart + content.length };
}

export function FogBugzMarkdownToolbar({
  value,
  onChange,
  textareaRef,
  preview,
  onTogglePreview,
  disabled,
}: {
  value: string;
  onChange: (nextValue: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  preview: boolean;
  onTogglePreview: () => void;
  disabled: boolean;
}) {
  const gt = useGT();

  const apply = (spec: MarkdownActionSpec) => {
    if (disabled || preview) return;
    const textarea = textareaRef.current;
    const start = textarea?.selectionStart ?? value.length;
    const end = textarea?.selectionEnd ?? value.length;
    const { nextValue, nextStart, nextEnd } = applyMarkdownTransform(value, start, end, spec);
    onChange(nextValue);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextStart, nextEnd);
    });
  };

  const actions = [
    {
      key: "bold",
      label: gt("Bold"),
      icon: BoldIcon,
      spec: { kind: "wrap", prefix: "**", suffix: "**", placeholder: gt("bold text") },
    },
    {
      key: "italic",
      label: gt("Italic"),
      icon: ItalicIcon,
      spec: { kind: "wrap", prefix: "*", suffix: "*", placeholder: gt("italic text") },
    },
    {
      key: "strike",
      label: gt("Strikethrough"),
      icon: StrikethroughIcon,
      spec: { kind: "wrap", prefix: "~~", suffix: "~~", placeholder: gt("strikethrough") },
    },
    {
      key: "highlight",
      label: gt("Highlight", { $context: "Markdown toolbar button to mark text with ==...==" }),
      icon: HighlighterIcon,
      spec: { kind: "wrap", prefix: "==", suffix: "==", placeholder: gt("highlighted text") },
    },
    {
      key: "heading",
      label: gt("Heading"),
      icon: Heading2Icon,
      spec: { kind: "line", prefix: "## ", placeholder: gt("Heading") },
    },
    {
      key: "ul",
      label: gt("Bullet list"),
      icon: ListIcon,
      spec: { kind: "line", prefix: "- ", placeholder: gt("List item") },
    },
    {
      key: "ol",
      label: gt("Numbered list"),
      icon: ListOrderedIcon,
      spec: { kind: "line", prefix: "1. ", placeholder: gt("List item") },
    },
    {
      key: "checklist",
      label: gt("Checklist"),
      icon: ListChecksIcon,
      spec: { kind: "line", prefix: "- [ ] ", placeholder: gt("Task") },
    },
    {
      key: "code",
      label: gt("Inline code"),
      icon: CodeIcon,
      spec: {
        kind: "wrap",
        prefix: "`",
        suffix: "`",
        placeholder: gt("code", { $context: "Markdown toolbar placeholder for inline code" }),
      },
    },
    {
      key: "codeblock",
      label: gt("Code block"),
      icon: Code2Icon,
      spec: {
        kind: "block",
        prefix: "```\n",
        suffix: "\n```",
        placeholder: gt("code", { $context: "Markdown toolbar placeholder for code block" }),
      },
    },
    {
      key: "mermaid",
      label: gt("Mermaid diagram"),
      icon: WorkflowIcon,
      spec: {
        kind: "block",
        prefix: "```mermaid\n",
        suffix: "\n```",
        // oxlint-disable-next-line t3code/no-untranslated-copy -- Mermaid flowchart syntax template
        placeholder: "flowchart TD\n  A[Start] --> B[End]",
      },
    },
    {
      key: "link",
      label: gt("Link"),
      icon: Link2Icon,
      spec: { kind: "wrap", prefix: "[", suffix: "](https://)", placeholder: gt("link text") },
    },
    {
      key: "quote",
      label: gt("Quote"),
      icon: QuoteIcon,
      spec: { kind: "line", prefix: "> ", placeholder: gt("Quote") },
    },
    {
      key: "hr",
      label: gt("Horizontal rule"),
      icon: MinusIcon,
      spec: { kind: "block", prefix: "---\n", suffix: "", placeholder: "" },
    },
  ] as const;

  return (
    <div
      role="toolbar"
      aria-label={gt("Markdown formatting")}
      className="flex flex-wrap items-center gap-0.5 border-b border-border/60 px-2 py-1"
    >
      {actions.map(({ key, label, icon: Icon, spec }) => (
        <SharedTooltipTrigger
          key={key}
          label={label}
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled || preview}
              aria-label={label}
              onClick={() => apply(spec)}
            />
          }
        >
          <Icon aria-hidden className="size-3.5" />
        </SharedTooltipTrigger>
      ))}
      <div className="ml-auto">
        <SharedTooltipTrigger
          label={preview ? gt("Edit Markdown") : gt("Preview Markdown")}
          render={
            <Button
              type="button"
              variant={preview ? "secondary" : "ghost"}
              size="xs"
              disabled={disabled}
              aria-pressed={preview}
              onClick={onTogglePreview}
            />
          }
        >
          {preview ? (
            <>
              <PenLineIcon aria-hidden className="size-3" />
              <span>
                {gt("Write", { $context: "Markdown editor tab to switch back from preview" })}
              </span>
            </>
          ) : (
            <>
              <EyeIcon aria-hidden className="size-3" />
              <span>
                {gt("Preview", { $context: "Markdown editor tab to preview rendered text" })}
              </span>
            </>
          )}
        </SharedTooltipTrigger>
      </div>
    </div>
  );
}

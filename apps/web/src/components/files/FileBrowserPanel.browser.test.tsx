import { dismissContextMenu } from "~/contextMenuFallback";
import { EnvironmentId, type ProjectEntry } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";

import { COMPOSER_MENTION_DRAG_TYPE } from "~/components/chat/composerMentionDrag";
import { render } from "../../../test/render";
import FileBrowserPanel from "./FileBrowserPanel";

const entries: readonly ProjectEntry[] = [
  { path: "src", kind: "directory" },
  { path: "README.md", kind: "file" },
];
const loadingDirectories: ReadonlySet<string> = new Set();
const directory: {
  entries: readonly ProjectEntry[];
  load: () => Promise<void>;
  refresh: () => void;
  revalidate: (directoryPath: string) => void;
  ready: boolean;
  error: null;
  isPending: boolean;
  loadingDirectories: ReadonlySet<string>;
} = {
  entries,
  load: () => Promise.resolve(),
  refresh: () => {},
  revalidate: () => {},
  ready: true,
  error: null,
  isPending: false,
  loadingDirectories,
};
const pathSearch = {
  entries: [],
  isPending: false,
  error: null,
  truncated: false,
  refresh: () => {},
};

vi.mock("./useDirectoryEntries", () => ({ useDirectoryEntries: () => directory }));
vi.mock("~/state/queries", () => ({ useProjectPathSearch: () => pathSearch }));
vi.mock("~/fileContextMenu", () => ({
  useFileContextMenu: () => ({ buildItems: () => [], activate: () => Promise.resolve() }),
}));
const downloadFile = vi.fn();
vi.mock("./useFileDownload", () => ({ useFileDownload: () => downloadFile }));
vi.mock("~/hooks/useWorkspaceMutationRefresh", () => ({ useWorkspaceMutationRefresh: () => {} }));

function findTreeRow(path: string): HTMLElement | null {
  for (const host of document.querySelectorAll("*")) {
    const row = host.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`);
    if (row) return row;
  }
  return null;
}

function withDirectoryListing(listing: readonly ProjectEntry[]): Disposable {
  directory.entries = listing;
  return {
    [Symbol.dispose]: () => {
      directory.entries = entries;
      directory.ready = true;
    },
  };
}

describe("FileBrowserPanel", () => {
  it("opens a file action dialog from the tree context menu", async () => {
    function EditableFiles() {
      const [selected, setSelected] = useState<string | null>(null);
      return (
        <>
          <FileBrowserPanel
            environmentId={EnvironmentId.make("env-files")}
            cwd="/repo"
            projectName="repo"
            selectedPath={null}
            selectedPathRevealId={0}
            onOpenFile={() => {}}
            workspaceMutationId={null}
            fileActions={{
              disabled: false,
              create: () => {},
              upload: () => {},
              delete: setSelected,
            }}
          />
          <Dialog
            open={selected !== null}
            onOpenChange={(open) => {
              if (!open) setSelected(null);
            }}
          >
            <DialogPopup>
              <DialogTitle>Delete {selected}</DialogTitle>
            </DialogPopup>
          </Dialog>
        </>
      );
    }
    await using _screen = await render(<EditableFiles />);
    await vi.waitFor(() => expect(findTreeRow("src/")).not.toBeNull());
    findTreeRow("src/")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, composed: true, cancelable: true }),
    );
    await expect.element(page.getByRole("menuitem", { name: "Delete", exact: true })).toBeVisible();
    const item = page.getByRole("menuitem", { name: "Delete", exact: true }).element();
    (item as HTMLElement).focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await expect.element(page.getByRole("dialog", { name: "Delete src" })).toBeVisible();
  });
  it("drops external files into the targeted folder or root and blocks read-only drops", async () => {
    const upload = vi.fn();
    const actions = { disabled: false, create: vi.fn(), delete: vi.fn(), upload };
    await using screen = await render(
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
        fileActions={actions}
      />,
    );
    await vi.waitFor(() => expect(findTreeRow("src/")).not.toBeNull());
    const transfer = new DataTransfer();
    const file = new File(["prototype"], "prototype.html", { type: "text/html" });
    transfer.items.add(file);
    const folder = findTreeRow("src/")!;
    folder.dispatchEvent(
      new DragEvent("dragover", {
        bubbles: true,
        composed: true,
        cancelable: true,
        dataTransfer: transfer,
      }),
    );
    await vi.waitFor(() =>
      expect(screen.getByRole("status").element().textContent).toContain("src"),
    );
    folder.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        composed: true,
        cancelable: true,
        dataTransfer: transfer,
      }),
    );
    expect(upload).toHaveBeenLastCalledWith([file], "src", false);
    const panel = screen.container.querySelector("[data-file-browser-panel]")!;
    panel.dispatchEvent(
      new DragEvent("dragover", {
        bubbles: true,
        composed: true,
        cancelable: true,
        dataTransfer: transfer,
      }),
    );
    await vi.waitFor(() =>
      expect(screen.getByRole("status").element().textContent).toContain("case root"),
    );
    panel.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        composed: true,
        cancelable: true,
        dataTransfer: transfer,
      }),
    );
    expect(upload).toHaveBeenLastCalledWith([file], "", false);
    await screen.rerender(
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
        fileActions={{ ...actions, disabled: true }}
      />,
    );
    panel.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        composed: true,
        cancelable: true,
        dataTransfer: transfer,
      }),
    );
    expect(upload).toHaveBeenCalledTimes(2);
  });
  it.each([false, true])(
    "dragging a file row carries a composer mention (absolute: %s) without opening it, and dragend releases it",
    async (absoluteFileReferences) => {
      const onOpenFile = vi.fn();
      await using _screen = await render(
        <FileBrowserPanel
          environmentId={EnvironmentId.make("env-files")}
          cwd="/repo"
          projectName="repo"
          selectedPath={null}
          selectedPathRevealId={0}
          onOpenFile={onOpenFile}
          workspaceMutationId={null}
          absoluteFileReferences={absoluteFileReferences}
        />,
      );
      await vi.waitFor(() => expect(findTreeRow("README.md")).not.toBeNull());
      const row = findTreeRow("README.md")!;

      const dataTransfer = new DataTransfer();
      row.dispatchEvent(
        new DragEvent("dragstart", {
          bubbles: true,
          cancelable: true,
          composed: true,
          dataTransfer,
        }),
      );
      // The tree selects the row the drag picked up; mid-drag that must not open it.
      row.click();
      await vi.waitFor(() => expect(row.getAttribute("aria-selected")).toBe("true"));

      const mention = dataTransfer.getData(COMPOSER_MENTION_DRAG_TYPE);
      expect(mention).toContain(absoluteFileReferences ? "/repo/README.md" : "README.md");
      if (!absoluteFileReferences) expect(mention).not.toContain("/repo/");
      expect(onOpenFile).not.toHaveBeenCalled();

      row.dispatchEvent(new DragEvent("dragend", { bubbles: true, composed: true, dataTransfer }));
      await vi.waitFor(() => expect(row.getAttribute("aria-selected")).not.toBe("true"));

      row.click();
      await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledTimes(1));
      expect(onOpenFile).toHaveBeenCalledWith("README.md", "preview");
    },
  );
  it("copies with the pointer and returns to the row after keyboard dismissal", async () => {
    await using _screen = await render(
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
      />,
    );
    using _menu = { [Symbol.dispose]: () => dismissContextMenu() };
    using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);

    async function openRowMenu(path: string) {
      await vi.waitFor(() => expect(findTreeRow(path)).not.toBeNull());
      findTreeRow(path)!.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 2,
        }),
      );
    }

    await openRowMenu("src/");
    const copyPath = page.getByRole("menuitem", { name: "Copy path", exact: true });
    await userEvent.click(copyPath);
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith("/repo/src"));

    await openRowMenu("README.md");
    const copyMention = page.getByRole("menuitem", { name: "Copy mention", exact: true });
    await expect.element(copyMention).toBeVisible();
    await userEvent.click(copyMention);
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith("[README.md](README.md)"));

    // Hover can take focus when the keyboard menu reopens under the pointer.
    await commands.resetPointer();
    const row = findTreeRow("README.md")!;
    await userEvent.keyboard("{Tab}");
    row.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await expect.element(page.getByRole("menuitem").first()).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect((row.getRootNode() as ShadowRoot).activeElement).toBe(row));
  });

  it("dragging a file row carries a composer mention without opening it, and dragend releases it", async () => {
    const onOpenFile = vi.fn();
    await using _screen = await render(
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={onOpenFile}
        workspaceMutationId={null}
      />,
    );
    await vi.waitFor(() => expect(findTreeRow("README.md")).not.toBeNull());
    const row = findTreeRow("README.md")!;

    const dataTransfer = new DataTransfer();
    row.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, cancelable: true, composed: true, dataTransfer }),
    );
    // The tree selects the row the drag picked up; mid-drag that must not open it.
    row.click();
    await vi.waitFor(() => expect(row.getAttribute("aria-selected")).toBe("true"));

    expect(dataTransfer.getData(COMPOSER_MENTION_DRAG_TYPE)).toContain("README.md");
    expect(onOpenFile).not.toHaveBeenCalled();

    row.dispatchEvent(new DragEvent("dragend", { bubbles: true, composed: true, dataTransfer }));
    await vi.waitFor(() => expect(row.getAttribute("aria-selected")).not.toBe("true"));

    row.click();
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledTimes(1));

    // The selection stays put, so reopening the selected file must not depend on a selection change.
    row.click();
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledTimes(2));
  });

  it("search keeps typed spaces and casing while filtering", async () => {
    using _listing = withDirectoryListing([...entries, { path: "my notes.md", kind: "file" }]);
    await using _screen = await render(
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo-search-spaces"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
      />,
    );
    const search = page.getByRole("searchbox", { name: "Search repo files" });
    await userEvent.type(search, "My notes");

    await expect.element(search).toHaveValue("My notes");
    await vi.waitFor(() => {
      expect(findTreeRow("my notes.md")).not.toBeNull();
      expect(findTreeRow("README.md")).toBeNull();
    });
  });

  it("keeps an open search accurate when a very large folder listing arrives", async () => {
    const renderPanel = () => (
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo-large-folder-3"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
      />
    );
    using _listing = withDirectoryListing([
      ...entries,
      { path: "lib", kind: "directory" },
      { path: "lib/generated-existing.ts", kind: "file" },
    ]);
    await using screen = await render(renderPanel());
    const search = page.getByRole("searchbox", { name: "Search repo files" });
    await userEvent.fill(search, "generated-");
    await vi.waitFor(() => expect(findTreeRow("lib/generated-existing.ts")).not.toBeNull());

    directory.entries = [
      ...directory.entries,
      ...Array.from({ length: 2_000 }, (_, index): ProjectEntry => {
        const name = String((index * 7_919) % 2_000).padStart(4, "0");
        return { path: `src/generated-${name}.ts`, kind: "file" };
      }),
    ];
    await screen.rerender(renderPanel());

    await vi.waitFor(() => expect(findTreeRow("src/generated-0000.ts")).not.toBeNull());
    expect(findTreeRow("lib/generated-existing.ts")).not.toBeNull();
    await expect.element(search).toHaveValue("generated-");
  });
});

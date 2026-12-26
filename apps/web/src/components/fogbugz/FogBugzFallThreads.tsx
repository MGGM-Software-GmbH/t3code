import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type FogBugzCaseContext, type FogBugzThreadTarget } from "@t3tools/contracts/fogbugz";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { visibleLinkedThreads } from "@t3tools/client-runtime/state/threads";

import { useMessages, T, useGT, plural, part } from "gt-react";
import { Link2Icon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import { useAnyEnvironmentHiding, useEnvironmentThreadRefs } from "~/state/entities";
import { fogbugzEnvironment } from "~/state/fogbugz";
import { formatEnvironmentQueryError } from "~/state/query";
import { environmentThreadShells } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { ThreadLinkPicker } from "../ThreadLinkPicker";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

/** A case may have several project threads, each of which can belong to just one case. */
export function FogBugzFallThreads({
  environmentId,
  target,
  verknuepfungen,
  refresh,
}: {
  environmentId: EnvironmentId;
  target: typeof FogBugzThreadTarget.Type;
  verknuepfungen: NonNullable<FogBugzCaseContext["projektVerknuepfungen"]>;
  refresh: () => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  const canLink = useAtomValue(fogbugzEnvironment.linkThread.permissionAtom(environmentId));
  const link = useAtomCommand(fogbugzEnvironment.linkThread, { reportFailure: false });
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const loaded = useEnvironmentThreadRefs(environmentId);
  const hiding = useAnyEnvironmentHiding();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const zuordnung = new Map(verknuepfungen.map(({ id, titel }) => [id, titel]));
  const linked = visibleLinkedThreads(
    verknuepfungen.filter(({ titel }) => titel !== null),
    environmentId,
    loaded,
    hiddenKeys,
    hiding,
  );
  const select = async (threadId: ThreadId) => {
    if (pending) return;
    setPending(true);
    const result = await link({ environmentId, input: { threadId, fall: target } });
    setPending(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not link the issue`,
        description: formatEnvironmentQueryError(result.cause, messages),
      });
      refresh();
      return;
    }
    setOpen(false);
  };
  return (
    <>
      {linked.length > 0 && (
        <Menu>
          <MenuTrigger
            render={<Button size="xs" variant="ghost" />}
            aria-label={gt`${plural(
              { count: linked.length },
              {
                one: part`Linked from ${{ count: linked.length }} thread`,
                other: part`Linked from ${{ count: linked.length }} threads`,
              },
            )}`}
          >
            <MessageSquareIcon aria-hidden className="size-3.5" />
            {linked.length}
          </MenuTrigger>
          <MenuPopup align="end">
            {linked.map(({ id, titel }) => (
              <MenuItem
                key={id}
                render={
                  <Link
                    to="/$environmentId/$threadId"
                    params={buildThreadRouteParams(scopeThreadRef(environmentId, id))}
                  />
                }
              >
                <span className="truncate">{titel || gt`Untitled thread`}</span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
      {canLink && (
        <SharedTooltipTrigger
          label={gt`Link to thread`}
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Link to thread`}
              onClick={() => setOpen(true)}
            />
          }
        >
          <Link2Icon aria-hidden className="size-4" />
        </SharedTooltipTrigger>
      )}
      {canLink && open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogPopup className="max-w-md" showCloseButton={false}>
            <DialogTitle className="sr-only">
              <T>Link issue to a thread</T>
            </DialogTitle>
            <ThreadLinkPicker
              environmentId={environmentId}
              pending={pending}
              includeThread={(thread) =>
                thread.projectId === target.projectId && zuordnung.get(thread.id) !== null
              }
              isLinked={(thread) => zuordnung.has(thread.id)}
              onSelect={(id) => void select(id)}
            />
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}

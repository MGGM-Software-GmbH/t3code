import { type FogBugzCase } from "@t3tools/contracts/fogbugz";
import {
  BugIcon,
  CalendarIcon,
  CircleHelpIcon,
  HeadsetIcon,
  LightbulbIcon,
  MailIcon,
  SearchIcon,
  TestTubeIcon,
  TriangleAlertIcon,
  WrenchIcon,
} from "lucide-react";

import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";

export function FogBugzCategoryIcon({
  item,
  className,
}: {
  item: Pick<FogBugzCase, "categoryId" | "categoryName" | "categoryIconType">;
  className?: string | undefined;
}) {
  // Category overrides follow FogBugz's CategoryFAIconClassForCategory.
  const Icon =
    item.categoryId === 3
      ? MailIcon
      : item.categoryId === 6
        ? HeadsetIcon
        : item.categoryId === 8
          ? TestTubeIcon
          : [
              null,
              BugIcon,
              LightbulbIcon,
              CircleHelpIcon,
              CalendarIcon,
              BugIcon,
              WrenchIcon,
              SearchIcon,
              TestTubeIcon,
              TriangleAlertIcon,
            ][item.categoryIconType];
  if (!Icon) return null;
  const color =
    item.categoryId === 6
      ? "text-warning"
      : item.categoryIconType === 1 || item.categoryIconType === 5
        ? "text-destructive"
        : item.categoryIconType === 2
          ? "text-warning"
          : "text-info";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={`inline-flex shrink-0 items-center ${color}${className ? ` ${className}` : ""}`}
          />
        }
      >
        <Icon className="size-4" aria-label={item.categoryName} />
      </TooltipTrigger>
      <TooltipPopup>{item.categoryName}</TooltipPopup>
    </Tooltip>
  );
}

import { createElement, type ComponentType } from "react";
import {
  Activity,
  BarChart3,
  Bell,
  Bookmark,
  Bot,
  Brain,
  Calendar,
  Clock3,
  Code2,
  Eye,
  FileText,
  Flag,
  Folder,
  GitBranch,
  Globe,
  Hammer,
  Heart,
  Layers,
  LayoutGrid,
  List,
  MessageSquare,
  NotebookPen,
  Package,
  Puzzle,
  Redo2,
  RefreshCw,
  Rocket,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Star,
  Tag,
  Terminal,
  Timer,
  Workflow,
  Wrench,
  Zap,
} from "lucide-react";
import type { IconProps, IconSpec } from "../../plugin-sdk";

/**
 * The lucide icons a plugin can name in an `IconSpec` string (kebab-case).
 * Short names from older plugins (`redo`, `refresh`, ...) stay accepted.
 * Unknown names render the puzzle icon.
 */
const NAMED_ICONS: Record<string, ComponentType<IconProps>> = {
  activity: Activity,
  "bar-chart-3": BarChart3,
  bell: Bell,
  bookmark: Bookmark,
  bot: Bot,
  brain: Brain,
  calendar: Calendar,
  clock: Clock3,
  "clock-3": Clock3,
  code: Code2,
  "code-2": Code2,
  eye: Eye,
  "file-text": FileText,
  flag: Flag,
  folder: Folder,
  "git-branch": GitBranch,
  globe: Globe,
  hammer: Hammer,
  heart: Heart,
  layers: Layers,
  "layout-grid": LayoutGrid,
  list: List,
  "message-square": MessageSquare,
  "notebook-pen": NotebookPen,
  package: Package,
  puzzle: Puzzle,
  redo: Redo2,
  "redo-2": Redo2,
  refresh: RefreshCw,
  "refresh-cw": RefreshCw,
  rocket: Rocket,
  search: Search,
  settings: Settings,
  shield: ShieldCheck,
  "shield-check": ShieldCheck,
  sparkles: Sparkles,
  star: Star,
  tag: Tag,
  terminal: Terminal,
  timer: Timer,
  workflow: Workflow,
  wrench: Wrench,
  zap: Zap,
};

/** The component an `IconSpec` stands for; null or unknown names give Puzzle. */
export function resolvePluginIcon(
  icon: IconSpec | null | undefined,
): ComponentType<IconProps> {
  if (!icon) return Puzzle;
  if (typeof icon === "string") return NAMED_ICONS[icon] ?? Puzzle;
  return icon;
}

export function PluginIcon({
  icon,
  size = 16,
  className,
}: {
  icon: IconSpec | null | undefined;
  size?: number;
  className?: string;
}) {
  return createElement(resolvePluginIcon(icon), { size, className });
}

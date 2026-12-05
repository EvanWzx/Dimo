import {
  Activity,
  BarChart3,
  Columns3,
  LayoutGrid,
  MessagesSquare,
  Puzzle,
  type LucideIcon,
} from 'lucide-react';
import { contributionIconComponent } from '@/components/plugins/contributionIcon';
import type { KanbanViewDescriptor } from '@/lib/kanbanViews';

export const BUILTIN_KANBAN_VIEW_ICONS: Record<string, LucideIcon> = {
  'builtin:operations_desk': Columns3,
  'builtin:usage': BarChart3,
  'builtin:pulse': Activity,
  'builtin:sessions': MessagesSquare,
  'builtin:canvas': LayoutGrid,
  'builtin:columns': Columns3,
};

export const BUILTIN_KANBAN_VIEW_FALLBACKS: Record<string, string> = {
  'builtin:operations_desk': '总控台',
  'builtin:usage': '计量统计',
  'builtin:pulse': '自动化任务',
  'builtin:sessions': '会话',
  'builtin:canvas': '画布',
  'builtin:columns': '任务面板',
};

export function resolveKanbanViewIcon(view: KanbanViewDescriptor): LucideIcon {
  return (
    BUILTIN_KANBAN_VIEW_ICONS[view.id] ??
    contributionIconComponent(view.icon, Puzzle)
  );
}

export function resolveKanbanViewFallbackTitle(
  view: KanbanViewDescriptor
): string {
  return BUILTIN_KANBAN_VIEW_FALLBACKS[view.id] ?? view.titleKey;
}

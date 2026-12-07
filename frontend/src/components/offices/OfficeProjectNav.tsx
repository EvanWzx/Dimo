import { useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Archive,
  ArchiveRestore,
  Building2,
  ChevronDown,
  ChevronRight,
  Copy,
  Settings2,
  Trash2,
} from 'lucide-react';
import type { Project } from 'shared/types';
import { useAppContextMenu } from '@/components/context-menu';
import type { ProductContextMenuItem } from '@/components/context-menu';
import { cn } from '@/lib/utils';
import type { OfficeProjectBadgeCounts } from '@/hooks/useOfficeTopology';

interface OfficeProjectNavProps {
  projects: readonly Project[];
  archivedProjects: readonly Project[];
  selectedProjectId: string | null;
  badges: Record<string, OfficeProjectBadgeCounts>;
  onSelectProject: (projectId: string) => void;
  onOpenProjectSettings?: (project: Project) => void;
  onDuplicateProject: (project: Project) => void;
  onArchiveProject: (project: Project) => void;
  onRestoreProject: (project: Project) => void;
  onDeleteProject: (project: Project) => void;
}

/**
 * Left rail listing active projects with cheap pending-approval / active-work
 * count badges, right-click lifecycle actions (duplicate / archive / delete),
 * and a collapsible bottom Archive Library with restore & delete.
 */
export function OfficeProjectNav({
  projects,
  archivedProjects,
  selectedProjectId,
  badges,
  onSelectProject,
  onOpenProjectSettings,
  onDuplicateProject,
  onArchiveProject,
  onRestoreProject,
  onDeleteProject,
}: OfficeProjectNavProps) {
  const { t } = useTranslation('panels');
  const { openSurfaceMenu } = useAppContextMenu();
  const [archiveExpanded, setArchiveExpanded] = useState(false);

  const handleActiveContextMenu = (
    event: MouseEvent<HTMLButtonElement>,
    project: Project
  ) => {
    const items: ProductContextMenuItem[] = [
      ...(onOpenProjectSettings
        ? [
            {
              id: 'project-settings',
              label: t('offices.projectActions.settings'),
              icon: Settings2,
              onSelect: () => onOpenProjectSettings(project),
            } satisfies ProductContextMenuItem,
          ]
        : []),
      {
        id: 'duplicate-project',
        label: t('offices.projectActions.duplicate'),
        icon: Copy,
        onSelect: () => onDuplicateProject(project),
      },
      {
        id: 'archive-project',
        label: t('offices.projectActions.archive'),
        icon: Archive,
        disabled: project.is_home,
        disabledReason: project.is_home
          ? t('offices.projectActions.globalProjectProtected')
          : undefined,
        onSelect: () => onArchiveProject(project),
      },
      { type: 'separator', id: 'project-danger-sep' },
      {
        id: 'delete-project',
        label: t('offices.projectActions.delete'),
        icon: Trash2,
        danger: true,
        disabled: project.is_home,
        disabledReason: project.is_home
          ? t('offices.projectActions.globalProjectProtected')
          : undefined,
        onSelect: () => onDeleteProject(project),
      },
    ];
    openSurfaceMenu(event, items);
  };

  const handleArchivedContextMenu = (
    event: MouseEvent<HTMLDivElement>,
    project: Project
  ) => {
    const items: ProductContextMenuItem[] = [
      {
        id: 'restore-project',
        label: t('offices.projectActions.restore'),
        icon: ArchiveRestore,
        onSelect: () => onRestoreProject(project),
      },
      {
        id: 'duplicate-archived-project',
        label: t('offices.projectActions.duplicate'),
        icon: Copy,
        onSelect: () => onDuplicateProject(project),
      },
      { type: 'separator', id: 'archived-danger-sep' },
      {
        id: 'delete-archived-project',
        label: t('offices.projectActions.delete'),
        icon: Trash2,
        danger: true,
        onSelect: () => onDeleteProject(project),
      },
    ];
    openSurfaceMenu(event, items);
  };

  return (
    <nav
      aria-label={t('offices.nav.ariaLabel')}
      data-testid="office-project-nav"
      className="flex w-52 shrink-0 flex-col border-r border-border bg-background"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-2">
        <p className="px-2 pb-1.5 pt-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
          {t('offices.nav.header')}
        </p>
        {projects.map((project) => {
          const selected = project.id === selectedProjectId;
          const counts = badges[project.id];
          return (
            <button
              key={project.id}
              type="button"
              data-testid={`office-project-row-${project.id}`}
              data-selected={selected ? 'true' : 'false'}
              aria-pressed={selected}
              onClick={() => onSelectProject(project.id)}
              onContextMenu={(event) => handleActiveContextMenu(event, project)}
              className={cn(
                'flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
                selected
                  ? 'bg-primary text-primary-foreground'
                  : 'text-foreground hover:bg-accent/60'
              )}
            >
              <Building2
                className={cn(
                  'h-3.5 w-3.5 shrink-0',
                  selected ? 'text-primary-foreground' : 'text-muted-foreground'
                )}
              />
              <span className="min-w-0 flex-1 truncate font-medium">
                {project.name}
              </span>
              {counts && counts.pendingApprovals > 0 ? (
                <span
                  data-testid={`office-project-pending-${project.id}`}
                  title={t('offices.nav.pendingApprovals', {
                    count: counts.pendingApprovals,
                  })}
                  className={cn(
                    'inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-2xs font-semibold tabular-nums',
                    'bg-warning/25 text-warning',
                    selected && 'bg-primary-foreground/20 text-primary-foreground'
                  )}
                >
                  {counts.pendingApprovals}
                </span>
              ) : null}
              {counts && counts.activeWorkItems > 0 ? (
                <span
                  data-testid={`office-project-active-${project.id}`}
                  title={t('offices.nav.activeItems', {
                    count: counts.activeWorkItems,
                  })}
                  className={cn(
                    'inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-2xs font-semibold tabular-nums',
                    'bg-info/20 text-info',
                    selected && 'bg-primary-foreground/20 text-primary-foreground'
                  )}
                >
                  {counts.activeWorkItems}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div
        data-testid="office-archive-library"
        className="shrink-0 border-t border-border px-2 py-1.5"
      >
        <button
          type="button"
          data-testid="office-archive-toggle"
          aria-expanded={archiveExpanded}
          onClick={() => setArchiveExpanded((prev) => !prev)}
          className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
        >
          {archiveExpanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          )}
          <Archive className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {t('offices.nav.archiveLibrary')}
          </span>
          <span
            data-testid="office-archive-count"
            className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-muted px-1 text-2xs tabular-nums text-muted-foreground"
          >
            {archivedProjects.length}
          </span>
        </button>

        {archiveExpanded ? (
          <div
            data-testid="office-archive-list"
            className="mt-1 flex max-h-44 flex-col gap-0.5 overflow-y-auto"
          >
            {archivedProjects.length === 0 ? (
              <p className="px-2 py-1.5 text-2xs text-muted-foreground">
                {t('offices.nav.archiveEmpty')}
              </p>
            ) : (
              archivedProjects.map((project) => (
                <div
                  key={project.id}
                  data-testid={`office-archived-row-${project.id}`}
                  onContextMenu={(event) =>
                    handleArchivedContextMenu(event, project)
                  }
                  className="group flex min-h-8 items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
                >
                  <Archive className="h-3 w-3 shrink-0 opacity-70" />
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  <button
                    type="button"
                    data-testid={`office-archived-restore-${project.id}`}
                    title={t('offices.projectActions.restore')}
                    aria-label={t('offices.projectActions.restore')}
                    onClick={() => onRestoreProject(project)}
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <ArchiveRestore className="h-3 w-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        ) : null}
      </div>
    </nav>
  );
}

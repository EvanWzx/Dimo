import { useTranslation } from 'react-i18next';
import { Building2 } from 'lucide-react';
import type { Project } from 'shared/types';
import { cn } from '@/lib/utils';
import type { OfficeProjectBadgeCounts } from '@/hooks/useOfficeTopology';

interface OfficeProjectNavProps {
  projects: readonly Project[];
  selectedProjectId: string | null;
  badges: Record<string, OfficeProjectBadgeCounts>;
  onSelectProject: (projectId: string) => void;
}

/**
 * Left rail listing every project with cheap pending-approval / active-work
 * count badges. Selecting a row retargets the right-hand sandbox without
 * changing the current route.
 */
export function OfficeProjectNav({
  projects,
  selectedProjectId,
  badges,
  onSelectProject,
}: OfficeProjectNavProps) {
  const { t } = useTranslation('panels');

  return (
    <nav
      aria-label={t('offices.nav.ariaLabel')}
      data-testid="office-project-nav"
      className="flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border bg-background px-2 py-2"
    >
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
    </nav>
  );
}

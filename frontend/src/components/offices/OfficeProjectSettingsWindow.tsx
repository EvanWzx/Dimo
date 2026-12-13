import { useTranslation } from 'react-i18next';
import {
  Bot,
  Cpu,
  FolderGit2,
  Package,
  Plug,
  Sparkles,
  Workflow,
} from 'lucide-react';
import type {
  OperationsDeskBotSummary,
  Project,
} from 'shared/types';
import { Button } from '@/components/ui/button';
import { AssistantProjectContextCard } from '@/features/collaboration/AssistantProjectContextCard';
import {
  MemberBotAvatar,
  resolveMemberBotAvatar,
} from '@/features/collaboration/MemberBotAvatar';

export type OfficeInlineSettingsKind = 'agent' | 'skills' | 'mcp' | 'assets';

interface OfficeProjectSettingsWindowProps {
  project: Project;
  flowBlueprintRef?: string | null;
  stageCount: number;
  bots: readonly OperationsDeskBotSummary[];
  onOpenSettingsWindow: (kind: OfficeInlineSettingsKind) => void;
}

/**
 * Project Settings floating window opened from the Offices left-rail right-click
 * menu ("项目设置"). Reuses `AssistantProjectContextCard` (I2) directly, surfaces
 * the FlowBlueprint binding slot reserved for I9, and lets the user launch
 * in-place Agent / Skills / MCP / Asset Packages floating windows without
 * leaving Offices.
 */
export function OfficeProjectSettingsWindow({
  project,
  flowBlueprintRef,
  stageCount,
  bots,
  onOpenSettingsWindow,
}: OfficeProjectSettingsWindowProps) {
  const { t } = useTranslation('panels');

  return (
    <div
      data-testid={`office-project-settings-${project.id}`}
      className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-background p-4"
    >
      {/* 1. Basic metadata */}
      <section className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <FolderGit2 className="h-3.5 w-3.5 text-muted-foreground" />
          <span>{t('offices.projectSettings.basicSection')}</span>
        </div>
        <div className="grid grid-cols-[72px_1fr] gap-y-1 text-xs">
          <span className="text-muted-foreground">
            {t('offices.projectSettings.nameLabel')}
          </span>
          <span className="font-medium text-foreground">{project.name}</span>
          <span className="text-muted-foreground">
            {t('offices.projectSettings.pathLabel')}
          </span>
          <span className="break-all font-mono text-2xs text-muted-foreground">
            {project.root_path || t('offices.projectSettings.noPath')}
          </span>
        </div>
      </section>

      {/* 2. FlowBlueprint slot (I9 will unlock selection & library loading here) */}
      <section
        data-testid="office-project-settings-flow"
        className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Workflow className="h-3.5 w-3.5 text-muted-foreground" />
            <span>{t('offices.projectSettings.flowSection')}</span>
          </div>
          <span className="rounded-full bg-accent px-2 py-0.5 text-2xs text-muted-foreground">
            {t('offices.projectSettings.stageCount', { count: stageCount })}
          </span>
        </div>
        {flowBlueprintRef ? (
          <p className="break-all font-mono text-xs text-foreground">
            {flowBlueprintRef}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            {t('offices.projectSettings.noFlowBound')}
          </p>
        )}
        <p className="text-2xs text-muted-foreground">
          {t('offices.projectSettings.flowBindingSlotHint')}
        </p>
      </section>

      {/* 3. ProjectContext Layer 4 (100% reuse of I2 AssistantProjectContextCard) */}
      <AssistantProjectContextCard initialProjectId={project.id} />

      {/* 4. Project Bots & In-Place Settings Launchers */}
      <section className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Bot className="h-3.5 w-3.5 text-muted-foreground" />
            <span>{t('offices.projectSettings.botsSection')}</span>
          </div>
          <span className="text-2xs text-muted-foreground">
            {t('offices.projectSettings.botCount', { count: bots.length })}
          </span>
        </div>

        {bots.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t('offices.projectSettings.noBots')}
          </p>
        ) : (
          <div className="space-y-1">
            {bots.map((bot) => (
              <div
                key={bot.id}
                className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <MemberBotAvatar
                    config={resolveMemberBotAvatar({
                      identityMemberId: bot.id,
                    })}
                    animated={false}
                    className="h-5 w-5 shrink-0"
                  />
                  <span className="truncate font-medium text-foreground">
                    {bot.name}
                  </span>
                </div>
                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-2xs text-muted-foreground">
                  {t(`offices.projectSettings.writeAccess.${bot.write_access}`, {
                    defaultValue: bot.write_access,
                  })}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="pt-1">
          <p className="mb-1.5 text-2xs font-medium text-muted-foreground">
            {t('offices.projectSettings.inlineSettingsHint')}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 text-xs"
              data-testid="office-open-settings-agent"
              onClick={() => onOpenSettingsWindow('agent')}
            >
              <Cpu className="h-3.5 w-3.5" />
              {t('offices.settingsWindows.agent')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 text-xs"
              data-testid="office-open-settings-skills"
              onClick={() => onOpenSettingsWindow('skills')}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {t('offices.settingsWindows.skills')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 text-xs"
              data-testid="office-open-settings-mcp"
              onClick={() => onOpenSettingsWindow('mcp')}
            >
              <Plug className="h-3.5 w-3.5" />
              {t('offices.settingsWindows.mcp')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 text-xs"
              data-testid="office-open-settings-assets"
              onClick={() => onOpenSettingsWindow('assets')}
            >
              <Package className="h-3.5 w-3.5" />
              {t('offices.settingsWindows.assets')}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}

import type { TFunction } from 'i18next';
import type {
  FloatingMasterContext,
  FloatingMasterPanelSize,
  FloatingMasterSurfaceContext,
  FloatingOrbPosition,
} from '@/stores/useFloatingMasterStore';

export const ORB_SIZE = 48;
export const VIEWPORT_MARGIN = 16;
export const MIN_PANEL_WIDTH = 360;
export const MIN_PANEL_HEIGHT = 360;
export const DRAG_THRESHOLD_PX = 4;

export function defaultOrbPosition(): FloatingOrbPosition {
  if (typeof window === 'undefined') {
    return { x: 1120, y: 620 };
  }
  return {
    x: Math.max(VIEWPORT_MARGIN, window.innerWidth - ORB_SIZE - 24),
    y: Math.max(VIEWPORT_MARGIN, window.innerHeight - ORB_SIZE - 52),
  };
}

export function clampOrbPosition(pos: FloatingOrbPosition): FloatingOrbPosition {
  if (typeof window === 'undefined') return pos;
  const maxX = Math.max(
    VIEWPORT_MARGIN,
    window.innerWidth - ORB_SIZE - VIEWPORT_MARGIN
  );
  const maxY = Math.max(
    VIEWPORT_MARGIN,
    window.innerHeight - ORB_SIZE - VIEWPORT_MARGIN
  );
  return {
    x: Math.min(Math.max(pos.x, VIEWPORT_MARGIN), maxX),
    y: Math.min(Math.max(pos.y, VIEWPORT_MARGIN), maxY),
  };
}

export function computeDefaultPanelRect(
  orb: FloatingOrbPosition,
  desiredSize: FloatingMasterPanelSize
): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  if (typeof window === 'undefined') {
    return {
      left: Math.max(VIEWPORT_MARGIN, orb.x - desiredSize.width - 12),
      top: Math.max(VIEWPORT_MARGIN, orb.y - desiredSize.height + ORB_SIZE),
      width: desiredSize.width,
      height: desiredSize.height,
    };
  }
  const width = Math.min(
    Math.max(MIN_PANEL_WIDTH, desiredSize.width),
    window.innerWidth - VIEWPORT_MARGIN * 2
  );
  const height = Math.min(
    Math.max(MIN_PANEL_HEIGHT, desiredSize.height),
    window.innerHeight - VIEWPORT_MARGIN * 2 - 40
  );
  const preferLeft = orb.x - width - 12;
  const preferRight = orb.x + ORB_SIZE + 12;
  const left =
    preferLeft >= VIEWPORT_MARGIN
      ? preferLeft
      : Math.max(
          VIEWPORT_MARGIN,
          Math.min(preferRight, window.innerWidth - width - VIEWPORT_MARGIN)
        );
  const rawTop = orb.y + ORB_SIZE - height;
  const top = Math.min(
    Math.max(rawTop, VIEWPORT_MARGIN + 40),
    Math.max(
      VIEWPORT_MARGIN + 40,
      window.innerHeight - height - VIEWPORT_MARGIN
    )
  );
  return { left, top, width, height };
}

export function buildContextPrompt(
  context: FloatingMasterContext,
  t: TFunction<'panels'>
): string {
  if (context.promptPrefill?.trim()) {
    return context.promptPrefill.trim();
  }
  const lines: string[] = [];
  if (context.kind === 'deliverable') {
    lines.push(t('floatingMaster.prompts.deliverableLead', { title: context.title }));
    if (context.artifactId) {
      const projectArg = context.projectId
        ? `, project_id="${context.projectId}"`
        : '';
      lines.push(
        t('floatingMaster.prompts.deliverableProvenanceHint', {
          artifactId: context.artifactId,
          projectArg,
        })
      );
    }
  } else if (context.kind === 'desk') {
    lines.push(
      t('floatingMaster.prompts.deskLead', {
        stage: context.stageName ?? context.title,
      })
    );
  } else {
    lines.push(t('floatingMaster.prompts.projectLead', { title: context.title }));
  }
  if (context.artifactPath) {
    lines.push(t('floatingMaster.prompts.pathLabel', { path: context.artifactPath }));
  }
  return lines.join('\n');
}

export function buildSurfaceLocationContext(
  surface: FloatingMasterSurfaceContext,
  fallbackProjectId: string | null,
  t: TFunction<'panels'>
): string {
  const view =
    surface.activeTab === 'offices'
      ? t('floatingMaster.surface.offices')
      : surface.activeTab === 'kanban'
        ? t('floatingMaster.surface.kanban')
        : t('floatingMaster.surface.workspace');
  const parts: string[] = [t('floatingMaster.prompts.viewLabel', { view })];
  const resolvedProjectId = surface.projectId ?? fallbackProjectId;
  if (surface.projectName || resolvedProjectId) {
    const project = surface.projectName
      ? resolvedProjectId
        ? `${surface.projectName} (project_id=${resolvedProjectId})`
        : surface.projectName
      : `project_id=${resolvedProjectId}`;
    parts.push(t('floatingMaster.prompts.projectLabel', { project }));
  }
  if (surface.stageName || surface.stageKey) {
    const desk =
      surface.stageName && surface.stageKey
        ? `${surface.stageName} (stage_key=${surface.stageKey})`
        : (surface.stageName ?? surface.stageKey ?? '');
    if (desk) {
      parts.push(t('floatingMaster.prompts.deskLabel', { desk }));
    }
  }
  if (surface.workTitle || surface.workId) {
    const work =
      surface.workTitle && surface.workId
        ? `${surface.workTitle} (work_id=${surface.workId})`
        : (surface.workTitle ?? surface.workId ?? '');
    if (work) {
      parts.push(t('floatingMaster.prompts.workLabel', { work }));
    }
  }
  return t('floatingMaster.prompts.surfacePrefix', {
    parts: parts.join(' | '),
  });
}

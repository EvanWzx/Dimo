import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { IDockviewPanelProps } from 'dockview-react';

import { ReviewStudioContent } from '@/components/review/ReviewStudioContent';
import { useReviewStudioStore } from '@/stores/useReviewStudioStore';

export interface ReviewStudioPanelParams {
  workItemId?: string;
  initialArtifactId?: string;
  initialFilePath?: string;
}

function normalizedWorkItemId(
  value: string | undefined
): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Dockview Free Tab host for the shared Review Studio content component. */
export function DockviewReviewStudioPanel(
  props: IDockviewPanelProps<ReviewStudioPanelParams>
) {
  const { t } = useTranslation('panels');
  const [panelParams, setPanelParams] = useState<ReviewStudioPanelParams>(
    () => props.params ?? {}
  );
  const panelParamsRef = useRef(panelParams);
  panelParamsRef.current = panelParams;

  const pendingOpenRequest = useReviewStudioStore(
    (state) => state.pendingOpenRequest
  );
  const clearPendingOpenRequest = useReviewStudioStore(
    (state) => state.clearPendingOpenRequest
  );

  useEffect(() => {
    setPanelParams(props.params ?? {});
  }, [props.params]);

  useEffect(() => {
    const disposable = props.api.onDidParametersChange((nextParams) => {
      setPanelParams((nextParams as ReviewStudioPanelParams) ?? {});
    });
    return () => disposable.dispose();
  }, [props.api]);

  useEffect(() => {
    if (!pendingOpenRequest) return;
    const current = panelParamsRef.current;
    const next: ReviewStudioPanelParams = {
      ...current,
      workItemId: pendingOpenRequest.workItemId,
      initialArtifactId: pendingOpenRequest.initialArtifactId ?? undefined,
      initialFilePath: pendingOpenRequest.initialFilePath ?? undefined,
    };
    const changed =
      current.workItemId !== next.workItemId ||
      current.initialArtifactId !== next.initialArtifactId ||
      current.initialFilePath !== next.initialFilePath;
    if (changed) {
      panelParamsRef.current = next;
      setPanelParams(next);
      props.api.updateParameters(next);
    }
    clearPendingOpenRequest(pendingOpenRequest.nonce);
  }, [clearPendingOpenRequest, pendingOpenRequest, props.api]);

  const handleWorkItemMaterialized = useCallback(
    (realWorkItemId: string) => {
      const next: ReviewStudioPanelParams = {
        ...panelParamsRef.current,
        workItemId: realWorkItemId,
      };
      panelParamsRef.current = next;
      setPanelParams(next);
      props.api.updateParameters(next);
    },
    [props.api]
  );

  const workItemId = normalizedWorkItemId(panelParams.workItemId);
  if (!workItemId) {
    return (
      <div
        data-testid="review-studio-empty"
        className="flex h-full items-center justify-center bg-background px-4 text-center text-sm text-muted-foreground"
      >
        {t('review.studioEmpty')}
      </div>
    );
  }

  return (
    <ReviewStudioContent
      key={workItemId}
      container="dockview"
      workItemId={workItemId}
      initialArtifactId={panelParams.initialArtifactId ?? null}
      initialFilePath={panelParams.initialFilePath ?? null}
      onWorkItemMaterialized={(realWorkItemId) => {
        // A legacy submit can resolve after the user has already retargeted
        // this singleton tab; only rewrite the params when the materialized
        // row is still the row on screen.
        if (panelParamsRef.current.workItemId !== workItemId) return;
        handleWorkItemMaterialized(realWorkItemId);
      }}
    />
  );
}

export default DockviewReviewStudioPanel;

import { useEffect, useRef } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';

import {
  requestWorkspaceConfigPanel,
  workspaceConfigPanelHandoffFallbackPath,
} from '@/lib/workspaceConfigPanelHandoff';
import type { WorkspaceConfigPanelId } from '@/lib/workspaceConfigPanels';

/**
 * Route element for legacy config paths (`/settings/agents`, `/mcp-servers`,
 * ...). Hands the panel (and any `?plugin=` context) to the workspace, then
 * leaves this route for the fallback path so no empty page is left behind.
 */
export function WorkspaceConfigPanelRedirect({
  panelId,
}: {
  panelId: WorkspaceConfigPanelId;
}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const pluginId = searchParams.get('plugin');
  const requestedRef = useRef(false);

  useEffect(() => {
    if (requestedRef.current) return;
    requestedRef.current = true;
    void requestWorkspaceConfigPanel(
      { panelId, pluginId },
      { navigate: (path) => navigate(path, { replace: true }) }
    );
  }, [navigate, panelId, pluginId]);

  return <Navigate to={workspaceConfigPanelHandoffFallbackPath()} replace />;
}

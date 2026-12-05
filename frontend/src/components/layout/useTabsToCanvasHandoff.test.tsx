import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DockviewApi } from 'dockview-react';
import {
  getActiveCanvasEntry,
  loadCanvasWorkspace,
} from '@/components/kanban/canvas/canvasStorage';
import {
  browserPanelSurfaceKey,
  forgetBrowserSurface,
} from '@/features/host-browser/browserPanelLifetime';
import {
  resetWorkspaceStageStyle,
  setWorkspaceStageStyle,
} from '@/lib/workspaceStageStyle';
import { useLayoutStore } from '@/stores/useLayoutStore';
import {
  useTabsToCanvasHandoff,
  type UseTabsToCanvasHandoffOptions,
} from './useTabsToCanvasHandoff';

function Harness(props: UseTabsToCanvasHandoffOptions) {
  useTabsToCanvasHandoff(props);
  return null;
}

function createBrowserDockviewApi(params: {
  panelId: string;
  title?: string;
  requestedUrl?: string;
}): DockviewApi {
  return {
    activePanel: { id: params.panelId },
    groups: [
      {
        id: 'group-editor-1',
        api: { isVisible: true },
        activePanel: { id: params.panelId },
        panels: [
          {
            id: params.panelId,
            title: params.title ?? 'Browser',
            view: { contentComponent: 'plugin-panel' },
            params: {
              pluginId: 'acme.browser-plugin',
              contributionId: 'browser',
              ...(params.requestedUrl !== undefined
                ? { requestedUrl: params.requestedUrl }
                : {}),
            },
          },
        ],
      },
    ],
  } as unknown as DockviewApi;
}

/**
 * I5-3/3 lock contract: the Workspace stage is permanently Free Tabs, so the
 * tabs -> canvas conversion can never fire — even if some surviving picker
 * writes 'canvas' into the preference store. These tests pin that inertness
 * so a future regression that re-opens the workspace canvas fails loudly.
 */
describe('useTabsToCanvasHandoff (locked workspace)', () => {
  const projectId = 'proj-tabs-to-canvas';
  const projectKey = 'project-key-1';

  beforeEach(() => {
    window.localStorage.clear();
    resetWorkspaceStageStyle();
    useLayoutStore.setState({
      currentProjectKey: projectKey,
      serializedLayout: null,
    });
  });

  afterEach(() => {
    forgetBrowserSurface(
      browserPanelSurfaceKey(projectKey, 'browser-remembered', 'dockview')
    );
    window.localStorage.clear();
    resetWorkspaceStageStyle();
    vi.restoreAllMocks();
  });

  function renderHarness() {
    const api = createBrowserDockviewApi({
      panelId: 'browser-remembered',
      requestedUrl: 'https://example.com/docs',
    });
    render(
      <Harness
        projectId={projectId}
        readLiveDockviewApi={() => api}
        isRightPanelVisible={false}
        isEditorAreaVisible
      />
    );
    return api;
  }

  it('does not convert any tab when the workspace never leaves tabs mode', () => {
    renderHarness();

    act(() => {
      setWorkspaceStageStyle('tabs');
    });

    const workspace = loadCanvasWorkspace(projectId);
    expect(getActiveCanvasEntry(workspace).document.nodes).toHaveLength(0);
  });

  it('does not convert tabs even when canvas is written into the store', () => {
    renderHarness();

    act(() => {
      setWorkspaceStageStyle('canvas');
    });

    // The write lands in storage (no storage rewrite per the lock contract),
    // but reads are locked, so the handoff never treats the workspace as
    // canvas and no canvas nodes appear.
    const workspace = loadCanvasWorkspace(projectId);
    expect(getActiveCanvasEntry(workspace).document.nodes).toHaveLength(0);
  });
});

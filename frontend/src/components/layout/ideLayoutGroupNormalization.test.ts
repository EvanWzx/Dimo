import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createDockview, type DockviewApi } from 'dockview-core';
import { PANEL_IDS } from '@/stores/useLayoutStore';
import { buildDefaultLayout } from './ideLayoutGroupNormalization';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver =
    ResizeObserverStub;
});

const mountedContainers: HTMLElement[] = [];
const activeApis: DockviewApi[] = [];

function createTestDockview(): DockviewApi {
  const container = document.createElement('div');
  document.body.appendChild(container);
  mountedContainers.push(container);

  const api = createDockview(container, {
    createComponent: () => ({
      element: document.createElement('div'),
      init: () => {},
      dispose: () => {},
    }),
  });
  api.layout(1280, 800, true);
  activeApis.push(api);
  return api;
}

afterEach(() => {
  while (activeApis.length > 0) {
    activeApis.pop()?.dispose();
  }
  while (mountedContainers.length > 0) {
    mountedContainers.pop()?.remove();
  }
});

describe('buildDefaultLayout', () => {
  it('does not mount review-studio or any retired approval panel in the default layout', () => {
    const api = createTestDockview();

    buildDefaultLayout(api);

    const panelIds = api.panels.map((panel) => panel.id);
    expect(panelIds).not.toContain(PANEL_IDS.REVIEW_STUDIO);
    expect(panelIds).not.toContain('approval-inbox');
    expect(panelIds).toContain(PANEL_IDS.WELCOME);
  });
});

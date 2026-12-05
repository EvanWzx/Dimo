import { beforeEach, describe, expect, it } from 'vitest';
import {
  getWorkspaceStageStyle,
  resetWorkspaceStageStyle,
  setWorkspaceStageStyle,
  useWorkspaceStageStyle,
  WORKSPACE_STAGE_STYLE_KEY,
} from '@/lib/workspaceStageStyle';

/**
 * I5-3/3 regression contract: the Workspace stage is locked to Free Tabs
 * because the infinite canvas now belongs to the Offices top half. No matter
 * what an older build persisted — or what any surviving picker writes — the
 * read points must always resolve to 'tabs'.
 */
describe('workspaceStageStyle lock', () => {
  beforeEach(() => {
    localStorage.clear();
    resetWorkspaceStageStyle();
  });

  it('resolves to tabs by default', () => {
    expect(getWorkspaceStageStyle()).toBe('tabs');
    expect(useWorkspaceStageStyle()).toBe('tabs');
  });

  it('resolves to tabs even when canvas was persisted by an older build', () => {
    localStorage.setItem(WORKSPACE_STAGE_STYLE_KEY, 'canvas');

    expect(getWorkspaceStageStyle()).toBe('tabs');
    expect(useWorkspaceStageStyle()).toBe('tabs');
  });

  it('resolves to tabs even after a live write of canvas', () => {
    setWorkspaceStageStyle('canvas');

    // The write path is left intact (no storage rewrite), but reads are locked.
    expect(localStorage.getItem(WORKSPACE_STAGE_STYLE_KEY)).toBe('canvas');
    expect(getWorkspaceStageStyle()).toBe('tabs');
    expect(useWorkspaceStageStyle()).toBe('tabs');
  });
});

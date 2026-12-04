import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithQueryClient as render } from '@/test/QueryClientHarness';

import { AssistantProjectContextCard } from './AssistantProjectContextCard';

const collaborationCall = vi.hoisted(() => vi.fn());

vi.mock('./collaborationApi', () => ({
  collaborationCall,
}));

describe('AssistantProjectContextCard', () => {
  beforeEach(() => {
    collaborationCall.mockReset();
  });

  it('loads and saves ProjectContext constitution paths and private rules', async () => {
    const user = userEvent.setup();
    collaborationCall.mockImplementation(
      async (_cap: string, method: string) => {
        if (method === 'projectContext.get') {
          return {
            projectId: 'proj-quant',
            context: {
              project_id: 'proj-quant',
              flow_blueprint_ref: null,
              mounted_domain_packs: [],
              constitution_paths: [],
              private_rules_md: '',
              isolated_memory_root: null,
              updated_at: null,
            },
          };
        }
        if (method === 'projectContext.upsert') {
          return {
            projectId: 'proj-quant',
            context: {
              project_id: 'proj-quant',
              flow_blueprint_ref: null,
              mounted_domain_packs: [],
              constitution_paths: ['AGENTS.md', 'docs/arch/INDEX.md'],
              private_rules_md: '回复末尾必须标注 [QUANT-RULE]',
              isolated_memory_root: null,
              updated_at: '2026-12-04T00:00:00Z',
            },
          };
        }
        return {};
      }
    );

    render(
      <AssistantProjectContextCard workspaceId="ws-1" conversationId="conv-1" />
    );

    const pathsInput = await screen.findByLabelText('必读宪法/文档路径');
    await waitFor(() => expect(pathsInput).not.toBeDisabled());
    await user.type(pathsInput, 'AGENTS.md{enter}docs/arch/INDEX.md');
    await user.type(
      screen.getByLabelText('项目私有红线'),
      '回复末尾必须标注 [[QUANT-RULE]'
    );
    await user.click(screen.getByTestId('save-project-context-btn'));

    await waitFor(() => {
      expect(collaborationCall).toHaveBeenCalledWith(
        'collaboration',
        'projectContext.upsert',
        expect.objectContaining({
          projectId: 'proj-quant',
          constitutionPaths: ['AGENTS.md', 'docs/arch/INDEX.md'],
          privateRulesMd: '回复末尾必须标注 [QUANT-RULE]',
        })
      );
    });
    expect(
      await screen.findByTestId('project-context-saved-hint')
    ).toHaveTextContent('已保存');
  });

  it('resets state on workspace switch and disables save when projectContext.get fails', async () => {
    collaborationCall.mockImplementation(
      async (_cap: string, method: string, payload?: Record<string, unknown>) => {
        if (method === 'projectContext.get') {
          if (payload?.workspaceId === 'ws-b') {
            throw new Error('project context read failed');
          }
          return {
            projectId: 'proj-a',
            context: {
              project_id: 'proj-a',
              flow_blueprint_ref: null,
              mounted_domain_packs: [],
              constitution_paths: ['A.md'],
              private_rules_md: 'PROJECT-A-RULE',
              isolated_memory_root: null,
              updated_at: null,
            },
          };
        }
        return {};
      }
    );

    const { rerender } = render(
      <AssistantProjectContextCard workspaceId="ws-a" conversationId="conv-a" />
    );

    await waitFor(() => {
      expect(screen.getByLabelText('项目私有红线')).toHaveValue(
        'PROJECT-A-RULE'
      );
    });

    rerender(
      <AssistantProjectContextCard workspaceId="ws-b" conversationId="conv-b" />
    );

    expect(
      await screen.findByTestId('project-context-error')
    ).toHaveTextContent('project context read failed');
    expect(screen.getByLabelText('项目私有红线')).toHaveValue('');
    expect(screen.getByTestId('save-project-context-btn')).toBeDisabled();
  });

  it('keeps Save enabled after a save failure so the user can retry without losing their draft', async () => {
    const user = userEvent.setup();
    let upsertAttempt = 0;
    collaborationCall.mockImplementation(
      async (_cap: string, method: string) => {
        if (method === 'projectContext.get') {
          return {
            projectId: 'proj-quant',
            context: {
              project_id: 'proj-quant',
              flow_blueprint_ref: null,
              mounted_domain_packs: [],
              constitution_paths: [],
              private_rules_md: '',
              isolated_memory_root: null,
              updated_at: null,
            },
          };
        }
        if (method === 'projectContext.upsert') {
          upsertAttempt += 1;
          if (upsertAttempt === 1) {
            throw new Error('temporary network failure');
          }
          return {
            projectId: 'proj-quant',
            context: {
              project_id: 'proj-quant',
              flow_blueprint_ref: null,
              mounted_domain_packs: [],
              constitution_paths: [],
              private_rules_md: 'RETRY-RULE',
              isolated_memory_root: null,
              updated_at: '2026-12-04T00:00:00Z',
            },
          };
        }
        return {};
      }
    );

    render(
      <AssistantProjectContextCard workspaceId="ws-1" conversationId="conv-1" />
    );

    const rulesInput = await screen.findByLabelText('项目私有红线');
    await waitFor(() => expect(rulesInput).not.toBeDisabled());
    await user.type(rulesInput, 'RETRY-RULE');
    await user.click(screen.getByTestId('save-project-context-btn'));

    expect(
      await screen.findByTestId('project-context-save-error')
    ).toHaveTextContent('temporary network failure');
    expect(screen.getByLabelText('项目私有红线')).toHaveValue('RETRY-RULE');
    expect(screen.getByTestId('save-project-context-btn')).not.toBeDisabled();

    await user.click(screen.getByTestId('save-project-context-btn'));
    expect(
      await screen.findByTestId('project-context-saved-hint')
    ).toHaveTextContent('已保存');
    expect(screen.queryByTestId('project-context-save-error')).toBeNull();
  });

  it('shows empty-scope guidance when no project, workspace, or conversation is bound', () => {
    render(<AssistantProjectContextCard />);
    expect(
      screen.getByTestId('project-context-empty-scope')
    ).toBeInTheDocument();
  });
});

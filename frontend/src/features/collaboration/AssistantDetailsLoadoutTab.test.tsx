import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithQueryClient as render } from '@/test/QueryClientHarness';

import { AssistantDetailsLoadoutTab } from './AssistantDetailsLoadoutTab';

const collaborationCall = vi.hoisted(() => vi.fn());
const scanLocalSkills = vi.hoisted(() => vi.fn());
const scanLocalMcps = vi.hoisted(() => vi.fn());

vi.mock('./collaborationApi', () => ({
  collaborationCall,
}));

vi.mock('@/lib/api/misc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/misc')>();
  return {
    ...actual,
    skillsMarketApi: {
      ...actual.skillsMarketApi,
      scanLocal: scanLocalSkills,
    },
  };
});

vi.mock('@/lib/api/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/config')>();
  return {
    ...actual,
    mcpMarketApi: {
      ...actual.mcpMarketApi,
      scanLocal: scanLocalMcps,
    },
  };
});

describe('AssistantDetailsLoadoutTab', () => {
  beforeEach(() => {
    collaborationCall.mockReset();
    scanLocalSkills.mockReset();
    scanLocalMcps.mockReset();

    scanLocalSkills.mockResolvedValue([
      {
        id: 'arch-council',
        name: 'Arch Council',
        description: 'Architecture council review skill',
        group: 'arch',
        global: true,
        apps: ['claude_code'],
        path: '/skills/arch-council',
      },
      {
        id: 'code-audit',
        name: 'Code Audit',
        description: 'Static audit helper',
        group: 'code',
        global: false,
        apps: ['codex'],
        path: '/skills/code-audit',
      },
    ]);
    scanLocalMcps.mockResolvedValue([
      {
        id: 'quant-market-data',
        spec: {},
        global: true,
        apps: ['claude_code'],
        tools: ['get_kline', 'get_quote'],
      },
      {
        id: 'github-readonly',
        spec: {},
        global: false,
        apps: ['devin'],
        tools: ['list_prs'],
      },
    ]);
  });

  it('loads and saves WriteAccess::ReadOnly badge, Department, dropdown multi-select Skills/MCPs, and memory_enabled toggle', async () => {
    const user = userEvent.setup();
    const onMemoryEnabledChange = vi.fn();

    collaborationCall.mockImplementation(
      async (_cap: string, method: string, payload?: Record<string, unknown>) => {
        if (method === 'member.profile.get') {
          return {
            profile: {
              member_id: 'mem-a',
              project_id: 'proj-quant',
              department: 'architecture',
              write_access: 'read_only',
              engine_profile_id: null,
              mounted_skills: ['arch-council', 'legacy-unlisted-skill'],
              mounted_mcps: ['quant-market-data'],
              memory_enabled: true,
            },
          };
        }
        if (method === 'projectContext.get') {
          return {
            projectId: 'proj-quant',
            context: {
              project_id: 'proj-quant',
              flow_blueprint_ref: null,
              mounted_domain_packs: [],
              constitution_paths: ['AGENTS.md'],
              private_rules_md: '回复末尾标注 [QUANT-RULE]',
              isolated_memory_root: null,
              updated_at: '2026-12-04T00:00:00Z',
            },
          };
        }
        if (method === 'member.profile.update') {
          return {
            profile: {
              member_id: 'mem-a',
              project_id: 'proj-quant',
              department: payload?.department ?? 'architecture',
              write_access: payload?.writeAccess ?? 'read_only',
              engine_profile_id: null,
              mounted_skills: payload?.mountedSkills ?? [],
              mounted_mcps: payload?.mountedMcps ?? [],
              memory_enabled: payload?.memoryEnabled ?? true,
            },
          };
        }
        return {};
      }
    );

    render(
      <AssistantDetailsLoadoutTab
        memberId="mem-a"
        conversationId="conv-1"
        workspaceId="ws-1"
        onMemoryEnabledChange={onMemoryEnabledChange}
      />
    );

    expect(await screen.findByTestId('bot-read-only-badge')).toHaveTextContent(
      '只读硬锁已开启'
    );
    expect(screen.getByTestId('bot-skills-select-selected-tags')).toHaveTextContent(
      'Arch Council'
    );
    expect(screen.getByTestId('bot-skills-select-selected-tags')).toHaveTextContent(
      'legacy-unlisted-skill'
    );

    // Open Skills dropdown, search and check `code-audit`.
    await user.click(screen.getByTestId('bot-skills-select-trigger'));
    await user.click(await screen.findByTestId('bot-skills-select-option-code-audit'));
    await user.click(screen.getByTestId('bot-skills-select-trigger'));

    // Open MCP dropdown and check `github-readonly`.
    await user.click(screen.getByTestId('bot-mcps-select-trigger'));
    await user.click(
      await screen.findByTestId('bot-mcps-select-option-github-readonly')
    );
    await user.click(screen.getByTestId('bot-mcps-select-trigger'));

    // Uncheck memory_enabled.
    const memoryCheckbox = screen.getByTestId('loadout-memory-enabled-checkbox');
    expect(memoryCheckbox).toBeChecked();
    await user.click(memoryCheckbox);
    expect(memoryCheckbox).not.toBeChecked();

    await user.click(screen.getByTestId('save-loadout-btn'));

    await waitFor(() => {
      expect(collaborationCall).toHaveBeenCalledWith(
        'collaboration',
        'member.profile.update',
        expect.objectContaining({
          memberId: 'mem-a',
          department: 'architecture',
          writeAccess: 'read_only',
          mountedSkills: ['arch-council', 'legacy-unlisted-skill', 'code-audit'],
          mountedMcps: ['quant-market-data', 'github-readonly'],
          memoryEnabled: false,
        })
      );
    });
    expect(onMemoryEnabledChange).toHaveBeenCalledWith(false);
    expect(await screen.findByTestId('profile-saved-hint')).toHaveTextContent(
      '已保存'
    );
  });

  it('saves ProjectContext and renders the 5-layer context preview with export boundaries', async () => {
    const user = userEvent.setup();
    collaborationCall.mockImplementation(
      async (_cap: string, method: string) => {
        if (method === 'member.profile.get') {
          return {
            profile: {
              member_id: 'mem-a',
              project_id: 'proj-quant',
              department: 'architecture',
              write_access: 'read_only',
              engine_profile_id: null,
              mounted_skills: ['arch-council'],
              mounted_mcps: [],
              memory_enabled: true,
            },
          };
        }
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
        if (method === 'member.previewContext') {
          return {
            preview: {
              member_id: 'mem-a',
              project_id: 'proj-quant',
              department: 'architecture',
              write_access: 'read_only',
              layers: [
                {
                  layer: 1,
                  key: 'role',
                  title: 'Layer 1 · 岗位职责 (Role)',
                  content: '只读架构顾问',
                  exportable: true,
                },
                {
                  layer: 2,
                  key: 'desk_stage',
                  title: 'Layer 2 · 阶段纪律 (DeskStage)',
                  content: '',
                  exportable: true,
                },
                {
                  layer: 3,
                  key: 'loadout',
                  title: 'Layer 3 · 岗位装备与权限 (Loadout)',
                  content: '- 写入权限（WriteAccess）：read_only',
                  exportable: true,
                },
                {
                  layer: 4,
                  key: 'project_context',
                  title: 'Layer 4 · 项目私有上下文 (ProjectContext)',
                  content: '- 项目私有红线：\n回复末尾必须标注 [QUANT-RULE]',
                  exportable: false,
                },
                {
                  layer: 5,
                  key: 'memory',
                  title: 'Layer 5 · 项目动态记忆 (Memory)',
                  content: '',
                  exportable: false,
                },
              ],
              assembled_prompt:
                '[Layer 1 · 岗位职责 (Role)]\n只读架构顾问\n\n[Layer 4 · 项目私有上下文 (ProjectContext) · 严禁导出]\n- 项目私有红线：\n回复末尾必须标注 [QUANT-RULE]',
            },
          };
        }
        return {};
      }
    );

    render(
      <AssistantDetailsLoadoutTab
        memberId="mem-a"
        conversationId="conv-1"
        workspaceId="ws-1"
      />
    );

    const pathsInput = await screen.findByLabelText('必读宪法/文档路径');
    await waitFor(() => expect(pathsInput).not.toBeDisabled());
    await user.type(pathsInput, 'AGENTS.md{enter}docs/arch/INDEX.md');
    const rulesInput = screen.getByLabelText('项目私有红线');
    await user.type(rulesInput, '回复末尾必须标注 [[QUANT-RULE]');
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

    await user.click(screen.getByTestId('preview-five-layer-context-btn'));
    expect(
      await screen.findByTestId('five-layer-context-preview')
    ).toBeInTheDocument();
    expect(screen.getByTestId('context-preview-layer-1')).toHaveTextContent(
      '可随模板导出'
    );
    expect(screen.getByTestId('context-preview-layer-4')).toHaveTextContent(
      '项目私有 · 严禁导出'
    );
    expect(
      screen.getByTestId('five-layer-assembled-prompt')
    ).toHaveTextContent('[QUANT-RULE]');
  });

  it('resets state immediately when switching to another Bot and never saves stale values', async () => {
    const pendingResolvers: {
      profile?: (value: unknown) => void;
      project?: (value: unknown) => void;
    } = {};

    collaborationCall.mockImplementation(
      async (_cap: string, method: string, payload?: Record<string, unknown>) => {
        const target = payload?.memberId;
        if (method === 'member.profile.get') {
          if (target === 'mem-b') {
            return new Promise((resolve) => {
              pendingResolvers.profile = resolve;
            });
          }
          return {
            profile: {
              member_id: 'mem-a',
              project_id: 'proj-a',
              department: 'architecture',
              write_access: 'read_only',
              engine_profile_id: null,
              mounted_skills: ['arch-council'],
              mounted_mcps: ['quant-market-data'],
              memory_enabled: false,
            },
          };
        }
        if (method === 'projectContext.get') {
          if (payload?.workspaceId === 'ws-b') {
            return new Promise((resolve) => {
              pendingResolvers.project = resolve;
            });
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
      <AssistantDetailsLoadoutTab
        memberId="mem-a"
        conversationId="conv-a"
        workspaceId="ws-a"
      />
    );

    expect(await screen.findByTestId('bot-read-only-badge')).toBeInTheDocument();
    expect(screen.getByLabelText('项目私有红线')).toHaveValue('PROJECT-A-RULE');

    rerender(
      <AssistantDetailsLoadoutTab
        memberId="mem-b"
        conversationId="conv-b"
        workspaceId="ws-b"
      />
    );

    expect(screen.queryByTestId('bot-read-only-badge')).toBeNull();
    expect(screen.getByLabelText('项目私有红线')).toHaveValue('');
    expect(screen.getByTestId('save-loadout-btn')).toBeDisabled();
    expect(screen.getByTestId('save-project-context-btn')).toBeDisabled();

    pendingResolvers.profile?.({
      profile: {
        member_id: 'mem-b',
        project_id: 'proj-b',
        department: 'engineering',
        write_access: 'write_isolated',
        engine_profile_id: null,
        mounted_skills: [],
        mounted_mcps: [],
        memory_enabled: true,
      },
    });
    pendingResolvers.project?.({
      projectId: 'proj-b',
      context: {
        project_id: 'proj-b',
        flow_blueprint_ref: null,
        mounted_domain_packs: [],
        constitution_paths: [],
        private_rules_md: 'PROJECT-B-RULE',
        isolated_memory_root: null,
        updated_at: null,
      },
    });

    await waitFor(() => {
      expect(screen.getByLabelText('项目私有红线')).toHaveValue(
        'PROJECT-B-RULE'
      );
    });
  });

  it('disables saving when profile or projectContext fails to load so defaults cannot overwrite stored config', async () => {
    collaborationCall.mockImplementation(
      async (_cap: string, method: string) => {
        if (method === 'member.profile.get') {
          throw new Error('profile read failed');
        }
        if (method === 'projectContext.get') {
          throw new Error('project context read failed');
        }
        return {};
      }
    );

    render(
      <AssistantDetailsLoadoutTab
        memberId="mem-a"
        conversationId="conv-1"
        workspaceId="ws-1"
      />
    );

    expect(await screen.findByTestId('profile-load-error')).toBeInTheDocument();
    expect(screen.getByTestId('loadout-memory-enabled-checkbox')).toBeDisabled();
    expect(screen.getByTestId('loadout-memory-enabled-checkbox')).not.toBeChecked();
    expect(screen.getByTestId('save-loadout-btn')).toBeDisabled();
    expect(screen.getByTestId('save-project-context-btn')).toBeDisabled();
  });

  it('preserves unsaved drafts and does not refetch when parent re-renders with a new onMemoryEnabledChange callback', async () => {
    const user = userEvent.setup();
    let profileGetCalls = 0;

    collaborationCall.mockImplementation(
      async (_cap: string, method: string) => {
        if (method === 'member.profile.get') {
          profileGetCalls += 1;
          return {
            profile: {
              member_id: 'mem-a',
              project_id: 'proj-quant',
              department: 'architecture',
              write_access: 'read_only',
              engine_profile_id: null,
              mounted_skills: ['arch-council'],
              mounted_mcps: [],
              memory_enabled: true,
            },
          };
        }
        if (method === 'projectContext.get') {
          return {
            projectId: 'proj-quant',
            context: {
              project_id: 'proj-quant',
              flow_blueprint_ref: null,
              mounted_domain_packs: [],
              constitution_paths: [],
              private_rules_md: 'INITIAL',
              isolated_memory_root: null,
              updated_at: null,
            },
          };
        }
        return {};
      }
    );

    const { rerender } = render(
      <AssistantDetailsLoadoutTab
        memberId="mem-a"
        conversationId="conv-1"
        workspaceId="ws-1"
        onMemoryEnabledChange={() => undefined}
      />
    );

    const rulesInput = await screen.findByLabelText('项目私有红线');
    await waitFor(() => expect(rulesInput).toHaveValue('INITIAL'));
    await user.type(rulesInput, '-DRAFT');
    expect(rulesInput).toHaveValue('INITIAL-DRAFT');
    expect(profileGetCalls).toBe(1);

    // Simulate parent re-render passing a brand-new inline callback reference.
    rerender(
      <AssistantDetailsLoadoutTab
        memberId="mem-a"
        conversationId="conv-1"
        workspaceId="ws-1"
        onMemoryEnabledChange={() => undefined}
      />
    );

    expect(screen.getByLabelText('项目私有红线')).toHaveValue('INITIAL-DRAFT');
    expect(profileGetCalls).toBe(1);
  });
});

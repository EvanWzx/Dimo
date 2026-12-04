import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithQueryClient as render } from '@/test/QueryClientHarness';

import { AssistantDetailsLoadoutTab } from './AssistantDetailsLoadoutTab';

const collaborationCall = vi.hoisted(() => vi.fn());
const scanLocalSkills = vi.hoisted(() => vi.fn());
const scanLocalMcps = vi.hoisted(() => vi.fn());
const listAssetPackages = vi.hoisted(() => vi.fn());

vi.mock('./collaborationApi', () => ({
  collaborationCall,
}));

vi.mock('@/lib/api/assetPackages', () => ({
  assetPackagesApi: {
    list: listAssetPackages,
  },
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
    listAssetPackages.mockReset();

    listAssetPackages.mockResolvedValue([
      {
        id: 'local/domain_pack/quant-risk-guard@1.0.0',
        kind: 'domain_pack',
        namespace: 'local',
        slug: 'quant-risk-guard',
        version: '1.0.0',
        title: '量化研究与风控守护领域包',
        summary: '防未来函数与只读风控核查',
        trigger_hint: '回测与策略开发时触发',
        engine_tier: 'reasoning_review',
        source_uri: 'builtin://firm-packages/domain-packs/quant-risk-guard/asset.json',
        enabled: true,
        digest: 'abcdef1234',
        manifest_json: '{}',
        updated_at: null,
      },
    ]);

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

  it('loads and saves WriteAccess::ReadOnly badge, Department, and dropdown multi-select Skills/MCPs', async () => {
    const user = userEvent.setup();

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
              mounted_domain_packs: [],
              mounted_skills: ['arch-council', 'legacy-unlisted-skill'],
              mounted_mcps: ['quant-market-data'],
              memory_enabled: true,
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
              mounted_domain_packs: payload?.mountedDomainPacks ?? [],
              mounted_skills: payload?.mountedSkills ?? [],
              mounted_mcps: payload?.mountedMcps ?? [],
              memory_enabled: true,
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

    expect(await screen.findByTestId('bot-read-only-badge')).toHaveTextContent(
      '只读硬锁已开启'
    );
    expect(
      screen.getByTestId('bot-skills-select-selected-tags')
    ).toHaveTextContent('Arch Council');
    expect(
      screen.getByTestId('bot-skills-select-selected-tags')
    ).toHaveTextContent('legacy-unlisted-skill');
    expect(screen.getByTestId('bot-domain-packs-select-trigger')).toBeInTheDocument();

    // Open DomainPack dropdown and check `local/domain_pack/quant-risk-guard@1.0.0`.
    await user.click(screen.getByTestId('bot-domain-packs-select-trigger'));
    await user.click(
      await screen.findByTestId(
        'bot-domain-packs-select-option-local/domain_pack/quant-risk-guard@1.0.0'
      )
    );
    await user.click(screen.getByTestId('bot-domain-packs-select-trigger'));

    // Open Skills dropdown and check `code-audit`.
    await user.click(screen.getByTestId('bot-skills-select-trigger'));
    await user.click(
      await screen.findByTestId('bot-skills-select-option-code-audit')
    );
    await user.click(screen.getByTestId('bot-skills-select-trigger'));

    // Open MCP dropdown and check `github-readonly`.
    await user.click(screen.getByTestId('bot-mcps-select-trigger'));
    await user.click(
      await screen.findByTestId('bot-mcps-select-option-github-readonly')
    );
    await user.click(screen.getByTestId('bot-mcps-select-trigger'));

    await user.click(screen.getByTestId('save-loadout-btn'));

    await waitFor(() => {
      expect(collaborationCall).toHaveBeenCalledWith(
        'collaboration',
        'member.profile.update',
        expect.objectContaining({
          memberId: 'mem-a',
          department: 'architecture',
          writeAccess: 'read_only',
          mountedDomainPacks: ['local/domain_pack/quant-risk-guard@1.0.0'],
          mountedSkills: [
            'arch-council',
            'legacy-unlisted-skill',
            'code-audit',
          ],
          mountedMcps: ['quant-market-data', 'github-readonly'],
        })
      );
    });
    expect(await screen.findByTestId('profile-saved-hint')).toHaveTextContent(
      '已保存'
    );
  });

  it('renders the 5-layer context preview with export boundaries', async () => {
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
                  char_count: 6,
                  estimated_tokens: 4,
                },
                {
                  layer: 2,
                  key: 'desk_stage',
                  title: 'Layer 2 · 阶段纪律 (DeskStage)',
                  content: '',
                  exportable: true,
                  char_count: 0,
                  estimated_tokens: 0,
                },
                {
                  layer: 3,
                  key: 'loadout',
                  title: 'Layer 3 · 岗位装备与权限 (Loadout)',
                  content: '- 写入权限（WriteAccess）：read_only',
                  exportable: true,
                  char_count: 27,
                  estimated_tokens: 14,
                },
                {
                  layer: 4,
                  key: 'project_context',
                  title: 'Layer 4 · 项目私有上下文 (ProjectContext)',
                  content: '- 项目私有红线：\n回复末尾必须标注 [QUANT-RULE]',
                  exportable: false,
                  char_count: 29,
                  estimated_tokens: 18,
                },
                {
                  layer: 5,
                  key: 'memory',
                  title: 'Layer 5 · 项目动态记忆 (Memory)',
                  content: '',
                  exportable: false,
                  char_count: 0,
                  estimated_tokens: 0,
                },
              ],
              assembled_prompt:
                '[Layer 1 · 岗位职责 (Role)]\n只读架构顾问\n\n[Layer 4 · 项目私有上下文 (ProjectContext) · 严禁导出]\n- 项目私有红线：\n回复末尾必须标注 [QUANT-RULE]',
              total_char_count: 96,
              total_estimated_tokens: 48,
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

    await screen.findByTestId('bot-read-only-badge');
    await user.click(screen.getByTestId('preview-five-layer-context-btn'));
    expect(
      await screen.findByTestId('five-layer-context-preview')
    ).toBeInTheDocument();
    expect(screen.getByTestId('context-token-budget-bar')).toHaveTextContent(
      '~48 tok'
    );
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
    } = {};

    collaborationCall.mockImplementation(
      async (_cap: string, method: string, payload?: Record<string, unknown>) => {
        if (method === 'member.profile.get') {
          if (payload?.memberId === 'mem-b') {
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

    rerender(
      <AssistantDetailsLoadoutTab
        memberId="mem-b"
        conversationId="conv-b"
        workspaceId="ws-b"
      />
    );

    expect(screen.queryByTestId('bot-read-only-badge')).toBeNull();
    expect(screen.getByTestId('save-loadout-btn')).toBeDisabled();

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

    await waitFor(() => {
      expect(screen.getByTestId('save-loadout-btn')).not.toBeDisabled();
    });
  });

  it('disables saving when profile fails to load and allows retrying recovery', async () => {
    const user = userEvent.setup();
    let shouldFail = true;
    collaborationCall.mockImplementation(
      async (_cap: string, method: string) => {
        if (method === 'member.profile.get') {
          if (shouldFail) {
            throw new Error('profile read failed');
          }
          return {
            profile: {
              member_id: 'mem-a',
              project_id: 'proj-a',
              department: 'engineering',
              write_access: 'write_isolated',
              engine_profile_id: null,
              mounted_domain_packs: [],
              mounted_skills: [],
              mounted_mcps: [],
              memory_enabled: true,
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

    expect(await screen.findByTestId('profile-load-error')).toBeInTheDocument();
    expect(screen.getByTestId('save-loadout-btn')).toBeDisabled();

    shouldFail = false;
    await user.click(screen.getByTestId('profile-load-retry-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('save-loadout-btn')).not.toBeDisabled();
    });
  });

  it('ignores stale in-flight save and preview responses after switching Bot', async () => {
    const user = userEvent.setup();
    const resolvers: {
      saveA?: (value: unknown) => void;
      previewA?: (value: unknown) => void;
    } = {};

    collaborationCall.mockImplementation(
      async (_cap: string, method: string, payload?: Record<string, unknown>) => {
        if (method === 'member.profile.get') {
          if (payload?.memberId === 'mem-a') {
            return {
              profile: {
                member_id: 'mem-a',
                project_id: 'proj-a',
                department: 'architecture',
                write_access: 'read_only',
                engine_profile_id: null,
                mounted_domain_packs: [],
                mounted_skills: ['arch-council'],
                mounted_mcps: [],
                memory_enabled: true,
              },
            };
          }
          return {
            profile: {
              member_id: 'mem-b',
              project_id: 'proj-b',
              department: 'engineering',
              write_access: 'write_isolated',
              engine_profile_id: null,
              mounted_domain_packs: [],
              mounted_skills: [],
              mounted_mcps: [],
              memory_enabled: true,
            },
          };
        }
        if (method === 'member.profile.update' && payload?.memberId === 'mem-a') {
          return new Promise((resolve) => {
            resolvers.saveA = resolve;
          });
        }
        if (method === 'member.previewContext' && payload?.memberId === 'mem-a') {
          return new Promise((resolve) => {
            resolvers.previewA = resolve;
          });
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
    await user.click(screen.getByTestId('save-loadout-btn'));
    await user.click(screen.getByTestId('preview-five-layer-context-btn'));

    // Switch to mem-b while mem-a save & preview are still in flight.
    rerender(
      <AssistantDetailsLoadoutTab
        memberId="mem-b"
        conversationId="conv-b"
        workspaceId="ws-b"
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('save-loadout-btn')).not.toBeDisabled();
    });

    // Resolve stale mem-a responses — neither may overwrite mem-b's UI.
    resolvers.saveA?.({
      profile: {
        member_id: 'mem-a',
        project_id: 'proj-a',
        department: 'architecture',
        write_access: 'read_only',
        engine_profile_id: null,
        mounted_domain_packs: [],
        mounted_skills: ['arch-council'],
        mounted_mcps: [],
        memory_enabled: true,
      },
    });
    resolvers.previewA?.({
      preview: {
        member_id: 'mem-a',
        project_id: 'proj-a',
        department: 'architecture',
        write_access: 'read_only',
        layers: [],
        assembled_prompt: 'STALE-BOT-A-PROMPT',
        total_char_count: 18,
        total_estimated_tokens: 6,
      },
    });

    await waitFor(() => {
      expect(screen.queryByTestId('bot-read-only-badge')).toBeNull();
      expect(screen.queryByTestId('five-layer-context-preview')).toBeNull();
    });
  });
});

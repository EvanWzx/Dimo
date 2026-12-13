import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { agentManagementApi } from '@/features/agent-management';
import { UserAgentDefinitionEditor } from './UserAgentDefinitionEditor';

describe('UserAgentDefinitionEditor', () => {
  it('submits an explicit native Skills storage declaration', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <UserAgentDefinitionEditor
        currentPlatform="darwin-aarch64"
        loading={false}
        submitLabel="Save"
        onSubmit={onSubmit}
      />
    );

    await user.type(
      screen.getByPlaceholderText('local-reviewer'),
      'local-reviewer'
    );
    await user.type(screen.getByPlaceholderText('Local Reviewer'), 'Reviewer');
    await user.type(screen.getByPlaceholderText('1.2.3'), '1.0.0');
    await user.type(
      screen.getByPlaceholderText('local-reviewer@1.2.3'),
      'local-reviewer@1.0.0'
    );
    await user.click(
      screen.getByRole('switch', { name: '读取共享 Skills 存储' })
    );
    await user.type(
      screen.getByLabelText('独立 Skills 目录（可选）'),
      '~/.local-reviewer/skills'
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        agent_id: 'local-reviewer',
        skills_shared_store: true,
        skills_directory: '~/.local-reviewer/skills',
      })
    );
  });

  it('probes local CLI ACP capabilities and submits local_cli definition', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const probeSpy = vi
      .spyOn(agentManagementApi, 'probeLocalAcpCli')
      .mockResolvedValue({
        resolved_path: '/home/user/.local/bin/devin',
        version: '3000.15.14',
        agent_id_suggestion: 'devin_cli',
        display_name: 'Devin CLI',
        protocol_version: '1',
        acp_supported: true,
        authentication_required: false,
        terminal_login_available: false,
        acp_args: ['acp'],
        modes: ['Ask', 'YOLO'],
        models: ['claude-opus-4-6'],
        diagnostic: null,
      });

    render(
      <UserAgentDefinitionEditor
        currentPlatform="linux-x86_64"
        loading={false}
        submitLabel="Save"
        onSubmit={onSubmit}
      />
    );

    await user.click(screen.getByRole('combobox', { name: '安装方式' }));
    await user.click(
      screen.getByRole('option', { name: '本地 CLI / ACP（路径自动探测）' })
    );

    await user.type(
      screen.getByPlaceholderText('devin 或 ~/.local/bin/my-agent'),
      'devin'
    );
    await user.click(screen.getByRole('button', { name: '自动探测 ACP' }));

    await waitFor(() => {
      expect(probeSpy).toHaveBeenCalledWith({
        command: 'devin',
        args: [],
        environment: [],
      });
    });
    expect(screen.getByTestId('local-cli-probe-result')).toHaveTextContent(
      'ACP 握手成功'
    );

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        agent_id: 'devin_cli',
        display_name: 'Devin CLI',
        version: '3000.15.14',
        distribution_kind: 'local_cli',
      })
    );
    probeSpy.mockRestore();
  });

  it('configures and submits a read-only Ask API advisor', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <UserAgentDefinitionEditor
        currentPlatform="linux-x86_64"
        loading={false}
        submitLabel="Save"
        onSubmit={onSubmit}
      />
    );

    await user.click(screen.getByRole('combobox', { name: '安装方式' }));
    await user.click(
      screen.getByRole('option', { name: 'API 顾问（纯只读 Ask）' })
    );

    await user.type(
      screen.getByPlaceholderText('local-reviewer'),
      'gpt_architect'
    );
    await user.type(
      screen.getByPlaceholderText('Local Reviewer'),
      'GPT 架构顾问'
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        agent_id: 'gpt_architect',
        display_name: 'GPT 架构顾问',
        version: '1.0.0',
        distribution_kind: 'api_advisor',
      })
    );
  });

  it('auto-derives agent_id in streamlined api_advisor preset mode without manual technical fields', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <UserAgentDefinitionEditor
        currentPlatform="linux-x86_64"
        presetKind="api_advisor"
        loading={false}
        submitLabel="添加 API 顾问"
        onSubmit={onSubmit}
      />
    );

    await user.type(
      screen.getByPlaceholderText('例如 GPT 架构顾问 / Claude 评审专家'),
      'GPT Architect'
    );
    await user.click(screen.getByRole('button', { name: '添加 API 顾问' }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        agent_id: 'gpt-architect',
        display_name: 'GPT Architect',
        version: '1.0.0',
        distribution_kind: 'api_advisor',
      })
    );
  });

  it('lets an advisor choose a discovered model and keeps it after a failed refresh', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const probe = vi
      .spyOn(agentManagementApi, 'probeApiAdvisorModels')
      .mockResolvedValueOnce({
        reachable: true,
        models: ['model-a', 'model-b'],
        diagnostic: null,
      })
      .mockResolvedValueOnce({
        reachable: false,
        models: [],
        diagnostic: 'HTTP 401',
      });
    try {
      render(
        <UserAgentDefinitionEditor
          currentPlatform="linux-x86_64"
          presetKind="api_advisor"
          loading={false}
          submitLabel="Save"
          onSubmit={onSubmit}
        />
      );
      await user.type(screen.getByPlaceholderText('例如 GPT 架构顾问 / Claude 评审专家'), 'Reviewer');
      await user.click(screen.getByRole('button', { name: '拉取模型清单' }));
      await user.click(
        await screen.findByRole('combobox', { name: '默认模型' })
      );
      await user.click(screen.getByRole('option', { name: 'model-b' }));
      await user.click(screen.getByRole('button', { name: '拉取模型清单' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 401');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      const request = onSubmit.mock.calls[0][0];
      expect(JSON.parse(request.distribution_json).api_advisor).toMatchObject({
        default_model: 'model-b',
        models: ['model-a', 'model-b'],
      });
    } finally {
      probe.mockRestore();
    }
  });

  it('opens the Qoder login action and reprobes the current registration after completion', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const found = {
      resolved_path: '/home/user/.local/bin/qodercli',
      version: '1.1.111',
      agent_id_suggestion: 'qoder_cli',
      display_name: 'Qoder CLI',
      protocol_version: '1',
      acp_supported: true,
      authentication_required: true,
      terminal_login_available: true,
      acp_args: ['--acp'],
      modes: [],
      models: [],
      diagnostic: null,
    };
    const probe = vi
      .spyOn(agentManagementApi, 'probeLocalAcpCli')
      .mockResolvedValueOnce(found)
      .mockResolvedValueOnce({
        ...found,
        authentication_required: false,
        models: ['auto'],
      });
    const login = vi
      .spyOn(agentManagementApi, 'runLocalCliLogin')
      .mockImplementation(async (agentId) => ({
        agent_id: agentId,
        action_id: 'login',
        launched: true,
      }));
    const accountFlow = vi
      .spyOn(agentManagementApi, 'accountFlow')
      .mockImplementation(async (agentId) => ({
        agent_id: agentId,
        action_id: 'login',
        status: 'succeeded',
        exit_code: 0,
        authentication: 'account',
      }));
    try {
      render(
        <UserAgentDefinitionEditor
          currentPlatform="linux-x86_64"
          presetKind="local_cli"
          loading={false}
          submitLabel="Save"
          onSubmit={onSubmit}
        />
      );
      await user.type(screen.getByPlaceholderText('devin 或 ~/.local/bin/my-agent'), 'qodercli');
      await user.click(screen.getByRole('button', { name: '自动探测 ACP' }));
      await user.click(
        await screen.findByRole('button', { name: '登录 Qoder' })
      );
      expect(login).toHaveBeenCalledWith(
        expect.stringMatching(/^registration-qoder-/),
        { command: found.resolved_path, args: ['--acp'], environment: [] }
      );
      expect(await screen.findByText('auto')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '登录 Qoder' })).toBeNull();
      expect(probe).toHaveBeenCalledTimes(2);
      expect(onSubmit).not.toHaveBeenCalled();
    } finally {
      probe.mockRestore();
      login.mockRestore();
      accountFlow.mockRestore();
    }
  });
});

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { describe, expect, it, vi } from 'vitest';
import type { Project } from 'shared/types';
import { CreateWorkDialog } from './CreateWorkDialog';

const SAMPLE_PROJECTS: Project[] = [
  { id: 'proj-a', name: 'quant-system' } as Project,
  { id: 'proj-b', name: 'dev-platform' } as Project,
];

function renderDialog(
  overrides: Partial<React.ComponentProps<typeof CreateWorkDialog>> = {}
) {
  const props: React.ComponentProps<typeof CreateWorkDialog> = {
    open: true,
    projects: SAMPLE_PROJECTS,
    defaultProjectId: 'proj-a',
    isSubmitting: false,
    errorMessage: null,
    onClose: vi.fn(),
    onSubmit: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
  render(
    <HotkeysProvider initiallyActiveScopes={['dialog', 'kanban', 'projects']}>
      <CreateWorkDialog {...props} />
    </HotkeysProvider>
  );
  return props;
}

describe('CreateWorkDialog', () => {
  it('rejects blank titles locally without calling onSubmit', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.click(screen.getByTestId('create-work-submit'));

    expect(await screen.findByTestId('create-work-error')).toHaveTextContent(
      '请输入工作名称后再创建。'
    );
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it('defaults to the active project and lets the user choose another project', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    const select = screen.getByTestId('create-work-project');
    expect(select).toHaveValue('proj-a');

    await user.selectOptions(select, 'proj-b');
    await user.type(screen.getByTestId('create-work-title'), '  公司 A 量化  ');
    await user.click(screen.getByTestId('create-work-submit'));

    await waitFor(() => {
      expect(props.onSubmit).toHaveBeenCalledWith({
        projectId: 'proj-b',
        title: '公司 A 量化',
      });
    });
    expect(screen.queryByTestId('create-work-error')).not.toBeInTheDocument();
  });

  it('surfaces server-side error text passed by the parent', async () => {
    renderDialog({ errorMessage: '数据库写入失败' });

    await waitFor(() => {
      expect(screen.getByTestId('create-work-error')).toHaveTextContent(
        '数据库写入失败'
      );
    });
  });

  it('keeps input editable after a failed submit so the user can retry', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      onSubmit: vi.fn().mockResolvedValue(false),
    });

    await user.type(screen.getByTestId('create-work-title'), '重试工作');
    await user.click(screen.getByTestId('create-work-submit'));

    await waitFor(() => {
      expect(props.onSubmit).toHaveBeenCalled();
    });
    expect(screen.getByTestId('create-work-title')).toHaveValue('重试工作');
  });
});

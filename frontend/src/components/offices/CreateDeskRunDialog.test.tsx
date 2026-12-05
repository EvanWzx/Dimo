import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { describe, expect, it, vi } from 'vitest';
import { CreateDeskRunDialog } from './CreateDeskRunDialog';

function renderDialog(
  overrides: Partial<React.ComponentProps<typeof CreateDeskRunDialog>> = {}
) {
  const props: React.ComponentProps<typeof CreateDeskRunDialog> = {
    open: true,
    isSubmitting: false,
    errorMessage: null,
    onClose: vi.fn(),
    onSubmit: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
  render(
    <HotkeysProvider initiallyActiveScopes={['dialog', 'kanban', 'projects']}>
      <CreateDeskRunDialog {...props} />
    </HotkeysProvider>
  );
  return props;
}

describe('CreateDeskRunDialog', () => {
  it('rejects blank labels locally without calling onSubmit', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.click(screen.getByTestId('create-desk-run-submit'));

    expect(await screen.findByTestId('create-desk-run-error')).toHaveTextContent(
      '请输入实例名称后再创建。'
    );
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it('submits the trimmed label for valid input', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.type(screen.getByTestId('create-desk-run-label'), '  公司 A 量化  ');
    await user.click(screen.getByTestId('create-desk-run-submit'));

    await waitFor(() => {
      expect(props.onSubmit).toHaveBeenCalledWith({ runLabel: '公司 A 量化' });
    });
    expect(screen.queryByTestId('create-desk-run-error')).not.toBeInTheDocument();
  });

  it('surfaces server-side error text passed by the parent', async () => {
    renderDialog({ errorMessage: '数据库写入失败' });

    await waitFor(() => {
      expect(screen.getByTestId('create-desk-run-error')).toHaveTextContent(
        '数据库写入失败'
      );
    });
  });

  it('keeps input editable after a failed submit so the user can retry', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      onSubmit: vi.fn().mockResolvedValue(false),
    });

    await user.type(screen.getByTestId('create-desk-run-label'), '重试实例');
    await user.click(screen.getByTestId('create-desk-run-submit'));

    await waitFor(() => {
      expect(props.onSubmit).toHaveBeenCalled();
    });
    expect(screen.getByTestId('create-desk-run-label')).toHaveValue('重试实例');
  });
});

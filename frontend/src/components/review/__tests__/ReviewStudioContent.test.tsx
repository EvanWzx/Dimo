import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ReviewAnnotation,
  ReviewFileEntry,
  ReviewImageRegionAnchor,
  ReviewFilesResponse,
  ReviewSubmission,
  ReviewSubmissionResult,
} from 'shared/types';

import { renderWithQueryClient } from '@/test/QueryClientHarness';
import { reviewStudioApi } from '@/lib/api/reviewStudio';
import { operationsDeskApi } from '@/lib/api/operationsDesk';
import { ReviewStudioContent } from '../ReviewStudioContent';

vi.mock('@/lib/api/reviewStudio', () => ({
  reviewStudioApi: {
    listFiles: vi.fn(),
    getFileBlob: vi.fn(),
    listAnnotations: vi.fn(),
    createAnnotation: vi.fn(),
    updateAnnotation: vi.fn(),
    mutateImageRegion: vi.fn(),
    deleteAnnotation: vi.fn(),
    submitReview: vi.fn(),
    retryDelivery: vi.fn(),
  },
}));

vi.mock('@/lib/api/operationsDesk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/api/operationsDesk')>();
  return {
    ...actual,
    operationsDeskApi: {
      ...actual.operationsDeskApi,
      getWorkItem: vi.fn(),
    },
  };
});

vi.mock('@/hooks/useOperationsDesk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/hooks/useOperationsDesk')>();
  return {
    ...actual,
    useOperationsDeskSnapshot: () => ({
      snapshot: { available_bots: [] },
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    }),
  };
});

// The media panes are covered by their own tests; the shell only needs the
// controlled hunk contract and the kind branch.
vi.mock('../ReviewTextDiffPane', async () => {
  const React = await import('react');
  return {
    ReviewTextDiffPane: (props: {
      activeHunkIndex: number;
      onHunkCountChange: (count: number) => void;
    }) => {
      React.useEffect(() => {
        props.onHunkCountChange(3);
      }, [props]);
      return React.createElement('div', {
        'data-testid': 'text-pane-stub',
        'data-active-hunk': String(props.activeHunkIndex),
      });
    },
  };
});
vi.mock('../ReviewImagePane', async () => {
  const React = await import('react');
  return {
    ReviewImagePane: (
      props: import('../ReviewImagePane').ReviewImagePaneProps
    ) =>
      React.createElement(
        'div',
        { 'data-testid': 'image-pane-stub' },
        React.createElement(
          'button',
          {
            onClick: () => props.onEditRegion?.('saved-region'),
          },
          '编辑圈选 1'
        ),
        React.createElement(
          'button',
          {
            onClick: () =>
              props.onMutateRegion?.({
                action: 'create',
                review_round: 2,
                anchor: imageAnchor(),
              }),
          },
          '画出新圈选'
        ),
        React.createElement(
          'button',
          { onClick: props.onNewImageNote },
          '新建图片笔记'
        )
      ),
  };
});
vi.mock('../ReviewBinaryMetaPane', async () => {
  const React = await import('react');
  return {
    ReviewBinaryMetaPane: () =>
      React.createElement('div', { 'data-testid': 'binary-pane-stub' }),
  };
});

vi.mock('@/components/ui/inline-markdown-composer', () => ({
  InlineMarkdownComposer: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (value: string) => void;
  }) => (
    <textarea
      data-testid="composer-mock"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

function textFile(overrides: Partial<ReviewFileEntry> = {}): ReviewFileEntry {
  return {
    file_path: 'src/example.ts',
    artifact_id: 'artifact-1',
    kind: 'text',
    media_type: 'text/plain',
    base_label: 'branch_base',
    byte_size: 10,
    base_byte_size: 10,
    head_sha256: 'sha-head',
    too_large: false,
    content_omitted_by_budget: false,
    snapshot_error: null,
    base_text: 'a\n',
    head_text: 'b\n',
    ...overrides,
  };
}

function imageAnchor(): ReviewImageRegionAnchor {
  return {
    v: 1,
    file_path: 'chart.png',
    natural_width: 100,
    natural_height: 100,
    shape: 'rect',
    bbox_px: { x: 1, y: 1, w: 10, h: 10 },
    bbox_norm: { x: 0.01, y: 0.01, w: 0.1, h: 0.1 },
    fragment: 'xywh=pixel:1,1,10,10',
    marker_index: 1,
    head_sha256: 'image-sha',
    base_label: 'branch_base',
  };
}

function imageNote(id: string, body: string): ReviewAnnotation {
  return {
    id,
    work_item_id: 'wi-1',
    review_round: 2,
    anchor_kind: id === 'source' ? 'image_region' : 'artifact',
    anchor: id === 'source' ? imageAnchor() : { v: 1, file_path: 'chart.png' },
    body,
    state: 'open',
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
  };
}

function filesResponse(
  overrides: Partial<ReviewFilesResponse> = {}
): ReviewFilesResponse {
  return {
    work_item_id: 'wi-1',
    project_id: 'proj-1',
    is_legacy_projected: false,
    current_round: 2,
    workspace_missing: false,
    includes_non_bot_changes: false,
    allowed_target_kinds: ['desk', 'bot'],
    default_target_member_id: 'bot-1',
    files: [textFile()],
    latest_submission: null,
    ...overrides,
  };
}

function submission(
  overrides: Partial<ReviewSubmission> = {}
): ReviewSubmission {
  return {
    id: 'sub-1',
    work_item_id: 'wi-1',
    review_round: 2,
    decision: 'approve',
    instruction: '',
    payload_markdown: '',
    delivered_at: '2026-01-01T00:00:00Z',
    delivery_error: null,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function submissionResult(workItemId: string): ReviewSubmissionResult {
  return {
    work_item_id: workItemId,
    project_id: 'proj-1',
    submission: submission({ work_item_id: workItemId }),
    work_item: workItemView('completed', workItemId),
  } as unknown as ReviewSubmissionResult;
}

function workItemView(status: string, id = 'wi-1') {
  return {
    id,
    project_id: 'proj-1',
    title: '评审单',
    summary: '',
    status,
    is_legacy_projected: false,
    created_by: 'user',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    assignments: [],
    artifact_summary: {},
    artifacts: [],
  };
}

const mockedApi = vi.mocked(reviewStudioApi);
const mockedGetWorkItem = vi.mocked(operationsDeskApi.getWorkItem);

function renderShell(
  props: Partial<Parameters<typeof ReviewStudioContent>[0]> = {}
) {
  return renderWithQueryClient(
    <HotkeysProvider initiallyActiveScopes={['global']}>
      <ReviewStudioContent
        container="dockview"
        workItemId="wi-1"
        projectId="proj-1"
        {...props}
      />
    </HotkeysProvider>
  );
}

function pointerDownInside(target: Element) {
  act(() => {
    target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
  });
}

describe('ReviewStudioContent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.listFiles.mockResolvedValue(filesResponse());
    mockedApi.listAnnotations.mockResolvedValue({
      work_item_id: 'wi-1',
      current_round: 2,
      annotations: [],
    });
    mockedApi.submitReview.mockResolvedValue(submissionResult('wi-1'));
    mockedApi.retryDelivery.mockResolvedValue({
      work_item_id: 'wi-1',
      project_id: 'proj-1',
      submission: submission(),
    } as never);
    mockedGetWorkItem.mockResolvedValue(workItemView('active') as never);
  });

  it('links a region to another note without removing its existing link', async () => {
    const source = imageNote('source', '来源');
    const target = imageNote('target', '目标准备');
    const region = {
      id: 'saved-region',
      revision: 1,
      review_round: 2,
      anchor: imageAnchor(),
      annotation_ids: ['source'],
    };
    mockedApi.listFiles.mockResolvedValue(
      filesResponse({
        files: [
          textFile({
            kind: 'image',
            file_path: 'chart.png',
            head_sha256: 'image-sha',
          }),
        ],
      })
    );
    mockedApi.listAnnotations.mockResolvedValue({
      annotations: [source, target],
      image_regions: [region],
      current_round: 2,
      work_item_id: 'wi-1',
    });
    mockedApi.mutateImageRegion.mockImplementation(async () => {
      const updated = { ...region, annotation_ids: ['source', 'target'] };
      mockedApi.listAnnotations.mockResolvedValue({
        annotations: [source, target],
        image_regions: [updated],
        current_round: 2,
        work_item_id: 'wi-1',
      });
      return { region: updated, project_id: 'proj-1', work_item_id: 'wi-1' };
    });
    renderShell();

    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: '编辑圈选 1' }));
    expect(
      await screen.findByRole('checkbox', { name: '关联到笔记 来源' })
    ).toBeChecked();
    fireEvent.click(
      screen.getByRole('checkbox', { name: '关联到笔记 目标准备' })
    );
    await waitFor(() => {
      expect(mockedApi.mutateImageRegion).toHaveBeenCalledWith('wi-1', {
        action: 'set_link',
        annotation_id: 'target',
        region_id: 'saved-region',
        linked: true,
      });
      expect(
        screen.getByRole('checkbox', { name: '关联到笔记 来源' })
      ).toBeChecked();
      expect(
        screen.getByRole('checkbox', { name: '关联到笔记 目标准备' })
      ).toBeChecked();
    });
  });

  it('can link a newly saved region to an existing note', async () => {
    const target = imageNote('target', '已有笔记');
    const region = {
      id: 'new-region',
      revision: 1,
      review_round: 2,
      anchor: imageAnchor(),
      annotation_ids: [],
    };
    mockedApi.listFiles.mockResolvedValue(
      filesResponse({
        files: [
          textFile({
            kind: 'image',
            file_path: 'chart.png',
            head_sha256: 'image-sha',
          }),
        ],
      })
    );
    mockedApi.listAnnotations.mockResolvedValue({
      annotations: [target],
      image_regions: [],
      current_round: 2,
      work_item_id: 'wi-1',
    });
    mockedApi.mutateImageRegion.mockImplementation(async () => {
      mockedApi.listAnnotations.mockResolvedValue({
        annotations: [target],
        image_regions: [region],
        current_round: 2,
        work_item_id: 'wi-1',
      });
      return { region, project_id: 'proj-1', work_item_id: 'wi-1' };
    });
    renderShell();

    fireEvent.click(await screen.findByRole('button', { name: '画出新圈选' }));
    fireEvent.click(
      await screen.findByRole('checkbox', { name: '关联到笔记 已有笔记' })
    );
    await waitFor(() =>
      expect(mockedApi.mutateImageRegion).toHaveBeenCalledWith('wi-1', {
        action: 'set_link',
        annotation_id: 'target',
        region_id: 'new-region',
        linked: true,
      })
    );
  });

  it('moves the active hunk with F7/Shift+F7 only while the studio has focus', async () => {
    renderShell();

    const pane = await screen.findByTestId('text-pane-stub');
    await waitFor(() =>
      expect(screen.getByTestId('hunk-navigator')).toHaveTextContent('1/3')
    );

    const studio = screen.getByTestId('review-studio-content');

    // No focus or pointer interaction inside the studio yet: F7 is inert.
    fireEvent.keyDown(document.body, { key: 'F7', code: 'F7' });
    expect(pane).toHaveAttribute('data-active-hunk', '0');

    // Pointer interaction inside the studio focus-scopes the hotkeys.
    pointerDownInside(studio);
    fireEvent.keyDown(document.body, { key: 'F7', code: 'F7' });
    await waitFor(() => expect(pane).toHaveAttribute('data-active-hunk', '1'));

    fireEvent.keyDown(document.body, { key: 'F7', code: 'F7', shiftKey: true });
    await waitFor(() => expect(pane).toHaveAttribute('data-active-hunk', '0'));

    // Shift+F7 wraps around to the last hunk.
    fireEvent.keyDown(document.body, { key: 'F7', code: 'F7', shiftKey: true });
    await waitFor(() => expect(pane).toHaveAttribute('data-active-hunk', '2'));

    // Clicking outside the studio drops the focus scope again.
    pointerDownInside(document.body);
    fireEvent.keyDown(document.body, { key: 'F7', code: 'F7' });
    expect(pane).toHaveAttribute('data-active-hunk', '2');
  });

  it('does not move hunks with F7 while the dispatch dialog is open', async () => {
    renderShell();

    const pane = await screen.findByTestId('text-pane-stub');
    const studio = screen.getByTestId('review-studio-content');
    pointerDownInside(studio);
    fireEvent.keyDown(document.body, { key: 'F7', code: 'F7' });
    await waitFor(() => expect(pane).toHaveAttribute('data-active-hunk', '1'));

    fireEvent.click(screen.getByTestId('decision-request-changes'));
    expect(
      await screen.findByTestId('review-dispatch-dialog')
    ).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: 'F7', code: 'F7' });
    expect(pane).toHaveAttribute('data-active-hunk', '1');
  });

  it('submits approve with expected_round equal to the current round', async () => {
    const onSubmitted = vi.fn();
    renderShell({ onSubmitted });

    await screen.findByTestId('text-pane-stub');
    fireEvent.click(screen.getByTestId('decision-approve'));

    await waitFor(() =>
      expect(mockedApi.submitReview).toHaveBeenCalledTimes(1)
    );
    const params = mockedApi.submitReview.mock.calls[0][0] as {
      workItemId: string;
      expectedRound: number;
      decision: string;
    };
    expect(params.workItemId).toBe('wi-1');
    expect(params.expectedRound).toBe(2);
    expect(params.decision).toBe('approve');
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
  });

  it('keeps archive disabled unless the work item is completed', async () => {
    renderShell();
    await screen.findByTestId('text-pane-stub');
    await waitFor(() =>
      expect(screen.getByTestId('decision-archive')).toBeDisabled()
    );
  });

  it('enables archive for completed work items and submits the archive decision', async () => {
    mockedGetWorkItem.mockResolvedValue(workItemView('completed') as never);
    renderShell();

    await screen.findByTestId('text-pane-stub');
    await waitFor(() =>
      expect(screen.getByTestId('decision-archive')).not.toBeDisabled()
    );
    fireEvent.click(screen.getByTestId('decision-archive'));
    await waitFor(() =>
      expect(mockedApi.submitReview).toHaveBeenCalledTimes(1)
    );
    expect(
      (mockedApi.submitReview.mock.calls[0][0] as { decision: string }).decision
    ).toBe('archive');
  });

  it('disables the request-changes entry when no rework target is allowed', async () => {
    mockedApi.listFiles.mockResolvedValue(
      filesResponse({ allowed_target_kinds: [] })
    );
    renderShell();

    await screen.findByTestId('text-pane-stub');
    await waitFor(() =>
      expect(screen.getByTestId('decision-request-changes')).toBeDisabled()
    );
  });

  it('calls onWorkItemMaterialized when a legacy submit returns a new work item id', async () => {
    const onWorkItemMaterialized = vi.fn();
    mockedApi.submitReview.mockResolvedValue(submissionResult('wi-real-9'));
    renderShell({
      workItemId: 'wi-legacy',
      onWorkItemMaterialized,
    });

    await screen.findByTestId('text-pane-stub');
    fireEvent.click(screen.getByTestId('decision-approve'));

    await waitFor(() =>
      expect(onWorkItemMaterialized).toHaveBeenCalledWith('wi-real-9')
    );
  });

  it('shows the retry bar for failed delivery and calls retryDelivery', async () => {
    mockedApi.listFiles.mockResolvedValue(
      filesResponse({
        latest_submission: submission({
          decision: 'request_changes',
          delivery_error: 'bot offline',
          delivered_at: null,
        }),
      })
    );
    renderShell();

    const bar = await screen.findByTestId('delivery-retry-bar');
    expect(bar).toHaveTextContent('bot offline');

    fireEvent.click(screen.getByTestId('retry-delivery'));
    await waitFor(() =>
      expect(mockedApi.retryDelivery).toHaveBeenCalledWith('sub-1')
    );
  });

  it('offers retry for a submitted review with no delivery receipt yet', async () => {
    mockedApi.listFiles.mockResolvedValue(
      filesResponse({
        latest_submission: submission({
          decision: 'request_changes',
          delivered_at: null,
        }),
      })
    );
    renderShell();

    fireEvent.click(await screen.findByTestId('retry-delivery'));
    await waitFor(() =>
      expect(mockedApi.retryDelivery).toHaveBeenCalledWith('sub-1')
    );
  });

  it('shows a visible error when the submit fails instead of failing silently', async () => {
    mockedApi.submitReview.mockRejectedValue(
      new Error('expected round conflict')
    );
    renderShell();

    await screen.findByTestId('text-pane-stub');
    fireEvent.click(screen.getByTestId('decision-approve'));

    await waitFor(() =>
      expect(screen.getByTestId('submit-error')).toHaveTextContent(
        'expected round conflict'
      )
    );
  });

  it('shows the workspace-missing banner when the workspace is gone', async () => {
    mockedApi.listFiles.mockResolvedValue(
      filesResponse({ workspace_missing: true })
    );
    renderShell();

    expect(
      await screen.findByTestId('workspace-missing-banner')
    ).toBeInTheDocument();
  });
});

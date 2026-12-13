/**
 * S10 language investigation (test-only characterization; no production code
 * changed). A user report described seeing text like "returned Awaiting. zh"
 * in the review state after a request_changes rework while the UI language is
 * zh-CN. This file drives the real i18n singleton through zh-CN and en and
 * characterizes exactly what the review queue and the review studio render
 * for a changes_requested work item in each language, plus what i18next
 * actually outputs for missing translation keys (the only realistic
 * mixed-language mechanism, since fallbackLng is English).
 *
 * Evidence lines are printed with the `[S10-EVIDENCE]` prefix so the observed
 * strings are captured verbatim in the test output.
 */
import { render, screen, waitFor } from '@testing-library/react';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  OperationsDeskInboxItem,
  OperationsDeskInboxResponse,
  ReviewFileEntry,
  ReviewFilesResponse,
  WorkItemAssignmentView,
  WorkItemStatus,
  WorkItemView,
} from 'shared/types';

import i18n from '@/i18n';
import { operationsDeskApi } from '@/lib/api/operationsDesk';
import { reviewStudioApi } from '@/lib/api/reviewStudio';
import { renderWithQueryClient } from '@/test/QueryClientHarness';
import { ReviewQueuePanel } from '../ReviewQueuePanel';
import { ReviewStudioContent } from '../ReviewStudioContent';
import { ReviewStudioHeader } from '../ReviewStudioHeader';

const useOperationsDeskInboxMock = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/useOperationsDesk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/hooks/useOperationsDesk')>();
  return {
    ...actual,
    useOperationsDeskInbox: useOperationsDeskInboxMock,
    useOperationsDeskSnapshot: () => ({
      snapshot: { available_bots: [] },
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    }),
  };
});

vi.mock('@/lib/api/reviewStudio', () => ({
  reviewStudioApi: {
    listFiles: vi.fn(),
    getFileBlob: vi.fn(),
    listAnnotations: vi.fn(),
    createAnnotation: vi.fn(),
    updateAnnotation: vi.fn(),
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

// Media panes are irrelevant to the header language question; stub them the
// same way ReviewStudioContent.test.tsx does.
vi.mock('../ReviewTextDiffPane', async () => {
  const React = await import('react');
  return {
    ReviewTextDiffPane: (props: {
      activeHunkIndex: number;
      onHunkCountChange: (count: number) => void;
    }) => {
      React.useEffect(() => {
        props.onHunkCountChange(1);
      }, [props]);
      return React.createElement('div', {
        'data-testid': 'text-pane-stub',
      });
    },
  };
});
vi.mock('../ReviewImagePane', async () => {
  const React = await import('react');
  return {
    ReviewImagePane: () =>
      React.createElement('div', { 'data-testid': 'image-pane-stub' }),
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

// ---------------------------------------------------------------------------
// Queue fixtures (mirrors ReviewQueuePanel.test.tsx, with latin-free ids).
// ---------------------------------------------------------------------------

function assignment(name: string): WorkItemAssignmentView {
  return {
    id: `assignment-${name}`,
    work_item_id: 'wi-1',
    member_id: `member-${name}`,
    member_name: name,
    member_avatar: null,
    department: 'research',
    agent_session_id: null,
    agent_task_id: null,
    workspace_id: null,
    override_skills: [],
    override_mcps: [],
    write_access: 'write_isolated',
    claim_state: 'completed',
    created_at: '2026-12-08T01:00:00Z',
    updated_at: '2026-12-08T01:30:00Z',
  };
}

function workItem(
  id: string,
  status: WorkItemStatus,
  overrides: Partial<WorkItemView> = {}
): WorkItemView {
  return {
    id,
    project_id: 'proj-1',
    title: `${id} 标题`,
    summary: '',
    status,
    is_legacy_projected: false,
    created_by: 'bot-1',
    created_at: '2026-12-08T01:00:00Z',
    updated_at: '2026-12-08T02:00:00Z',
    assignments: [assignment('分析 Bot')],
    artifact_summary: {
      total_count: 2,
      artifact_count: 2,
      collection_count: 0,
      diff_count: 0,
      file_count: 0,
      pending_count: 1,
      approved_count: 0,
    },
    artifacts: [],
    ...overrides,
  };
}

function inboxEntry(
  id: string,
  status: WorkItemStatus
): OperationsDeskInboxItem {
  return {
    work_item: workItem(id, status),
    project_name: '公司 A',
    work_id: 'work-1',
    work_title: '工作一',
    desk_stage_key: 'analysis',
    desk_stage_name: '分析 Desk',
    open_annotation_count: 2,
    file_count: 4,
    current_review_round: 1,
  };
}

function inboxResponse(
  items: OperationsDeskInboxItem[]
): OperationsDeskInboxResponse {
  return {
    pending_approval_count: items.filter(
      (entry) => entry.work_item.status === 'pending_approval'
    ).length,
    completed_count: items.filter(
      (entry) => entry.work_item.status === 'completed'
    ).length,
    pending_artifact_count: 0,
    total_count: items.length,
    changes_requested_count: items.filter(
      (entry) => entry.work_item.status === 'changes_requested'
    ).length,
    items,
    bots_by_project: {},
  };
}

function mockInbox(items: OperationsDeskInboxItem[]) {
  useOperationsDeskInboxMock.mockReturnValue({
    inbox: inboxResponse(items),
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  });
}

const GROUP_IDS = [
  'pending_approval',
  'changes_requested',
  'completed',
] as const;

function renderQueueWithReworkItem() {
  mockInbox([
    inboxEntry('wi-pend', 'pending_approval'),
    inboxEntry('wi-rework', 'changes_requested'),
    inboxEntry('wi-done', 'completed'),
  ]);
  return render(
    <ReviewQueuePanel
      activeWorkItemId={null}
      onSelectWorkItem={vi.fn()}
      onJumpToOffice={vi.fn()}
    />
  );
}

function queueGroupLabels(): string[] {
  return GROUP_IDS.map(
    (id) =>
      screen
        .getByTestId(`review-queue-group-${id}`)
        .getAttribute('aria-label') ?? ''
  );
}

// ---------------------------------------------------------------------------
// Studio fixtures (mirrors ReviewStudioContent.test.tsx).
// ---------------------------------------------------------------------------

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

function workItemView(status: WorkItemStatus, id = 'wi-1') {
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

const mockedStudioApi = vi.mocked(reviewStudioApi);
const mockedGetWorkItem = vi.mocked(operationsDeskApi.getWorkItem);

function renderStudioShell() {
  return renderWithQueryClient(
    <HotkeysProvider initiallyActiveScopes={['global']}>
      <ReviewStudioContent
        container="dockview"
        workItemId="wi-1"
        projectId="proj-1"
      />
    </HotkeysProvider>
  );
}

/**
 * Resolves the status label exactly the way ReviewStudioContent.tsx does at
 * its header composition (`t(`operationsDesk.columns.${status}.title`)` in the
 * panels namespace) and feeds it into the real ReviewStudioHeader.
 */
function StudioStatusHarness({ status }: { status: WorkItemStatus }) {
  const { t } = useTranslation('panels');
  const statusLabel = t(`operationsDesk.columns.${status}.title`);
  return (
    <ReviewStudioHeader
      title="评审单"
      currentRound={2}
      statusLabel={statusLabel}
      includesNonBotChanges={false}
      files={[]}
      activeFilePath={null}
      onSelectFile={() => {}}
      showHunkNav={false}
      hunkCurrent={0}
      hunkCount={0}
      onPrevHunk={() => {}}
      onNextHunk={() => {}}
      viewMode="split"
      onViewModeChange={() => {}}
    />
  );
}

/** Bare probe component for characterizing missing-key output. */
function TranslationProbe({ tKey }: { tKey: string }) {
  const { t } = useTranslation('panels');
  return <span data-testid="translation-probe">{t(tKey)}</span>;
}

function evidence(label: string, value: string) {
  console.info(`[S10-EVIDENCE] ${label}: ${JSON.stringify(value)}`);
}

async function switchLanguage(language: 'zh-CN' | 'en') {
  await i18n.changeLanguage(language);
  expect(i18n.language).toBe(language);
}

describe('review surfaces under zh-CN after a request_changes decision', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedStudioApi.listFiles.mockResolvedValue(filesResponse());
    mockedStudioApi.listAnnotations.mockResolvedValue({
      work_item_id: 'wi-1',
      current_round: 2,
      annotations: [],
    });
    mockedGetWorkItem.mockResolvedValue(
      workItemView('changes_requested') as never
    );
  });

  it('renders the queue group headers entirely in Chinese', async () => {
    await switchLanguage('zh-CN');
    const { container } = renderQueueWithReworkItem();

    expect(
      screen.getByRole('button', { name: '待我审阅' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '已打回·等待重交' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '待归档' })).toBeInTheDocument();

    const labels = queueGroupLabels();
    evidence('zh-CN queue group aria-labels', labels.join(' | '));
    evidence('zh-CN queue panel full textContent', container.textContent ?? '');

    const panelText = container.textContent ?? '';
    // No English fallback fragments may leak into the zh-CN queue.
    expect(panelText).not.toContain('Awaiting');
    expect(panelText).not.toContain('Returned');
    expect(panelText).not.toContain('Resubmission');
    expect(panelText).not.toContain('awaiting');
    // No stray language-tag-like latin fragment either.
    expect(panelText).not.toContain('zh');
    expect(panelText).not.toContain('. zh');
  });

  it('renders the studio status pill as 已打回修改 via the ReviewStudioContent key path', async () => {
    await switchLanguage('zh-CN');
    const { container } = render(
      <StudioStatusHarness status="changes_requested" />
    );

    const header = container.querySelector('header');
    expect(header).not.toBeNull();
    const headerText = header?.textContent ?? '';
    evidence('zh-CN studio header textContent', headerText);

    expect(headerText).toContain('已打回修改');
    expect(headerText).not.toContain('Changes Requested');
    expect(headerText).not.toContain('Awaiting');
    expect(headerText).not.toContain('zh');
  });

  it('renders the real ReviewStudioContent composition with a Chinese status pill', async () => {
    await switchLanguage('zh-CN');
    renderStudioShell();

    await screen.findByTestId('text-pane-stub');
    const studio = screen.getByTestId('review-studio-content');
    await waitFor(() => {
      const header = studio.querySelector('header');
      expect(header?.textContent ?? '').toContain('已打回修改');
    });

    const header = studio.querySelector('header');
    const headerText = header?.textContent ?? '';
    evidence('zh-CN end-to-end studio header textContent', headerText);
    expect(headerText).not.toContain('Changes Requested');
    expect(headerText).not.toContain('Awaiting');
    expect(headerText).not.toContain('zh');
    // Sanity: the header round label is Chinese as well.
    expect(headerText).toContain('第 2 轮');
  });

  it('keeps the queue and studio evidence distinct: group label vs status pill', async () => {
    await switchLanguage('zh-CN');
    renderQueueWithReworkItem();
    const queueLabel = screen
      .getByTestId('review-queue-group-changes_requested')
      .getAttribute('aria-label');
    evidence('zh-CN queue changes_requested group label', queueLabel ?? '');
    expect(queueLabel).toBe('已打回·等待重交');

    const { container } = render(
      <StudioStatusHarness status="changes_requested" />
    );
    const headerText = container.querySelector('header')?.textContent ?? '';
    // The studio pill is a different key with different phrasing; both are
    // pure Chinese, so the distinction is a deliberate per-surface wording,
    // not a mixed-language defect.
    expect(headerText).toContain('已打回修改');
    expect(headerText).not.toContain('已打回·等待重交');
  });
});

describe('review surfaces under en for comparison', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the queue group headers in English', async () => {
    await switchLanguage('en');
    const { container } = renderQueueWithReworkItem();

    expect(
      screen.getByRole('button', { name: 'Awaiting My Review' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Returned · Awaiting Resubmission' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Ready to Archive' })
    ).toBeInTheDocument();

    const labels = queueGroupLabels();
    evidence('en queue group aria-labels', labels.join(' | '));
    evidence('en queue panel full textContent', container.textContent ?? '');

    const panelText = container.textContent ?? '';
    expect(panelText).not.toContain('zh');
    expect(panelText).not.toContain('待');
    expect(panelText).not.toContain('已打回');
  });

  it('renders the studio status pill as Changes Requested', async () => {
    await switchLanguage('en');
    const { container } = render(
      <StudioStatusHarness status="changes_requested" />
    );

    const headerText = container.querySelector('header')?.textContent ?? '';
    evidence('en studio header textContent', headerText);

    expect(headerText).toContain('Changes Requested');
    expect(headerText).not.toContain('已打回');
    expect(headerText).not.toContain('zh');
  });
});

describe('i18next missing-key output characterization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('echoes the raw key when the key is missing in every language', async () => {
    await switchLanguage('zh-CN');
    render(<TranslationProbe tKey="review.probeMissingEverywhereKeyS10" />);

    const probeText = screen.getByTestId('translation-probe').textContent ?? '';
    evidence('zh-CN output for a key missing in both zh-CN and en', probeText);

    // i18next falls back to the raw key string itself — a technical,
    // english-flavoured key echo, never a hybrid like "returned Awaiting. zh".
    expect(probeText).toBe('review.probeMissingEverywhereKeyS10');
    expect(probeText).not.toContain('zh');
  });

  it('falls back to the English string when a key exists in en but not zh-CN', async () => {
    // Key parity across the shipped bundles is perfect (verified: zero
    // en-only keys in every namespace), so no production key can demonstrate
    // this path. Inject a test-only probe key into the en bundle to observe
    // the fallback mechanism itself. Production JSON is never touched.
    i18n.addResourceBundle(
      'en',
      'panels',
      {
        review: { probeEnOnlyFallbackLabelS10: 'Probe English Fallback Label' },
      },
      true,
      true
    );
    // Bundle-level presence is checked through the resource store directly:
    // `i18n.exists()` resolves through the fallback chain, so it cannot
    // distinguish "present in zh-CN" from "resolvable via the en fallback".
    expect(
      i18n.getResource('zh-CN', 'panels', 'review.probeEnOnlyFallbackLabelS10')
    ).toBeUndefined();
    expect(
      i18n.getResource('en', 'panels', 'review.probeEnOnlyFallbackLabelS10')
    ).toBe('Probe English Fallback Label');
    // Meanwhile exists() with lng zh-CN returns true for the en-only key —
    // direct proof that zh-CN lookups silently resolve through the en
    // fallback chain rather than surfacing any visible failure.
    expect(
      i18n.exists('review.probeEnOnlyFallbackLabelS10', {
        lng: 'zh-CN',
        ns: 'panels',
      })
    ).toBe(true);

    await switchLanguage('zh-CN');
    render(<TranslationProbe tKey="review.probeEnOnlyFallbackLabelS10" />);

    const probeText = screen.getByTestId('translation-probe').textContent ?? '';
    evidence(
      'zh-CN output for a key present in en but missing in zh-CN',
      probeText
    );

    // The fallback chain (fallbackLng = en, the DEFAULT_LANGUAGE) renders the
    // full English string — this is the only mechanism by which English text
    // can appear inside a zh-CN UI, and it would be the complete en string
    // (e.g. "Returned · Awaiting Resubmission"), never a fragment hybrid.
    expect(probeText).toBe('Probe English Fallback Label');
  });

  it('echoes the raw dotted key in the studio pill for an unknown status', async () => {
    await switchLanguage('zh-CN');
    const unknownStatus = 'inbox' as WorkItemStatus;
    const { container } = render(
      <StudioStatusHarness status={unknownStatus} />
    );

    const headerText = container.querySelector('header')?.textContent ?? '';
    evidence(
      'zh-CN studio header textContent for an out-of-enum status probe',
      headerText
    );

    // A status outside the closed six-value enum would surface as the raw
    // key echo "operationsDesk.columns.inbox.title" — visibly broken in an
    // obvious way, and still nothing like "returned Awaiting. zh".
    expect(headerText).toContain('operationsDesk.columns.inbox.title');
  });
});

describe('locale bundle key parity evidence', () => {
  it('has every review/operationsDesk key present in both language bundles', () => {
    const probeKeys = [
      'review.queuePendingApproval',
      'review.queueChangesRequested',
      'review.queueReadyToArchive',
      'operationsDesk.columns.changes_requested.title',
      'operationsDesk.columns.pending_approval.title',
      'operationsDesk.columns.completed.title',
      'operationsDesk.columns.queued.title',
      'operationsDesk.columns.active.title',
      'operationsDesk.columns.archived.title',
    ];
    // Direct resource-store lookups (no fallback chain), so presence in each
    // bundle is proven per language rather than via en fallback resolution.
    for (const key of probeKeys) {
      const zhValue = i18n.getResource('zh-CN', 'panels', key);
      const enValue = i18n.getResource('en', 'panels', key);
      expect(typeof zhValue).toBe('string');
      expect(typeof enValue).toBe('string');
    }

    evidence(
      'zh-CN review.queueChangesRequested',
      i18n.t('review.queueChangesRequested', { lng: 'zh-CN', ns: 'panels' })
    );
    evidence(
      'en review.queueChangesRequested',
      i18n.t('review.queueChangesRequested', { lng: 'en', ns: 'panels' })
    );
    evidence(
      'zh-CN operationsDesk.columns.changes_requested.title',
      i18n.t('operationsDesk.columns.changes_requested.title', {
        lng: 'zh-CN',
        ns: 'panels',
      })
    );
    evidence(
      'en operationsDesk.columns.changes_requested.title',
      i18n.t('operationsDesk.columns.changes_requested.title', {
        lng: 'en',
        ns: 'panels',
      })
    );

    expect(
      i18n.t('review.queueChangesRequested', { lng: 'zh-CN', ns: 'panels' })
    ).toBe('已打回·等待重交');
    expect(
      i18n.t('review.queueChangesRequested', { lng: 'en', ns: 'panels' })
    ).toBe('Returned · Awaiting Resubmission');
    expect(
      i18n.t('operationsDesk.columns.changes_requested.title', {
        lng: 'zh-CN',
        ns: 'panels',
      })
    ).toBe('已打回修改');
    expect(
      i18n.t('operationsDesk.columns.changes_requested.title', {
        lng: 'en',
        ns: 'panels',
      })
    ).toBe('Changes Requested');
  });
});

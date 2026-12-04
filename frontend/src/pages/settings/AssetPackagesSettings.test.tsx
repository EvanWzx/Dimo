import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AssetPackagesSettings } from './AssetPackagesSettings';

const apiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  sync: vi.fn(),
  dryRunExport: vi.fn(),
  setEnabled: vi.fn(),
}));

vi.mock('@/lib/api/assetPackages', () => ({
  assetPackagesApi: apiMocks,
}));

const SAMPLE_PACKAGES = [
  {
    id: 'local/flow_blueprint/quant-multi-model-dev@1.0.0',
    kind: 'flow_blueprint' as const,
    namespace: 'local',
    slug: 'quant-multi-model-dev',
    version: '1.0.0',
    title: '多模型量化研发协作范式',
    summary: '四阶段研发范式，含人工审批门。',
    trigger_hint: '量化策略与工程项目通用',
    engine_tier: 'orchestrator_standard',
    source_uri:
      'builtin://firm-packages/flow-blueprints/quant-multi-model-dev/asset.json',
    enabled: true,
    digest: '1234567890abcdef',
    manifest_json: JSON.stringify(
      {
        id: 'local/flow_blueprint/quant-multi-model-dev@1.0.0',
        kind: 'flow_blueprint',
        title: '多模型量化研发协作范式',
        summary: '四阶段研发范式，含人工审批门。',
        engine_tier: 'orchestrator_standard',
      },
      null,
      2
    ),
    updated_at: '2026-12-04T00:00:00Z',
  },
  {
    id: 'local/domain_pack/quant-risk-guard@1.0.0',
    kind: 'domain_pack' as const,
    namespace: 'local',
    slug: 'quant-risk-guard',
    version: '1.0.0',
    title: '量化研究与风控守护领域包',
    summary: '防未来函数与只读风控审查。',
    trigger_hint: '涉及因子与回测时挂载',
    engine_tier: 'reasoning_review',
    source_uri:
      'builtin://firm-packages/domain-packs/quant-risk-guard/asset.json',
    enabled: true,
    digest: 'fedcba0987654321',
    manifest_json: JSON.stringify(
      {
        id: 'local/domain_pack/quant-risk-guard@1.0.0',
        kind: 'domain_pack',
        title: '量化研究与风控守护领域包',
        summary: '防未来函数与只读风控审查。',
      },
      null,
      2
    ),
    updated_at: '2026-12-04T00:00:00Z',
  },
];

describe('AssetPackagesSettings', () => {
  beforeEach(() => {
    apiMocks.list.mockReset();
    apiMocks.sync.mockReset();
    apiMocks.dryRunExport.mockReset();
    apiMocks.setEnabled.mockReset();
    apiMocks.list.mockResolvedValue(SAMPLE_PACKAGES);
  });

  it('renders local asset packages, filters by AssetKind, and passes clean dry-run export', async () => {
    const user = userEvent.setup();
    apiMocks.dryRunExport.mockResolvedValue({
      passed: true,
      blocked: false,
      asset_id: 'local/flow_blueprint/quant-multi-model-dev@1.0.0',
      kind: 'flow_blueprint',
      checked_layers: [1, 2, 3],
      violations: [],
      sanitized_manifest_json: SAMPLE_PACKAGES[0].manifest_json,
    });

    render(<AssetPackagesSettings />);

    expect(
      await screen.findByTestId('asset-card-quant-multi-model-dev')
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('asset-card-quant-risk-guard')
    ).toBeInTheDocument();

    // Filter to domain_pack only.
    await user.click(screen.getByTestId('asset-kind-tab-domain_pack'));
    expect(
      screen.queryByTestId('asset-card-quant-multi-model-dev')
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId('asset-card-quant-risk-guard')
    ).toBeInTheDocument();

    // Back to all and run clean dry-run export.
    await user.click(screen.getByTestId('asset-kind-tab-all'));
    await user.click(screen.getByTestId('run-dry-run-export-btn'));

    expect(
      await screen.findByTestId('export-sanitize-report')
    ).toHaveTextContent('脱敏校验通过');
    expect(screen.getByTestId('export-sanitized-output')).toHaveTextContent(
      'quant-multi-model-dev'
    );
  });

  it('displays red blocking violations when ExportSanitizer detects local paths or API keys', async () => {
    const user = userEvent.setup();
    apiMocks.dryRunExport.mockResolvedValue({
      passed: false,
      blocked: true,
      asset_id: 'local/role/leaky-sample@1.0.0',
      kind: 'role',
      checked_layers: [1, 2, 3],
      violations: [
        {
          rule: 'absolute_path',
          field_path: '$.summary',
          severity: 'error',
          message: 'detected local/machine absolute path',
          matched_excerpt: '/mnt/d/WSL/projects/quant-analysis',
        },
        {
          rule: 'credential_secret',
          field_path: '$.summary',
          severity: 'error',
          message: 'detected secret or credential pattern (api_key_prefix)',
          matched_excerpt: 'sk-***',
        },
      ],
      sanitized_manifest_json: null,
    });

    render(<AssetPackagesSettings />);
    await screen.findByTestId('asset-card-quant-multi-model-dev');

    // Fill dirty sample and run sanitizer dry-run.
    await user.click(screen.getByTestId('quick-dirty-sample-btn'));
    expect(
      screen.getByTestId('export-custom-draft-textarea')
    ).toBeInTheDocument();
    await user.click(screen.getByTestId('run-dry-run-export-btn'));

    await waitFor(() => {
      expect(apiMocks.dryRunExport).toHaveBeenCalledWith(
        expect.objectContaining({
          manifestJson: expect.stringContaining('/mnt/d/WSL/projects/'),
          forbiddenTerms: ['quant-analysis'],
        })
      );
    });

    const report = await screen.findByTestId('export-sanitize-report');
    expect(report).toHaveTextContent('导出已阻断（命中 2 项风险）');
    const list = screen.getByTestId('export-violations-list');
    expect(list).toHaveTextContent('absolute_path');
    expect(list).toHaveTextContent('credential_secret');
    expect(list).toHaveTextContent('sk-***');
  });

  it('clears loading state cleanly when sync runs while initial list is still in flight and reports warning count', async () => {
    const user = userEvent.setup();
    const deferred: {
      resolveInitialList: ((value: typeof SAMPLE_PACKAGES) => void) | null;
    } = { resolveInitialList: null };
    apiMocks.list.mockImplementation(
      () =>
        new Promise((resolve) => {
          deferred.resolveInitialList = resolve;
        })
    );
    apiMocks.sync.mockResolvedValue({
      scanned_roots: ['builtin://firm-packages'],
      synced_count: 2,
      skipped_count: 3,
      warnings: ['rejected dirty-role: [absolute_path]'],
      packages: SAMPLE_PACKAGES,
    });

    render(<AssetPackagesSettings />);
    await user.click(screen.getByTestId('asset-sync-btn'));

    // Even before initial list resolves, sync renders the list and clears loading.
    expect(
      await screen.findByTestId('asset-card-quant-multi-model-dev')
    ).toBeInTheDocument();
    expect(screen.getByTestId('asset-sync-notice')).toHaveTextContent(
      '已同步 2 个本地资产包（拦截 1 项不合规文件）'
    );

    // Resolving the stale initial list afterwards must not disrupt rendered state.
    deferred.resolveInitialList?.([]);
    await waitFor(() => {
      expect(
        screen.getByTestId('asset-card-quant-multi-model-dev')
      ).toBeInTheDocument();
    });
  });
});

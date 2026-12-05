import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AssetPackagesSettings } from './AssetPackagesSettings';

const apiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  sync: vi.fn(),
  exportZip: vi.fn(),
  importZip: vi.fn(),
  setEnabled: vi.fn(),
}));

const shellMocks = vi.hoisted(() => ({
  kind: 'electron' as 'electron' | 'web',
  saveDialog: vi.fn(),
  openDialog: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock('@/lib/api/assetPackages', () => ({
  assetPackagesApi: apiMocks,
}));

vi.mock('@/lib/desktopShell', () => ({
  getDesktopShell: () => ({
    kind: shellMocks.kind,
    dialog: {
      save: shellMocks.saveDialog,
      open: shellMocks.openDialog,
    },
    fs: {
      readFile: shellMocks.readFile,
      writeFile: shellMocks.writeFile,
    },
  }),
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
        domain_pack_refs: ['local/domain_pack/quant-risk-guard@1.0.0'],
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
    apiMocks.exportZip.mockReset();
    apiMocks.importZip.mockReset();
    apiMocks.setEnabled.mockReset();
    shellMocks.kind = 'electron';
    shellMocks.saveDialog.mockReset();
    shellMocks.openDialog.mockReset();
    shellMocks.readFile.mockReset();
    shellMocks.writeFile.mockReset();
    apiMocks.list.mockResolvedValue(SAMPLE_PACKAGES);
  });

  it('opens the sanitized export dialog, lets user uncheck items, rename, choose save path, export zip, and close', async () => {
    const user = userEvent.setup();
    shellMocks.saveDialog.mockResolvedValue('/tmp/custom-quant-team.zip');
    shellMocks.writeFile.mockResolvedValue(undefined);
    apiMocks.exportZip.mockResolvedValue({
      passed: true,
      blocked: false,
      file_name: 'custom-quant-team.zip',
      checked_layers: [1, 2, 3],
      included_assets: [
        {
          id: 'local/flow_blueprint/quant-multi-model-dev@1.0.0',
          kind: 'flow_blueprint',
          title: '多模型量化研发协作范式',
          version: '1.0.0',
          summary: '四阶段研发范式，含人工审批门。',
          is_root: true,
        },
      ],
      violations: [],
      zip_base64: btoa('PK-mock-zip'),
      byte_size: 512,
    });

    render(<AssetPackagesSettings />);
    await screen.findByTestId('asset-card-quant-multi-model-dev');

    // Open export modal.
    await user.click(screen.getByTestId('open-export-dialog-btn'));
    expect(await screen.findByTestId('asset-export-dialog')).toBeInTheDocument();

    // Row wrapper must NOT carry role="checkbox" (which .settings-page styles solid black when checked).
    const rootRow = screen.getByTestId('asset-export-row-quant-multi-model-dev');
    expect(rootRow.tagName).toBe('LABEL');
    expect(rootRow).not.toHaveAttribute('role', 'checkbox');
    expect(rootRow.className).toContain('bg-background');

    // Both root FlowBlueprint and referenced DomainPack appear checked by default.
    expect(
      screen.getByTestId('asset-export-item-quant-multi-model-dev')
    ).toHaveAttribute('aria-checked', 'true');
    expect(
      screen.getByTestId('asset-export-item-quant-risk-guard')
    ).toHaveAttribute('aria-checked', 'true');

    // Clicking the row label or checkbox button toggles once without double-firing.
    await user.click(screen.getByTestId('asset-export-row-quant-risk-guard'));
    expect(
      screen.getByTestId('asset-export-item-quant-risk-guard')
    ).toHaveAttribute('aria-checked', 'false');
    await user.click(screen.getByTestId('asset-export-item-quant-risk-guard'));
    expect(
      screen.getByTestId('asset-export-item-quant-risk-guard')
    ).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByTestId('asset-export-item-quant-risk-guard'));
    expect(
      screen.getByTestId('asset-export-item-quant-risk-guard')
    ).toHaveAttribute('aria-checked', 'false');

    // Pick initial save path, then rename in the filename input to verify clear-on-rename re-authorizes cleanly.
    shellMocks.saveDialog
      .mockResolvedValueOnce('/tmp/initial-name.zip')
      .mockResolvedValueOnce('/tmp/custom-quant-team.zip');
    await user.click(screen.getByTestId('asset-export-browse-btn'));
    expect(
      await screen.findByTestId('asset-export-save-path-display')
    ).toHaveTextContent('/tmp/initial-name.zip');

    const nameInput = screen.getByTestId('asset-export-filename-input');
    await user.clear(nameInput);
    await user.type(nameInput, 'custom-quant-team');
    expect(
      screen.getByTestId('asset-export-save-path-display')
    ).toHaveTextContent('/tmp/custom-quant-team.zip（确认时授权写入）');

    await user.click(screen.getByTestId('asset-export-confirm-btn'));

    await waitFor(() => {
      expect(apiMocks.exportZip).toHaveBeenCalledWith(
        expect.objectContaining({
          assetIds: ['local/flow_blueprint/quant-multi-model-dev@1.0.0'],
          rootAssetId: 'local/flow_blueprint/quant-multi-model-dev@1.0.0',
          fileName: 'custom-quant-team.zip',
        })
      );
    });
    expect(shellMocks.writeFile).toHaveBeenCalledWith(
      '/tmp/custom-quant-team.zip',
      expect.any(Uint8Array)
    );
    expect(
      await screen.findByTestId('asset-export-complete-state')
    ).toHaveTextContent('脱敏检查通过，资产包已导出完成');
    expect(
      screen.getByTestId('asset-export-saved-location')
    ).toHaveTextContent('/tmp/custom-quant-team.zip');

    // Close modal cleanly.
    await user.click(screen.getByTestId('asset-export-done-close-btn'));
    expect(screen.queryByTestId('asset-export-dialog')).not.toBeInTheDocument();
  });

  it('blocks export in dialog and never writes file when ExportSanitizer reports violations', async () => {
    const user = userEvent.setup();
    shellMocks.saveDialog.mockResolvedValue('/tmp/blocked.zip');
    apiMocks.exportZip.mockResolvedValue({
      passed: false,
      blocked: true,
      file_name: 'blocked.zip',
      checked_layers: [1, 2, 3],
      included_assets: [],
      violations: [
        {
          rule: 'credential_secret',
          field_path: '[local/flow_blueprint/quant-multi-model-dev@1.0.0] $.summary',
          severity: 'error',
          message: 'detected secret or credential pattern',
          matched_excerpt: 'sk-***',
        },
      ],
      zip_base64: null,
      byte_size: 0,
    });

    render(<AssetPackagesSettings />);
    await screen.findByTestId('asset-card-quant-multi-model-dev');
    await user.click(screen.getByTestId('open-export-dialog-btn'));
    await user.click(screen.getByTestId('asset-export-confirm-btn'));

    const report = await screen.findByTestId('asset-export-blocked-report');
    expect(report).toHaveTextContent('脱敏检查未通过，已阻断导出（命中 1 项风险）');
    expect(report).toHaveTextContent('credential_secret');
    expect(report).toHaveTextContent('sk-***');
    expect(shellMocks.writeFile).not.toHaveBeenCalled();
  });

  it('imports a local zip archive and displays registered count or sanitizer rejection', async () => {
    const user = userEvent.setup();
    shellMocks.openDialog.mockResolvedValue('/tmp/team-pack.zip');
    shellMocks.readFile.mockResolvedValue(new Uint8Array([80, 75, 3, 4]));
    apiMocks.importZip.mockResolvedValue({
      passed: true,
      imported_count: 2,
      skipped_count: 0,
      packages: SAMPLE_PACKAGES,
      violations: [],
      warnings: [],
    });

    render(<AssetPackagesSettings />);
    await screen.findByTestId('asset-card-quant-multi-model-dev');
    await user.click(screen.getByTestId('asset-import-zip-btn'));

    expect(
      await screen.findByTestId('asset-import-result')
    ).toHaveTextContent('导入完成：已通过脱敏安检并注册 2 个资产包');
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

    expect(
      await screen.findByTestId('asset-card-quant-multi-model-dev')
    ).toBeInTheDocument();
    expect(screen.getByTestId('asset-sync-notice')).toHaveTextContent(
      '已同步 2 个本地资产包（拦截 1 项不合规文件）'
    );

    deferred.resolveInitialList?.([]);
    await waitFor(() => {
      expect(
        screen.getByTestId('asset-card-quant-multi-model-dev')
      ).toBeInTheDocument();
    });
  });
});

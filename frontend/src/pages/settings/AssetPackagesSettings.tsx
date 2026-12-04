import {
  CheckCircle2,
  Copy,
  Package,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AssetKind,
  AssetPackageView,
  ExportSanitizeReport,
} from 'shared/types';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { assetPackagesApi } from '@/lib/api/assetPackages';
import { cn } from '@/lib/utils';

type KindFilter = 'all' | AssetKind;

const KIND_TABS: readonly { value: KindFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'flow_blueprint', label: '流程范式' },
  { value: 'domain_pack', label: '领域包' },
  { value: 'role', label: '岗位原型' },
  { value: 'skill', label: '技能包' },
  { value: 'mcp_pack', label: 'MCP 权限组' },
];

const KIND_LABELS: Record<AssetKind, string> = {
  flow_blueprint: 'FlowBlueprint',
  domain_pack: 'DomainPack',
  role: 'Role',
  skill: 'Skill',
  mcp_pack: 'McpPack',
};

const DIRTY_SAMPLE_MANIFEST = JSON.stringify(
  {
    schema_version: '1.0',
    id: 'local/role/leaky-sample@1.0.0',
    kind: 'role',
    title: '含本机路径与密钥的泄漏样例',
    summary:
      '读取 /mnt/d/WSL/projects/quant-analysis/AGENTS.md 并携带 sk-test1234567890abcdef',
    engine_tier: 'reasoning_review',
    private_rules_md: '项目私有红线绝不允许进入 L2 资产包',
  },
  null,
  2
);

function formatError(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  if (typeof cause === 'string' && cause.trim()) return cause;
  return '操作失败，请稍后重试';
}

export function AssetPackagesSettings() {
  const [packages, setPackages] = useState<AssetPackageView[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [syncNotice, setSyncNotice] = useState('');

  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [exportMode, setExportMode] = useState<'selected' | 'custom'>(
    'selected'
  );
  const [customDraftJson, setCustomDraftJson] = useState('');
  const [forbiddenTermsInput, setForbiddenTermsInput] = useState('');
  const [exportRunning, setExportRunning] = useState(false);
  const [exportError, setExportError] = useState('');
  const [exportReport, setExportReport] = useState<ExportSanitizeReport | null>(
    null
  );
  const [copiedCleanJson, setCopiedCleanJson] = useState(false);

  const listSeqRef = useRef(0);
  const exportSeqRef = useRef(0);

  const loadPackages = useCallback(async () => {
    const seq = ++listSeqRef.current;
    setLoading(true);
    setLoadError('');
    try {
      const list = await assetPackagesApi.list();
      if (listSeqRef.current !== seq) return;
      setPackages(list);
      setSelectedId((prev) => {
        if (prev && list.some((item) => item.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (cause) {
      if (listSeqRef.current !== seq) return;
      setLoadError(formatError(cause));
    } finally {
      if (listSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadPackages();
  }, [loadPackages]);

  const handleSync = async () => {
    if (syncing) return;
    const seq = ++listSeqRef.current;
    setSyncing(true);
    setLoadError('');
    setSyncNotice('');
    try {
      const summary = await assetPackagesApi.sync();
      if (listSeqRef.current !== seq) return;
      setPackages(summary.packages);
      setSelectedId((prev) => {
        if (prev && summary.packages.some((item) => item.id === prev)) {
          return prev;
        }
        return summary.packages[0]?.id ?? null;
      });
      const warnText =
        summary.warnings.length > 0
          ? `（拦截 ${summary.warnings.length} 项不合规文件）`
          : '';
      setSyncNotice(`已同步 ${summary.synced_count} 个本地资产包${warnText}`);
    } catch (cause) {
      if (listSeqRef.current !== seq) return;
      setLoadError(formatError(cause));
    } finally {
      if (listSeqRef.current === seq) {
        setSyncing(false);
        setLoading(false);
      }
    }
  };

  const handleToggleEnabled = async (pkg: AssetPackageView) => {
    if (togglingId) return;
    const listSeq = listSeqRef.current;
    setTogglingId(pkg.id);
    setLoadError('');
    try {
      const updated = await assetPackagesApi.setEnabled(pkg.id, !pkg.enabled);
      if (listSeqRef.current !== listSeq) return;
      setPackages((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
    } catch (cause) {
      setLoadError(formatError(cause));
    } finally {
      setTogglingId(null);
    }
  };

  const countsByKind = useMemo(() => {
    const map: Record<KindFilter, number> = {
      all: packages.length,
      flow_blueprint: 0,
      domain_pack: 0,
      role: 0,
      skill: 0,
      mcp_pack: 0,
    };
    for (const pkg of packages) {
      map[pkg.kind] = (map[pkg.kind] ?? 0) + 1;
    }
    return map;
  }, [packages]);

  const filteredPackages = useMemo(() => {
    const q = query.trim().toLowerCase();
    return packages.filter((pkg) => {
      if (kindFilter !== 'all' && pkg.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        pkg.id.toLowerCase().includes(q) ||
        pkg.title.toLowerCase().includes(q) ||
        pkg.summary.toLowerCase().includes(q) ||
        pkg.slug.toLowerCase().includes(q) ||
        (pkg.engine_tier ?? '').toLowerCase().includes(q)
      );
    });
  }, [kindFilter, packages, query]);

  const selectedPackage = useMemo(
    () =>
      filteredPackages.find((pkg) => pkg.id === selectedId) ??
      packages.find((pkg) => pkg.id === selectedId) ??
      filteredPackages[0] ??
      null,
    [filteredPackages, packages, selectedId]
  );

  const runDryRunExport = async () => {
    if (exportRunning) return;
    const seq = ++exportSeqRef.current;
    setExportRunning(true);
    setExportError('');
    setExportReport(null);
    setCopiedCleanJson(false);

    const forbiddenTerms = forbiddenTermsInput
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const report =
        exportMode === 'custom'
          ? await assetPackagesApi.dryRunExport({
              manifestJson: customDraftJson,
              forbiddenTerms,
            })
          : selectedPackage
            ? await assetPackagesApi.dryRunExport({
                assetId: selectedPackage.id,
                forbiddenTerms,
              })
            : null;
      if (exportSeqRef.current !== seq) return;
      if (!report) {
        setExportError('请先选择一个资产包，或切换到自定义草稿进行校验');
        return;
      }
      setExportReport(report);
    } catch (cause) {
      if (exportSeqRef.current !== seq) return;
      setExportError(formatError(cause));
    } finally {
      if (exportSeqRef.current === seq) {
        setExportRunning(false);
      }
    }
  };

  const invalidatePendingExport = () => {
    exportSeqRef.current += 1;
    setExportRunning(false);
    setExportReport(null);
    setExportError('');
  };

  const handleFillDirtySample = () => {
    invalidatePendingExport();
    setExportMode('custom');
    setCustomDraftJson(DIRTY_SAMPLE_MANIFEST);
    setForbiddenTermsInput('quant-analysis');
  };

  const handleLoadSelectedIntoDraft = () => {
    if (!selectedPackage) return;
    invalidatePendingExport();
    setExportMode('custom');
    setCustomDraftJson(selectedPackage.manifest_json);
  };

  const handleCopyCleanJson = async () => {
    if (!exportReport?.sanitized_manifest_json) return;
    try {
      await navigator.clipboard.writeText(exportReport.sanitized_manifest_json);
      setCopiedCleanJson(true);
    } catch {
      setCopiedCleanJson(false);
    }
  };

  return (
    <div
      className="mx-auto flex max-w-6xl flex-col gap-4"
      data-testid="asset-packages-settings"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Package className="h-4 w-4 text-primary" aria-hidden="true" />
            <h1 className="text-base font-semibold text-foreground">
              资产包（AssetPackage）
            </h1>
            <span className="rounded-full border border-[var(--border-subtle)] bg-muted/60 px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">
              L2 本地库 · {packages.length} 项
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            管理可跨项目复用的 5 类声明式资产包（仅含 Layer 1–3；本机路径、密钥与
            Layer 4/5 项目私有上下文由 ExportSanitizer 硬门禁物理隔离）。
          </p>
        </div>

        <div className="flex items-center gap-2">
          {syncNotice ? (
            <span
              className="text-xs text-emerald-600 dark:text-emerald-400"
              data-testid="asset-sync-notice"
            >
              {syncNotice}
            </span>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="asset-sync-btn"
            disabled={syncing}
            onClick={() => void handleSync()}
          >
            <RefreshCw
              className={cn('mr-1.5 h-3.5 w-3.5', syncing && 'animate-spin')}
              aria-hidden="true"
            />
            {syncing ? '扫描同步中…' : '重新扫描本地资产'}
          </Button>
        </div>
      </div>

      {loadError ? (
        <div
          className="rounded-[var(--radius)] border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          data-testid="asset-load-error"
        >
          {loadError}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex flex-wrap items-center gap-1"
          role="tablist"
          aria-label="资产包分类筛选"
        >
          {KIND_TABS.map((tab) => {
            const active = kindFilter === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`asset-kind-tab-${tab.value}`}
                onClick={() => setKindFilter(tab.value)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-[var(--radius)] border px-2.5 py-1 text-xs transition-colors',
                  active
                    ? 'border-primary/40 bg-primary/10 font-medium text-foreground'
                    : 'border-[var(--border-subtle)] bg-[var(--surface-control-solid)]/50 text-muted-foreground hover:text-foreground'
                )}
              >
                <span>{tab.label}</span>
                <span className="tabular-nums text-[11px] opacity-75">
                  {countsByKind[tab.value] ?? 0}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-64">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索资产 ID、标题或算力档位…"
            aria-label="搜索资产包"
            className="h-8 pl-8 text-xs"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-2 lg:col-span-5">
          {loading ? (
            <div className="rounded-[var(--radius)] border border-[var(--border-subtle)] p-6 text-center text-xs text-muted-foreground">
              正在加载本地资产包…
            </div>
          ) : filteredPackages.length === 0 ? (
            <div
              className="rounded-[var(--radius)] border border-dashed border-[var(--border-subtle)] p-6 text-center text-xs text-muted-foreground"
              data-testid="asset-empty-state"
            >
              当前筛选条件下暂无匹配的资产包
            </div>
          ) : (
            filteredPackages.map((pkg) => {
              const isSelected = selectedPackage?.id === pkg.id;
              return (
                <div
                  key={pkg.id}
                  data-testid={`asset-card-${pkg.slug}`}
                  className={cn(
                    'cursor-pointer rounded-[var(--radius)] border p-3 transition-colors',
                    isSelected
                      ? 'border-primary/60 bg-primary/5'
                      : 'border-[var(--border-subtle)] bg-[var(--surface-control-solid)]/40 hover:border-foreground/30'
                  )}
                  onClick={() => {
                    setSelectedId(pkg.id);
                    invalidatePendingExport();
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-foreground">
                          {pkg.title}
                        </span>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {KIND_LABELS[pkg.kind]}
                        </span>
                        {pkg.engine_tier ? (
                          <span className="rounded border border-[var(--border-subtle)] bg-background/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                            tier:{pkg.engine_tier}
                          </span>
                        ) : null}
                      </div>
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {pkg.id}
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={togglingId === pkg.id}
                      data-testid={`asset-toggle-${pkg.slug}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        void handleToggleEnabled(pkg);
                      }}
                      className={cn(
                        'shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors',
                        pkg.enabled
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                          : 'border-[var(--border-subtle)] bg-muted/60 text-muted-foreground'
                      )}
                    >
                      {pkg.enabled ? '已启用' : '已停用'}
                    </button>
                  </div>

                  <p className="mt-1.5 line-clamp-2 text-[11px] text-muted-foreground">
                    {pkg.summary}
                  </p>
                </div>
              );
            })
          )}
        </div>

        <div className="space-y-4 lg:col-span-7">
          {selectedPackage ? (
            <div
              className="space-y-3 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-control-solid)]/40 p-3.5"
              data-testid="asset-detail-panel"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-foreground">
                    {selectedPackage.title}
                  </h2>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {selectedPackage.id}
                  </p>
                </div>
                <span className="rounded bg-muted px-2 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                  v{selectedPackage.version} · {selectedPackage.digest.slice(0, 10)}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-inner)] border border-[var(--border-subtle)] bg-background/60 p-2.5 text-xs">
                <div>
                  <span className="font-medium text-foreground">L0 摘要：</span>
                  <span className="text-muted-foreground">
                    {selectedPackage.summary}
                  </span>
                </div>
                {selectedPackage.trigger_hint ? (
                  <div>
                    <span className="font-medium text-foreground">
                      L1 触发条件：
                    </span>
                    <span className="text-muted-foreground">
                      {selectedPackage.trigger_hint}
                    </span>
                  </div>
                ) : null}
                <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                  <span>
                    逻辑算力档位 (I9 槽位)：
                    <code className="ml-1 font-mono text-foreground">
                      {selectedPackage.engine_tier ?? 'default'}
                    </code>
                  </span>
                  <span>
                    来源：
                    <code className="ml-1 font-mono text-foreground">
                      {selectedPackage.source_uri}
                    </code>
                  </span>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    声明清单（asset.json）
                  </span>
                  <button
                    type="button"
                    className="text-[11px] text-primary hover:underline"
                    onClick={handleLoadSelectedIntoDraft}
                  >
                    载入到下方脱敏测试草稿
                  </button>
                </div>
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-inner)] border border-[var(--border-subtle)] bg-muted/40 p-2.5 font-mono text-[11px] text-foreground">
                  {selectedPackage.manifest_json}
                </pre>
              </div>
            </div>
          ) : null}

          <div
            className="space-y-3 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-control-solid)]/40 p-3.5"
            data-testid="export-sanitizer-panel"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <ShieldCheck
                  className="h-4 w-4 text-primary"
                  aria-hidden="true"
                />
                <h3 className="text-xs font-semibold text-foreground">
                  脱敏试导出校验（ExportSanitizer）
                </h3>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="export-mode-selected"
                  onClick={() => {
                    setExportMode('selected');
                    invalidatePendingExport();
                  }}
                  className={cn(
                    'rounded-[var(--radius-inner)] border px-2 py-0.5 text-[11px] transition-colors',
                    exportMode === 'selected'
                      ? 'border-primary/50 bg-primary/10 font-medium text-foreground'
                      : 'border-[var(--border-subtle)] text-muted-foreground hover:text-foreground'
                  )}
                >
                  校验选中资产包
                </button>
                <button
                  type="button"
                  data-testid="export-mode-custom"
                  onClick={() => {
                    setExportMode('custom');
                    if (!customDraftJson && selectedPackage) {
                      setCustomDraftJson(selectedPackage.manifest_json);
                    }
                    invalidatePendingExport();
                  }}
                  className={cn(
                    'rounded-[var(--radius-inner)] border px-2 py-0.5 text-[11px] transition-colors',
                    exportMode === 'custom'
                      ? 'border-primary/50 bg-primary/10 font-medium text-foreground'
                      : 'border-[var(--border-subtle)] text-muted-foreground hover:text-foreground'
                  )}
                >
                  自定义草稿试测
                </button>
              </div>
            </div>

            {exportMode === 'custom' ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-muted-foreground">
                    编辑或粘贴候选 `asset.json`（测试绝对路径、密钥或私有字段拦截）
                  </span>
                  <button
                    type="button"
                    data-testid="fill-dirty-sample-btn"
                    className="text-[11px] font-medium text-amber-600 hover:underline dark:text-amber-400"
                    onClick={handleFillDirtySample}
                  >
                    填入敏感路径/密钥负例
                  </button>
                </div>
                <textarea
                  value={customDraftJson}
                  onChange={(event) => setCustomDraftJson(event.target.value)}
                  rows={7}
                  aria-label="候选资产清单 JSON"
                  data-testid="export-custom-draft-textarea"
                  placeholder='{"id": "local/role/example@1.0.0", "kind": "role", ...}'
                  className="w-full rounded-[var(--radius-inner)] border border-[var(--border-subtle)] bg-background p-2 font-mono text-[11px] text-foreground focus:border-primary focus:outline-none"
                />
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-inner)] border border-[var(--border-subtle)] bg-background/60 px-2.5 py-2 text-[11px] text-muted-foreground">
                <span>
                  待校验目标：
                  <code className="ml-1 font-mono text-foreground">
                    {selectedPackage?.id ?? '（未选择）'}
                  </code>
                </span>
                <button
                  type="button"
                  data-testid="quick-dirty-sample-btn"
                  className="font-medium text-amber-600 hover:underline dark:text-amber-400"
                  onClick={handleFillDirtySample}
                >
                  一键测敏感路径/密钥拦截
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={forbiddenTermsInput}
                onChange={(event) => setForbiddenTermsInput(event.target.value)}
                placeholder="可选：额外禁止泄露的项目词（逗号分隔，如 quant-analysis）"
                aria-label="额外禁止泄露的项目词"
                className="h-8 flex-1 text-xs"
              />
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="run-dry-run-export-btn"
                disabled={exportRunning}
                onClick={() => void runDryRunExport()}
              >
                {exportRunning ? '脱敏校验中…' : '脱敏试导出'}
              </Button>
            </div>

            {exportError ? (
              <p
                className="text-xs text-destructive"
                data-testid="export-error-msg"
              >
                {exportError}
              </p>
            ) : null}

            {exportReport ? (
              <div
                className={cn(
                  'space-y-2.5 rounded-[var(--radius-inner)] border p-3',
                  exportReport.passed
                    ? 'border-emerald-500/40 bg-emerald-500/5'
                    : 'border-destructive/50 bg-destructive/5'
                )}
                data-testid="export-sanitize-report"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    {exportReport.passed ? (
                      <>
                        <CheckCircle2
                          className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                          aria-hidden="true"
                        />
                        <span className="text-emerald-700 dark:text-emerald-300">
                          脱敏校验通过（可安全导出）
                        </span>
                      </>
                    ) : (
                      <>
                        <ShieldAlert
                          className="h-4 w-4 text-destructive"
                          aria-hidden="true"
                        />
                        <span className="text-destructive">
                          导出已阻断（命中 {exportReport.violations.length}{' '}
                          项风险）
                        </span>
                      </>
                    )}
                  </div>
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    校验范围：Layer {exportReport.checked_layers.join(' / ')}
                    （已物理剥离 Layer 4 / 5）
                  </span>
                </div>

                {exportReport.violations.length > 0 ? (
                  <ul
                    className="space-y-1.5"
                    data-testid="export-violations-list"
                  >
                    {exportReport.violations.map((v, idx) => (
                      <li
                        key={`${v.rule}-${v.field_path}-${idx}`}
                        className="rounded-[var(--radius-inner)] border border-destructive/30 bg-background/80 p-2 text-[11px]"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-destructive/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-destructive">
                            {v.rule}
                          </span>
                          <code className="font-mono text-[10px] text-foreground">
                            {v.field_path}
                          </code>
                        </div>
                        <p className="mt-1 text-foreground">{v.message}</p>
                        {v.matched_excerpt ? (
                          <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                            脱敏摘录：{v.matched_excerpt}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}

                {exportReport.passed && exportReport.sanitized_manifest_json ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        干净导出产物（可直接归档至本地 L2 资产库）
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyCleanJson()}
                        className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                      >
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        {copiedCleanJson ? '已复制' : '复制 JSON'}
                      </button>
                    </div>
                    <pre
                      className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-inner)] border border-[var(--border-subtle)] bg-background p-2 font-mono text-[11px] text-foreground"
                      data-testid="export-sanitized-output"
                    >
                      {exportReport.sanitized_manifest_json}
                    </pre>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

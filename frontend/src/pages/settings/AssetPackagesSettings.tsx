import {
  CheckCircle2,
  Download,
  Package,
  RefreshCw,
  Search,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import type {
  AssetBundleImportResult,
  AssetKind,
  AssetPackageView,
} from 'shared/types';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { assetPackagesApi } from '@/lib/api/assetPackages';
import { getDesktopShell } from '@/lib/desktopShell';
import { cn } from '@/lib/utils';

import {
  AssetPackageExportDialog,
  resolveExportCandidates,
} from './AssetPackageExportDialog';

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
  flow_blueprint: '流程范式',
  domain_pack: '领域包',
  role: '岗位原型',
  skill: '技能包',
  mcp_pack: 'MCP 权限组',
};

function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function formatError(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  if (typeof cause === 'string' && cause.trim()) return cause;
  return '操作失败，请稍后重试';
}

export function AssetPackagesSettings() {
  const [packages, setPackages] = useState<AssetPackageView[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [syncNotice, setSyncNotice] = useState('');
  const [importResult, setImportResult] =
    useState<AssetBundleImportResult | null>(null);

  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);

  const listSeqRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const shell = useMemo(() => {
    try {
      return getDesktopShell();
    } catch {
      return null;
    }
  }, []);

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
    setImportResult(null);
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

  const runZipImportBytes = async (bytes: Uint8Array) => {
    const seq = ++listSeqRef.current;
    setImporting(true);
    setLoadError('');
    setSyncNotice('');
    setImportResult(null);
    try {
      const base64 = encodeBytesToBase64(bytes);
      const res = await assetPackagesApi.importZip(base64);
      if (listSeqRef.current !== seq) return;
      setImportResult(res);
      if (res.passed && Array.isArray(res.packages)) {
        setPackages(res.packages);
        setSelectedId((prev) => {
          if (prev && res.packages.some((item) => item.id === prev)) {
            return prev;
          }
          return res.packages[0]?.id ?? null;
        });
      }
    } catch (cause) {
      if (listSeqRef.current !== seq) return;
      setLoadError(formatError(cause));
    } finally {
      if (listSeqRef.current === seq) {
        setImporting(false);
        setLoading(false);
      }
    }
  };

  const handleImportClick = async () => {
    if (importing) return;
    if (shell?.kind === 'electron') {
      try {
        const picked = await shell.dialog.open({
          title: '选择要导入注册的资产包 (.zip)',
          multiple: false,
          filters: [{ name: 'Dimo 资产包 (.zip)', extensions: ['zip'] }],
        });
        const path = Array.isArray(picked) ? picked[0] : picked;
        if (!path) return;
        const bytes = await shell.fs.readFile(path);
        await runZipImportBytes(bytes);
      } catch (cause) {
        setLoadError(formatError(cause));
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleWebFileSelected = async (
    event: ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      setLoadError('所选 ZIP 文件超过 8 MiB 大小限制，无法导入');
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      await runZipImportBytes(new Uint8Array(buffer));
    } catch (cause) {
      setLoadError(formatError(cause));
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

  const relatedAssets = useMemo(() => {
    if (!selectedPackage) return [];
    return resolveExportCandidates(selectedPackage, packages).filter(
      (item) => item.id !== selectedPackage.id
    );
  }, [packages, selectedPackage]);

  return (
    <div
      className="mx-auto flex max-w-6xl flex-col gap-4"
      data-testid="asset-packages-settings"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        data-testid="asset-import-file-input"
        onChange={(event) => void handleWebFileSelected(event)}
      />

      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Package className="h-4 w-4 text-primary" aria-hidden="true" />
            <h1 className="text-base font-semibold text-foreground">
              资产包（AssetPackage）
            </h1>
            <span className="rounded-full border border-[var(--border-subtle)] bg-muted/60 px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">
              已注册 {packages.length} 项
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            管理可跨项目复用的流程范式、领域包、岗位原型、技能与 MCP
            权限组。支持导入 .zip 一键注册，或选择资产包执行脱敏导出为标准 .zip。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
            variant="primary"
            size="sm"
            data-testid="asset-import-zip-btn"
            disabled={importing}
            onClick={() => void handleImportClick()}
          >
            <Upload className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            {importing ? '导入校验中…' : '导入资产包 (.zip)'}
          </Button>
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
            {syncing ? '扫描中…' : '重新扫描'}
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

      {importResult ? (
        <div
          className={cn(
            'space-y-2 rounded-[var(--radius)] border px-3 py-2.5 text-xs',
            importResult.passed
              ? 'border-emerald-500/40 bg-emerald-500/5'
              : 'border-destructive/50 bg-destructive/5'
          )}
          data-testid="asset-import-result"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium">
              {importResult.passed ? (
                <>
                  <CheckCircle2
                    className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                  <span className="text-emerald-700 dark:text-emerald-300">
                    导入完成：已通过脱敏安检并注册 {importResult.imported_count}{' '}
                    个资产包
                  </span>
                </>
              ) : (
                <>
                  <ShieldAlert
                    className="h-4 w-4 text-destructive"
                    aria-hidden="true"
                  />
                  <span className="text-destructive">
                    导入已拦截：ZIP 内存在 {importResult.violations.length}{' '}
                    项不合规或敏感信息
                  </span>
                </>
              )}
            </div>
            <button
              type="button"
              className="text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => setImportResult(null)}
            >
              关闭提示
            </button>
          </div>
          {importResult.warnings.length > 0 ? (
            <ul className="space-y-1 text-[11px] text-amber-700 dark:text-amber-300">
              {importResult.warnings.map((warn, idx) => (
                <li key={`warn-${idx}`}>提示：{warn}</li>
              ))}
            </ul>
          ) : null}
          {importResult.violations.length > 0 ? (
            <ul className="space-y-1">
              {importResult.violations.map((v, idx) => (
                <li
                  key={`${v.rule}-${v.field_path}-${idx}`}
                  className="rounded border border-destructive/30 bg-background/80 px-2 py-1 text-[11px]"
                >
                  <span className="mr-1.5 rounded bg-destructive/15 px-1 py-0.5 font-mono text-[10px] font-semibold text-destructive">
                    {v.rule}
                  </span>
                  <code className="mr-1.5 font-mono text-[10px]">
                    {v.field_path}
                  </code>
                  <span>{v.message}</span>
                </li>
              ))}
            </ul>
          ) : null}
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
            placeholder="搜索资产名称、摘要或 ID…"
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
                  onClick={() => setSelectedId(pkg.id)}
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
              className="space-y-4 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-control-solid)]/40 p-4"
              data-testid="asset-detail-panel"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-foreground">
                      {selectedPackage.title}
                    </h2>
                    <span className="rounded bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                      {KIND_LABELS[selectedPackage.kind]}
                    </span>
                    <span className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                      v{selectedPackage.version}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {selectedPackage.id}
                  </p>
                </div>

                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  data-testid="open-export-dialog-btn"
                  onClick={() => setExportDialogOpen(true)}
                >
                  <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  脱敏导出
                </Button>
              </div>

              <div className="space-y-2.5 rounded-[var(--radius-inner)] border border-[var(--border-subtle)] bg-background/70 p-3 text-xs">
                <div>
                  <span className="font-medium text-foreground">定位摘要：</span>
                  <span className="text-muted-foreground">
                    {selectedPackage.summary}
                  </span>
                </div>
                {selectedPackage.trigger_hint ? (
                  <div>
                    <span className="font-medium text-foreground">
                      适用场景：
                    </span>
                    <span className="text-muted-foreground">
                      {selectedPackage.trigger_hint}
                    </span>
                  </div>
                ) : null}
                <div className="flex flex-wrap gap-4 text-[11px] text-muted-foreground">
                  <span>
                    逻辑算力档位：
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

              {relatedAssets.length > 0 ? (
                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-foreground">
                    关联组合资产（脱敏导出时默认一并打包，可自由反勾选）
                  </span>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {relatedAssets.map((rel) => (
                      <div
                        key={rel.id}
                        className="rounded-[var(--radius-inner)] border border-[var(--border-subtle)] bg-background/60 px-2.5 py-2 text-xs"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-foreground">
                            {rel.title}
                          </span>
                          <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                            {KIND_LABELS[rel.kind]}
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                          {rel.summary}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <details className="rounded-[var(--radius-inner)] border border-[var(--border-subtle)] bg-background/40 px-3 py-2">
                <summary className="cursor-pointer select-none text-[11px] font-medium text-muted-foreground hover:text-foreground">
                  查看技术清单（asset.json · 摘要 {selectedPackage.digest.slice(0, 10)}）
                </summary>
                <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-2.5 font-mono text-[11px] text-foreground">
                  {selectedPackage.manifest_json}
                </pre>
              </details>
            </div>
          ) : (
            <div className="rounded-[var(--radius)] border border-dashed border-[var(--border-subtle)] p-8 text-center text-xs text-muted-foreground">
              请从左侧选择一个资产包查看详情或执行脱敏导出
            </div>
          )}
        </div>
      </div>

      <AssetPackageExportDialog
        open={exportDialogOpen}
        rootPackage={selectedPackage}
        allPackages={packages}
        onClose={() => setExportDialogOpen(false)}
      />
    </div>
  );
}

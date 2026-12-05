import {
  Check,
  CheckCircle2,
  Download,
  FolderOpen,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  AssetBundleExportResult,
  AssetKind,
  AssetPackageView,
} from 'shared/types';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { assetPackagesApi } from '@/lib/api/assetPackages';
import { getDesktopShell } from '@/lib/desktopShell';
import { cn } from '@/lib/utils';

const KIND_LABELS: Record<AssetKind, string> = {
  flow_blueprint: '流程范式',
  domain_pack: '领域包',
  role: '岗位原型',
  skill: '技能包',
  mcp_pack: 'MCP 权限组',
};

function extractReferencedIds(manifestJson: string): string[] {
  try {
    const parsed = JSON.parse(manifestJson) as Record<string, unknown>;
    const refs: string[] = [];
    const pushArray = (value: unknown) => {
      if (!Array.isArray(value)) return;
      for (const item of value) {
        if (typeof item === 'string' && item.trim()) {
          refs.push(item.trim());
        }
      }
    };
    pushArray(parsed.domain_pack_refs);
    pushArray(parsed.role_refs);
    pushArray(parsed.skill_refs);
    pushArray(parsed.mcp_pack_refs);
    if (Array.isArray(parsed.stages)) {
      for (const stage of parsed.stages) {
        if (stage && typeof stage === 'object') {
          const rec = stage as Record<string, unknown>;
          pushArray(rec.role_refs);
          pushArray(rec.skill_refs);
          pushArray(rec.domain_pack_refs);
        }
      }
    }
    return refs;
  } catch {
    return [];
  }
}

/**
 * Recursively resolves the selected root asset plus any referenced local assets
 * (`domain_pack_refs`, `role_refs`, `skill_refs`, stage `role_refs`) in stable order.
 */
export function resolveExportCandidates(
  rootPackage: AssetPackageView,
  allPackages: AssetPackageView[]
): AssetPackageView[] {
  const byId = new Map<string, AssetPackageView>();
  for (const pkg of allPackages) {
    byId.set(pkg.id, pkg);
  }
  const visited = new Set<string>();
  const ordered: AssetPackageView[] = [];
  const queue: AssetPackageView[] = [rootPackage];
  visited.add(rootPackage.id);

  while (queue.length > 0) {
    const current = queue.shift()!;
    ordered.push(current);
    const refs = extractReferencedIds(current.manifest_json);
    for (const refId of refs) {
      if (visited.has(refId)) continue;
      const target = byId.get(refId);
      if (target) {
        visited.add(refId);
        queue.push(target);
      }
    }
  }
  return ordered;
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function extractDirectory(fullPath: string): string {
  const lastSlash = Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\'));
  return lastSlash >= 0 ? fullPath.slice(0, lastSlash + 1) : '';
}

function extractBasename(fullPath: string): string {
  const lastSlash = Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\'));
  return lastSlash >= 0 ? fullPath.slice(lastSlash + 1) : fullPath;
}

function normalizeZipName(raw: string, fallback: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  return trimmed.toLowerCase().endsWith('.zip') ? trimmed : `${trimmed}.zip`;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatError(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  if (typeof cause === 'string' && cause.trim()) return cause;
  return '导出失败，请稍后重试';
}

export function AssetPackageExportDialog({
  open,
  rootPackage,
  allPackages,
  onClose,
}: {
  open: boolean;
  rootPackage: AssetPackageView | null;
  allPackages: AssetPackageView[];
  onClose: () => void;
}) {
  const candidates = useMemo(
    () =>
      rootPackage ? resolveExportCandidates(rootPackage, allPackages) : [],
    [allPackages, rootPackage]
  );

  const defaultFileName = rootPackage
    ? `${rootPackage.slug}-v${rootPackage.version}.zip`
    : 'dimo-asset-bundle.zip';

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [fileName, setFileName] = useState(defaultFileName);
  const [authorizedSavePath, setAuthorizedSavePath] = useState('');
  const [preferredDir, setPreferredDir] = useState('');
  const [forbiddenTermsInput, setForbiddenTermsInput] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [result, setResult] = useState<AssetBundleExportResult | null>(null);
  const [savedLocation, setSavedLocation] = useState('');

  const checklistIdPrefix = useId();
  const submitSeqRef = useRef(0);
  const shell = useMemo(() => {
    try {
      return getDesktopShell();
    } catch {
      return null;
    }
  }, []);
  const isElectron = shell?.kind === 'electron';

  useEffect(() => {
    if (!open || !rootPackage) return;
    submitSeqRef.current += 1;
    setSelectedIds(candidates.map((item) => item.id));
    setFileName(`${rootPackage.slug}-v${rootPackage.version}.zip`);
    setAuthorizedSavePath('');
    setPreferredDir('');
    setForbiddenTermsInput('');
    setSubmitting(false);
    setErrorMsg('');
    setResult(null);
    setSavedLocation('');
  }, [candidates, open, rootPackage]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open, submitting]);

  if (!open || !rootPackage) return null;

  const selectedSet = new Set(selectedIds);
  const effectiveNamePreview = normalizeZipName(fileName, defaultFileName);

  const toggleAsset = (id: string) => {
    if (submitting) return;
    setResult(null);
    setErrorMsg('');
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleChooseSavePath = async () => {
    if (!shell || submitting) return;
    try {
      const defaultTarget = preferredDir
        ? `${preferredDir}${effectiveNamePreview}`
        : effectiveNamePreview;
      const picked = await shell.dialog.save({
        title: '选择资产包保存位置',
        defaultPath: authorizedSavePath || defaultTarget,
        filters: [{ name: 'Dimo 资产包 (.zip)', extensions: ['zip'] }],
      });
      if (picked) {
        setAuthorizedSavePath(picked);
        setPreferredDir(extractDirectory(picked));
        setFileName(extractBasename(picked));
      }
    } catch (cause) {
      setErrorMsg(formatError(cause));
    }
  };

  const handleFileNameChange = (nextName: string) => {
    setFileName(nextName);
    // Electron `grantWriteFile` authorizes an exact path: if the user renames
    // after picking a file, clear the stale exact grant while keeping the chosen directory.
    if (
      authorizedSavePath &&
      extractBasename(authorizedSavePath) !==
        normalizeZipName(nextName, defaultFileName)
    ) {
      setPreferredDir(extractDirectory(authorizedSavePath));
      setAuthorizedSavePath('');
    }
  };

  const handleConfirmExport = async () => {
    if (submitting || selectedIds.length === 0) return;
    const seq = ++submitSeqRef.current;
    setSubmitting(true);
    setErrorMsg('');
    setResult(null);

    try {
      // On desktop, ensure user has an explicit authorized destination path matching current name.
      let targetPath = authorizedSavePath.trim();
      let effectiveFileName = effectiveNamePreview;
      if (isElectron && shell && !targetPath) {
        const defaultTarget = preferredDir
          ? `${preferredDir}${effectiveFileName}`
          : effectiveFileName;
        const picked = await shell.dialog.save({
          title: '选择资产包保存位置',
          defaultPath: defaultTarget,
          filters: [{ name: 'Dimo 资产包 (.zip)', extensions: ['zip'] }],
        });
        if (submitSeqRef.current !== seq) return;
        if (!picked) {
          setSubmitting(false);
          return;
        }
        targetPath = picked;
        effectiveFileName = extractBasename(picked);
        setAuthorizedSavePath(picked);
        setPreferredDir(extractDirectory(picked));
        setFileName(effectiveFileName);
      }

      const forbiddenTerms = forbiddenTermsInput
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);

      const exportRes = await assetPackagesApi.exportZip({
        assetIds: selectedIds,
        rootAssetId: rootPackage.id,
        fileName: effectiveFileName,
        forbiddenTerms,
      });
      if (submitSeqRef.current !== seq) return;

      if (!exportRes.passed || !exportRes.zip_base64) {
        setResult(exportRes);
        return;
      }

      const zipBytes = decodeBase64ToBytes(exportRes.zip_base64);
      if (isElectron && shell && targetPath) {
        await shell.fs.writeFile(targetPath, zipBytes);
        if (submitSeqRef.current !== seq) return;
        setSavedLocation(targetPath);
      } else {
        const blob = new Blob([zipBytes], { type: 'application/zip' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = exportRes.file_name;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
        setSavedLocation(`浏览器下载：${exportRes.file_name}`);
      }

      setResult(exportRes);
    } catch (cause) {
      if (submitSeqRef.current !== seq) return;
      setErrorMsg(formatError(cause));
    } finally {
      if (submitSeqRef.current === seq) {
        setSubmitting(false);
      }
    }
  };

  const completed = Boolean(result?.passed);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="asset-export-dialog-title"
      data-testid="asset-export-dialog"
    >
      <div className="dialog-surface flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-[var(--radius-container)] border border-[var(--border-subtle)] text-popover-foreground shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2
              id="asset-export-dialog-title"
              className="text-sm font-semibold text-foreground"
            >
              脱敏导出资产包
            </h2>
          </div>
          <button
            type="button"
            aria-label="关闭弹窗"
            disabled={submitting}
            onClick={onClose}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3.5">
          {completed && result ? (
            <div
              className="space-y-3 rounded-[var(--radius)] border border-emerald-500/40 bg-emerald-500/5 p-4"
              data-testid="asset-export-complete-state"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span>脱敏检查通过，资产包已导出完成</span>
              </div>
              <p className="text-xs text-muted-foreground">
                已完成全量脱敏安检（仅打包可复用的 Layer 1–3，项目私有上下文与动态记忆已自动剥离）。
              </p>
              <div className="space-y-1.5 rounded-[var(--radius-inner)] border border-[var(--border-subtle)] bg-background/80 p-3 text-xs">
                <div>
                  <span className="text-muted-foreground">保存地址：</span>
                  <code
                    className="break-all font-mono text-foreground"
                    data-testid="asset-export-saved-location"
                  >
                    {savedLocation || result.file_name}
                  </code>
                </div>
                <div className="flex flex-wrap gap-4 tabular-nums text-muted-foreground">
                  <span>包含资产：{result.included_assets.length} 项</span>
                  <span>文件大小：{formatByteSize(result.byte_size)}</span>
                </div>
              </div>
              <ul className="space-y-1 text-xs text-muted-foreground">
                {result.included_assets.map((item) => (
                  <li key={item.id} className="flex items-center gap-2">
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">
                      {KIND_LABELS[item.kind]}
                    </span>
                    <span className="truncate font-medium text-foreground">
                      {item.title}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <>
              <div className="space-y-2.5">
                <div className="space-y-1">
                  <Label
                    htmlFor="asset-export-filename"
                    className="text-xs font-medium"
                  >
                    导出文件名（可重命名）
                  </Label>
                  <Input
                    id="asset-export-filename"
                    value={fileName}
                    disabled={submitting}
                    onChange={(event) =>
                      handleFileNameChange(event.target.value)
                    }
                    placeholder={defaultFileName}
                    data-testid="asset-export-filename-input"
                    className="h-8 text-xs font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <Label className="text-xs font-medium">保存地址</Label>
                  <div className="flex items-center gap-2">
                    <div
                      className="flex h-8 min-w-0 flex-1 items-center rounded-[var(--radius)] border border-[var(--border-subtle)] bg-muted/40 px-2.5 font-mono text-[11px] text-muted-foreground"
                      data-testid="asset-export-save-path-display"
                    >
                      <span className="truncate">
                        {authorizedSavePath
                          ? authorizedSavePath
                          : isElectron
                            ? preferredDir
                              ? `${preferredDir}${effectiveNamePreview}（确认时授权写入）`
                              : `确认导出时选择保存位置（默认：${effectiveNamePreview}）`
                            : `浏览器默认下载目录 / ${effectiveNamePreview}`}
                      </span>
                    </div>
                    {isElectron ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={submitting}
                        data-testid="asset-export-browse-btn"
                        onClick={() => void handleChooseSavePath()}
                      >
                        <FolderOpen
                          className="mr-1.5 h-3.5 w-3.5"
                          aria-hidden="true"
                        />
                        选择位置
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-medium">
                    导出内容清单（可取消勾选不需要导出的项）
                  </Label>
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    已选 {selectedIds.length} / {candidates.length} 项
                  </span>
                </div>

                <div
                  className="max-h-52 space-y-1.5 overflow-y-auto rounded-[var(--radius)] border border-[var(--border-subtle)] bg-background/60 p-2"
                  data-testid="asset-export-checklist"
                >
                  {candidates.map((item, index) => {
                    const checked = selectedSet.has(item.id);
                    const isRoot = item.id === rootPackage.id;
                    const checkboxId = `${checklistIdPrefix}-item-${index}`;
                    return (
                      <label
                        key={item.id}
                        htmlFor={checkboxId}
                        data-testid={`asset-export-row-${item.slug}`}
                        className={cn(
                          'flex w-full cursor-pointer items-start gap-2.5 rounded-[var(--radius-inner)] border px-2.5 py-2 text-left transition-colors',
                          submitting && 'cursor-not-allowed opacity-60',
                          checked
                            ? 'border-[var(--border-subtle)] bg-background text-foreground hover:bg-accent/40'
                            : 'border-[var(--border-subtle)] bg-transparent text-muted-foreground hover:bg-accent/40'
                        )}
                      >
                        <button
                          id={checkboxId}
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          aria-label={item.title}
                          disabled={submitting}
                          data-testid={`asset-export-item-${item.slug}`}
                          onClick={() => toggleAsset(item.id)}
                          className={cn(
                            'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                            checked
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-muted-foreground/40 bg-background text-transparent'
                          )}
                        >
                          {checked ? <Check className="h-3 w-3" /> : null}
                        </button>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-medium">
                              {item.title}
                            </span>
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {KIND_LABELS[item.kind]}
                            </span>
                            {isRoot ? (
                              <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                主资产
                              </span>
                            ) : null}
                          </span>
                          <span className="mt-0.5 block line-clamp-1 text-[11px] text-muted-foreground">
                            {item.summary}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1">
                <Label
                  htmlFor="asset-export-forbidden-terms"
                  className="text-[11px] text-muted-foreground"
                >
                  可选：额外禁止出现的项目关键词（逗号分隔，导出前自动拦截）
                </Label>
                <Input
                  id="asset-export-forbidden-terms"
                  value={forbiddenTermsInput}
                  disabled={submitting}
                  onChange={(event) =>
                    setForbiddenTermsInput(event.target.value)
                  }
                  placeholder="例如：内部项目代号、私有仓库名（留空则仅执行默认安全脱敏）"
                  className="h-8 text-xs"
                />
              </div>

              {errorMsg ? (
                <p
                  className="rounded-[var(--radius-inner)] border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
                  data-testid="asset-export-error"
                >
                  {errorMsg}
                </p>
              ) : null}

              {result && result.blocked ? (
                <div
                  className="space-y-2 rounded-[var(--radius-inner)] border border-destructive/50 bg-destructive/5 p-3"
                  data-testid="asset-export-blocked-report"
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-destructive">
                    <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      脱敏检查未通过，已阻断导出（命中 {result.violations.length}{' '}
                      项风险）
                    </span>
                  </div>
                  <ul className="max-h-36 space-y-1.5 overflow-y-auto">
                    {result.violations.map((v, idx) => (
                      <li
                        key={`${v.rule}-${v.field_path}-${idx}`}
                        className="rounded border border-destructive/30 bg-background/80 p-2 text-[11px]"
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
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-4 py-3">
          <span className="text-[11px] text-muted-foreground">
            {completed
              ? 'ZIP 文件可直接分享或在其它项目导入注册'
              : '确认后将自动运行脱敏检查并生成标准 .zip'}
          </span>
          <div className="flex items-center gap-2">
            {completed ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="asset-export-done-close-btn"
                onClick={onClose}
              >
                完成并关闭
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submitting}
                  onClick={onClose}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={submitting || selectedIds.length === 0}
                  data-testid="asset-export-confirm-btn"
                  onClick={() => void handleConfirmExport()}
                >
                  <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  {submitting ? '脱敏检查与打包中…' : '确认并脱敏导出'}
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

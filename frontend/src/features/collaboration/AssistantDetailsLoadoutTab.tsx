import {
  Brain,
  Check,
  ChevronDown,
  Layers,
  Lock,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AssembledContextPreview,
  Department,
  MemberProfileView,
  ProjectContextView,
  WriteAccess,
} from 'shared/types';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { mcpMarketApi, type LocalMcpServer } from '@/lib/api/config';
import { skillsMarketApi, type LocalSkill } from '@/lib/api/misc';
import { cn } from '@/lib/utils';

import { collaborationCall } from './collaborationApi';
import {
  CollaborationOptionSelect,
  type CollaborationSelectOption,
} from './space/CollaborationSpaceChrome';
import { surfaceErrorCopy } from './spaceModel';

const WRITE_ACCESS_OPTIONS: readonly CollaborationSelectOption<WriteAccess>[] = [
  { value: 'read_only', label: '只读硬锁 (read_only)' },
  { value: 'write_isolated', label: '隔离可写 (write_isolated)' },
  { value: 'write_serialized', label: '串行可写 (write_serialized)' },
];

const DEPARTMENT_OPTIONS: readonly CollaborationSelectOption<Department>[] = [
  { value: 'management', label: '统筹管理 (management)' },
  { value: 'product', label: '产品规划 (product)' },
  { value: 'architecture', label: '架构设计 (architecture)' },
  { value: 'engineering', label: '研发实现 (engineering)' },
  { value: 'review_qa', label: '审查与测试 (review_qa)' },
  { value: 'research', label: '深度调研 (research)' },
  { value: 'operations', label: '运维运营 (operations)' },
  { value: 'custom', label: '自定义 (custom)' },
];

export interface LoadoutSelectOption {
  id: string;
  label: string;
  description?: string | null;
  meta?: string | null;
  unlisted?: boolean;
}

function parseLineList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function LoadoutMultiSelectDropdown({
  label,
  testId,
  placeholder,
  emptyCatalogHint,
  searchPlaceholder,
  options,
  selected,
  disabled,
  loadingCatalog,
  onChange,
}: {
  label: string;
  testId: string;
  placeholder: string;
  emptyCatalogHint: string;
  searchPlaceholder: string;
  options: LoadoutSelectOption[];
  selected: string[];
  disabled: boolean;
  loadingCatalog: boolean;
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const mergedOptions = useMemo<LoadoutSelectOption[]>(() => {
    const byId = new Map<string, LoadoutSelectOption>();
    for (const opt of options) {
      byId.set(opt.id, opt);
    }
    for (const id of selected) {
      if (!byId.has(id)) {
        byId.set(id, {
          id,
          label: id,
          description: '已挂载（未在当前本地目录扫描到）',
          unlisted: true,
        });
      }
    }
    return Array.from(byId.values());
  }, [options, selected]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return mergedOptions;
    return mergedOptions.filter(
      (opt) =>
        opt.id.toLowerCase().includes(q) ||
        opt.label.toLowerCase().includes(q) ||
        (opt.description ?? '').toLowerCase().includes(q)
    );
  }, [mergedOptions, query]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const toggleItem = (id: string) => {
    if (disabled) return;
    if (selectedSet.has(id)) {
      onChange(selected.filter((item) => item !== id));
    } else {
      onChange([...selected, id]);
    }
  };

  const labelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const opt of mergedOptions) {
      map.set(opt.id, opt.label);
    }
    return map;
  }, [mergedOptions]);

  return (
    <div ref={containerRef} className="relative space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs">{label}</Label>
        {selected.length > 0 && !disabled ? (
          <button
            type="button"
            className="text-[11px] tabular-nums text-muted-foreground transition-colors hover:text-foreground"
            data-testid={`${testId}-clear`}
            onClick={() => onChange([])}
          >
            清空 ({selected.length})
          </button>
        ) : null}
      </div>

      <button
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-expanded={open}
        data-testid={`${testId}-trigger`}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          'flex h-8 w-full items-center justify-between gap-2 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-control-solid)] px-2.5 text-left text-xs transition-colors',
          disabled
            ? 'cursor-not-allowed opacity-50'
            : 'hover:border-foreground/30'
        )}
      >
        <span
          className={cn(
            'truncate',
            selected.length === 0 && 'text-muted-foreground'
          )}
        >
          {selected.length > 0
            ? `已勾选 ${selected.length} 项：${selected
                .slice(0, 3)
                .map((id) => labelById.get(id) ?? id)
                .join('、')}${selected.length > 3 ? '…' : ''}`
            : loadingCatalog
              ? '正在扫描本地清单…'
              : placeholder}
        </span>
        <ChevronDown
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform',
            open && 'rotate-180'
          )}
          aria-hidden="true"
        />
      </button>

      {selected.length > 0 ? (
        <div
          className="flex flex-wrap gap-1"
          data-testid={`${testId}-selected-tags`}
        >
          {selected.map((id) => (
            <span
              key={id}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-background/80 px-2 py-0.5 text-[11px] text-foreground"
            >
              <span className="max-w-[160px] truncate">
                {labelById.get(id) ?? id}
              </span>
              {!disabled ? (
                <button
                  type="button"
                  aria-label={`移除 ${labelById.get(id) ?? id}`}
                  className="text-muted-foreground transition-colors hover:text-foreground"
                  onClick={() => toggleItem(id)}
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}

      {open && !disabled ? (
        <div
          className="dialog-surface z-30 mt-1 w-full rounded-[var(--radius-container)] p-2 text-popover-foreground"
          data-testid={`${testId}-menu`}
        >
          <div className="relative mb-2">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="h-7 pl-7 pr-2 text-xs"
            />
          </div>

          <div className="max-h-48 space-y-1 overflow-y-auto pr-0.5">
            {filteredOptions.length === 0 ? (
              <p className="px-2 py-3 text-center text-[11px] text-muted-foreground">
                {loadingCatalog ? '正在扫描本地清单…' : emptyCatalogHint}
              </p>
            ) : (
              filteredOptions.map((opt) => {
                const checked = selectedSet.has(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    data-testid={`${testId}-option-${opt.id}`}
                    onClick={() => toggleItem(opt.id)}
                    className={cn(
                      'flex w-full items-start gap-2 rounded-[var(--radius-inner)] px-2 py-1.5 text-left text-xs transition-colors',
                      checked
                        ? 'bg-accent/70 text-foreground'
                        : 'hover:bg-accent/40'
                    )}
                  >
                    <span
                      className={cn(
                        'mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border',
                        checked
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-muted-foreground/40 bg-background'
                      )}
                      aria-hidden="true"
                    >
                      {checked ? <Check className="h-2.5 w-2.5" /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate font-medium">
                          {opt.label}
                        </span>
                        {opt.meta ? (
                          <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                            {opt.meta}
                          </span>
                        ) : null}
                      </span>
                      {opt.description ? (
                        <span className="mt-0.5 block line-clamp-2 text-[11px] text-muted-foreground">
                          {opt.description}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function AssistantDetailsLoadoutTab({
  memberId,
  conversationId,
  workspaceId,
  memoryEnabledOverride,
  onMemoryEnabledChange,
}: {
  memberId: string;
  conversationId?: string | null;
  workspaceId?: string | null;
  memoryEnabledOverride?: boolean | null;
  onMemoryEnabledChange?: (enabled: boolean) => void;
}) {
  const [writeAccess, setWriteAccess] = useState<WriteAccess>('write_isolated');
  const [department, setDepartment] = useState<Department>('custom');
  const [mountedSkills, setMountedSkills] = useState<string[]>([]);
  const [mountedMcps, setMountedMcps] = useState<string[]>([]);
  const [memoryEnabled, setMemoryEnabled] = useState(true);

  const [profileLoading, setProfileLoading] = useState(true);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileLoadError, setProfileLoadError] = useState('');
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileSaveError, setProfileSaveError] = useState('');

  const [localSkills, setLocalSkills] = useState<LocalSkill[]>([]);
  const [localMcps, setLocalMcps] = useState<LocalMcpServer[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);

  const [projectId, setProjectId] = useState('');
  const [constitutionPathsText, setConstitutionPathsText] = useState('');
  const [privateRulesMd, setPrivateRulesMd] = useState('');
  const [projectContextLoading, setProjectContextLoading] = useState(
    Boolean(workspaceId || conversationId)
  );
  const [projectContextLoaded, setProjectContextLoaded] = useState(false);
  const [projectContextSaving, setProjectContextSaving] = useState(false);
  const [projectContextSaved, setProjectContextSaved] = useState(false);
  const [projectContextError, setProjectContextError] = useState('');

  const [contextPreview, setContextPreview] =
    useState<AssembledContextPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const onMemoryEnabledChangeRef = useRef(onMemoryEnabledChange);
  onMemoryEnabledChangeRef.current = onMemoryEnabledChange;

  useEffect(() => {
    if (typeof memoryEnabledOverride === 'boolean') {
      setMemoryEnabled(memoryEnabledOverride);
    }
  }, [memoryEnabledOverride]);

  useEffect(() => {
    let active = true;
    setCatalogLoading(true);
    void Promise.allSettled([
      skillsMarketApi.scanLocal(),
      mcpMarketApi.scanLocal(),
    ]).then(([skillsRes, mcpsRes]) => {
      if (!active) return;
      if (skillsRes.status === 'fulfilled' && Array.isArray(skillsRes.value)) {
        setLocalSkills(skillsRes.value);
      }
      if (mcpsRes.status === 'fulfilled' && Array.isArray(mcpsRes.value)) {
        setLocalMcps(mcpsRes.value);
      }
      setCatalogLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;

    setWriteAccess('write_isolated');
    setDepartment('custom');
    setMountedSkills([]);
    setMountedMcps([]);
    setMemoryEnabled(true);
    setProfileLoading(true);
    setProfileLoaded(false);
    setProfileLoadError('');
    setProfileSaved(false);
    setProfileSaveError('');

    setProjectId('');
    setConstitutionPathsText('');
    setPrivateRulesMd('');
    setProjectContextLoading(Boolean(workspaceId || conversationId));
    setProjectContextLoaded(false);
    setProjectContextSaved(false);
    setProjectContextError('');

    setContextPreview(null);
    setPreviewError('');

    void collaborationCall<{ profile?: MemberProfileView | null }>(
      'collaboration',
      'member.profile.get',
      { memberId }
    )
      .then((res) => {
        if (!active) return;
        const profile = res?.profile;
        if (!profile) {
          setProfileLoadError('未加载到该 Bot 的权限与装备配置');
          return;
        }
        setWriteAccess(profile.write_access ?? 'write_isolated');
        setDepartment(profile.department ?? 'custom');
        setMountedSkills(profile.mounted_skills ?? []);
        setMountedMcps(profile.mounted_mcps ?? []);
        const nextMemoryEnabled = profile.memory_enabled ?? true;
        setMemoryEnabled(nextMemoryEnabled);
        onMemoryEnabledChangeRef.current?.(nextMemoryEnabled);
        if (profile.project_id) {
          setProjectId(profile.project_id);
        }
        setProfileLoaded(true);
      })
      .catch((cause) => {
        if (!active) return;
        setProfileLoadError(surfaceErrorCopy(cause));
      })
      .finally(() => {
        if (active) setProfileLoading(false);
      });

    if (workspaceId || conversationId) {
      void collaborationCall<{
        projectId?: string;
        context?: ProjectContextView | null;
      }>('collaboration', 'projectContext.get', {
        ...(workspaceId ? { workspaceId } : {}),
        ...(conversationId ? { conversationId } : {}),
      })
        .then((res) => {
          if (!active) return;
          if (res?.projectId) setProjectId(res.projectId);
          const ctx = res?.context;
          if (ctx) {
            setConstitutionPathsText((ctx.constitution_paths ?? []).join('\n'));
            setPrivateRulesMd(ctx.private_rules_md ?? '');
          }
          setProjectContextLoaded(true);
        })
        .catch((cause) => {
          if (!active) return;
          setProjectContextError(surfaceErrorCopy(cause));
        })
        .finally(() => {
          if (active) setProjectContextLoading(false);
        });
    }

    return () => {
      active = false;
    };
  }, [conversationId, memberId, workspaceId]);

  const skillOptions = useMemo<LoadoutSelectOption[]>(
    () =>
      localSkills.map((skill) => ({
        id: skill.id,
        label: skill.name || skill.id,
        description: skill.description,
        meta: skill.global
          ? '全局'
          : skill.apps.length > 0
            ? skill.apps.slice(0, 2).join(', ')
            : null,
      })),
    [localSkills]
  );

  const mcpOptions = useMemo<LoadoutSelectOption[]>(
    () =>
      localMcps.map((server) => ({
        id: server.id,
        label: server.id,
        description:
          server.tools && server.tools.length > 0
            ? `工具：${server.tools.slice(0, 4).join(', ')}${server.tools.length > 4 ? '…' : ''}`
            : server.apps.length > 0
              ? `已接入：${server.apps.join(', ')}`
              : null,
        meta: server.global ? '全局' : `${server.apps.length} 个 Agent`,
      })),
    [localMcps]
  );

  const profileControlsDisabled =
    profileLoading || Boolean(profileLoadError) || !profileLoaded;

  const saveProfile = async () => {
    if (profileControlsDisabled || profileSaving) return;
    setProfileSaving(true);
    setProfileSaveError('');
    setProfileSaved(false);
    try {
      const res = await collaborationCall<{
        profile?: MemberProfileView | null;
      }>('collaboration', 'member.profile.update', {
        memberId,
        writeAccess,
        department,
        mountedSkills,
        mountedMcps,
        memoryEnabled,
      });
      if (res?.profile) {
        setWriteAccess(res.profile.write_access);
        setDepartment(res.profile.department);
        setMountedSkills(res.profile.mounted_skills ?? []);
        setMountedMcps(res.profile.mounted_mcps ?? []);
        const nextMem = res.profile.memory_enabled ?? true;
        setMemoryEnabled(nextMem);
        onMemoryEnabledChangeRef.current?.(nextMem);
      } else {
        onMemoryEnabledChangeRef.current?.(memoryEnabled);
      }
      setContextPreview(null);
      setProfileSaved(true);
    } catch (cause) {
      setProfileSaveError(surfaceErrorCopy(cause));
    } finally {
      setProfileSaving(false);
    }
  };

  const saveProjectContext = async () => {
    if (
      (!projectId && !workspaceId && !conversationId) ||
      projectContextSaving ||
      projectContextLoading ||
      !projectContextLoaded ||
      Boolean(projectContextError)
    ) {
      return;
    }
    setProjectContextSaving(true);
    setProjectContextError('');
    setProjectContextSaved(false);
    try {
      const res = await collaborationCall<{
        projectId?: string;
        context?: ProjectContextView | null;
      }>('collaboration', 'projectContext.upsert', {
        ...(projectId ? { projectId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(conversationId ? { conversationId } : {}),
        constitutionPaths: parseLineList(constitutionPathsText),
        privateRulesMd,
      });
      if (res?.projectId) setProjectId(res.projectId);
      setContextPreview(null);
      setProjectContextSaved(true);
    } catch (cause) {
      setProjectContextError(surfaceErrorCopy(cause));
    } finally {
      setProjectContextSaving(false);
    }
  };

  const loadContextPreview = async () => {
    if (!memberId || previewLoading) return;
    setPreviewLoading(true);
    setPreviewError('');
    try {
      const res = await collaborationCall<{
        preview?: AssembledContextPreview | null;
      }>('collaboration', 'member.previewContext', {
        memberId,
        ...(conversationId ? { conversationId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
      });
      setContextPreview(res?.preview ?? null);
    } catch (cause) {
      setPreviewError(surfaceErrorCopy(cause));
    } finally {
      setPreviewLoading(false);
    }
  };

  const hasProjectScope = Boolean(projectId || workspaceId || conversationId);

  return (
    <div
      className="space-y-4"
      data-testid="collaboration-assistant-loadout-tab"
    >
      <div className="space-y-3 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-control-solid)]/40 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground">
            岗位权限与能力装备
          </span>
          {writeAccess === 'read_only' ? (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400"
              data-testid="bot-read-only-badge"
            >
              <Lock className="h-3 w-3" aria-hidden="true" />
              只读硬锁已开启
            </span>
          ) : null}
        </div>

        {profileLoadError ? (
          <p className="collaboration-error" data-testid="profile-load-error">
            {profileLoadError}
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="space-y-1">
            <Label className="text-xs">写入权限 (WriteAccess)</Label>
            <CollaborationOptionSelect
              ariaLabel="写入权限 (WriteAccess)"
              value={writeAccess}
              options={WRITE_ACCESS_OPTIONS}
              size="compact"
              disabled={profileControlsDisabled}
              onChange={(next) => {
                setWriteAccess(next);
                setProfileSaved(false);
              }}
            />
          </div>

          <div className="space-y-1">
            <Label className="text-xs">所属职能 (Department)</Label>
            <CollaborationOptionSelect
              ariaLabel="所属职能 (Department)"
              value={department}
              options={DEPARTMENT_OPTIONS}
              size="compact"
              disabled={profileControlsDisabled}
              onChange={(next) => {
                setDepartment(next);
                setProfileSaved(false);
              }}
            />
          </div>
        </div>

        <LoadoutMultiSelectDropdown
          label="可用 Skills（下拉勾选）"
          testId="bot-skills-select"
          placeholder="选择该 Bot 挂载的 Skills…"
          emptyCatalogHint="未扫描到本地 Skills，请先在首页「技能」中安装"
          searchPlaceholder="搜索 Skill 名称或描述…"
          options={skillOptions}
          selected={mountedSkills}
          disabled={profileControlsDisabled}
          loadingCatalog={catalogLoading}
          onChange={(next) => {
            setMountedSkills(next);
            setProfileSaved(false);
          }}
        />

        <LoadoutMultiSelectDropdown
          label="允许 MCP 白名单（下拉勾选，留空表示不限制）"
          testId="bot-mcps-select"
          placeholder="不限制（使用当前全部已启用的 MCP）"
          emptyCatalogHint="未扫描到本地 MCP 服务器，请先在首页「MCP」中配置"
          searchPlaceholder="搜索 MCP 名称或工具…"
          options={mcpOptions}
          selected={mountedMcps}
          disabled={profileControlsDisabled}
          loadingCatalog={catalogLoading}
          onChange={(next) => {
            setMountedMcps(next);
            setProfileSaved(false);
          }}
        />

        <label
          className={cn(
            'flex items-center justify-between gap-2 rounded-[var(--radius-inner)] border border-[var(--border-subtle)] bg-background/60 px-2.5 py-2 text-xs',
            profileControlsDisabled
              ? 'cursor-not-allowed opacity-50'
              : 'cursor-pointer hover:bg-accent/30'
          )}
        >
          <span className="flex items-center gap-2">
            <Brain
              className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <span>
              <span className="font-medium text-foreground">
                启用记忆注入（Layer 5）
              </span>
              <span className="block text-[11px] text-muted-foreground">
                取消勾选后将暂停自动注入该 Bot 的历史记忆与事实
              </span>
            </span>
          </span>
          <input
            type="checkbox"
            checked={profileLoaded && memoryEnabled}
            disabled={profileControlsDisabled}
            data-testid="loadout-memory-enabled-checkbox"
            aria-label="启用记忆注入（Layer 5）"
            onChange={(event) => {
              setMemoryEnabled(event.target.checked);
              setProfileSaved(false);
            }}
            className="h-4 w-4 rounded border-muted-foreground/40 accent-primary"
          />
        </label>

        {profileSaveError ? (
          <p className="collaboration-error">{profileSaveError}</p>
        ) : null}

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="preview-five-layer-context-btn"
            disabled={previewLoading || !memberId}
            onClick={() => void loadContextPreview()}
          >
            <Layers className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            {previewLoading ? '装配预览中…' : '预览 5 层上下文'}
          </Button>
          <div className="flex items-center gap-2">
            {profileSaved ? (
              <span
                className="text-[11px] text-emerald-600 dark:text-emerald-400"
                data-testid="profile-saved-hint"
              >
                已保存
              </span>
            ) : null}
            <Button
              type="button"
              variant="primary"
              size="sm"
              data-testid="save-loadout-btn"
              disabled={profileControlsDisabled || profileSaving}
              onClick={() => void saveProfile()}
            >
              {profileSaving ? '保存中…' : '保存装备与权限'}
            </Button>
          </div>
        </div>
      </div>

      {hasProjectScope ? (
        <div
          className="space-y-3 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-control-solid)]/30 p-3"
          data-testid="project-context-editor"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <ShieldCheck
                className="h-3.5 w-3.5 text-muted-foreground"
                aria-hidden="true"
              />
              <span className="text-xs font-medium text-foreground">
                项目私有上下文 (ProjectContext · Layer 4)
              </span>
            </div>
            <span className="text-[11px] text-muted-foreground">
              仅当前项目生效 · 严禁导出
            </span>
          </div>

          <div className="space-y-1">
            <Label className="text-xs">必读宪法/文档路径（每行一个）</Label>
            <Textarea
              aria-label="必读宪法/文档路径"
              value={constitutionPathsText}
              disabled={projectContextLoading || !projectContextLoaded}
              onChange={(event) => {
                setConstitutionPathsText(event.target.value);
                setProjectContextSaved(false);
              }}
              placeholder={'AGENTS.md\ndocs/arch/INDEX.md'}
              className="min-h-[52px] px-2.5 py-1.5 font-mono text-xs"
            />
          </div>

          <div className="space-y-1">
            <Label className="text-xs">项目私有红线 (private_rules_md)</Label>
            <Textarea
              aria-label="项目私有红线"
              value={privateRulesMd}
              disabled={projectContextLoading || !projectContextLoaded}
              onChange={(event) => {
                setPrivateRulesMd(event.target.value);
                setProjectContextSaved(false);
              }}
              placeholder="例如：回复末尾必须标注 [QUANT-RULE]；严禁混跑回测与实盘配置"
              className="min-h-[68px] px-2.5 py-1.5 text-xs"
            />
          </div>

          {projectContextError ? (
            <p className="collaboration-error">{projectContextError}</p>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[11px] text-muted-foreground">
              {projectId ? `项目 ID: ${projectId}` : '跟随当前工作区项目'}
            </span>
            <div className="flex items-center gap-2">
              {projectContextSaved ? (
                <span
                  className="text-[11px] text-emerald-600 dark:text-emerald-400"
                  data-testid="project-context-saved-hint"
                >
                  已保存
                </span>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="save-project-context-btn"
                disabled={
                  projectContextSaving ||
                  projectContextLoading ||
                  !projectContextLoaded ||
                  Boolean(projectContextError)
                }
                onClick={() => void saveProjectContext()}
              >
                {projectContextSaving ? '保存中…' : '保存项目上下文'}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {previewError ? <p className="collaboration-error">{previewError}</p> : null}

      {contextPreview ? (
        <div
          className="space-y-2.5 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-background/70 p-3"
          data-testid="five-layer-context-preview"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              5 层上下文装配预览
            </span>
            <span className="text-[11px] text-muted-foreground">
              {contextPreview.write_access} · {contextPreview.department}
            </span>
          </div>

          <div className="space-y-2">
            {contextPreview.layers.map((layer) => (
              <div
                key={layer.key}
                className="rounded-[var(--radius-inner)] border border-[var(--border-subtle)]/80 bg-[var(--surface-control-solid)]/30 p-2"
                data-testid={`context-preview-layer-${layer.layer}`}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-foreground">
                    {layer.title}
                  </span>
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[10px]',
                      layer.exportable
                        ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                        : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                    )}
                  >
                    {layer.exportable ? '可随模板导出' : '项目私有 · 严禁导出'}
                  </span>
                </div>
                {layer.content ? (
                  <pre className="whitespace-pre-wrap break-words font-mono text-[11px] text-muted-foreground">
                    {layer.content}
                  </pre>
                ) : (
                  <p className="text-[11px] italic text-muted-foreground/70">
                    （当前未配置）
                  </p>
                )}
              </div>
            ))}
          </div>

          <div className="space-y-1 pt-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              最终拼装提示词预览
            </span>
            <pre
              className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-inner)] border border-[var(--border-subtle)] bg-muted/40 p-2 font-mono text-[11px] text-foreground"
              data-testid="five-layer-assembled-prompt"
            >
              {contextPreview.assembled_prompt || '（空）'}
            </pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}

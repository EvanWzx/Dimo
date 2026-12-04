import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ProjectContextView } from 'shared/types';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

import { collaborationCall } from './collaborationApi';
import { surfaceErrorCopy } from './spaceModel';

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

export function AssistantProjectContextCard({
  workspaceId,
  conversationId,
  initialProjectId,
}: {
  workspaceId?: string | null;
  conversationId?: string | null;
  initialProjectId?: string | null;
}) {
  const [projectId, setProjectId] = useState(initialProjectId ?? '');
  const [constitutionPathsText, setConstitutionPathsText] = useState('');
  const [privateRulesMd, setPrivateRulesMd] = useState('');
  const [loading, setLoading] = useState(
    Boolean(initialProjectId || workspaceId || conversationId)
  );
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    let active = true;
    const hasScope = Boolean(initialProjectId || workspaceId || conversationId);

    setProjectId(initialProjectId ?? '');
    setConstitutionPathsText('');
    setPrivateRulesMd('');
    setLoading(hasScope);
    setLoaded(false);
    setSaving(false);
    setSaved(false);
    setLoadError('');
    setSaveError('');

    if (!hasScope) {
      return () => {
        active = false;
      };
    }

    void collaborationCall<{
      projectId?: string;
      context?: ProjectContextView | null;
    }>('collaboration', 'projectContext.get', {
      ...(initialProjectId ? { projectId: initialProjectId } : {}),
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
        setLoaded(true);
      })
      .catch((cause) => {
        if (!active) return;
        setLoadError(surfaceErrorCopy(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [conversationId, initialProjectId, workspaceId]);

  const hasProjectScope = Boolean(
    projectId || initialProjectId || workspaceId || conversationId
  );

  const saveProjectContext = async () => {
    if (
      !hasProjectScope ||
      saving ||
      loading ||
      !loaded ||
      Boolean(loadError)
    ) {
      return;
    }
    setSaving(true);
    setSaveError('');
    setSaved(false);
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
      setSaved(true);
    } catch (cause) {
      setSaveError(surfaceErrorCopy(cause));
    } finally {
      setSaving(false);
    }
  };

  if (!hasProjectScope) {
    return (
      <div
        className="rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-control-solid)]/30 p-3 text-xs text-muted-foreground"
        data-testid="project-context-empty-scope"
      >
        当前会话未绑定项目工作区，绑定工作区后可配置项目私有上下文与红线。
      </div>
    );
  }

  return (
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
          disabled={loading || !loaded}
          onChange={(event) => {
            setConstitutionPathsText(event.target.value);
            setSaved(false);
          }}
          placeholder={'AGENTS.md\ndocs/arch/INDEX.md'}
          className="min-h-[60px] px-2.5 py-1.5 font-mono text-xs"
        />
      </div>

      <div className="space-y-1">
        <Label className="text-xs">项目私有红线 (private_rules_md)</Label>
        <Textarea
          aria-label="项目私有红线"
          value={privateRulesMd}
          disabled={loading || !loaded}
          onChange={(event) => {
            setPrivateRulesMd(event.target.value);
            setSaved(false);
          }}
          placeholder="例如：回复末尾必须标注 [QUANT-RULE]；严禁混跑回测与实盘配置"
          className="min-h-[84px] px-2.5 py-1.5 text-xs"
        />
      </div>

      {loadError ? (
        <p className="collaboration-error" data-testid="project-context-error">
          {loadError}
        </p>
      ) : null}

      {saveError ? (
        <p
          className="collaboration-error"
          data-testid="project-context-save-error"
        >
          {saveError}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[11px] text-muted-foreground">
          {projectId ? `项目 ID: ${projectId}` : '跟随当前工作区项目'}
        </span>
        <div className="flex items-center gap-2">
          {saved ? (
            <span
              className="text-[11px] text-emerald-600 dark:text-emerald-400"
              data-testid="project-context-saved-hint"
            >
              已保存
            </span>
          ) : null}
          <Button
            type="button"
            variant="primary"
            size="sm"
            data-testid="save-project-context-btn"
            disabled={saving || loading || !loaded || Boolean(loadError)}
            onClick={() => void saveProjectContext()}
          >
            {saving ? '保存中…' : '保存项目上下文'}
          </Button>
        </div>
      </div>
    </div>
  );
}

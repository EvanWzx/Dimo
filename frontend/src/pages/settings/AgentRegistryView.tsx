import { Loader2, RefreshCw, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AgentRegistryView,
  AgentRegistryViewRow,
  CommunityAcpPresetView,
  UserAgentDefinitionRequest,
} from 'shared/types';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { AgentManagementIcon } from '@/components/agents/AgentManagementIcon';
import { UserAgentDefinitionEditor } from './UserAgentDefinitionEditor';

export type AgentRegistrySource =
  | 'official'
  | 'local_cli'
  | 'api_advisor'
  | 'manual';

type AgentRegistryViewProps = {
  view: AgentRegistryView | null;
  loading: boolean;
  addingAgentId: string | null;
  initialSource?: AgentRegistrySource;
  onRefresh: () => void;
  onAdd: (row: AgentRegistryViewRow) => void;
  onManage?: (agentId: AgentRegistryViewRow['agent_id']) => void;
  onAddUserDefinition: (request: UserAgentDefinitionRequest) => void;
};

export function AgentRegistryViewPanel({
  view,
  loading,
  addingAgentId,
  initialSource = 'official',
  onRefresh,
  onAdd,
  onManage,
  onAddUserDefinition,
}: AgentRegistryViewProps) {
  const { t, i18n } = useTranslation('settings');
  const [source, setSource] = useState<AgentRegistrySource>(initialSource);
  const [tab, setTab] = useState<'installed' | 'uninstalled'>('installed');
  const [query, setQuery] = useState('');

  useEffect(() => {
    setSource(initialSource);
  }, [initialSource]);

  const rows = useMemo(() => {
    const list = tab === 'installed' ? view?.installed : view?.uninstalled;
    const normalized = query.trim().toLocaleLowerCase();
    return [...(list ?? [])]
      .filter(
        (row) =>
          !normalized ||
          row.display_name.toLocaleLowerCase().includes(normalized) ||
          row.description.toLocaleLowerCase().includes(normalized) ||
          row.agent_id.toLocaleLowerCase().includes(normalized) ||
          row.registry_id?.toLocaleLowerCase().includes(normalized) ||
          row.authors.some((author) =>
            author.toLocaleLowerCase().includes(normalized)
          )
      )
      .sort((left, right) => {
        if (left.built_in !== right.built_in) {
          return left.built_in ? -1 : 1;
        }
        const leftDetected = Boolean(left.local_runtime?.path);
        const rightDetected = Boolean(right.local_runtime?.path);
        if (leftDetected !== rightDetected) {
          return leftDetected ? -1 : 1;
        }
        return (
          left.display_name.localeCompare(right.display_name) ||
          left.agent_id.localeCompare(right.agent_id)
        );
      });
  }, [query, tab, view]);

  return (
    <section aria-labelledby="agent-registry-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2
            className="text-base font-semibold text-foreground"
            id="agent-registry-title"
          >
            {t('agents.acpRegistry')}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t('agents.registryDescription')}
          </p>
        </div>
        {source === 'official' ? (
          <Button
            size="sm"
            variant="outline"
            className="h-8"
            disabled={loading}
            onClick={onRefresh}
          >
            {loading ? (
              <Loader2
                aria-hidden="true"
                className="mr-1.5 h-3.5 w-3.5 animate-spin"
              />
            ) : (
              <RefreshCw aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />
            )}
            {t('agents.refresh')}
          </Button>
        ) : null}
      </div>

      <div
        aria-label={t('agents.agentSourceAria')}
        className="agent-registry-tabs flex flex-wrap w-fit"
        role="tablist"
      >
        <button
          type="button"
          aria-selected={source === 'official'}
          className={cn(
            'agent-registry-tab',
            source === 'official' && 'is-selected'
          )}
          role="tab"
          onClick={() => setSource('official')}
        >
          {t('agents.officialRegistry')}
        </button>
        <button
          type="button"
          aria-selected={source === 'local_cli'}
          className={cn(
            'agent-registry-tab',
            source === 'local_cli' && 'is-selected'
          )}
          role="tab"
          onClick={() => setSource('local_cli')}
        >
          本地 CLI / ACP
        </button>
        <button
          type="button"
          aria-selected={source === 'api_advisor'}
          className={cn(
            'agent-registry-tab',
            source === 'api_advisor' && 'is-selected'
          )}
          role="tab"
          onClick={() => setSource('api_advisor')}
        >
          API 顾问 (Ask)
        </button>
        <button
          type="button"
          aria-selected={source === 'manual'}
          className={cn(
            'agent-registry-tab',
            source === 'manual' && 'is-selected'
          )}
          role="tab"
          onClick={() => setSource('manual')}
        >
          {t('agents.manualAdd')}
        </button>
      </div>

      {source === 'local_cli' ? (
        <UserAgentDefinitionEditor
          key="preset-local-cli"
          currentPlatform={view?.current_platform ?? 'unknown'}
          presetKind="local_cli"
          loading={addingAgentId !== null}
          submitLabel="添加本地 CLI"
          onSubmit={onAddUserDefinition}
        />
      ) : source === 'api_advisor' ? (
        <UserAgentDefinitionEditor
          key="preset-api-advisor"
          currentPlatform={view?.current_platform ?? 'unknown'}
          presetKind="api_advisor"
          loading={addingAgentId !== null}
          submitLabel="添加 API 顾问"
          onSubmit={onAddUserDefinition}
        />
      ) : source === 'manual' ? (
        <div className="space-y-4">
          <CommunityAcpPresetList
            addingAgentId={addingAgentId}
            presets={view?.presets ?? []}
            onAdd={onAddUserDefinition}
          />
          <UserAgentDefinitionEditor
            key="preset-manual"
            currentPlatform={view?.current_platform ?? 'unknown'}
            loading={addingAgentId !== null}
            submitLabel={t('agents.addAndInstall')}
            onSubmit={onAddUserDefinition}
          />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span
              aria-label={
                view?.fresh
                  ? t('agents.registrySnapshotFreshAria')
                  : t('agents.registrySnapshotStaleAria')
              }
              className={cn(
                'agent-registry-status',
                view?.fresh
                  ? 'settings-status-pill-success'
                  : 'settings-status-pill-warning'
              )}
              role="status"
            >
              {view?.fresh
                ? t('agents.snapshotFresh')
                : t('agents.offlineCache')}
            </span>
            <span>
              {view?.fetched_at
                ? t('agents.fetchedAt', {
                    time: new Date(view.fetched_at).toLocaleString(
                      i18n.language
                    ),
                  })
                : t('agents.noSuccessfulSnapshot')}
            </span>
            {view?.snapshot_id ? (
              <span className="font-mono">ID {view.snapshot_id}</span>
            ) : null}
            {view?.refresh_error ? (
              <span className="text-destructive">{view.refresh_error}</span>
            ) : null}
          </div>

          <div className="agent-registry-toolbar">
            <div
              aria-label={t('agents.registryCategoryAria')}
              className="agent-registry-tabs"
              role="tablist"
            >
              <button
                type="button"
                aria-selected={tab === 'installed'}
                className={cn(
                  'agent-registry-tab',
                  tab === 'installed' && 'is-selected'
                )}
                role="tab"
                onClick={() => setTab('installed')}
              >
                {t('agents.installedCount', {
                  count: view?.installed.length ?? 0,
                })}
              </button>
              <button
                type="button"
                aria-selected={tab === 'uninstalled'}
                className={cn(
                  'agent-registry-tab',
                  tab === 'uninstalled' && 'is-selected'
                )}
                role="tab"
                onClick={() => setTab('uninstalled')}
              >
                {t('agents.availableCount', {
                  count: view?.uninstalled.length ?? 0,
                })}
              </button>
            </div>
            <label className="agent-registry-search">
              <Search aria-hidden="true" className="h-3.5 w-3.5" />
              <input
                aria-label={t('agents.searchAgentAria')}
                className="agent-registry-search-input"
                type="search"
                value={query}
                placeholder={t('agents.searchRegistryPlaceholder')}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          </div>

          <ul className="settings-surface agent-registry-list">
            {rows.map((row) => {
              const identity = (
                <>
                  <span className="agent-registry-row-icon">
                    <AgentManagementIcon agent={row} className="h-6 w-6" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {row.display_name}
                      </span>
                      {row.version ? (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {row.version}
                        </span>
                      ) : null}
                      {row.local_runtime?.path ? (
                        <span
                          className="agent-registry-status settings-status-pill-success shrink-0"
                          title={row.local_runtime.path}
                        >
                          {row.local_runtime.version
                            ? `本机已检测 · ${row.local_runtime.version}`
                            : '本机已检测 CLI'}
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                      {row.description}
                    </span>
                    {row.authors.length || row.registry_id ? (
                      <span className="mt-1 block truncate text-xs text-muted-foreground">
                        {[row.authors.join('、'), row.registry_id]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    ) : null}
                  </span>
                </>
              );
              const status = (
                <span
                  role="status"
                  className={cn(
                    'agent-registry-status',
                    row.installed
                      ? 'settings-status-pill-success'
                      : 'settings-status-pill-warning'
                  )}
                >
                  {row.installed
                    ? t(tab === 'installed' ? 'agents.installed' : 'agents.disabled')
                    : t('agents.notInstalled')}
                </span>
              );

              return (
                <li className="agent-registry-row" key={row.agent_id}>
                  {row.added && onManage ? (
                    <button
                      type="button"
                      className="flex w-full min-w-0 items-center gap-3 rounded-md text-left hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={t('agents.openRegisteredAgent', {
                        agent: row.display_name,
                      })}
                      onClick={() => onManage(row.agent_id)}
                    >
                      {identity}
                      {status}
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t('agents.registryManage')}
                      </span>
                    </button>
                  ) : (
                    <>
                      {identity}
                      {tab === 'uninstalled' && !row.added ? (
                        <Button
                          size="sm"
                          className="h-8 shrink-0"
                          disabled={
                            (!row.built_in && !view?.fresh) ||
                            !row.platform_supported ||
                            addingAgentId === row.agent_id
                          }
                          aria-label={t('agents.installAgentAria', {
                            agent: row.display_name,
                          })}
                          onClick={() => onAdd(row)}
                        >
                          {addingAgentId === row.agent_id ? (
                            <Loader2
                              aria-hidden="true"
                              className="mr-1.5 h-3.5 w-3.5 animate-spin"
                            />
                          ) : null}
                          {row.platform_supported
                            ? t('agents.addAgent')
                            : t('agents.platformUnsupported')}
                        </Button>
                      ) : (
                        status
                      )}
                    </>
                  )}
                </li>
              );
            })}
            {!loading && rows.length === 0 ? (
              <li className="px-4 py-10 text-center text-xs text-muted-foreground">
                {query
                  ? t('agents.noMatchingAgents')
                  : t('agents.noAgentsInCategory')}
              </li>
            ) : null}
          </ul>
        </>
      )}
    </section>
  );
}

function CommunityAcpPresetList({
  addingAgentId,
  presets,
  onAdd,
}: {
  addingAgentId: string | null;
  presets: CommunityAcpPresetView[];
  onAdd: (request: UserAgentDefinitionRequest) => void;
}) {
  const { t } = useTranslation('settings');
  if (presets.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium text-foreground">
        {t('agents.presetAcp')}
      </h3>
      <ul className="settings-surface agent-registry-list">
        {presets.map((preset) => {
          const busy = addingAgentId === preset.agent_id;
          const blocked = preset.built_in || preset.added;
          return (
            <li className="agent-registry-row" key={preset.preset_id}>
              <div className="agent-registry-row-icon">
                <AgentManagementIcon
                  agent={{
                    agent_id: preset.agent_id,
                    icon_light: preset.icon_light,
                    icon_dark: preset.icon_dark,
                    icon_svg: null,
                  }}
                  className="h-6 w-6"
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium text-foreground">
                    {preset.display_name}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {preset.version}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                  {preset.description}
                </p>
                <p className="mt-1 truncate text-xs text-muted-foreground">
                  {[preset.authors.join('、'), t('agents.communityAcp')]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              {blocked ? (
                <span
                  role="status"
                  aria-label={
                    preset.built_in
                      ? t('agents.presetAcpBuiltIn')
                      : t('agents.presetAcpAdded')
                  }
                  className="agent-registry-status settings-status-pill-success"
                >
                  {preset.built_in
                    ? t('agents.presetAcpBuiltIn')
                    : t('agents.presetAcpAdded')}
                </span>
              ) : (
                <Button
                  size="sm"
                  className="h-8 shrink-0"
                  disabled={busy}
                  aria-label={t('agents.installAgentAria', {
                    agent: preset.display_name,
                  })}
                  onClick={() =>
                    onAdd({
                      agent_id: preset.agent_id,
                      display_name: preset.display_name,
                      description: preset.description,
                      version: preset.version,
                      distribution_kind: preset.distribution_kind,
                      distribution_json: preset.distribution_json,
                      skills_shared_store: true,
                      skills_directory: null,
                    })
                  }
                >
                  {busy ? (
                    <Loader2
                      aria-hidden="true"
                      className="mr-1.5 h-3.5 w-3.5 animate-spin"
                    />
                  ) : null}
                  {t('agents.addAndInstall')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

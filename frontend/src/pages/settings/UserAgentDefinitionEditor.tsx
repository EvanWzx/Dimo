import { Loader2, Plus, Trash2 } from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import type {
  UserAgentDefinitionRequest,
  UserAgentDefinitionView,
  UserAgentDistributionKind,
} from 'shared/types';

import { TextInput } from '@astryxdesign/core/TextInput';
import { AstryxSelect } from '@/components/ui/astryx-select';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  ApiAdvisorDistributionSection,
  type ApiAdvisorFormState,
} from './ApiAdvisorDistributionSection';
import { LocalCliDistributionSection } from './LocalCliDistributionSection';

type EnvironmentRow = {
  id: number;
  name: string;
  value: string;
};

type UserAgentDefinitionEditorProps = {
  currentPlatform: string;
  initial?: UserAgentDefinitionView;
  presetKind?: 'local_cli' | 'api_advisor';
  loading: boolean;
  submitLabel: string;
  onCancel?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSubmit: (request: UserAgentDefinitionRequest) => void;
};

function deriveAgentIdSlug(displayName: string, fallbackPrefix: string): string {
  const ascii = displayName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-._]+$/, '');
  if (ascii && /[a-z]/.test(ascii) && /^[a-z0-9][a-z0-9._-]*$/.test(ascii)) {
    return ascii.slice(0, 48);
  }
  if (!displayName.trim()) {
    return '';
  }
  let hash = 2166136261;
  for (let index = 0; index < displayName.length; index += 1) {
    hash ^= displayName.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${fallbackPrefix}-${(hash >>> 0).toString(36).slice(0, 6)}`;
}

export function UserAgentDefinitionEditor({
  currentPlatform,
  initial,
  presetKind,
  loading,
  submitLabel,
  onCancel,
  onDirtyChange,
  onSubmit,
}: UserAgentDefinitionEditorProps) {
  const { t } = useTranslation(['settings', 'common']);
  const initialDistribution = initial?.distribution;
  const resolvedInitialKind: UserAgentDistributionKind =
    initialDistribution?.kind ?? presetKind ?? 'npx';
  const [agentId, setAgentId] = useState(initial?.agent_id ?? '');
  const [agentIdTouched, setAgentIdTouched] = useState(Boolean(initial?.agent_id));
  const [displayName, setDisplayName] = useState(initial?.display_name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [version, setVersion] = useState(
    initial?.version ?? (resolvedInitialKind === 'api_advisor' ? '1.0.0' : '')
  );
  const [distributionKind, setDistributionKind] =
    useState<UserAgentDistributionKind>(resolvedInitialKind);
  const [packageName, setPackageName] = useState(
    initialDistribution?.package ?? ''
  );
  const [archiveUrl, setArchiveUrl] = useState(
    initialDistribution?.archive_url ?? ''
  );
  const [command, setCommand] = useState(
    initialDistribution?.kind === 'binary' ||
      initialDistribution?.kind === 'local_cli'
      ? initialDistribution.command
      : ''
  );
  const [sha256, setSha256] = useState(initialDistribution?.sha256 ?? '');
  const [apiAdvisor, setApiAdvisor] = useState<ApiAdvisorFormState>(() => ({
    protocol: initialDistribution?.api_protocol ?? 'open_ai_chat',
    baseUrl:
      initialDistribution?.api_base_url ??
      initialDistribution?.archive_url ??
      'https://api.openai.com',
    apiKey: '',
    useSavedApiKey: initialDistribution?.kind === 'api_advisor',
    defaultModel: initialDistribution?.api_default_model ?? 'gpt-4o',
    modelsText: (initialDistribution?.api_models ?? []).join(', '),
    systemPrompt: initialDistribution?.api_system_prompt ?? '',
    maxContextTokens: String(
      initialDistribution?.api_max_context_tokens ?? 128000
    ),
  }));
  const [argsText, setArgsText] = useState(
    initialDistribution?.args.join('\n') ??
      (resolvedInitialKind === 'local_cli' || resolvedInitialKind === 'api_advisor'
        ? ''
        : '--acp')
  );
  const [environment, setEnvironment] = useState<EnvironmentRow[]>(() => {
    const entries = initialDistribution?.environment ?? [];
    return entries.length > 0
      ? entries.map((entry, index) => ({ id: index, ...entry }))
      : [{ id: 0, name: '', value: '' }];
  });
  const [nextEnvironmentId, setNextEnvironmentId] = useState(
    (initialDistribution?.environment.length ?? 0) + 1
  );
  const [skillsSharedStore, setSkillsSharedStore] = useState(
    initial?.skills_shared_store ?? false
  );
  const [skillsDirectory, setSkillsDirectory] = useState(
    initial?.skills_directory ?? ''
  );

  const args = useMemo(
    () =>
      argsText
        .split(/\r?\n/)
        .map((value) => value.trim())
        .filter(Boolean),
    [argsText]
  );
  const env = useMemo(
    () =>
      Object.fromEntries(
        environment
          .map((entry) => [entry.name.trim(), entry.value] as const)
          .filter(([name]) => name)
      ),
    [environment]
  );
  const distributionJson = useMemo(
    () =>
      buildDistributionJson({
        kind: distributionKind,
        platform: currentPlatform,
        packageName,
        archiveUrl,
        command,
        args,
        env,
        sha256,
        apiAdvisor,
      }),
    [
      apiAdvisor,
      archiveUrl,
      args,
      command,
      currentPlatform,
      distributionKind,
      env,
      packageName,
      sha256,
    ]
  );
  const effectiveVersion =
    distributionKind === 'api_advisor' && !version.trim()
      ? '1.0.0'
      : distributionKind === 'local_cli' && !version.trim()
        ? '0.0.0'
        : version;
  const effectiveAgentId =
    agentId.trim() ||
    (distributionKind === 'api_advisor'
      ? deriveAgentIdSlug(displayName, 'advisor')
      : distributionKind === 'local_cli'
        ? deriveAgentIdSlug(displayName || command, 'local-cli')
        : '');
  const request = useMemo<UserAgentDefinitionRequest>(
    () => ({
      agent_id: effectiveAgentId,
      display_name: displayName,
      description,
      version: effectiveVersion,
      distribution_kind: distributionKind,
      distribution_json: distributionJson,
      skills_shared_store:
        distributionKind === 'api_advisor' ? false : skillsSharedStore,
      skills_directory:
        distributionKind === 'api_advisor'
          ? null
          : skillsDirectory.trim() || null,
    }),
    [
      description,
      displayName,
      distributionJson,
      distributionKind,
      effectiveAgentId,
      effectiveVersion,
      skillsDirectory,
      skillsSharedStore,
    ]
  );
  const fingerprint = JSON.stringify(request);
  const initialFingerprint = useRef(fingerprint).current;
  const dirty = fingerprint !== initialFingerprint;
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit(request);
  };

  const handleDisplayNameChange = (next: string) => {
    setDisplayName(next);
    if (
      !initial &&
      !agentIdTouched &&
      (distributionKind === 'api_advisor' || distributionKind === 'local_cli')
    ) {
      setAgentId(
        deriveAgentIdSlug(
          next,
          distributionKind === 'api_advisor' ? 'advisor' : 'local-cli'
        )
      );
    }
  };

  const handleProbeApplied = (patch: {
    resolvedPath: string;
    version?: string | null;
    agentIdSuggestion?: string;
    displayName?: string | null;
    args: string[];
  }) => {
    setCommand(patch.resolvedPath);
    if (!initial && !agentIdTouched && patch.agentIdSuggestion) {
      setAgentId(patch.agentIdSuggestion);
    }
    if (!displayName.trim() && patch.displayName) {
      setDisplayName(patch.displayName);
    }
    if (!version.trim() || version === '0.0.0') {
      setVersion(patch.version || '0.0.0');
    }
    setArgsText(patch.args.join('\n'));
  };

  if (presetKind === 'local_cli') {
    return (
      <form className="settings-surface space-y-4 p-4" onSubmit={submit}>
        <LocalCliDistributionSection
          command={command}
          args={args}
          env={env}
          onCommandChange={setCommand}
          onProbeApplied={handleProbeApplied}
        />

        <div className="border-t border-border/70 pt-4">
          <Field label={t('settings:agents.displayName')}>
            <TextInput
              label={t('settings:agents.displayName')}
              isLabelHidden
              isRequired
              value={displayName}
              placeholder="例如 Devin CLI（自动探测后自动填入）"
              onChange={handleDisplayNameChange}
              width="100%"
              className="[&_input]:text-sm"
            />
          </Field>
        </div>

        <details className="rounded-md border border-border/70 px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-foreground">
            高级参数（自动探测已填充，按需展开调整）
          </summary>
          <div className="mt-3 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Agent ID">
                <TextInput
                  label="Agent ID"
                  isLabelHidden
                  isDisabled={Boolean(initial)}
                  value={agentId}
                  placeholder="自动生成（如 devin_cli）"
                  onChange={(next) => {
                    setAgentIdTouched(true);
                    setAgentId(next);
                  }}
                  width="100%"
                  className="[&_input]:font-mono [&_input]:text-xs"
                />
              </Field>
              <Field label={t('settings:agents.version')}>
                <TextInput
                  label={t('settings:agents.version')}
                  isLabelHidden
                  value={version}
                  placeholder="0.0.0（探测自动填入）"
                  onChange={setVersion}
                  width="100%"
                  className="[&_input]:font-mono [&_input]:text-xs"
                />
              </Field>
            </div>
            <Field label={t('settings:agents.descriptionOptional')}>
              <TextInput
                label={t('settings:agents.description')}
                isLabelHidden
                value={description}
                placeholder={t('settings:agents.descriptionPlaceholder')}
                onChange={setDescription}
                width="100%"
                className="[&_input]:text-sm"
              />
            </Field>
            <Field label={t('settings:agents.launchArguments')}>
              <Textarea
                aria-label={t('settings:agents.launchArguments')}
                className="min-h-16 resize-y border-input bg-[var(--surface-control)] font-mono text-xs leading-5"
                value={argsText}
                placeholder="每行一个参数（留空时点击「自动探测 ACP」自动尝试 acp / --acp）"
                onChange={(event) => setArgsText(event.target.value)}
              />
            </Field>
            <fieldset className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <legend className="text-xs font-medium text-foreground">
                  {t('settings:agents.environmentOptional')}
                </legend>
                <Button
                  className="h-7"
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setEnvironment((rows) => [
                      ...rows,
                      { id: nextEnvironmentId, name: '', value: '' },
                    ]);
                    setNextEnvironmentId((value) => value + 1);
                  }}
                >
                  <Plus aria-hidden="true" className="mr-1 h-3.5 w-3.5" />
                  {t('settings:agents.addVariable')}
                </Button>
              </div>
              {environment.map((entry, index) => (
                <div
                  className="grid grid-cols-[1fr_1fr_auto] gap-2"
                  key={entry.id}
                >
                  <TextInput
                    label={t('settings:agents.environmentNameAria', {
                      number: index + 1,
                    })}
                    isLabelHidden
                    value={entry.name}
                    placeholder={t('settings:agents.variableName')}
                    onChange={(value) =>
                      setEnvironment((rows) =>
                        rows.map((row) =>
                          row.id === entry.id ? { ...row, name: value } : row
                        )
                      )
                    }
                    width="100%"
                    className="[&_input]:text-sm"
                  />
                  <TextInput
                    label={t('settings:agents.environmentValueAria', {
                      number: index + 1,
                    })}
                    isLabelHidden
                    value={entry.value}
                    placeholder={t('settings:agents.value')}
                    onChange={(value) =>
                      setEnvironment((rows) =>
                        rows.map((row) =>
                          row.id === entry.id ? { ...row, value: value } : row
                        )
                      )
                    }
                    width="100%"
                    className="[&_input]:text-sm"
                  />
                  <Button
                    aria-label={t('settings:agents.environmentDeleteAria', {
                      number: index + 1,
                    })}
                    className="h-8 w-8 p-0"
                    disabled={environment.length === 1}
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      setEnvironment((rows) =>
                        rows.filter((row) => row.id !== entry.id)
                      )
                    }
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </fieldset>
            <fieldset className="space-y-3 rounded-md border border-border/70 bg-muted/10 p-3">
              <legend className="px-1 text-xs font-medium text-foreground">
                {t('settings:agents.customSkillsDeclaration')}
              </legend>
              <div className="flex items-start justify-between gap-3">
                <label className="space-y-1" htmlFor="custom-agent-shared-skills">
                  <span className="block text-xs font-medium text-foreground">
                    {t('settings:agents.customSkillsSharedStore')}
                  </span>
                </label>
                <Switch
                  id="custom-agent-shared-skills"
                  aria-label={t('settings:agents.customSkillsSharedStore')}
                  checked={skillsSharedStore}
                  onCheckedChange={setSkillsSharedStore}
                />
              </div>
              <Field label={t('settings:agents.customSkillsDirectory')}>
                <TextInput
                  label={t('settings:agents.customSkillsDirectory')}
                  isLabelHidden
                  value={skillsDirectory}
                  placeholder="~/.my-agent/skills"
                  onChange={setSkillsDirectory}
                  width="100%"
                  className="[&_input]:font-mono [&_input]:text-xs"
                />
              </Field>
            </fieldset>
          </div>
        </details>

        <div className="flex justify-end gap-2">
          {onCancel ? (
            <Button
              className="h-8"
              disabled={loading}
              size="sm"
              type="button"
              variant="ghost"
              onClick={onCancel}
            >
              {t('common:cancel')}
            </Button>
          ) : null}
          <Button
            className="h-8"
            disabled={loading || !command.trim() || !displayName.trim()}
            size="sm"
            type="submit"
          >
            {loading ? (
              <Loader2
                aria-hidden="true"
                className="mr-1.5 h-3.5 w-3.5 animate-spin"
              />
            ) : null}
            {submitLabel}
          </Button>
        </div>
      </form>
    );
  }

  if (presetKind === 'api_advisor') {
    return (
      <form className="settings-surface space-y-4 p-4" onSubmit={submit}>
        <Field label="顾问显示名称">
          <TextInput
            label="顾问显示名称"
            isLabelHidden
            isRequired
            value={displayName}
            placeholder="例如 GPT 架构顾问 / Claude 评审专家"
            onChange={handleDisplayNameChange}
            width="100%"
            className="[&_input]:text-sm"
          />
        </Field>

        <ApiAdvisorDistributionSection
          value={apiAdvisor}
          onChange={setApiAdvisor}
          savedAgentId={initial?.agent_id}
        />

        <details className="rounded-md border border-border/70 px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-foreground">
            高级参数（Agent ID 已自动生成，按需展开）
          </summary>
          <div className="mt-3 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Agent ID">
                <TextInput
                  label="Agent ID"
                  isLabelHidden
                  isDisabled={Boolean(initial)}
                  value={agentId}
                  placeholder={effectiveAgentId || 'gpt-architect'}
                  onChange={(next) => {
                    setAgentIdTouched(true);
                    setAgentId(next);
                  }}
                  width="100%"
                  className="[&_input]:font-mono [&_input]:text-xs"
                />
              </Field>
              <Field label={t('settings:agents.version')}>
                <TextInput
                  label={t('settings:agents.version')}
                  isLabelHidden
                  value={version}
                  placeholder="1.0.0（默认）"
                  onChange={setVersion}
                  width="100%"
                  className="[&_input]:font-mono [&_input]:text-xs"
                />
              </Field>
            </div>
            <Field label={t('settings:agents.descriptionOptional')}>
              <TextInput
                label={t('settings:agents.description')}
                isLabelHidden
                value={description}
                placeholder="例如：负责高风险架构评审与备选方案权衡"
                onChange={setDescription}
                width="100%"
                className="[&_input]:text-sm"
              />
            </Field>
          </div>
        </details>

        <div className="flex justify-end gap-2">
          {onCancel ? (
            <Button
              className="h-8"
              disabled={loading}
              size="sm"
              type="button"
              variant="ghost"
              onClick={onCancel}
            >
              {t('common:cancel')}
            </Button>
          ) : null}
          <Button
            className="h-8"
            disabled={
              loading ||
              !displayName.trim() ||
              !apiAdvisor.baseUrl.trim() ||
              !apiAdvisor.defaultModel.trim()
            }
            size="sm"
            type="submit"
          >
            {loading ? (
              <Loader2
                aria-hidden="true"
                className="mr-1.5 h-3.5 w-3.5 animate-spin"
              />
            ) : null}
            {submitLabel}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form className="settings-surface space-y-4 p-4" onSubmit={submit}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Agent ID">
          <TextInput
            label="Agent ID"
            isLabelHidden
            isDisabled={Boolean(initial)}
            isRequired
            value={agentId}
            placeholder="local-reviewer"
            onChange={(next) => {
              setAgentIdTouched(true);
              setAgentId(next);
            }}
            width="100%"
            className="[&_input]:text-sm"
          />
        </Field>
        <Field label={t('settings:agents.displayName')}>
          <TextInput
            label={t('settings:agents.displayName')}
            isLabelHidden
            isRequired
            value={displayName}
            placeholder="Local Reviewer"
            onChange={handleDisplayNameChange}
            width="100%"
            className="[&_input]:text-sm"
          />
        </Field>
        <Field label={t('settings:agents.version')}>
          <TextInput
            label={t('settings:agents.version')}
            isLabelHidden
            isRequired={distributionKind !== 'api_advisor' && distributionKind !== 'local_cli'}
            value={version}
            placeholder={distributionKind === 'api_advisor' ? '1.0.0（默认）' : '1.2.3'}
            onChange={setVersion}
            width="100%"
            className="[&_input]:text-sm"
          />
        </Field>
        <Field label={t('settings:agents.installMethod')}>
          <AstryxSelect
            ariaLabel={t('settings:agents.installMethod')}
            value={distributionKind}
            options={[
              { value: 'npx', label: 'npx' },
              { value: 'uvx', label: 'uvx' },
              { value: 'binary', label: 'binary' },
              { value: 'local_cli', label: '本地 CLI / ACP（路径自动探测）' },
              { value: 'api_advisor', label: 'API 顾问（纯只读 Ask）' },
            ]}
            onChange={(next) => {
              const nextKind = next as UserAgentDistributionKind;
              setDistributionKind(nextKind);
              if (nextKind === 'binary' && !command.trim()) {
                setCommand('./agent');
              } else if (nextKind === 'local_cli') {
                if (command === './agent') setCommand('');
                if (argsText.trim() === '--acp') setArgsText('');
              } else if (nextKind === 'api_advisor' && !version.trim()) {
                setVersion('1.0.0');
              }
            }}
          />
        </Field>
      </div>

      <Field label={t('settings:agents.descriptionOptional')}>
        <TextInput
          label={t('settings:agents.description')}
          isLabelHidden
          value={description}
          placeholder={t('settings:agents.descriptionPlaceholder')}
          onChange={setDescription}
          width="100%"
          className="[&_input]:text-sm"
        />
      </Field>

      <div className="border-t border-border/70 pt-4">
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            {t('settings:agents.distributionEvidence')}
          </span>
          <span>{t('settings:agents.userDefined')}</span>
          <span>·</span>
          <span>{distributionKind}</span>
          <span>·</span>
          <span className="font-mono">{currentPlatform}</span>
          <span>·</span>
          <span>
            {distributionKind === 'binary'
              ? sha256.trim()
                ? 'SHA-256'
                : t('settings:agents.trustOnFirstUse')
              : t('settings:agents.ecosystemLock')}
          </span>
        </div>

        {distributionKind === 'local_cli' ? (
          <LocalCliDistributionSection
            command={command}
            args={args}
            env={env}
            onCommandChange={setCommand}
            onProbeApplied={handleProbeApplied}
          />
        ) : distributionKind === 'api_advisor' ? (
          <ApiAdvisorDistributionSection
            value={apiAdvisor}
            onChange={setApiAdvisor}
            savedAgentId={initial?.agent_id}
          />
        ) : distributionKind === 'binary' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={t('settings:agents.archiveUrl')}
              className="sm:col-span-2"
            >
              <TextInput
                label={t('settings:agents.archiveUrl')}
                isLabelHidden
                isRequired
                value={archiveUrl}
                placeholder="https://example.com/agent.tar.gz"
                onChange={setArchiveUrl}
                width="100%"
                className="[&_input]:text-sm"
              />
            </Field>
            <Field label={t('settings:agents.archiveCommand')}>
              <TextInput
                label={t('settings:agents.archiveCommand')}
                isLabelHidden
                isRequired
                value={command}
                placeholder="./agent"
                onChange={setCommand}
                width="100%"
                className="[&_input]:text-sm"
              />
            </Field>
            <Field label={t('settings:agents.sha256Optional')}>
              <TextInput
                label="SHA-256"
                isLabelHidden
                value={sha256}
                placeholder={t('settings:agents.sha256Placeholder')}
                onChange={setSha256}
                width="100%"
                className="[&_input]:text-sm"
              />
            </Field>
          </div>
        ) : (
          <Field label={t('settings:agents.package')}>
            <TextInput
              label={t('settings:agents.package')}
              isLabelHidden
              isRequired
              value={packageName}
              placeholder={
                distributionKind === 'npx'
                  ? 'local-reviewer@1.2.3'
                  : 'local-reviewer==1.2.3'
              }
              onChange={setPackageName}
              width="100%"
              className="[&_input]:text-sm"
            />
          </Field>
        )}
      </div>

      {distributionKind !== 'api_advisor' ? (
        <>
          <Field label={t('settings:agents.launchArguments')}>
            <Textarea
              aria-label={t('settings:agents.launchArguments')}
              className="min-h-20 resize-y border-input bg-[var(--surface-control)] font-mono text-xs leading-5"
              value={argsText}
              placeholder={
                distributionKind === 'local_cli'
                  ? '每行一个参数（可点击上方「自动探测 ACP」自动识别）'
                  : t('settings:agents.launchArgumentsPlaceholder')
              }
              onChange={(event) => setArgsText(event.target.value)}
            />
          </Field>

      <fieldset className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <legend className="text-xs font-medium text-foreground">
            {t('settings:agents.environmentOptional')}
          </legend>
          <Button
            className="h-7"
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => {
              setEnvironment((rows) => [
                ...rows,
                { id: nextEnvironmentId, name: '', value: '' },
              ]);
              setNextEnvironmentId((value) => value + 1);
            }}
          >
            <Plus aria-hidden="true" className="mr-1 h-3.5 w-3.5" />
            {t('settings:agents.addVariable')}
          </Button>
        </div>
        {environment.map((entry, index) => (
          <div className="grid grid-cols-[1fr_1fr_auto] gap-2" key={entry.id}>
            <TextInput
              label={t('settings:agents.environmentNameAria', {
                number: index + 1,
              })}
              isLabelHidden
              value={entry.name}
              placeholder={t('settings:agents.variableName')}
              onChange={(value) =>
                setEnvironment((rows) =>
                  rows.map((row) =>
                    row.id === entry.id ? { ...row, name: value } : row
                  )
                )
              }
              width="100%"
              className="[&_input]:text-sm"
            />
            <TextInput
              label={t('settings:agents.environmentValueAria', {
                number: index + 1,
              })}
              isLabelHidden
              value={entry.value}
              placeholder={t('settings:agents.value')}
              onChange={(value) =>
                setEnvironment((rows) =>
                  rows.map((row) =>
                    row.id === entry.id ? { ...row, value: value } : row
                  )
                )
              }
              width="100%"
              className="[&_input]:text-sm"
            />
            <Button
              aria-label={t('settings:agents.environmentDeleteAria', {
                number: index + 1,
              })}
              className="h-8 w-8 p-0"
              disabled={environment.length === 1}
              type="button"
              variant="ghost"
              onClick={() =>
                setEnvironment((rows) =>
                  rows.filter((row) => row.id !== entry.id)
                )
              }
            >
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
      </fieldset>

      <fieldset className="space-y-3 rounded-md border border-border/70 bg-muted/10 p-3">
        <legend className="px-1 text-xs font-medium text-foreground">
          {t('settings:agents.customSkillsDeclaration')}
        </legend>
        <div className="flex items-start justify-between gap-3">
          <label className="space-y-1" htmlFor="custom-agent-shared-skills">
            <span className="block text-xs font-medium text-foreground">
              {t('settings:agents.customSkillsSharedStore')}
            </span>
          </label>
          <Switch
            id="custom-agent-shared-skills"
            aria-label={t('settings:agents.customSkillsSharedStore')}
            checked={skillsSharedStore}
            onCheckedChange={setSkillsSharedStore}
          />
        </div>
        <Field label={t('settings:agents.customSkillsDirectory')}>
          <TextInput
            label={t('settings:agents.customSkillsDirectory')}
            isLabelHidden
            value={skillsDirectory}
            placeholder="~/.my-agent/skills"
            onChange={setSkillsDirectory}
            width="100%"
            className="[&_input]:font-mono [&_input]:text-xs"
          />
        </Field>
      </fieldset>
        </>
      ) : null}

      <details className="rounded-md border border-border/70 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-foreground">
          {t('settings:agents.registryJsonAdvanced')}
        </summary>
        <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap break-all text-xs leading-5 text-muted-foreground">
          {JSON.stringify(JSON.parse(distributionJson), null, 2)}
        </pre>
      </details>

      <div className="flex justify-end gap-2">
        {onCancel ? (
          <Button
            className="h-8"
            disabled={loading}
            size="sm"
            type="button"
            variant="ghost"
            onClick={onCancel}
          >
            {t('common:cancel')}
          </Button>
        ) : null}
        <Button className="h-8" disabled={loading} size="sm" type="submit">
          {loading ? (
            <Loader2
              aria-hidden="true"
              className="mr-1.5 h-3.5 w-3.5 animate-spin"
            />
          ) : null}
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label
      className={`block space-y-1.5 text-xs font-medium text-foreground ${className ?? ''}`}
    >
      <span>{label}</span>
      {children}
    </label>
  );
}

function buildDistributionJson({
  kind,
  platform,
  packageName,
  archiveUrl,
  command,
  args,
  env,
  sha256,
  apiAdvisor,
}: {
  kind: UserAgentDistributionKind;
  platform: string;
  packageName: string;
  archiveUrl: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  sha256: string;
  apiAdvisor: ApiAdvisorFormState;
}): string {
  if (kind === 'local_cli') {
    return JSON.stringify({
      local_cli: {
        command: command.trim(),
        args,
        env,
      },
    });
  }
  if (kind === 'api_advisor') {
    const models = apiAdvisor.modelsText
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    const parsedMax = Number.parseInt(apiAdvisor.maxContextTokens.trim(), 10);
    return JSON.stringify({
      api_advisor: {
        protocol: apiAdvisor.protocol,
        base_url: apiAdvisor.baseUrl.trim(),
        ...(!apiAdvisor.useSavedApiKey || apiAdvisor.apiKey.trim()
          ? { api_key: apiAdvisor.apiKey.trim() }
          : {}),
        default_model: apiAdvisor.defaultModel.trim(),
        models,
        system_prompt: apiAdvisor.systemPrompt.trim() || null,
        max_context_tokens: Number.isFinite(parsedMax) && parsedMax >= 4096 ? parsedMax : 128000,
      },
    });
  }
  if (kind === 'binary') {
    return JSON.stringify({
      binary: {
        [platform]: {
          archive: archiveUrl.trim(),
          sha256: sha256.trim() || null,
          cmd: command.trim(),
          args,
          env,
        },
      },
    });
  }
  return JSON.stringify({
    [kind]: {
      package: packageName.trim(),
      args,
      env,
    },
  });
}

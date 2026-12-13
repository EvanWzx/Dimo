import { Loader2, RefreshCw, AlertCircle, CheckCircle2 } from 'lucide-react';
import { type Dispatch, type SetStateAction, useRef, useState } from 'react';
import type { AgentId, ApiAdvisorProtocol } from 'shared/types';

import { TextInput } from '@astryxdesign/core/TextInput';
import { AstryxSelect } from '@/components/ui/astryx-select';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  agentManagementApi,
  agentManagementErrorMessage,
} from '@/features/agent-management';

export type ApiAdvisorFormState = {
  protocol: ApiAdvisorProtocol;
  baseUrl: string;
  apiKey: string;
  useSavedApiKey: boolean;
  defaultModel: string;
  modelsText: string;
  systemPrompt: string;
  maxContextTokens: string;
};

export function ApiAdvisorDistributionSection({
  value,
  onChange,
  savedAgentId,
}: {
  value: ApiAdvisorFormState;
  onChange: Dispatch<SetStateAction<ApiAdvisorFormState>>;
  savedAgentId?: AgentId;
}) {
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [discoveredCount, setDiscoveredCount] = useState<number | null>(null);
  const [modelSearch, setModelSearch] = useState('');
  const [manualModel, setManualModel] = useState(false);
  const modelIds = [
    ...new Set(
      value.modelsText
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    ),
  ];
  const modelOptions = [
    ...new Set([...modelIds, value.defaultModel.trim()].filter(Boolean)),
  ]
    .filter((id) => id.toLowerCase().includes(modelSearch.toLowerCase()))
    .map((id) => ({ value: id, label: id }));
  const currentValue = useRef(value);
  currentValue.current = value;

  const updateConnection = (patch: Partial<ApiAdvisorFormState>) => {
    currentValue.current = { ...currentValue.current, ...patch };
    onChange((current) => ({ ...current, ...patch }));
    setProbeError(null);
    setDiscoveredCount(null);
  };

  const handleProbeModels = async () => {
    const { protocol, baseUrl, apiKey, useSavedApiKey } = value;
    const stillCurrent = () => {
      const current = currentValue.current;
      return (
        current.protocol === protocol &&
        current.baseUrl === baseUrl &&
        current.apiKey === apiKey &&
        current.useSavedApiKey === useSavedApiKey
      );
    };
    setProbing(true);
    setProbeError(null);
    setDiscoveredCount(null);
    try {
      const result = await agentManagementApi.probeApiAdvisorModels(
        {
          protocol,
          base_url: baseUrl.trim(),
          api_key: apiKey.trim(),
          default_model: null,
        },
        useSavedApiKey ? savedAgentId : undefined
      );
      if (!stillCurrent()) return;
      if (!result.reachable || result.models.length === 0) {
        setProbeError(
          result.diagnostic || '此端点未返回可选模型，仍可手动填写模型 ID。'
        );
        return;
      }
      setDiscoveredCount(result.models.length);
      setManualModel(false);
      setModelSearch('');
      onChange((current) => ({
        ...current,
        defaultModel: result.models.includes(current.defaultModel.trim())
          ? current.defaultModel.trim()
          : result.models[0],
        modelsText: result.models.join(', '),
      }));
    } catch (error) {
      if (stillCurrent())
        setProbeError(agentManagementErrorMessage(error, '模型拉取失败'));
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-xs leading-5 text-muted-foreground">
        <strong className="font-medium text-foreground">
          只读 Ask 顾问模式：
        </strong>
        无文件写入与命令执行能力，可在会话或群聊中被 @
        召唤并下拉切换模型；上下文由宿主 Dimo 在提问前与回答后智能压缩并支持{' '}
        <code className="font-mono">/compact</code>。
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1.5 text-xs font-medium text-foreground">
          <span>API 协议</span>
          <AstryxSelect
            ariaLabel="API 协议"
            value={value.protocol}
            options={[
              {
                value: 'open_ai_chat',
                label: 'OpenAI 兼容 (Chat Completions)',
              },
              {
                value: 'anthropic_messages',
                label: 'Anthropic (Messages API)',
              },
            ]}
            onChange={(next) =>
              updateConnection({
                protocol: next as ApiAdvisorProtocol,
                baseUrl:
                  value.baseUrl.trim() ||
                  (next === 'anthropic_messages'
                    ? 'https://api.anthropic.com'
                    : 'https://api.openai.com'),
              })
            }
          />
        </label>

        <label className="block space-y-1.5 text-xs font-medium text-foreground">
          <span>上下文窗口上限（Tokens）</span>
          <TextInput
            label="上下文窗口上限"
            isLabelHidden
            value={value.maxContextTokens}
            placeholder="128000"
            onChange={(next) => onChange({ ...value, maxContextTokens: next })}
            width="100%"
            className="[&_input]:font-mono [&_input]:text-xs"
          />
        </label>

        <label className="block space-y-1.5 text-xs font-medium text-foreground sm:col-span-2">
          <span>API Base URL</span>
          <TextInput
            label="API Base URL"
            isLabelHidden
            isRequired
            value={value.baseUrl}
            placeholder={
              value.protocol === 'anthropic_messages'
                ? 'https://api.anthropic.com'
                : 'https://api.openai.com'
            }
            onChange={(next) => updateConnection({ baseUrl: next })}
            width="100%"
            className="[&_input]:font-mono [&_input]:text-xs"
          />
        </label>

        <div className="block space-y-1.5 text-xs font-medium text-foreground sm:col-span-2">
          <span>API Key（可选，本地免密代理可留空）</span>
          <TextInput
            label="API Key"
            isLabelHidden
            type="password"
            value={value.apiKey}
            placeholder={
              value.useSavedApiKey ? '留空使用已保存的密钥' : 'sk-...'
            }
            onChange={(next) =>
              updateConnection({ apiKey: next, useSavedApiKey: false })
            }
            width="100%"
            className="[&_input]:font-mono [&_input]:text-xs"
          />
          {value.useSavedApiKey ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => updateConnection({ useSavedApiKey: false })}
            >
              清除已保存密钥
            </Button>
          ) : null}
        </div>

        <div className="flex items-end gap-2 sm:col-span-2">
          <div className="min-w-0 flex-1 space-y-1.5 text-xs font-medium text-foreground">
            <span>默认模型</span>
            {modelIds.length > 0 && !manualModel ? (
              <AstryxSelect
                ariaLabel="默认模型"
                value={value.defaultModel.trim()}
                options={modelOptions}
                onChange={(next) => onChange({ ...value, defaultModel: next })}
                onOpenChange={(open) => {
                  if (!open) setModelSearch('');
                }}
                renderPinnedTop={({ closeMenu }) => (
                  <div className="space-y-1 px-2 py-1">
                    <TextInput
                      label="搜索模型"
                      isLabelHidden
                      placeholder="搜索模型"
                      value={modelSearch}
                      onChange={setModelSearch}
                      width="100%"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setManualModel(true);
                        closeMenu();
                      }}
                    >
                      手动输入模型 ID
                    </Button>
                  </div>
                )}
              />
            ) : (
              <TextInput
                label="默认模型"
                isLabelHidden
                isRequired
                value={value.defaultModel}
                placeholder={
                  value.protocol === 'anthropic_messages'
                    ? 'claude-sonnet-4-5'
                    : 'gpt-4o'
                }
                onChange={(next) => onChange({ ...value, defaultModel: next })}
                width="100%"
                className="[&_input]:font-mono [&_input]:text-xs"
              />
            )}
          </div>
          <Button
            className="h-9 shrink-0"
            disabled={probing || !value.baseUrl.trim()}
            size="sm"
            type="button"
            variant="outline"
            onClick={() => void handleProbeModels()}
          >
            {probing ? (
              <Loader2
                aria-hidden="true"
                className="mr-1.5 h-3.5 w-3.5 animate-spin"
              />
            ) : (
              <RefreshCw aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />
            )}
            拉取模型清单
          </Button>
        </div>

        <label className="block space-y-1.5 text-xs font-medium text-foreground sm:col-span-2">
          <span>可选模型列表（逗号分隔，会话下拉可选）</span>
          <TextInput
            label="可选模型列表"
            isLabelHidden
            value={value.modelsText}
            placeholder="gpt-4o, o3, deepseek-reasoner"
            onChange={(next) => onChange({ ...value, modelsText: next })}
            width="100%"
            className="[&_input]:font-mono [&_input]:text-xs"
          />
        </label>
      </div>

      {discoveredCount !== null ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-success">
          <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
          <span>已获取 {discoveredCount} 个模型</span>
        </div>
      ) : null}

      {probeError ? (
        <div
          className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          role="alert"
        >
          <AlertCircle
            aria-hidden="true"
            className="mt-0.5 h-3.5 w-3.5 shrink-0"
          />
          <span>{probeError}</span>
        </div>
      ) : null}

      <label className="block space-y-1.5 text-xs font-medium text-foreground">
        <span>顾问角色设定 / System Prompt（可选）</span>
        <Textarea
          aria-label="顾问角色设定"
          className="min-h-20 resize-y border-input bg-[var(--surface-control)] text-xs leading-5"
          value={value.systemPrompt}
          placeholder="例如：你是资深系统架构顾问，专注从边界安全性、可演化性和复杂度权衡角度提出反方意见。"
          onChange={(event) =>
            onChange({ ...value, systemPrompt: event.target.value })
          }
        />
      </label>
    </div>
  );
}

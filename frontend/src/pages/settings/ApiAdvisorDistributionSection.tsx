import { Loader2, RefreshCw, AlertCircle, CheckCircle2 } from 'lucide-react';
import { useState } from 'react';
import type { ApiAdvisorProtocol } from 'shared/types';

import { TextInput } from '@astryxdesign/core/TextInput';
import { AstryxSelect } from '@/components/ui/astryx-select';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { agentManagementApi, agentManagementErrorMessage } from '@/features/agent-management';

export type ApiAdvisorFormState = {
  protocol: ApiAdvisorProtocol;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  modelsText: string;
  systemPrompt: string;
  maxContextTokens: string;
};

export function ApiAdvisorDistributionSection({
  value,
  onChange,
}: {
  value: ApiAdvisorFormState;
  onChange: (next: ApiAdvisorFormState) => void;
}) {
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [probeReachable, setProbeReachable] = useState<boolean | null>(null);

  const handleProbeModels = async () => {
    if (!value.baseUrl.trim()) {
      setProbeError('请先填写 API Base URL');
      return;
    }
    setProbing(true);
    setProbeError(null);
    try {
      const result = await agentManagementApi.probeApiAdvisorModels({
        protocol: value.protocol,
        base_url: value.baseUrl.trim(),
        api_key: value.apiKey.trim(),
        default_model: value.defaultModel.trim() || null,
      });
      setProbeReachable(result.reachable);
      setDiscoveredModels(result.models);
      if (result.models.length > 0) {
        const merged = Array.from(
          new Set([
            ...(value.defaultModel.trim() ? [value.defaultModel.trim()] : []),
            ...result.models,
          ])
        );
        onChange({
          ...value,
          defaultModel: value.defaultModel.trim() || result.models[0],
          modelsText: merged.join(', '),
        });
      }
      if (!result.reachable && result.diagnostic) {
        setProbeError(result.diagnostic);
      }
    } catch (error) {
      setProbeReachable(false);
      setProbeError(agentManagementErrorMessage(error, '模型拉取失败'));
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-xs leading-5 text-muted-foreground">
        <strong className="font-medium text-foreground">只读 Ask 顾问模式：</strong>
        无文件写入与命令执行能力，可在会话或群聊中被 @ 召唤并下拉切换模型；上下文由宿主 Dimo 在提问前与回答后智能压缩并支持{' '}
        <code className="font-mono">/compact</code>。
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1.5 text-xs font-medium text-foreground">
          <span>API 协议</span>
          <AstryxSelect
            ariaLabel="API 协议"
            value={value.protocol}
            options={[
              { value: 'open_ai_chat', label: 'OpenAI 兼容 (Chat Completions)' },
              {
                value: 'anthropic_messages',
                label: 'Anthropic (Messages API)',
              },
            ]}
            onChange={(next) =>
              onChange({
                ...value,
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
            onChange={(next) => onChange({ ...value, baseUrl: next })}
            width="100%"
            className="[&_input]:font-mono [&_input]:text-xs"
          />
        </label>

        <label className="block space-y-1.5 text-xs font-medium text-foreground sm:col-span-2">
          <span>API Key（可选，本地免密代理可留空）</span>
          <TextInput
            label="API Key"
            isLabelHidden
            type="password"
            value={value.apiKey}
            placeholder="sk-..."
            onChange={(next) => onChange({ ...value, apiKey: next })}
            width="100%"
            className="[&_input]:font-mono [&_input]:text-xs"
          />
        </label>

        <div className="flex items-end gap-2 sm:col-span-2">
          <label className="block flex-1 space-y-1.5 text-xs font-medium text-foreground">
            <span>默认模型</span>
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
          </label>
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

      {probeReachable ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
          <span>已获取 {discoveredModels.length} 个模型</span>
        </div>
      ) : null}

      {probeError ? (
        <div
          className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          role="alert"
        >
          <AlertCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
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

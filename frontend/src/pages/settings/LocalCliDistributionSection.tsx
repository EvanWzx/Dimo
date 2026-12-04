import { CheckCircle2, Loader2, Search, AlertCircle } from 'lucide-react';
import { useState } from 'react';
import type { LocalAcpCliProbeView } from 'shared/types';

import { TextInput } from '@astryxdesign/core/TextInput';
import { Button } from '@/components/ui/button';
import { agentManagementApi, agentManagementErrorMessage } from '@/features/agent-management';

type LocalCliDistributionSectionProps = {
  command: string;
  args: string[];
  env: Record<string, string>;
  onCommandChange: (next: string) => void;
  onProbeApplied: (patch: {
    resolvedPath: string;
    version?: string | null;
    agentIdSuggestion?: string;
    displayName?: string | null;
    args: string[];
  }) => void;
};

export function LocalCliDistributionSection({
  command,
  args,
  env,
  onCommandChange,
  onProbeApplied,
}: LocalCliDistributionSectionProps) {
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<LocalAcpCliProbeView | null>(
    null
  );

  const handleProbe = async () => {
    const trimmed = command.trim();
    if (!trimmed) {
      setProbeError('请先输入本地 CLI 命令名或可执行文件路径，例如 devin');
      return;
    }
    setProbing(true);
    setProbeError(null);
    try {
      const environment = Object.entries(env).map(([name, value]) => ({
        name,
        value,
      }));
      const result = await agentManagementApi.probeLocalAcpCli({
        command: trimmed,
        args,
        environment,
      });
      setProbeResult(result);
      onProbeApplied({
        resolvedPath: result.resolved_path,
        version: result.version,
        agentIdSuggestion: result.agent_id_suggestion,
        displayName: result.display_name,
        args: result.acp_args,
      });
    } catch (error) {
      setProbeResult(null);
      setProbeError(
        agentManagementErrorMessage(error, 'ACP 自动探测失败，请检查命令或路径')
      );
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-xs leading-5 text-muted-foreground">
        只需填入本地 CLI 命令名（如 <code className="font-mono">devin</code>）或完整路径（如{' '}
        <code className="font-mono">~/.local/bin/devin</code>），点击「自动探测 ACP」即可自动识别版本、ACP 参数与可用模型。
      </p>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="block flex-1 space-y-1.5 text-xs font-medium text-foreground">
          <span>本地 CLI 命令或路径</span>
          <TextInput
            label="本地 CLI 命令或路径"
            isLabelHidden
            isRequired
            value={command}
            placeholder="devin 或 ~/.local/bin/my-agent"
            onChange={onCommandChange}
            width="100%"
            className="[&_input]:font-mono [&_input]:text-xs"
          />
        </label>
        <Button
          className="h-9 shrink-0"
          disabled={probing || !command.trim()}
          size="sm"
          type="button"
          variant="outline"
          onClick={() => void handleProbe()}
        >
          {probing ? (
            <Loader2
              aria-hidden="true"
              className="mr-1.5 h-3.5 w-3.5 animate-spin"
            />
          ) : (
            <Search aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />
          )}
          自动探测 ACP
        </Button>
      </div>

      {probeError ? (
        <div
          className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          role="alert"
        >
          <AlertCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{probeError}</span>
        </div>
      ) : null}

      {probeResult ? (
        <div
          className="space-y-2 rounded-md border border-border/80 bg-muted/20 px-3 py-2.5 text-xs"
          data-testid="local-cli-probe-result"
        >
          <div className="flex flex-wrap items-center gap-2">
            {probeResult.acp_supported ? (
              <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                ACP 握手成功
                {probeResult.protocol_version
                  ? ` (v${probeResult.protocol_version})`
                  : ''}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                <AlertCircle aria-hidden="true" className="h-3.5 w-3.5" />
                已定位可执行文件，但 ACP 握手未响应
              </span>
            )}
            {probeResult.version ? (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                v{probeResult.version}
              </span>
            ) : null}
          </div>

          <div className="break-all font-mono text-[11px] text-muted-foreground">
            {probeResult.resolved_path}
            {probeResult.acp_args.length > 0
              ? ` ${probeResult.acp_args.join(' ')}`
              : ''}
          </div>

          {probeResult.modes.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground">模式：</span>
              {probeResult.modes.map((mode) => (
                <span
                  key={mode}
                  className="rounded border border-border px-1.5 py-0.5 font-mono text-[11px]"
                >
                  {mode}
                </span>
              ))}
            </div>
          ) : null}

          {probeResult.models.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground">
                模型（已探测 {probeResult.models.length} 个）：
              </span>
              {probeResult.models.slice(0, 6).map((model) => (
                <span
                  key={model}
                  className="rounded border border-border px-1.5 py-0.5 font-mono text-[11px]"
                >
                  {model}
                </span>
              ))}
              {probeResult.models.length > 6 ? (
                <span className="text-muted-foreground">
                  +{probeResult.models.length - 6}
                </span>
              ) : null}
            </div>
          ) : null}

          {probeResult.diagnostic ? (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              {probeResult.diagnostic}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

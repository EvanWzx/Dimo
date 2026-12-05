import { useCallback, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import {
  clampSplitRatio,
  OFFICE_SPLIT_RATIO_MAX,
  OFFICE_SPLIT_RATIO_MIN,
} from './officeSplit';

interface OfficeSplitHandleProps {
  ratio: number;
  onRatioChange: (ratio: number) => void;
  containerRef: RefObject<HTMLDivElement | null>;
}

const KEYBOARD_STEP = 0.05;

/**
 * Draggable horizontal divider between the topology canvas (top) and the
 * Gantt pane (bottom). Ratio is the canvas share of the split container
 * height, clamped to the locked 0.25..0.80 contract.
 */
export function OfficeSplitHandle({
  ratio,
  onRatioChange,
  containerRef,
}: OfficeSplitHandleProps) {
  const { t } = useTranslation('panels');
  const draggingRef = useRef(false);

  const ratioFromClientY = useCallback(
    (clientY: number): number | null => {
      const container = containerRef.current;
      if (!container) return null;
      const rect = container.getBoundingClientRect();
      if (rect.height <= 0) return null;
      return clampSplitRatio((clientY - rect.top) / rect.height);
    },
    [containerRef]
  );

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (draggingRef.current) return;
      draggingRef.current = true;

      const handleMove = (moveEvent: PointerEvent) => {
        const next = ratioFromClientY(moveEvent.clientY);
        if (next !== null) onRatioChange(next);
      };
      const handleUp = () => {
        draggingRef.current = false;
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleUp);
      };
      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', handleUp);

      const first = ratioFromClientY(event.clientY);
      if (first !== null) onRatioChange(first);
    },
    [onRatioChange, ratioFromClientY]
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        onRatioChange(clampSplitRatio(ratio - KEYBOARD_STEP));
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        onRatioChange(clampSplitRatio(ratio + KEYBOARD_STEP));
      }
    },
    [onRatioChange, ratio]
  );

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('offices.splitter.ariaLabel')}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={Math.round(OFFICE_SPLIT_RATIO_MIN * 100)}
      aria-valuemax={Math.round(OFFICE_SPLIT_RATIO_MAX * 100)}
      tabIndex={0}
      data-testid="office-split-handle"
      className={cn(
        'group relative z-10 flex h-2 shrink-0 cursor-row-resize items-center justify-center',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      )}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
    >
      <div className="h-px w-full bg-border transition-colors group-hover:bg-primary/50 group-focus-visible:bg-primary/50" />
      <div className="absolute h-1 w-10 rounded-full bg-border transition-colors group-hover:bg-primary/60 group-focus-visible:bg-primary/60" />
    </div>
  );
}

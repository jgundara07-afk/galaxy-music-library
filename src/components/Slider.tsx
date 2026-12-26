import * as RadixSlider from '@radix-ui/react-slider';
import { clsx } from 'clsx';

interface SliderProps {
  value: number;
  max: number;
  step?: number;
  min?: number;
  onValueChange: (value: number) => void;
  onValueCommit?: (value: number) => void;
  ariaLabel: string;
  ariaValueText?: string;
  className?: string;
  disabled?: boolean;
  testId?: string;
}

export function Slider({
  value,
  max,
  step = 1,
  min = 0,
  onValueChange,
  onValueCommit,
  ariaLabel,
  ariaValueText,
  className,
  disabled,
  testId,
}: SliderProps) {
  const safeMax = Math.max(max, min + step);
  const clamped = Math.min(safeMax, Math.max(min, Number.isFinite(value) ? value : min));
  return (
    <RadixSlider.Root
      className={clsx('slider-root', className)}
      value={[clamped]}
      min={min}
      max={safeMax}
      step={step}
      disabled={disabled}
      onValueChange={(values) => onValueChange(values[0] ?? min)}
      onValueCommit={(values) => onValueCommit?.(values[0] ?? min)}
      data-testid={testId}
    >
      <RadixSlider.Track className="slider-track">
        <RadixSlider.Range className="slider-range" />
      </RadixSlider.Track>
      <RadixSlider.Thumb
        className="slider-thumb"
        aria-label={ariaLabel}
        aria-valuetext={ariaValueText}
        data-testid={testId ? `${testId}-thumb` : undefined}
      />
    </RadixSlider.Root>
  );
}

import { Select } from "./Select";

/** 기존 숫자 컨트롤의 범위와 간격을 그대로 유지한다. */
export function NumberSelect({ min, max, step = 1, value, onChange, ariaLabel, disabled }: {
  min: number; max: number; step?: number; value: number;
  onChange: (value: number) => void; ariaLabel: string; disabled?: boolean;
}) {
  const items = Array.from({ length: Math.floor((max - min) / step + 1e-8) + 1 }, (_, index) => {
    const value = String(Number((min + index * step).toFixed(8)));
    return { value, label: value };
  });
  return <Select items={items} value={String(value)} ariaLabel={ariaLabel} disabled={disabled}
    onChange={next => onChange(Number(next))} />;
}

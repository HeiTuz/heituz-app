import { Children, isValidElement, type ReactNode } from "react";

export type SelectItem<V extends string> = {
  value: V;
  label: ReactNode;
  sub?: ReactNode;
  disabled?: boolean;
  title?: string;
  stacked?: boolean;
  /** Plain-text used for keyboard typeahead when `label` is not a string. */
  searchText?: string;
};

export type SelectGroup<V extends string> = {
  label?: ReactNode;
  items: ReadonlyArray<SelectItem<V>>;
};

type Props<V extends string> = {
  items?: ReadonlyArray<SelectItem<V>>;
  /** Grouped options with header rows; takes precedence over `items`. */
  groups?: ReadonlyArray<SelectGroup<V>>;
  value: V;
  onChange: (v: V) => void;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  className?: string;
  id?: string;
  disabled?: boolean;
  /** 기존 호출부 호환. native select는 별도 portal/trigger를 쓰지 않는다. */
  portal?: boolean;
  triggerLabel?: ReactNode;
  triggerSub?: ReactNode;
  /** 현재 값이 목록에 없을 때 보여 주는 선택 안내. */
  placeholder?: ReactNode;
  title?: string;
};

function optionText(node: ReactNode): string {
  return Children.toArray(node).map((child) => {
    if (typeof child === "string" || typeof child === "number") return String(child);
    return isValidElement<{ children?: ReactNode }>(child) ? optionText(child.props.children) : "";
  }).join("");
}

/** 값은 현재 활성 옵션에 속할 때만 전달한다. 브라우저 기본 키보드 조작을 사용한다. */
export function Select<V extends string>({ items, groups, value, onChange, ariaLabel,
  ariaDescribedBy, className, id, disabled, placeholder, title }: Props<V>) {
  const rendered = groups?.length ? groups.filter(group => group.items.length > 0) : [{ items: items ?? [] }];
  const flat = rendered.flatMap(group => [...group.items]);
  const selected = flat.find(item => item.value === value);
  const valid = selected !== undefined;
  return (
    <div className={`ctl-select${className ? ` ${className}` : ""}`}>
      <select id={id} className="ctl-select__trigger" value={valid ? value : ""}
        aria-label={ariaLabel} aria-describedby={ariaDescribedBy}
        disabled={disabled || !flat.some(item => !item.disabled)} title={title}
        onChange={event => {
          const item = flat.find(candidate => candidate.value === event.target.value);
          if (!disabled && item && !item.disabled) onChange(item.value);
        }}>
        {!valid ? <option value="" disabled>{optionText(placeholder) || "—"}</option> : null}
        {rendered.map((group, index) => {
          const options = group.items.map(item => <option key={item.value} value={item.value}
            disabled={item.disabled} title={item.title}>
            {optionText(item.label)}{item.sub ? ` · ${optionText(item.sub)}` : ""}
          </option>);
          return group.label ? <optgroup key={index} label={optionText(group.label)}>{options}</optgroup> : options;
        })}
      </select>
    </div>
  );
}

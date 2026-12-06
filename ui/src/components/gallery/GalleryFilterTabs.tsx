import { Select } from "../controls/Select";

export type GalleryFilterTab<T extends string> = {
  value: T;
  label: string;
  disabled?: boolean;
};

/** Filter values share the same native dropdown and keyboard behavior as settings. */
export function GalleryFilterTabs<T extends string>({ className, ariaLabel, tabs, value, onChange }: {
  className: string; ariaLabel: string; tabs: GalleryFilterTab<T>[]; value: T; onChange: (next: T) => void;
}) {
  return <Select className={className} ariaLabel={ariaLabel} items={tabs} value={value} onChange={onChange} />;
}

import { MenuIcon as SharedMenuIcon } from "../icons/MenuIcons";
import { PhosphorIcon } from "../icons/PhosphorIcon";

type IconProps = {
  size?: number;
};

export function PlusIcon(props: IconProps) {
  return <SharedMenuIcon name="plus" {...props} />;
}

export function SearchIcon(props: IconProps) {
  return <PhosphorIcon name="magnifying-glass" size={props.size} />;
}

export function ImageIcon(props: IconProps) {
  return <PhosphorIcon name="image" size={props.size} />;
}

export function CloseIcon(props: IconProps) {
  return <SharedMenuIcon name="close" {...props} />;
}

export function SendIcon(props: IconProps) {
  return <PhosphorIcon name="paper-plane-right" size={props.size} />;
}

export function PaperclipIcon(props: IconProps) {
  return <PhosphorIcon name="paperclip" size={props.size} />;
}

export function MenuIcon(props: IconProps) {
  return <PhosphorIcon name="list" size={props.size} />;
}

export function ChevronDownIcon(props: IconProps) {
  return <SharedMenuIcon name="chevronDown" {...props} />;
}

export function ChevronLeftIcon(props: IconProps) {
  return <SharedMenuIcon name="chevronLeft" {...props} />;
}

export function ChevronRightIcon(props: IconProps) {
  return <SharedMenuIcon name="chevronRight" {...props} />;
}

export function SettingsIcon(props: IconProps) {
  return <SharedMenuIcon name="settings" {...props} />;
}

export function MoreIcon(props: IconProps) {
  return <SharedMenuIcon name="more" {...props} />;
}

import { Children, isValidElement, type ReactNode } from "react";

/** The text a node reads as, for the places astryx and the native `<option>` take a string where the app has a ReactNode label. */
export function plainText(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) => {
      if (typeof child === "string" || typeof child === "number") return String(child);
      return isValidElement<{ children?: ReactNode }>(child) ? plainText(child.props.children) : "";
    })
    .join("");
}

import type { ChangeEvent } from "react";
import { TextInput as AstryxTextInput, type TextInputProps as AstryxTextInputProps } from "@astryxdesign/core/TextInput";
import { TextArea as AstryxTextArea, type TextAreaProps as AstryxTextAreaProps } from "@astryxdesign/core/TextArea";
import { NumberInput as AstryxNumberInput, type NumberInputProps as AstryxNumberInputProps } from "@astryxdesign/core/NumberInput";

/**
 * Text entry on the astryx fields. Screens import these, never astryx. What the wrappers change:
 * - `className` is the field's outer box (astryx drops `className` on inputs and takes `containerClassName` and `controlClassName`): it becomes
 *   `containerClassName`, and `controlClassName` still reaches the control box.
 * - `onChange` takes the change event, as the app's `<input onChange={(e) => setX(e.target.value)}>` does. astryx calls `(value, event)`; the wrapper
 *   hands over the event, and `onValueChange` is there for the plain string. (NumberInput has no event: its `onChange` gets the number.)
 * - `disabled`, `readOnly`, `autoFocus` and `spellCheck` are the HTML names for astryx's `isDisabled`, `isReadOnly`, `hasAutoFocus` and `hasSpellCheck`
 *   (the astryx names still pass).
 * - `id` and `data-testid` land on the native `<input>` (or `<textarea>`), so `#id`, `getByTestId` and `getByLabelText` keep working.
 * - `label` is the accessible name and is required; `isLabelHidden` keeps it off the screen.
 * What astryx does that a test must know:
 * - a disabled field is `aria-disabled="true"` and `readOnly`, not the `disabled` attribute.
 * - NumberInput always renders an empty `<div role="alert" aria-live="assertive">` (its status announcement). Do not count `role="alert"` on a page
 *   that holds a NumberInput; scope the query.
 * The prompt composer does not use these: its mention mirror depends on the textarea's own CSSOM.
 */
type Owned = "onChange" | "changeAction" | "isDisabled" | "isReadOnly" | "containerXstyle" | "controlXstyle" | "containerClassName";

type TextOwn = { className?: string; disabled?: boolean; readOnly?: boolean; autoFocus?: boolean; spellCheck?: boolean };

export type TextInputProps = Omit<AstryxTextInputProps, Owned> & TextOwn & {
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
  onValueChange?: (value: string) => void;
};

export function TextInput({ className, disabled, readOnly, autoFocus, spellCheck, onChange, onValueChange, ...rest }: TextInputProps) {
  return (
    <AstryxTextInput
      hasAutoFocus={autoFocus}
      hasSpellCheck={spellCheck}
      {...rest}
      containerClassName={className}
      isDisabled={disabled}
      isReadOnly={readOnly}
      onChange={(value, event) => { onValueChange?.(value); onChange?.(event); }}
    />
  );
}

export type TextAreaProps = Omit<AstryxTextAreaProps, Owned> & TextOwn & {
  onChange?: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  onValueChange?: (value: string) => void;
};

export function TextArea({ className, disabled, readOnly, autoFocus, spellCheck, onChange, onValueChange, ...rest }: TextAreaProps) {
  return (
    <AstryxTextArea
      hasAutoFocus={autoFocus}
      hasSpellCheck={spellCheck}
      {...rest}
      containerClassName={className}
      isDisabled={disabled}
      isReadOnly={readOnly}
      onChange={(value, event) => { onValueChange?.(value); onChange?.(event); }}
    />
  );
}

type NumberCommon = Omit<AstryxNumberInputProps, Owned | "hasClear"> & Omit<TextOwn, "spellCheck">;

/** `onChange` gets the number; with `hasClear` it can also get null (the field was cleared). */
export type NumberInputProps =
  | (NumberCommon & { hasClear?: false; onChange: (value: number) => void })
  | (NumberCommon & { hasClear: true; onChange: (value: number | null) => void });

export function NumberInput({ className, disabled, readOnly, autoFocus, ...rest }: NumberInputProps) {
  return <AstryxNumberInput hasAutoFocus={autoFocus} {...(rest as AstryxNumberInputProps)} containerClassName={className} isDisabled={disabled} isReadOnly={readOnly} />;
}

/** astryx's label wrapper for a control the app draws itself (the native Select, a custom input): `inputID` is that control's id. Re-exported as it is. */
export { Field } from "@astryxdesign/core/Field";
export type { FieldProps } from "@astryxdesign/core/Field";

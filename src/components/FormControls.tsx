import type { InputHTMLAttributes, ReactNode, Ref } from 'react';
import { ChevronDown } from './Icons';

/** What is wrong in a form, and in which field; without a field it is the whole form. */
export interface FieldProblem<F extends string> {
  field?: F;
  message: string;
}

/** The label over a control and, once something is wrong with it, the message under it. */
function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id} className="label">
        {label}
      </label>
      {children}
      {error && <FormError id={`${id}-error`}>{error}</FormError>}
    </div>
  );
}

function validity(id: string, error?: string | null) {
  return error
    ? ({ 'aria-invalid': true, 'aria-describedby': `${id}-error` } as const)
    : ({ 'aria-invalid': false } as const);
}

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<SelectOption>;
  /** What the field says while nothing is chosen. */
  empty: string;
  /** `empty` is an answer of its own, such as “Nobody”, and not a hint. */
  emptyIsAnswer?: boolean;
  error?: string | null;
  disabled?: boolean;
  autoFocus?: boolean;
}

export function SelectField({
  id,
  label,
  value,
  onChange,
  options,
  empty,
  emptyIsAnswer = false,
  error,
  disabled = false,
  autoFocus,
}: SelectFieldProps) {
  return (
    <Field id={id} label={label} error={error}>
      <span className="select">
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          className="field"
          data-hint={value === '' && !emptyIsAnswer}
          autoFocus={autoFocus}
          {...validity(id, error)}
        >
          <option value="">{empty}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <ChevronDown />
      </span>
    </Field>
  );
}

interface TextFieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'value' | 'onChange'> {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  ref?: Ref<HTMLInputElement>;
}

export function TextField({
  id,
  label,
  value,
  onChange,
  error,
  children,
  className = 'field',
  ...input
}: TextFieldProps) {
  return (
    <Field id={id} label={label} error={error}>
      <input
        type="text"
        autoComplete="off"
        {...input}
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={className}
        {...validity(id, error)}
      />
      {children}
    </Field>
  );
}

export function AmountField(props: TextFieldProps) {
  return <TextField inputMode="decimal" placeholder="$0" className="field num" {...props} />;
}

export function FormError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="text-[0.8125rem] font-medium leading-[1.125rem] text-red" role="alert">
      {children}
    </p>
  );
}

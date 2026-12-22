import { useEffect, useRef, type InputHTMLAttributes, type ReactNode } from 'react'
import {
  TextField, TextArea, SearchField, Picker, PickerItem,
  type TextFieldRef
} from '@react-spectrum/s2'

type NativeConstraints = Pick<InputHTMLAttributes<HTMLInputElement>,
  'type' | 'name' | 'required' | 'disabled' | 'readOnly' | 'autoFocus' | 'autoComplete' |
  'placeholder' | 'pattern' | 'maxLength' | 'minLength' | 'min' | 'max' | 'step'>

interface FieldProps extends NativeConstraints {
  label: ReactNode
  className?: string
  value?: string | number
  defaultValue?: string | number
  onChange?: (value: string) => void
  multiline?: boolean
  rows?: number
}

export function Field({ label, className, value, defaultValue, required, disabled, readOnly, multiline, rows,
  min, max, step, type, ...props }: FieldProps) {
  const input = useRef<TextFieldRef<HTMLInputElement>>(null)
  const textarea = useRef<TextFieldRef<HTMLTextAreaElement>>(null)
  useEffect(() => {
    const element = multiline ? textarea.current?.getInputElement() : input.current?.getInputElement()
    if (!element) return
    // Spectrum TextField supports native input types; retain existing HTML number/date constraints.
    for (const [name, constraint] of Object.entries({ min, max, step, rows })) {
      if (constraint === undefined) element.removeAttribute(name)
      else element.setAttribute(name, String(constraint))
    }
  }, [min, max, step, rows, multiline, type])
  const shared = {
    ...props, label, isRequired: required, isDisabled: disabled, isReadOnly: readOnly,
    value: value === undefined ? undefined : String(value),
    defaultValue: defaultValue === undefined ? undefined : String(defaultValue),
    UNSAFE_style: { width: '100%', minWidth: 0 }
  }
  return <div className={`pm-field ${className ?? ''}`}>
    {multiline ? <TextArea {...shared} ref={textarea} />
      : type === 'search' ? <SearchField {...shared} />
        : <TextField {...shared} type={type} ref={input} />}
  </div>
}

const emptyOption = '__spectrum_store_default__'
const optionKey = (value: string) => value === '' ? emptyOption : value

export function Select({ label, className, value, defaultValue, onChange, disabled, required, name, children }: {
  label: ReactNode; className?: string; value?: string; defaultValue?: string
  onChange?: (value: string) => void; disabled?: boolean; required?: boolean
  name?: string; children: ReactNode
}) {
  return <div className={`pm-field ${className ?? ''}`}><Picker
    label={label} name={name} isDisabled={disabled} isRequired={required}
    selectedKey={value === undefined ? undefined : optionKey(value)}
    defaultSelectedKey={defaultValue === undefined ? undefined : optionKey(defaultValue)}
    onSelectionChange={key => {
      if (key !== null) onChange?.(key === emptyOption ? '' : String(key))
    }}
    UNSAFE_style={{ width: '100%', minWidth: 0 }}>
    {children}
  </Picker></div>
}

export function Choice({ value, children }: { value: string; children: ReactNode }) {
  return <PickerItem id={optionKey(value)}>{children}</PickerItem>
}

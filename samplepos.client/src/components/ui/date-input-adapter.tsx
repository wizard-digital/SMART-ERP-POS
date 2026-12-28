import React, { useState } from 'react';
import { DatePicker, DateTimePicker } from './date-picker';
import { datePickerBoundary } from '@/utils/businessDate';

/** Routes generic input components to the global shared date picker. */
export function DateInputAdapter(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const [internal, setInternal] = useState(String(props.defaultValue ?? ''));
  const value = props.value !== undefined && props.value !== null ? String(props.value) : internal;

  const change = (next: string) => {
    if (props.value === undefined) setInternal(next);
    const target = { value: next, name: props.name ?? '', id: props.id ?? '', type: props.type ?? 'date' };
    const event = {
      target,
      currentTarget: target,
      type: 'change',
      preventDefault() {},
      stopPropagation() {},
      persist() {},
    } as unknown as React.ChangeEvent<HTMLInputElement>;
    props.onChange?.(event);
  };

  if (props.type === 'datetime-local') {
    return (
      <DateTimePicker
        id={props.id}
        name={props.name}
        value={value}
        onChange={change}
        disabled={props.disabled || props.readOnly}
        className={props.className}
        aria-label={props['aria-label']}
      />
    );
  }

  return (
    <DatePicker
      id={props.id}
      name={props.name}
      value={value}
      onChange={change}
      disabled={props.disabled || props.readOnly}
      required={props.required}
      enforceRequired={props.required}
      minDate={datePickerBoundary(props.min == null ? undefined : String(props.min))}
      maxDate={datePickerBoundary(props.max == null ? undefined : String(props.max))}
      placeholder={props.placeholder || 'Pick a date'}
      aria-label={props['aria-label']}
      autoFocus={props.autoFocus}
      title={props.title}
      className={props.className}
      onTriggerKeyDown={(event) => {
        props.onKeyDown?.(event as unknown as React.KeyboardEvent<HTMLInputElement>);
      }}
    />
  );
}

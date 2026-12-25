import { type ComponentProps, type ReactNode } from 'react'
import { type Control, type FieldPath, type FieldValues } from 'react-hook-form'
import { nowLocalInput } from '../lib/datetime'
import { Button } from '../ui/button'
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '../ui/form'
import { Input } from '../ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select'
import { Switch } from '../ui/switch'
import { Textarea } from '../ui/textarea'
import { MultiSelect } from './multi-select'
import { PasswordInput } from './password-input'

export type Option = { value: string; label: string }

export type FieldProps<In extends FieldValues, Out> = {
  control: Control<In, unknown, Out>
  name: FieldPath<In>
  label: string
  description?: ReactNode
  disabled?: boolean
}

export type TextFieldProps<In extends FieldValues, Out> = FieldProps<
  In,
  Out
> & {
  placeholder?: string
  type?: 'text' | 'email' | 'password' | 'datetime-local'
  autoComplete?: string
  inputMode?: ComponentProps<typeof Input>['inputMode']
  inputClassName?: string
  suffix?: string
  showNowButton?: boolean
}

export function TextField<In extends FieldValues, Out>({
  control,
  name,
  label,
  description,
  disabled,
  placeholder,
  type = 'text',
  autoComplete = 'off',
  inputMode,
  inputClassName,
  suffix,
  showNowButton = true,
}: TextFieldProps<In, Out>) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className='content-start'>
          <FormLabel>{label}</FormLabel>
          <div className='flex items-center gap-2'>
            <FormControl>
              <Input
                {...field}
                type={type}
                step={type === 'datetime-local' ? 1 : undefined}
                value={field.value ?? ''}
                disabled={disabled}
                placeholder={placeholder}
                autoComplete={autoComplete}
                inputMode={inputMode}
                className={inputClassName}
              />
            </FormControl>
            {type === 'datetime-local' && showNowButton && !disabled && (
              <Button
                type='button'
                variant='outline'
                size='sm'
                onClick={() => field.onChange(nowLocalInput())}
              >
                此刻
              </Button>
            )}
            {suffix && (
              <span className='shrink-0 text-sm text-muted-foreground'>
                {suffix}
              </span>
            )}
          </div>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

export function PasswordField<In extends FieldValues, Out>({
  control,
  name,
  label,
  description,
  disabled,
  autoComplete = 'off',
  placeholder,
  inputClassName,
}: FieldProps<In, Out> & {
  autoComplete?: string
  placeholder?: string
  inputClassName?: string
}) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className='content-start'>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <PasswordInput
              {...field}
              disabled={disabled}
              autoComplete={autoComplete}
              placeholder={placeholder}
              inputClassName={inputClassName}
            />
          </FormControl>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

export function NumberField<In extends FieldValues, Out>({
  control,
  name,
  label,
  description,
  disabled,
  step = 1,
}: FieldProps<In, Out> & { step?: number | 'any' }) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className='content-start'>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input
              {...field}
              type='number'
              step={step}
              disabled={disabled}
              value={field.value ?? ''}
              onChange={(event) =>
                field.onChange(
                  event.target.value === ''
                    ? undefined
                    : Number(event.target.value)
                )
              }
            />
          </FormControl>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

export function TextareaField<In extends FieldValues, Out>({
  control,
  name,
  label,
  description,
  disabled,
  rows = 3,
  code = false,
}: FieldProps<In, Out> & { rows?: number; code?: boolean }) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className='content-start'>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Textarea
              {...field}
              rows={rows}
              disabled={disabled}
              spellCheck={!code}
              className={code ? 'max-h-80 font-mono text-xs' : undefined}
            />
          </FormControl>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

export function SelectField<In extends FieldValues, Out>({
  control,
  name,
  label,
  description,
  disabled,
  options,
}: FieldProps<In, Out> & { options: readonly Option[] }) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className='content-start'>
          <FormLabel>{label}</FormLabel>
          <Select
            value={field.value}
            onValueChange={field.onChange}
            disabled={disabled}
          >
            <FormControl>
              <SelectTrigger className='w-full'>
                <SelectValue placeholder='请选择' />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

export function SwitchField<In extends FieldValues, Out>({
  control,
  name,
  label,
  description,
  disabled,
}: FieldProps<In, Out>) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className='flex items-center justify-between gap-4 rounded-md border p-3'>
          <div className='space-y-1'>
            <FormLabel>{label}</FormLabel>
            {description && <FormDescription>{description}</FormDescription>}
            <FormMessage />
          </div>
          <FormControl>
            <Switch
              checked={field.value}
              onCheckedChange={field.onChange}
              disabled={disabled}
            />
          </FormControl>
        </FormItem>
      )}
    />
  )
}

export function MultiSelectField<In extends FieldValues, Out>({
  control,
  name,
  label,
  description,
  disabled,
  options,
  allowCustom,
}: FieldProps<In, Out> & {
  options: readonly Option[]
  allowCustom?: boolean
}) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className='content-start'>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <MultiSelect
              value={field.value}
              onChange={field.onChange}
              options={options}
              disabled={disabled}
              allowCustom={allowCustom}
            />
          </FormControl>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

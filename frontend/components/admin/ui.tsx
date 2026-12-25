'use client';

import { useEffect, useId, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ExternalLink as ExternalLinkIcon, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import type { UserRef } from '@/types/admin';
import { isDate } from './hooks';
import { useCanOpen } from './permissions';
import { NO_VALUE, humanize, toHttpUrl } from './format';

export function PageHeader({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h2 className="break-words text-2xl font-bold tracking-tight">
          {title}
        </h2>
        {description && (
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {children && (
        <div className="flex flex-wrap items-center gap-2">{children}</div>
      )}
    </div>
  );
}

export function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="min-w-0 rounded-lg border border-border bg-card p-4 shadow-sm sm:p-6"
    >
      <h3 id={id} className="mb-4 font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

export function StatTile({
  label,
  value,
  detail,
  href,
}: {
  label: string;
  value: string;
  detail?: string;
  href?: string;
}) {
  const canOpen = useCanOpen();
  return (
    <div className="relative rounded-lg border border-border bg-card p-4 shadow-sm focus-within:ring-2 focus-within:ring-primary">
      <p className="text-sm text-muted-foreground">
        {href && canOpen(href) ? (
          <Link
            href={href}
            className="underline-offset-4 outline-none after:absolute after:inset-0 hover:underline"
          >
            {label}
          </Link>
        ) : (
          label
        )}
      </p>
      <p className="mt-1 break-words text-2xl font-bold">{value}</p>
      {detail && <p className="mt-1 text-xs text-muted-foreground">{detail}</p>}
    </div>
  );
}

/** Label and value pairs */
export function Details({
  items,
}: {
  items: Array<[label: string, value: ReactNode]>;
}) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="break-words font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const TONES = {
  neutral: 'border-border bg-muted text-foreground',
  good: 'border-green-300 bg-green-50 text-green-800 dark:border-green-900 dark:bg-green-950/40 dark:text-green-300',
  warning:
    'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200',
  bad: 'border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300',
};
export type Tone = keyof typeof TONES;

/** The state is always spelled out; the colour only repeats it */
export function StatusBadge({
  tone = 'neutral',
  children,
}: {
  tone?: Tone;
  children: ReactNode;
}) {
  return (
    <Badge variant="outline" className={cn('whitespace-nowrap', TONES[tone])}>
      {children}
    </Badge>
  );
}

/** One line of user-supplied text. The full value stays readable for everyone. */
export function Truncated({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <span className={cn('block max-w-xs truncate', className)} title={text}>
      {text}
    </span>
  );
}

/** A stored URL: a link if it is http(s), plain text otherwise */
export function ExternalUrl({
  url,
  label = url,
}: {
  url: string;
  label?: string;
}) {
  const href = toHttpUrl(url);
  if (!href) return <Truncated text={url} />;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={url}
      className="inline-flex max-w-xs items-center gap-1 text-orange-700 underline-offset-4 hover:underline dark:text-orange-400"
    >
      <span className="truncate">{label}</span>
      <ExternalLinkIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

export const textLinkClass =
  'text-orange-700 underline-offset-4 hover:underline dark:text-orange-400';

export function UserCell({
  user,
  missing = 'Deleted account',
}: {
  user: UserRef | null | undefined;
  missing?: string;
}) {
  const canOpen = useCanOpen();
  if (!user) return <span className="text-muted-foreground">{missing}</span>;
  const href = `/admin/users/${encodeURIComponent(user._id)}`;
  const name = (
    <Truncated text={user.name || NO_VALUE} className="max-w-[12rem]" />
  );
  return (
    <div className="min-w-0">
      {canOpen(href) ? (
        <Link href={href} className={textLinkClass}>
          {name}
        </Link>
      ) : (
        name
      )}
      <Truncated
        text={user.email}
        className="max-w-[12rem] text-xs text-muted-foreground"
      />
    </div>
  );
}

// ==================== Form controls ====================

export const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-sm hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50';

export const textareaClass =
  'w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm placeholder:text-muted-foreground hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50';

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  anyLabel,
  optionLabel = humanize,
  disabled,
}: {
  label: string;
  value: T | '';
  options: readonly T[];
  onChange: (value: T | '') => void;
  /** Adds an empty option with this text */
  anyLabel?: string;
  optionLabel?: (value: T) => string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={event => onChange(event.target.value as T | '')}
        className={selectClass}
      >
        {anyLabel !== undefined && <option value="">{anyLabel}</option>}
        {options.map(option => (
          <option key={option} value={option}>
            {optionLabel(option)}
          </option>
        ))}
      </select>
    </div>
  );
}

export function TextAreaField({
  label,
  value,
  onChange,
  maxLength,
  required,
  disabled,
  rows = 3,
  hint,
  error,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  required?: boolean;
  disabled?: boolean;
  rows?: number;
  hint?: string;
  error?: string;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {label}
        {!required && (
          <span className="font-normal text-muted-foreground"> (optional)</span>
        )}
      </Label>
      <textarea
        id={id}
        value={value}
        rows={rows}
        maxLength={maxLength}
        required={required}
        disabled={disabled}
        aria-invalid={error !== undefined}
        aria-describedby={`${id}-hint`}
        onChange={event => onChange(event.target.value)}
        className={textareaClass}
      />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {error && (
          <span className="text-red-600 dark:text-red-400">{error} </span>
        )}
        {hint && `${hint} `}
        {value.length}/{maxLength} characters
      </p>
    </div>
  );
}

const SEARCH_DELAY_MS = 350;

/** Text filter that reports the text once typing pauses */
export function SearchField({
  label,
  value,
  onSearch,
  placeholder,
  maxLength = 100,
}: {
  label: string;
  value: string;
  onSearch: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [reported, setReported] = useState(value);
  const [previous, setPrevious] = useState(value);

  // Follow outside changes (back button, "Clear filters"), but not the echo of
  // our own report: the user may have typed on since
  if (value !== previous) {
    setPrevious(value);
    if (value !== reported) {
      setDraft(value);
      setReported(value);
    }
  }

  useEffect(() => {
    const text = draft.trim();
    if (text === reported) return undefined;
    const timer = setTimeout(() => {
      setReported(text);
      onSearch(text);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draft, reported, onSearch]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="search"
        value={draft}
        maxLength={maxLength}
        placeholder={placeholder}
        autoComplete="off"
        onChange={event => setDraft(event.target.value)}
      />
    </div>
  );
}

/** Date filter that reports complete dates only, not the ones passed while typing */
export function DateField({
  label,
  value,
  onChange,
  min,
  max,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [previous, setPrevious] = useState(value);
  if (value !== previous) {
    setPrevious(value);
    setDraft(value);
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="date"
        value={draft}
        min={min || undefined}
        max={max || undefined}
        onChange={event => {
          const next = event.target.value;
          setDraft(next);
          if (next === '' || isDate(next)) onChange(next);
        }}
        // Never leave a date on display that is not the one in effect
        onBlur={() => setDraft(value)}
      />
    </div>
  );
}

/** A filter set by following a link, such as "links of this user" */
export function FilterChip({
  label,
  onRemove,
}: {
  label: string;
  onRemove: () => void;
}) {
  return (
    <div className="flex w-fit max-w-full items-center gap-1 rounded-md border border-border bg-muted py-0.5 pl-3 pr-1 text-sm">
      <span className="truncate">{label}</span>
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7"
        onClick={onRemove}
        aria-label={`Remove filter: ${label}`}
      >
        <X />
      </Button>
    </div>
  );
}

import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function Icon({ name, className }: { name: string; className?: string }) {
  return (
    <span aria-hidden className={cx('material-symbols-outlined', className)}>
      {name}
    </span>
  );
}

/* ---------- Button ---------- */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'soft';
const buttonStyles: Record<ButtonVariant, string> = {
  primary:
    'text-white bg-gradient-to-r from-primary-container via-bb-blue-bright to-secondary-container shadow-lg shadow-primary-container/25 hover:brightness-110 active:translate-y-0.5',
  secondary: 'bg-surface-container-high hover:bg-surface-bright text-on-surface shadow-sm',
  ghost: 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container',
  soft: 'bg-primary-container/20 hover:bg-primary-container text-primary hover:text-white',
};

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  icon?: string;
  iconRight?: string;
  size?: 'sm' | 'md' | 'lg';
};

export function Button({ variant = 'secondary', icon, iconRight, size = 'md', className, children, ...rest }: ButtonProps) {
  const sizes = { sm: 'px-2.5 py-1 rounded', md: 'px-3.5 py-1.5 rounded-lg', lg: 'w-full py-3 px-5 rounded-lg' };
  return (
    <button
      className={cx(
        'inline-flex items-center justify-center gap-1.5 font-label-ui text-label-ui transition-all disabled:opacity-60 disabled:pointer-events-none',
        sizes[size],
        buttonStyles[variant],
        className,
      )}
      {...rest}
    >
      {icon && <Icon name={icon} className="text-base" />}
      {children}
      {iconRight && <Icon name={iconRight} className="text-[18px]" />}
    </button>
  );
}

/* ---------- Input ---------- */

type InputProps = InputHTMLAttributes<HTMLInputElement> & { label: string; icon?: string; trailing?: ReactNode; labelAside?: ReactNode; error?: string };

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ label, icon, trailing, labelAside, error, id, className, ...rest }, ref) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <label className="block font-label-ui text-label-ui text-on-surface-variant" htmlFor={id}>
          {label}
          {rest.required && <span className="text-bb-blue-bright"> *</span>}
        </label>
        {labelAside}
      </div>
      <div className="relative group">
        {icon && (
          <Icon
            name={icon}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 text-outline group-focus-within:text-secondary text-[20px] transition-colors"
          />
        )}
        <input
          ref={ref}
          id={id}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
          className={cx(
            'w-full py-2.5 rounded-lg bg-surface-container text-white placeholder:text-outline/60 font-body-md text-body-md transition-all outline-none focus:bg-surface-container-high focus:shadow-focus-ring',
            icon ? 'pl-11' : 'pl-4',
            trailing ? 'pr-11' : 'pr-4',
            error && 'ring-2 ring-bb-status-faulted text-error',
            className,
          )}
          {...rest}
        />
        {trailing && <div className="absolute right-3.5 top-1/2 -translate-y-1/2 flex items-center">{trailing}</div>}
      </div>
      <FieldError id={id} error={error} />
    </div>
  );
});

/* ---------- Card ---------- */

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cx('bg-surface-container-low rounded-xl shadow-lg overflow-hidden', className)}>{children}</section>;
}

/** Card header with the coloured "spotlight" bar from the design. */
export function CardHeader({
  title,
  subtitle,
  accent = 'crimson',
  badge,
  aside,
}: {
  title: string;
  subtitle?: string;
  accent?: 'crimson' | 'cyan';
  badge?: ReactNode;
  aside?: ReactNode;
}) {
  const bar = accent === 'crimson' ? 'bg-bb-status-faulted shadow-[0_0_8px_rgba(229,32,95,0.7)]' : 'bg-secondary-container shadow-[0_0_8px_rgba(1,193,227,0.6)]';
  return (
    <div className="p-space-md flex flex-wrap items-center justify-between gap-space-sm">
      <div className="flex items-center gap-3">
        <div className={cx('w-1.5 h-6 rounded-full', bar)} />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-headline-sm text-headline-sm text-on-surface">{title}</h2>
            {badge}
          </div>
          {subtitle && <span className="font-label-caps text-label-caps text-on-surface-variant">{subtitle}</span>}
        </div>
      </div>
      {aside}
    </div>
  );
}

/* ---------- KPI tile ---------- */

type Tone = 'default' | 'success' | 'warning' | 'info' | 'primary' | 'tertiary' | 'danger';
const toneText: Record<Tone, string> = {
  default: 'text-on-surface',
  success: 'text-bb-status-available',
  warning: 'text-bb-status-preparing',
  info: 'text-secondary',
  primary: 'text-primary',
  tertiary: 'text-tertiary',
  danger: 'text-bb-status-faulted',
};

export function KpiTile({
  label,
  icon,
  value,
  sub,
  footer,
  tone = 'default',
}: {
  label: string;
  icon: string;
  value: ReactNode;
  sub?: ReactNode;
  footer?: ReactNode;
  tone?: Tone;
}) {
  return (
    <div className="animate-rise bg-surface-container-low p-space-sm rounded-xl shadow flex flex-col justify-between hover:bg-surface-container transition-all min-w-0">
      <div className="flex items-center justify-between gap-2 text-on-surface-variant">
        <span className={cx('font-label-caps text-label-caps', tone === 'danger' && toneText.danger)}>{label}</span>
        <Icon name={icon} className={cx('text-sm', tone === 'default' ? 'text-secondary' : toneText[tone])} />
      </div>
      <div className="my-2 min-w-0">
        <div className={cx('font-headline-md text-headline-md font-bold truncate', toneText[tone])}>{value}</div>
        {sub && <div className="font-data-mono text-data-mono text-on-surface-variant">{sub}</div>}
      </div>
      {footer && <div className="flex items-center gap-1 font-label-caps text-label-caps text-bb-mint">{footer}</div>}
    </div>
  );
}

/* ---------- Status chip ---------- */

export type ChipTone = 'success' | 'warning' | 'danger' | 'info' | 'primary' | 'muted';
const chipTones: Record<ChipTone, string> = {
  success: 'bg-bb-status-available/20 text-bb-status-available',
  warning: 'bg-bb-status-preparing/20 text-bb-status-preparing',
  danger: 'bg-bb-status-faulted/20 text-bb-status-faulted',
  info: 'bg-bb-status-charging/20 text-bb-blue-bright',
  primary: 'bg-primary-container/20 text-primary-fixed',
  muted: 'bg-surface-container-highest text-on-surface-variant',
};

export function StatusChip({ tone, icon, children, shape = 'pill', title }: { tone: ChipTone; icon?: string; children: ReactNode; shape?: 'pill' | 'tag'; title?: string }) {
  return (
    <span
      title={title}
      className={cx(
        'font-label-caps text-label-caps inline-flex items-center gap-1 whitespace-nowrap uppercase',
        shape === 'pill' ? 'px-2 py-0.5 rounded-full' : 'px-2 py-1 rounded font-bold',
        chipTones[tone],
      )}
    >
      {icon && <Icon name={icon} className="text-xs" />}
      {children}
    </span>
  );
}

/* ---------- Table ---------- */

export function Table({ head, children, empty }: { head: ReactNode; children: ReactNode; empty?: ReactNode }) {
  return (
    <div className="overflow-x-auto w-full">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="bg-surface-container-lowest text-on-surface-variant font-label-caps text-label-caps uppercase h-10 tracking-wider">
            {head}
          </tr>
        </thead>
        <tbody className="text-on-surface font-body-sm text-body-sm [&>tr:nth-child(even)]:bg-surface-container [&>tr:nth-child(odd)]:bg-surface-container-low">
          {children}
        </tbody>
      </table>
      {empty}
    </div>
  );
}

export function Th({ children, align = 'left' }: { children?: ReactNode; align?: 'left' | 'right' | 'center' }) {
  return <th className={cx('px-space-md py-2 whitespace-nowrap', align === 'right' && 'text-right', align === 'center' && 'text-center')}>{children}</th>;
}

export function Td({ children, className, align = 'left', title }: { children?: ReactNode; className?: string; align?: 'left' | 'right' | 'center'; title?: string }) {
  return <td title={title} className={cx('px-space-md py-3', align === 'right' && 'text-right', align === 'center' && 'text-center', className)}>{children}</td>;
}

export function Tr({ children }: { children: ReactNode }) {
  return <tr className="hover:!bg-surface-container-high/60 transition-colors">{children}</tr>;
}

/* ---------- Banner ---------- */

/** Amber "Backup mode – read-only" banner. Hidden unless `visible` is true (wired up in a later step). */
export function Banner({ visible = false, message, onDismiss }: { visible?: boolean; message?: ReactNode; onDismiss?: () => void }) {
  if (!visible) return null;
  return (
    <div role="status" className="w-full bg-bb-status-preparing/20 px-space-lg py-2.5 flex flex-wrap items-center justify-between gap-space-sm shadow-md">
      <div className="flex items-center gap-space-sm">
        <Icon name="warning" className="text-bb-status-preparing text-lg" />
        <span className="font-label-caps text-label-caps bg-bb-status-preparing/30 text-bb-status-preparing px-2 py-0.5 rounded">BACKUP MODE – READ-ONLY</span>
        <span className="font-data-mono text-data-mono text-on-surface">
          {message ?? 'The live payment system is unavailable. Data is shown read-only; actions are disabled.'}
        </span>
      </div>
      {onDismiss && (
        <button aria-label="Dismiss banner" className="text-on-surface-variant hover:text-on-surface p-1 rounded" onClick={onDismiss}>
          <Icon name="close" className="text-base" />
        </button>
      )}
    </div>
  );
}

export function RoleBadge({ role }: { role: string }) {
  return <span className="font-label-caps text-label-caps bg-primary-container text-on-primary-container px-1.5 py-0.5 rounded">{role}</span>;
}

/* ---------- Form fields ---------- */

export function FieldError({ id, error }: { id?: string; error?: ReactNode }) {
  if (!error) return null;
  return (
    <p id={id ? `${id}-error` : undefined} className="font-body-sm text-body-sm text-error flex items-center gap-1 mt-1">
      <Icon name="info" className="text-xs" />
      {error}
    </p>
  );
}

const fieldBase =
  'w-full rounded-lg bg-surface-container text-on-surface font-body-md text-body-md outline-none transition-all focus:bg-surface-container-high focus:shadow-focus-ring';

function FieldLabel({ id, label, required }: { id?: string; label: string; required?: boolean }) {
  return (
    <label htmlFor={id} className="block mb-1.5 font-label-ui text-label-ui text-on-surface-variant">
      {label}
      {required && <span className="text-bb-blue-bright"> *</span>}
    </label>
  );
}

type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & { label?: string; error?: string; icon?: string };

export function Select({ label, error, icon, id, className, children, ...rest }: SelectProps) {
  return (
    <div className="min-w-0">
      {label && <FieldLabel id={id} label={label} required={rest.required} />}
      <div className="relative">
        {icon && <Icon name={icon} className="absolute left-3 top-1/2 -translate-y-1/2 text-outline text-[18px] pointer-events-none" />}
        <select
          id={id}
          aria-invalid={!!error}
          className={cx(fieldBase, 'appearance-none cursor-pointer py-2.5 pr-9', icon ? 'pl-10' : 'pl-3', error && 'ring-2 ring-bb-status-faulted', className)}
          {...rest}
        >
          {children}
        </select>
        <Icon name="expand_more" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-outline pointer-events-none text-base" />
      </div>
      <FieldError id={id} error={error} />
    </div>
  );
}

type TextAreaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; error?: string };

export function TextArea({ label, error, id, className, ...rest }: TextAreaProps) {
  return (
    <div>
      <FieldLabel id={id} label={label} required={rest.required} />
      <textarea id={id} aria-invalid={!!error} className={cx(fieldBase, 'p-3 resize-none', error && 'ring-2 ring-bb-status-faulted', className)} {...rest} />
      <FieldError id={id} error={error} />
    </div>
  );
}

/* ---------- Page header ---------- */

export function PageHeader({ title, eyebrow, subtitle, actions }: { title: ReactNode; eyebrow?: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-space-md">
      <div className="flex flex-col gap-1 min-w-0">
        {eyebrow && <div className="flex items-center gap-space-xs text-on-surface-variant font-label-caps text-label-caps tracking-wider">{eyebrow}</div>}
        <div className="flex items-center gap-space-md">
          <div className="w-1.5 h-10 bg-bb-status-faulted rounded-full flex-shrink-0 shadow-glow-crimson" />
          <div className="min-w-0">
            <h1 className="font-headline-lg text-headline-lg text-on-surface tracking-tight leading-tight">{title}</h1>
            {subtitle && <div className="font-body-sm text-body-sm text-on-surface-variant mt-1">{subtitle}</div>}
          </div>
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-space-sm">{actions}</div>}
    </div>
  );
}

/* ---------- Pagination ---------- */

export function Pagination({ page, totalPages, total, pageSize, onPage, noun = 'bookings' }: { page: number; totalPages: number; total: number; pageSize: number; onPage: (p: number) => void; noun?: string }) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const pages = Array.from(new Set([1, page - 1, page, page + 1, totalPages])).filter((p) => p >= 1 && p <= totalPages).sort((a, b) => a - b);
  const btn = 'min-w-8 h-8 px-2 rounded-lg font-label-ui text-label-ui transition-colors disabled:opacity-40 disabled:pointer-events-none';
  return (
    <div className="p-space-md bg-surface-container-lowest flex flex-wrap items-center justify-between gap-space-sm text-on-surface-variant">
      <span className="font-body-sm text-body-sm">
        Showing <strong className="text-on-surface">{from}–{to}</strong> of <strong className="text-on-surface">{total.toLocaleString('en-IN')}</strong> {noun}
      </span>
      <nav className="flex items-center gap-1" aria-label="Pagination">
        <button className={cx(btn, 'bg-surface-container hover:bg-surface-container-high')} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
          <Icon name="chevron_left" className="text-base align-middle" />
        </button>
        {pages.map((p, i) => (
          <span key={p} className="flex items-center gap-1">
            {i > 0 && p - pages[i - 1]! > 1 && <span className="px-1">…</span>}
            <button
              className={cx(btn, p === page ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container hover:bg-surface-container-high')}
              aria-current={p === page ? 'page' : undefined}
              onClick={() => onPage(p)}
            >
              {p}
            </button>
          </span>
        ))}
        <button className={cx(btn, 'bg-surface-container hover:bg-surface-container-high')} disabled={page >= totalPages} onClick={() => onPage(page + 1)} aria-label="Next page">
          <Icon name="chevron_right" className="text-base align-middle" />
        </button>
      </nav>
    </div>
  );
}

/* ---------- Empty / loading ---------- */

export function EmptyState({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return (
    <div className="p-space-2xl flex flex-col items-center text-center gap-space-sm">
      <Icon name={icon} className="text-4xl text-outline" />
      <p className="font-headline-sm text-headline-sm text-on-surface">{title}</p>
      {children && <div className="font-body-sm text-body-sm text-on-surface-variant">{children}</div>}
    </div>
  );
}

export function SkeletonRows({ rows = 6, cols }: { rows?: number; cols: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, r) => (
        <tr key={r} aria-hidden>
          {Array.from({ length: cols }, (_, c) => (
            <td key={c} className="px-space-md py-4">
              <div className="h-3 rounded bg-surface-container-high animate-pulse" style={{ width: `${50 + ((r + c) % 4) * 12}%` }} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

/** Lightweight hover tooltip for disabled controls (title attributes do not fire on disabled buttons). */
export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  return (
    <span className="relative inline-flex group" tabIndex={0} aria-label={text}>
      {children}
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 whitespace-nowrap rounded bg-surface-bright px-2 py-1 font-body-sm text-body-sm text-on-surface opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

/* ---------- Two-period KPI tile (Today | This Month) ---------- */

/** Dashboard tile with "Today" and "This Month" side by side, or a single "Now" value. Clickable when `onClick` is set. */
export function DualKpiTile({
  label,
  icon,
  tone = 'default',
  today,
  month,
  now,
  onClick,
}: {
  label: string;
  icon: string;
  tone?: 'default' | 'success' | 'warning' | 'info' | 'primary' | 'tertiary' | 'danger';
  today?: { value: ReactNode; sub?: ReactNode };
  month?: { value: ReactNode; sub?: ReactNode };
  now?: { value: ReactNode; sub?: ReactNode };
  onClick?: () => void;
}) {
  const color = {
    default: 'text-on-surface',
    success: 'text-bb-status-available',
    warning: 'text-bb-status-preparing',
    info: 'text-secondary',
    primary: 'text-primary',
    tertiary: 'text-tertiary',
    danger: 'text-bb-status-faulted',
  }[tone];
  const Cell = ({ tag, v }: { tag: string; v: { value: ReactNode; sub?: ReactNode } }) => (
    <div className="flex flex-col min-w-0">
      <span className="font-label-caps text-label-caps text-outline">{tag}</span>
      <span className={cx('font-headline-sm text-headline-sm font-bold truncate', color)}>{v.value}</span>
      {v.sub && <span className="font-data-mono text-data-mono text-on-surface-variant truncate">{v.sub}</span>}
    </div>
  );
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={cx('animate-rise text-left bg-surface-container-low p-space-md rounded-xl shadow flex flex-col gap-space-sm transition-all min-w-0', onClick ? 'hover:bg-surface-container cursor-pointer' : 'cursor-default')}
    >
      <div className="flex items-center justify-between gap-2 text-on-surface-variant">
        <span className="font-label-caps text-label-caps">{label}</span>
        <Icon name={icon} className={cx('text-sm', tone === 'default' ? 'text-secondary' : color)} />
      </div>
      {now ? (
        <Cell tag="NOW" v={now} />
      ) : (
        <div className="grid grid-cols-2 gap-space-sm">
          {today && <Cell tag="TODAY" v={today} />}
          {month && <Cell tag="THIS MONTH" v={month} />}
        </div>
      )}
    </button>
  );
}

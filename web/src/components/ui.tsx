import {
  useId,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { Link } from 'react-router';
import {
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Eye,
  EyeOff,
  Info,
  TriangleExclamationPoint,
} from 'lucide-react';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'secondary' | 'quiet' | 'danger' | 'plain';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  small?: boolean;
  busy?: boolean;
  icon?: ReactNode;
}

export function Button({
  variant = 'primary',
  small,
  busy,
  icon,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx('btn', `btn-${variant}`, small && 'btn-small', className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <span className="spinner" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
}

export function ButtonLink({
  to,
  variant = 'primary',
  small,
  icon,
  children,
}: {
  to: string;
  variant?: Variant;
  small?: boolean;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Link to={to} className={cx('btn', `btn-${variant}`, small && 'btn-small')}>
      {icon}
      {children}
    </Link>
  );
}

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  /** Shown next to the label, e.g. "Available". */
  aside?: ReactNode;
}

export function Field({ label, hint, error, aside, id, className, ...input }: FieldProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const describedBy =
    [error ? `${inputId}-error` : null, hint ? `${inputId}-hint` : null]
      .filter(Boolean)
      .join(' ') || undefined;
  return (
    <div className="field">
      <div className="label-row">
        <label className="label" htmlFor={inputId}>
          {label}
        </label>
        {aside}
      </div>
      <input
        id={inputId}
        className={cx('input', className)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...input}
      />
      {error ? (
        // Announced as it appears, so people using a screen reader hear what to fix.
        <p className="field-error" id={`${inputId}-error`} role="alert">
          {error}
        </p>
      ) : null}
      {hint ? (
        <p className="hint" id={`${inputId}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** A password box with a show/hide button. */
export function PasswordField(props: Omit<FieldProps, 'type'>) {
  const [shown, setShown] = useState(false);
  const autoId = useId();
  const id = props.id ?? autoId;
  const { label, hint, error, aside, className, ...input } = props;
  const describedBy =
    [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') ||
    undefined;
  return (
    <div className="field">
      <div className="label-row">
        <label className="label" htmlFor={id}>
          {label}
        </label>
        {aside}
      </div>
      <div className="input-wrap">
        <input
          {...input}
          id={id}
          type={shown ? 'text' : 'password'}
          className={cx('input', className)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
        <button
          type="button"
          className="icon-button"
          onClick={() => setShown((s) => !s)}
          aria-label={shown ? 'Hide password' : 'Show password'}
          aria-pressed={shown}
        >
          {shown ? <EyeOff size={20} aria-hidden="true" /> : <Eye size={20} aria-hidden="true" />}
        </button>
      </div>
      {error ? (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
      {hint ? (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

type Tone = 'info' | 'warning' | 'danger' | 'success';

const TONE_ICON = {
  info: Info,
  warning: TriangleExclamationPoint,
  danger: TriangleExclamationPoint,
  success: CircleCheck,
} as const;

export function Banner({
  tone = 'info',
  title,
  children,
  action,
  live,
}: {
  tone?: Tone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  /** Announce changes to screen readers (for messages that appear after an action). */
  live?: boolean;
}) {
  const Icon = TONE_ICON[tone];
  return (
    <div className={`banner banner-${tone}`} role={live ? 'status' : undefined}>
      <Icon size={20} aria-hidden="true" />
      <div className="banner-body">
        {title ? <p className="banner-title">{title}</p> : null}
        {children ? <div>{children}</div> : null}
      </div>
      {action}
    </div>
  );
}

/** An error line that screen readers announce. Renders nothing without a message. */
export function FormError({ message }: { message: string | null | undefined }) {
  return (
    <p className="form-error" role="alert" hidden={!message}>
      {message}
    </p>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; disabled?: boolean }>;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className="seg">
      <legend className="visually-hidden">{label}</legend>
      {options.map((o) => (
        <label key={o.value}>
          <input
            type="radio"
            name={name}
            value={o.value}
            checked={value === o.value}
            disabled={o.disabled}
            onChange={() => onChange(o.value)}
          />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}

export function SwitchRow({
  title,
  sub,
  checked,
  onChange,
  disabled,
  icon,
}: {
  title: ReactNode;
  sub?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  icon?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="row">
      {icon ? <span className="row-icon">{icon}</span> : null}
      <label className="row-main" htmlFor={id}>
        <span className="row-title">{title}</span>
        {sub ? <span className="row-sub">{sub}</span> : null}
      </label>
      <span className="row-end">
        <input
          id={id}
          type="checkbox"
          role="switch"
          className="switch"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
      </span>
    </div>
  );
}

interface RowProps {
  title: ReactNode;
  sub?: ReactNode;
  value?: ReactNode;
  icon?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  danger?: boolean;
}

function RowContent({
  title,
  sub,
  value,
  icon,
  leading,
  trailing,
  chevron,
}: RowProps & { chevron?: boolean }) {
  return (
    <>
      {icon ? <span className="row-icon">{icon}</span> : null}
      {leading}
      <span className="row-main">
        <span className="row-title">{title}</span>
        {sub ? <span className="row-sub">{sub}</span> : null}
      </span>
      {value || (trailing != null && trailing !== false) || chevron ? (
        // Value, buttons and chevron stay together, and move below the title when text is large.
        <span className="row-end">
          {value ? <span className="row-value">{value}</span> : null}
          {trailing}
          {chevron ? <ChevronRight className="row-chevron" size={18} aria-hidden="true" /> : null}
        </span>
      ) : null}
    </>
  );
}

export function RowLink({ to, ...props }: RowProps & { to: string }) {
  return (
    <Link to={to} className={cx('row', props.danger && 'row-danger')}>
      <RowContent {...props} chevron />
    </Link>
  );
}

export function RowButton({
  onClick,
  chevron,
  disabled,
  ...props
}: RowProps & { onClick: () => void; chevron?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      className={cx('row', props.danger && 'row-danger')}
      onClick={onClick}
      disabled={disabled}
    >
      <RowContent {...props} chevron={chevron} />
    </button>
  );
}

export function Row(props: RowProps) {
  return (
    <div className={cx('row', props.danger && 'row-danger')}>
      <RowContent {...props} />
    </div>
  );
}

export function Section({
  title,
  aside,
  foot,
  children,
}: {
  title?: ReactNode;
  aside?: ReactNode;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="section" aria-labelledby={title ? id : undefined}>
      {title ? (
        <div className="section-header">
          <h2 className="section-title" id={id}>
            {title}
          </h2>
          {aside}
        </div>
      ) : null}
      {children}
      {foot ? <p className="section-foot">{foot}</p> : null}
    </section>
  );
}

export function StepProgress({ step }: { step: 1 | 2 | 3 | 4 }) {
  return (
    <div className="steps">
      <span className="steps-label">Step {step} of 4</span>
      <div className="steps-bar" aria-hidden="true">
        {[1, 2, 3, 4].map((i) => (
          <span key={i} className={i <= step ? 'done' : undefined} />
        ))}
      </div>
    </div>
  );
}

/** The bar at the top of a screen: back link, title, action. */
export function NavBar({
  title,
  back,
  action,
  heading = true,
}: {
  title?: string;
  back?: { to: string; label: string } | { onClick: () => void; label: string };
  action?: ReactNode;
  /** The title is the page's heading unless the page has a bigger one. */
  heading?: boolean;
}) {
  const backEl = !back ? (
    <span />
  ) : 'to' in back ? (
    <Link className="navbar-back" to={back.to} aria-label={`Back to ${back.label}`}>
      <ChevronLeft size={24} aria-hidden="true" />
      <span className="navbar-back-label">{back.label}</span>
    </Link>
  ) : (
    <button
      type="button"
      className="navbar-back"
      onClick={back.onClick}
      aria-label={`Back to ${back.label}`}
    >
      <ChevronLeft size={24} aria-hidden="true" />
      <span className="navbar-back-label">{back.label}</span>
    </button>
  );
  return (
    <header className="navbar">
      {backEl}
      {title ? (
        heading ? (
          <h1 className="navbar-title">{title}</h1>
        ) : (
          <span className="navbar-title" aria-hidden="true">
            {title}
          </span>
        )
      ) : (
        <span />
      )}
      <div className="navbar-action">{action}</div>
    </header>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="empty" role="status">
      <span className="spinner" aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </div>
  );
}

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  allocatePayment,
  checkAmount,
  payLinks,
  type DebtLine,
  type PayApp,
  type PayHandles,
  type PayLink,
  type PaymentInfo,
  type PaymentKind,
  type PersonLite,
} from '@dg/shared/client';
import { CircleCheck, Copy, ExternalLink, Users } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import { moneyChanged, useOwing } from '../../api/queries';
import { Avatar } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import { Banner, Button, FormError, RowButton, Segmented, Spinner } from '../../components/ui';
import { useMe, useToast } from '../../session';
import { Stepper, amountText, linesText, money } from './parts';

/** Who to pay (or refund), and for which pools. */
export interface PayTarget {
  kind: PaymentKind;
  tripId: string;
  /** Who gets the money and taps Received. */
  to: PersonLite;
  /** Their payment apps. */
  handles: PayHandles;
  /** What the viewer owes them, pool by pool, in the order payments are spread. */
  lines: DebtLine[];
  /** From a pool page: paying for someone else covers only this pool. */
  poolId?: string;
  /** Open on "Pay in parts", or on the list of people to pay for. */
  start?: 'parts' | 'someone';
  /** A refund to someone who can't open the trip anymore: it counts once it's sent. */
  countsWhenSent?: boolean;
}

const sum = (lines: DebtLine[]) => lines.reduce((a, l) => a + l.cents, 0);

export function PaySheet({ target, onClose }: { target: PayTarget | null; onClose: () => void }) {
  const [paid, setPaid] = useState(false);
  const title = target
    ? target.kind === 'refund'
      ? `Refund ${target.to.nickname}`
      : `Pay ${target.to.nickname}`
    : '';
  const close = () => {
    setPaid(false);
    onClose();
  };
  return (
    <Sheet open={!!target} onClose={close} title={title} closeLabel={paid ? 'Close' : 'Cancel'}>
      {target ? (
        <PayFlow
          key={`${target.kind}:${target.to.id}:${target.poolId ?? ''}`}
          target={target}
          onPaid={() => setPaid(true)}
          onDone={close}
        />
      ) : null}
    </Sheet>
  );
}

/** Pay buttons for one payment app: open it with the amount filled in, or copy the handle. */
function AppRow({
  link,
  to,
  amount,
  refund,
  onUse,
}: {
  link: PayLink;
  to: string;
  amount: string;
  refund: boolean;
  onUse: (app: PayApp) => void;
}) {
  const toast = useToast();
  const copy = () => {
    onUse(link.app);
    void navigator.clipboard
      .writeText(link.copy)
      .then(() => toast('Copied'))
      .catch(() => toast('Couldn’t copy'));
  };
  const what = link.copy.includes('@') && !link.copy.startsWith('@') ? 'email' : 'phone number';
  const icon = (
    <span className={`pay-app pay-app-${link.app}`} aria-hidden="true">
      {link.label[0]}
    </span>
  );
  if (link.url) {
    return (
      <div className="row pay-row">
        <a
          className="pay-open"
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open ${link.label} to ${refund ? 'send' : 'pay'} ${amount}`}
          onClick={() => onUse(link.app)}
        >
          {icon}
          <span className="row-main">
            <span className="row-title">
              {link.label} <span className="muted">{link.shown}</span>
            </span>
            <span className="row-sub">Opens with {amount} filled in</span>
          </span>
          <ExternalLink size={16} aria-hidden="true" className="row-chevron" />
        </a>
        <button
          type="button"
          className="icon-button"
          aria-label={`Copy ${link.label} handle ${link.shown}`}
          onClick={copy}
        >
          <Copy size={18} aria-hidden="true" />
        </button>
      </div>
    );
  }
  return (
    <div className="row pay-row">
      <span className="pay-open">
        {icon}
        <span className="row-main">
          <span className="row-title">{link.label}</span>
          <span className="row-sub">{link.shown}</span>
        </span>
      </span>
      <Button
        small
        variant="secondary"
        aria-label={`Copy ${to}’s ${link.label} ${what}`}
        onClick={copy}
      >
        Copy
      </Button>
    </div>
  );
}

/** Everyone who owes this collector (on one pool, from its page), for "Paying for someone else?". */
function useOwingPeople(target: PayTarget, enabled: boolean) {
  const me = useMe();
  const owing = useOwing(target.tripId, target.to.id, enabled);
  const people = (owing.data ?? [])
    .filter((d) => d.person.id !== me.id)
    .map((d) => ({
      person: d.person,
      lines: target.poolId ? d.lines.filter((l) => l.poolId === target.poolId) : d.lines,
    }))
    .filter((d) => d.lines.length);
  return { people, pending: owing.isPending, failed: owing.error };
}

function PayFlow({
  target,
  onPaid,
  onDone,
}: {
  target: PayTarget;
  onPaid: () => void;
  onDone: () => void;
}) {
  const client = useQueryClient();
  const refund = target.kind === 'refund';
  const to = target.to.nickname;
  const [forPerson, setForPerson] = useState<PersonLite | null>(null);
  const [forLines, setForLines] = useState<DebtLine[]>([]);
  const [choosing, setChoosing] = useState(target.start === 'someone');
  const [how, setHow] = useState<'full' | 'parts'>(target.start === 'parts' ? 'parts' : 'full');
  const lines = forPerson ? forLines : target.lines;
  const total = sum(lines);
  const [typed, setTyped] = useState(() => amountText(total));
  const [app, setApp] = useState<PayApp | null>(null);
  const owing = useOwingPeople(target, choosing);

  const checked = how === 'full' ? ({ ok: true, cents: total } as const) : checkAmount(typed);
  const cents = checked.ok ? checked.cents : 0;
  const over = checked.ok && cents > total;
  const amountError = !checked.ok
    ? typed.trim()
      ? checked.error
      : null
    : over
      ? `That’s more than ${forPerson ? `${forPerson.nickname} owes` : 'you owe'} ${to}.`
      : null;

  const pay = useMutation({
    mutationFn: () => {
      const parts = allocatePayment(
        cents,
        lines.map((l, i) => ({ poolId: l.poolId, cents: l.cents, payBy: l.payBy, createdAt: i })),
      );
      if (!parts) throw new Error(`That’s more than you owe ${to}.`);
      return api.post<{ payment: PaymentInfo }>('/api/payments', {
        tripId: target.tripId,
        kind: target.kind,
        to: target.to.id,
        ...(forPerson ? { forUserId: forPerson.id } : {}),
        cents,
        ...(app ? { app } : {}),
        parts,
      });
    },
    onSuccess: () => {
      moneyChanged(client);
      onPaid();
    },
  });

  if (pay.isSuccess) {
    // A refund to someone who can't see the trip anymore counts at once: nobody could confirm.
    const counts = pay.data.payment.status === 'confirmed';
    return (
      <>
        <div className="pay-done" role="status">
          <span className="empty-icon">
            <CircleCheck size={32} aria-hidden="true" />
          </span>
          <p className="title">
            Marked as {refund ? 'sent' : 'paid'} ·{' '}
            {counts ? 'it counts now' : 'waiting to be confirmed'}
          </p>
          <p className="callout muted">
            {money(cents)} to {to}
            {forPerson ? ` for ${forPerson.nickname}` : ''}.{' '}
            {counts
              ? `${to} can’t see this trip anymore, so there’s nothing to confirm.`
              : `It counts once ${to} taps Received.`}
          </p>
        </div>
        <Button onClick={onDone}>Done</Button>
      </>
    );
  }

  if (choosing) {
    return (
      <>
        <p className="callout muted">
          Pick who you’re paying for. It counts toward their share, and they’re told you paid.
        </p>
        {owing.pending ? (
          <Spinner label="Loading who owes" />
        ) : owing.failed ? (
          <Banner tone="danger" title="That didn’t load">
            {errorMessage(owing.failed)}
          </Banner>
        ) : owing.people.length ? (
          <div className="list" role="group" aria-label={`People who owe ${to}`}>
            {owing.people.map((o) => (
              <RowButton
                key={o.person.id}
                leading={<Avatar person={o.person} size={32} />}
                title={o.person.nickname}
                sub={linesText(o.lines)}
                value={money(sum(o.lines))}
                chevron
                onClick={() => {
                  setForPerson(o.person);
                  setForLines(o.lines);
                  setTyped(amountText(sum(o.lines)));
                  setHow('full');
                  setChoosing(false);
                }}
              />
            ))}
          </div>
        ) : (
          <p className="callout">Nobody else owes {to} anything right now.</p>
        )}
        {target.lines.length ? (
          <Button
            variant="quiet"
            onClick={() => {
              // Back to the viewer's own share: forget whoever was picked before.
              setForPerson(null);
              setForLines([]);
              setTyped(amountText(sum(target.lines)));
              setHow('full');
              setChoosing(false);
            }}
          >
            Pay your own {money(sum(target.lines))} instead
          </Button>
        ) : null}
      </>
    );
  }

  const links = payLinks(
    target.handles,
    cents || total,
    `${refund ? 'Refund: ' : ''}${lines.map((l) => l.poolName).join(' + ')}${
      forPerson ? ` for ${forPerson.nickname}` : ''
    }`,
  );
  const shownCents = cents || total;

  return (
    <>
      <div className="pay-hero">
        {forPerson ? (
          <p className="callout pay-for">
            <Avatar person={forPerson} size={24} /> For {forPerson.nickname}
          </p>
        ) : null}
        {how === 'parts' ? (
          <Stepper
            value={typed}
            onChange={setTyped}
            label={refund ? 'Amount to send' : 'Amount to pay'}
            less={refund ? 'Send $5 less' : 'Pay $5 less'}
            more={refund ? 'Send $5 more' : 'Pay $5 more'}
            max={total}
          />
        ) : (
          <p className="pay-amount">{money(total)}</p>
        )}
        <p className="callout muted">{linesText(lines, { exact: true })}</p>
        {how === 'parts' && checked.ok && !over && total - cents > 0 ? (
          <p className="footnote">
            {money(total - cents)} stays on {forPerson ? `${forPerson.nickname}’s` : 'your'} to-do
          </p>
        ) : null}
        {amountError ? (
          <p className="field-error" role="alert">
            {amountError}
          </p>
        ) : null}
      </div>

      {total > 100 ? (
        <Segmented
          label={refund ? 'How much to send' : 'How much to pay'}
          value={how}
          options={[
            { value: 'full', label: 'Full amount' },
            { value: 'parts', label: refund ? 'Send in parts' : 'Pay in parts' },
          ]}
          onChange={(v) => {
            setHow(v);
            if (v === 'parts') setTyped(amountText(total));
          }}
        />
      ) : null}

      {links.length ? (
        <div className="list" role="group" aria-label={`${to}’s payment apps`}>
          {links.map((l) => (
            <AppRow
              key={l.app}
              link={l}
              to={to}
              amount={money(shownCents)}
              refund={refund}
              onUse={setApp}
            />
          ))}
        </div>
      ) : (
        <Banner tone="info" title={`${to} hasn’t added a payment app`}>
          {refund ? 'Send it' : 'Pay them'} the way you usually do, then tap I{' '}
          {refund ? 'sent' : 'paid'}.
        </Banner>
      )}

      <p className="footnote muted">
        The app never moves money — it opens your payment app.{' '}
        {refund && target.countsWhenSent
          ? `${to} can’t see this trip anymore, so it counts as soon as you tap I sent.`
          : `It counts once ${to} taps Received.`}
      </p>

      <Button
        busy={pay.isPending}
        disabled={!checked.ok || over || cents <= 0}
        onClick={() => pay.mutate()}
      >
        {refund ? 'I sent' : 'I paid'} {money(shownCents)}
      </Button>
      <FormError message={pay.error ? errorMessage(pay.error) : null} />

      {!refund ? (
        <Button
          variant="plain"
          icon={<Users size={18} aria-hidden="true" />}
          onClick={() => {
            pay.reset();
            setChoosing(true);
          }}
        >
          {forPerson ? 'Pay for someone else instead' : 'Paying for someone else?'}
        </Button>
      ) : null}
    </>
  );
}

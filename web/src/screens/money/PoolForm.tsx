import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  MONEY_MAX_CENTS,
  POOL_ITEMS_MAX,
  POOL_ITEM_QTY_MAX,
  POOL_MODE_LABELS,
  POOL_NOTES_MAX,
  POOL_PHOTOS_MAX,
  POOL_PHOTO_MAX_PX,
  checkAmount,
  checkItemName,
  checkLink,
  checkPoolName,
  checkPoolNotes,
  parseMoney,
  type Person,
  type PersonLite,
  type PoolDetail,
  type PoolItem,
  type PoolMode,
  type Trip,
  type TripSummary,
} from '@dg/shared/client';
import {
  ChevronDown,
  HandCoins,
  HandHelping,
  ImagePlus,
  ListPlus,
  Receipt,
  Users,
  X,
} from 'lucide-react';
import { api, errorMessage, isApiError } from '../../api/client';
import { keys, moneyChanged, useMoney, usePeople, usePool, useTrip } from '../../api/queries';
import { Avatar } from '../../components/art';
import { Sheet } from '../../components/Sheet';
import {
  Banner,
  Button,
  Field,
  FormError,
  NavBar,
  Segmented,
  Spinner,
  SwitchRow,
} from '../../components/ui';
import { preparePhoto } from '../../lib/accent';
import { plural } from '../../lib/format';
import { useMe, useToast } from '../../session';
import {
  MoneyField,
  amountText,
  money,
  startedBought,
  tripLabel,
  useTripParam,
  withTrip,
} from './parts';

type Kind = PoolMode | 'bought';

const KINDS: ReadonlyArray<{ value: Kind; title: string; text: string; icon: ReactNode }> = [
  {
    value: 'pledge',
    title: 'Pledge any amount',
    text: 'People chip in what they can; the pool is what they pledge',
    icon: <HandCoins size={20} aria-hidden="true" />,
  },
  {
    value: 'even',
    title: 'Even split',
    text: 'Split evenly across everyone going',
    icon: <Users size={20} aria-hidden="true" />,
  },
  {
    value: 'optin',
    title: 'Opt-in split',
    text: 'Only people who tap “I’m in” share it',
    icon: <HandHelping size={20} aria-hidden="true" />,
  },
  {
    value: 'bought',
    title: 'Already bought',
    text: 'You paid already; people pay you back',
    icon: <Receipt size={20} aria-hidden="true" />,
  },
];

export interface ItemDraft {
  key: number;
  name: string;
  qty: string;
  price: string;
}

interface Draft {
  kind: Kind;
  /** Who pays back an "already bought" pool: everyone going, or those who opt in. */
  boughtMode: 'even' | 'optin';
  name: string;
  amount: string;
  payBy: string;
  buyOn: string;
  collectorId: string;
  notes: string;
  link: string;
  items: ItemDraft[];
}

let itemKeys = 0;
const newItem = (i?: PoolItem): ItemDraft => ({
  key: ++itemKeys,
  name: i?.name ?? '',
  qty: i ? String(i.qty) : '1',
  price: i ? amountText(i.unitCents) : '',
});

function draftFrom(pool: PoolDetail | null, meId: string): Draft {
  return {
    kind: pool ? (startedBought(pool) ? 'bought' : pool.mode) : 'pledge',
    boughtMode: pool?.mode === 'optin' ? 'optin' : 'even',
    name: pool?.name ?? '',
    amount: pool ? amountText(pool.goalCents) : '',
    payBy: pool?.payBy ?? '',
    buyOn: pool?.buyOn ?? '',
    collectorId: pool?.collector.id ?? meId,
    notes: pool?.notes ?? '',
    link: pool?.link ?? '',
    items: pool?.items.map(newItem) ?? [],
  };
}

/** Pledge pools have no amount: their total is whatever people pledge. */
const amountLabel = (k: Kind) => (k === 'bought' ? 'What you paid' : 'Total to split');

/** The amount inside a sentence: "Enter the amount you paid in dollars", "Use $45.00 as the total to split". */
export const amountNoun = (k: Kind) => (k === 'bought' ? 'amount you paid' : 'total to split');

/** The items with something typed in, read as numbers, or what to fix. */
export function readItems(items: ItemDraft[]): { items: PoolItem[]; error: string | null } {
  const out: PoolItem[] = [];
  for (const [n, it] of items.entries()) {
    if (!it.name.trim() && !it.price.trim()) continue;
    const name = checkItemName(it.name);
    if (!name.ok) return { items: out, error: `Item ${n + 1}: ${name.error}` };
    const qty = Number(it.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > POOL_ITEM_QTY_MAX)
      return { items: out, error: `${name.value}: the quantity is a whole number, 1 to 999.` };
    const unit = parseMoney(it.price);
    if (unit === null) return { items: out, error: `${name.value}: enter a price, like 15.` };
    if (unit > MONEY_MAX_CENTS)
      return { items: out, error: `${name.value}: a price can be up to $100,000.` };
    out.push({ name: name.value, qty, unitCents: unit });
  }
  return { items: out, error: null };
}

const itemsTotal = (items: PoolItem[]) => items.reduce((a, i) => a + i.qty * i.unitCents, 0);

/** A photo picked on the phone, resized before it's sent (which also drops its location). */
interface Picked {
  url: string;
  blob: Blob;
}

async function pick(file: File): Promise<Picked> {
  const p = await preparePhoto(file, POOL_PHOTO_MAX_PX);
  return { url: p.url, blob: p.blob };
}

/** A hidden file input and the button that opens it. */
function PhotoButton({
  label,
  multiple,
  busy,
  onFiles,
  children,
}: {
  label: string;
  multiple?: boolean;
  busy?: boolean;
  onFiles: (files: File[]) => void;
  children: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic"
        multiple={multiple}
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
      <Button
        small
        variant="secondary"
        busy={busy}
        aria-label={label}
        icon={<ImagePlus size={18} aria-hidden="true" />}
        onClick={() => input.current?.click()}
      >
        {children}
      </Button>
    </>
  );
}

/**
 * Who can collect, as the server sees it: active members, and this trip's guests who are still in
 * the group (once the trip is over, only the guests who went can see it).
 */
export function collectorsFrom(
  people: Person[] | undefined,
  trip: Pick<Trip, 'status' | 'rsvp'> | undefined,
): PersonLite[] {
  const active = new Set((people ?? []).filter((p) => p.status === 'active').map((p) => p.id));
  const out = new Map<string, PersonLite>();
  for (const p of people ?? []) {
    if (p.status === 'active' && p.kind === 'member') out.set(p.id, p);
  }
  const rsvp = trip?.rsvp;
  const guests = [
    ...(rsvp?.going ?? []),
    ...(trip?.status === 'past' ? [] : [...(rsvp?.notGoing ?? []), ...(rsvp?.noAnswer ?? [])]),
  ];
  for (const p of guests) {
    if (p.kind === 'guest' && active.has(p.id)) out.set(p.id, p);
  }
  return [...out.values()].sort((a, b) =>
    a.nickname.localeCompare(b.nickname, 'en', { sensitivity: 'base' }),
  );
}

/** Who can collect on a trip (the "Who collects?" sheet and Hand off collecting). */
export function useCollectors(tripId: string): PersonLite[] {
  const people = usePeople();
  const trip = useTrip(tripId);
  return collectorsFrom(people.data, trip.data);
}

function CollectorPicker({
  tripId,
  value,
  onChange,
  error,
}: {
  tripId: string;
  value: string;
  onChange: (id: string) => void;
  /** The server's answer about the collector picked. */
  error?: string | null;
}) {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const people = useCollectors(tripId);
  const chosen = people.find((p) => p.id === value) ?? (value === me.id ? me : null);
  const name = (p: PersonLite) =>
    p.id === me.id ? `You (${p.nickname})` : `${p.nickname}${p.kind === 'guest' ? ' · guest' : ''}`;
  return (
    <div className="field">
      <span className="label">Collector</span>
      <div className="list">
        <div className="row">
          {chosen ? <Avatar person={chosen} size={32} /> : null}
          <span className="row-main">
            <span className="row-title">{chosen ? name(chosen) : 'Someone else'}</span>
            <span className="row-sub">
              {value === me.id ? 'You by default' : 'Payments go to them'}
            </span>
          </span>
          <Button small variant="quiet" aria-label="Change collector" onClick={() => setOpen(true)}>
            Change
          </Button>
        </div>
      </div>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <Sheet open={open} onClose={() => setOpen(false)} title="Who collects?">
        <p className="callout muted">
          They hold the money: people pay them, and they tap Got it. Anyone in the group who can see
          this trip can collect.
        </p>
        <fieldset className="organizer-picker">
          <legend className="visually-hidden">Collector</legend>
          <div className="list">
            {people.map((p) => (
              <label key={p.id} className="row">
                <Avatar person={p} size={32} />
                <span className="row-main">
                  <span className="row-title">{name(p)}</span>
                </span>
                <input
                  type="radio"
                  name="collector"
                  className="check"
                  checked={p.id === value}
                  onChange={() => {
                    onChange(p.id);
                    setOpen(false);
                  }}
                />
              </label>
            ))}
          </div>
        </fieldset>
      </Sheet>
    </div>
  );
}

function Items({
  items,
  onChange,
  onUseTotal,
  amountCents,
  goalNoun,
}: {
  items: ItemDraft[];
  onChange: (items: ItemDraft[]) => void;
  /** Left out when the pool has no amount to set (pledge pools). */
  onUseTotal?: (cents: number) => void;
  amountCents: number | null;
  /** "amount you paid", "total to split" */
  goalNoun: string;
}) {
  const read = readItems(items);
  const total = itemsTotal(read.items);
  const set = (key: number, patch: Partial<ItemDraft>) =>
    onChange(items.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  return (
    <fieldset className="stack-sm pool-items">
      <legend className="label">Itemized list</legend>
      <p className="hint">What it buys, with quantities and prices. Optional.</p>
      {items.length ? (
        <ul className="stack-sm">
          {items.map((it, n) => (
            <li key={it.key} className="item-edit">
              <input
                className="input input-compact item-name"
                aria-label={`Item ${n + 1} name`}
                placeholder="e.g. Mesquite bundle"
                value={it.name}
                maxLength={60}
                onChange={(e) => set(it.key, { name: e.target.value })}
              />
              <span className="item-nums">
                <input
                  className="input input-compact item-qty"
                  aria-label={`Item ${n + 1} quantity`}
                  inputMode="numeric"
                  value={it.qty}
                  onChange={(e) => set(it.key, { qty: e.target.value })}
                />
                <span className="item-times" aria-hidden="true">
                  × $
                </span>
                <input
                  className="input input-compact item-price"
                  aria-label={`Item ${n + 1} price each`}
                  inputMode="decimal"
                  placeholder="0.00"
                  value={it.price}
                  onChange={(e) => set(it.key, { price: e.target.value })}
                />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove item ${n + 1}${it.name.trim() ? `, ${it.name.trim()}` : ''}`}
                  onClick={() => onChange(items.filter((i) => i.key !== it.key))}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {read.error ? <p className="field-error">{read.error}</p> : null}
      <div className="cluster">
        <Button
          small
          variant="secondary"
          icon={<ListPlus size={18} aria-hidden="true" />}
          disabled={items.length >= POOL_ITEMS_MAX}
          onClick={() => onChange([...items, newItem()])}
        >
          Add item
        </Button>
        {read.items.length ? (
          <span className="footnote">Items add up to {money(total)}</span>
        ) : null}
      </div>
      {onUseTotal && read.items.length && total > 0 && total !== amountCents ? (
        <Button small variant="plain" onClick={() => onUseTotal(total)}>
          Use {money(total)} as the {goalNoun}
        </Button>
      ) : null}
    </fieldset>
  );
}

function TextArea({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string | null;
}) {
  const id = useId();
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        className="input textarea"
        rows={3}
        value={value}
        maxLength={POOL_NOTES_MAX}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
      />
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Photos waiting to go up with a new pool, shown small with a way to drop each. */
function PickedPhotos({
  photos,
  onRemove,
  label,
}: {
  photos: Picked[];
  onRemove: (p: Picked) => void;
  label: (n: number) => string;
}) {
  if (!photos.length) return null;
  return (
    <ul className="photo-strip">
      {photos.map((p, n) => (
        <li key={p.url} className="photo-thumb">
          <img src={p.url} alt={label(n)} />
          <button
            type="button"
            className="photo-remove"
            aria-label={`Remove ${label(n).toLowerCase()}`}
            onClick={() => onRemove(p)}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The receipt and photos of a pool that exists: each change saves straight away. */
function PoolFiles({ pool }: { pool: PoolDetail }) {
  const client = useQueryClient();
  const set = (p: PoolDetail) => {
    client.setQueryData(keys.pool(pool.id), p);
    moneyChanged(client);
  };
  const receipt = useMutation({
    mutationFn: async (file: File) => {
      const p = await pick(file);
      return (await api.putFile<{ pool: PoolDetail }>(`/api/pools/${pool.id}/receipt`, p.blob))
        .pool;
    },
    onSuccess: set,
  });
  const removeReceipt = useMutation({
    mutationFn: () =>
      api.patch<{ pool: PoolDetail }>(`/api/pools/${pool.id}`, { removeReceipt: true }),
    onSuccess: (r) => set(r.pool),
  });
  const addPhotos = useMutation({
    mutationFn: async (files: File[]) => {
      let last: PoolDetail | null = null;
      for (const f of files.slice(0, POOL_PHOTOS_MAX - pool.photos.length)) {
        const p = await pick(f);
        last = (await api.putFile<{ pool: PoolDetail }>(`/api/pools/${pool.id}/photos`, p.blob))
          .pool;
        set(last);
      }
      return last;
    },
  });
  const removePhoto = useMutation({
    mutationFn: (fileId: string) =>
      api.del<{ pool: PoolDetail }>(`/api/pools/${pool.id}/photos/${encodeURIComponent(fileId)}`),
    onSuccess: (r) => set(r.pool),
  });
  const err = receipt.error ?? removeReceipt.error ?? addPhotos.error ?? removePhoto.error;
  return (
    <div className="stack">
      <div className="field">
        <span className="label">Receipt photo</span>
        <div className="cover-pick">
          <span className="cover-thumb">
            {pool.receipt ? (
              <img src={pool.receipt.url} alt="The receipt" />
            ) : (
              <Receipt size={26} aria-hidden="true" />
            )}
          </span>
          <div className="cluster">
            <PhotoButton
              label={pool.receipt ? 'Replace receipt photo' : 'Attach receipt photo'}
              busy={receipt.isPending}
              onFiles={(f) => receipt.mutate(f[0]!)}
            >
              {pool.receipt ? 'Replace' : 'Attach'}
            </PhotoButton>
            {pool.receipt ? (
              <Button
                small
                variant="quiet"
                busy={removeReceipt.isPending}
                aria-label="Remove receipt photo"
                onClick={() => removeReceipt.mutate()}
              >
                Remove
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      <div className="field">
        <span className="label">Photos</span>
        {pool.photos.length ? (
          <ul className="photo-strip">
            {pool.photos.map((p, n) => (
              <li key={p.id} className="photo-thumb">
                <img src={p.url} alt={`Photo ${n + 1}`} />
                <button
                  type="button"
                  className="photo-remove"
                  aria-label={`Remove photo ${n + 1}`}
                  disabled={removePhoto.isPending}
                  onClick={() => removePhoto.mutate(p.id)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {pool.photos.length < POOL_PHOTOS_MAX ? (
          <div className="cluster">
            <PhotoButton
              label="Add photos"
              multiple
              busy={addPhotos.isPending}
              onFiles={(f) => addPhotos.mutate(f)}
            >
              Add photos
            </PhotoButton>
          </div>
        ) : null}
        <p className="hint">Up to {POOL_PHOTOS_MAX}. Saved as soon as they’re added.</p>
      </div>
      <FormError
        message={
          err
            ? isApiError(err)
              ? errorMessage(err)
              : 'That photo couldn’t be read. Try a JPEG or PNG.'
            : null
        }
      />
    </div>
  );
}

function PoolForm({
  trip,
  pool,
  tripParam,
}: {
  trip: TripSummary;
  pool: PoolDetail | null;
  tripParam?: string;
}) {
  const me = useMe();
  const client = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const formId = useId();
  // The pool as it was when the form opened: saving sends only what this person changed, even
  // if someone else changed the pool meanwhile (it reloads underneath the form).
  const [original] = useState(pool);
  const [d, setD] = useState<Draft>(() => draftFrom(pool, me.id));
  const [more, setMore] = useState(
    () => !!pool && (pool.items.length > 0 || !!pool.notes || !!pool.link || !!pool.photos.length),
  );
  const [receipt, setReceipt] = useState<Picked | null>(null);
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [tried, setTried] = useState(false);
  // New pools: an automatic chat post tells the group (on unless switched off).
  const [postInChat, setPostInChat] = useState(true);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const prepare = useMutation({ mutationFn: (files: File[]) => Promise.all(files.map(pick)) });

  const editing = !!pool;
  const kind = d.kind;
  const label = amountLabel(kind);
  const name = checkPoolName(d.name);
  const hasAmount = kind !== 'pledge';
  const amount = hasAmount
    ? checkAmount(d.amount, amountNoun(kind))
    : ({ ok: true, cents: 0 } as const);
  const link = checkLink(d.link);
  const notes = checkPoolNotes(d.notes);
  const items = readItems(d.items);
  const joinable = !pool
    ? kind === 'pledge' || kind === 'optin'
    : pool.status === 'open' && pool.mode !== 'even';
  const going = trip.goingCount;

  const hint =
    kind === 'pledge'
      ? 'Everyone pledges what they can and can change it until you buy. The pool’s total is what everyone pledges.'
      : kind === 'even'
        ? `Split evenly among the ${plural(going, 'person', 'people')} going, exact to the cent. If the final cost differs, shares are recalculated.`
        : kind === 'optin'
          ? 'Split evenly among everyone who taps “I’m in.” If the final cost differs, shares are recalculated.'
          : editing
            ? 'Changing it changes everyone’s share.'
            : 'People pay you back their share, exact to the cent.';

  const save = useMutation({
    mutationFn: async () => {
      if (!name.ok || !amount.ok || !link.ok || !notes.ok || items.error) {
        throw new Error('Check the highlighted fields.');
      }
      const payBy = d.payBy || null;
      const buyOn = joinable && d.buyOn ? d.buyOn : null;
      if (pool) {
        const base = original ?? pool;
        const before = draftFrom(base, me.id);
        const body: Record<string, unknown> = {};
        if (name.value !== base.name) body.name = name.value;
        if (hasAmount && amount.cents !== base.goalCents) body.goalCents = amount.cents;
        if (d.payBy !== before.payBy) body.payBy = payBy;
        if (joinable && d.buyOn !== before.buyOn) body.buyOn = buyOn;
        if (notes.value !== base.notes) body.notes = notes.value;
        if ((link.value || null) !== base.link) body.link = link.value || null;
        if (JSON.stringify(items.items) !== JSON.stringify(base.items)) body.items = items.items;
        return (await api.patch<{ pool: PoolDetail }>(`/api/pools/${pool.id}`, body)).pool;
      }
      const made = (
        await api.post<{ pool: PoolDetail }>('/api/pools', {
          tripId: trip.id,
          name: name.value,
          mode: kind === 'bought' ? d.boughtMode : kind,
          bought: kind === 'bought',
          ...(hasAmount ? { goalCents: amount.cents } : {}),
          payBy,
          buyOn,
          collectorId: d.collectorId,
          notes: notes.value,
          ...(link.value ? { link: link.value } : {}),
          items: items.items,
          postInChat,
        })
      ).pool;
      // The pool exists now; photos follow. One that fails can be added from Edit.
      let result = made;
      try {
        if (receipt && kind === 'bought') {
          result = (
            await api.putFile<{ pool: PoolDetail }>(`/api/pools/${made.id}/receipt`, receipt.blob)
          ).pool;
        }
        for (const p of photos) {
          result = (await api.putFile<{ pool: PoolDetail }>(`/api/pools/${made.id}/photos`, p.blob))
            .pool;
        }
      } catch {
        toast('The pool is made, but a photo didn’t upload. Add it from Edit pool.');
      }
      return result;
    },
    onSuccess: (p) => {
      client.setQueryData(keys.pool(p.id), p);
      moneyChanged(client);
      if (pool) toast('Saved and logged');
      void navigate(withTrip(`/money/pools/${p.id}`, tripParam), { replace: !!pool });
    },
  });

  const serverField = (f: string) =>
    isApiError(save.error) && save.error.field === f ? save.error.message : null;
  const show = (c: { ok: true } | { ok: false; error: string }) =>
    tried && !c.ok ? c.error : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    save.mutate();
  };
  // The fields that show the server's answer next to them; anything else shows at the bottom.
  const inline = new Set([
    'name',
    'goalCents',
    'payBy',
    ...(joinable ? ['buyOn'] : []),
    ...(more ? ['notes', 'link'] : []),
    ...(editing ? [] : ['collectorId']),
  ]);
  const generalError =
    save.error && !(isApiError(save.error) && save.error.field && inline.has(save.error.field))
      ? isApiError(save.error)
        ? errorMessage(save.error)
        : save.error.message
      : null;
  const changedMeanwhile =
    !!pool &&
    !!original &&
    !save.isPending &&
    !save.isSuccess &&
    (pool.name !== original.name ||
      pool.goalCents !== original.goalCents ||
      pool.payBy !== original.payBy ||
      pool.buyOn !== original.buyOn ||
      pool.notes !== original.notes ||
      pool.link !== original.link ||
      JSON.stringify(pool.items) !== JSON.stringify(original.items));

  return (
    <form className="stack-lg" onSubmit={submit} noValidate>
      {changedMeanwhile ? (
        <Banner tone="warning" title="This pool changed while you were editing" live>
          Saving changes only what you changed here; the rest stays as it is now.
        </Banner>
      ) : null}
      {editing ? (
        <p className="callout muted">
          {POOL_MODE_LABELS[pool.mode]}
          {kind === 'bought' ? ' · already bought' : ''}. The kind stays as it started; every change
          is logged in the history.
        </p>
      ) : (
        <>
          <p className="callout muted">
            For {tripLabel(trip)}. Anyone in the group can start a pool; everyone sees it and its
            history.
          </p>
          <fieldset className="stack-sm kind-picker">
            <legend className="label">What kind?</legend>
            <div className="kind-grid">
              {KINDS.map((k) => (
                <label key={k.value} className="kind-option">
                  <input
                    type="radio"
                    name="kind"
                    value={k.value}
                    checked={kind === k.value}
                    aria-labelledby={`${formId}-${k.value}`}
                    aria-describedby={`${formId}-${k.value}-text`}
                    onChange={() => set('kind', k.value)}
                  />
                  <span className="kind-icon">{k.icon}</span>
                  <span className="kind-title" id={`${formId}-${k.value}`}>
                    {k.title}
                  </span>
                  <span className="kind-text" id={`${formId}-${k.value}-text`}>
                    {k.text}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        </>
      )}

      <section className="card stack" aria-label="Pool details">
        <Field
          label="Name"
          value={d.name}
          placeholder="e.g. Firewood"
          maxLength={60}
          onChange={(e) => set('name', e.target.value)}
          error={show(name) ?? serverField('name')}
        />
        {hasAmount ? (
          <MoneyField
            label={label}
            value={d.amount}
            onChange={(v) => set('amount', v)}
            error={show(amount) ?? serverField('goalCents')}
            hint={hint}
          />
        ) : (
          <p className="hint">{hint}</p>
        )}
        {kind === 'bought' && !editing ? (
          <div className="stack-sm">
            <Segmented
              label="Who pays you back"
              value={d.boughtMode}
              options={[
                { value: 'even', label: 'Everyone going' },
                { value: 'optin', label: 'Opt-in' },
              ]}
              onChange={(v) => set('boughtMode', v)}
            />
            <p className="hint">
              Even split among the {plural(going, 'person', 'people')} going, or opt-in: only people
              who tap “I’m in” share it.
            </p>
            <div className="field">
              <span className="label">
                Receipt photo <span className="muted">Optional</span>
              </span>
              <div className="cluster">
                {receipt ? (
                  <PickedPhotos
                    photos={[receipt]}
                    label={() => 'Receipt photo'}
                    onRemove={() => setReceipt(null)}
                  />
                ) : null}
                <PhotoButton
                  label={receipt ? 'Replace receipt photo' : 'Attach receipt photo'}
                  busy={prepare.isPending}
                  onFiles={(f) =>
                    prepare.mutate(f.slice(0, 1), { onSuccess: (p) => setReceipt(p[0] ?? null) })
                  }
                >
                  {receipt ? 'Replace' : 'Attach'}
                </PhotoButton>
              </div>
            </div>
          </div>
        ) : null}
        {!editing ? (
          <CollectorPicker
            tripId={trip.id}
            value={d.collectorId}
            onChange={(id) => set('collectorId', id)}
            error={serverField('collectorId')}
          />
        ) : null}
        <div className="field-pair">
          <Field
            label="Pay by"
            type="date"
            value={d.payBy}
            onChange={(e) => set('payBy', e.target.value)}
            hint="Optional · reminders go out 2 days before and on the day"
            error={serverField('payBy')}
          />
          {joinable ? (
            <Field
              label="Buys on"
              type="date"
              value={d.buyOn}
              onChange={(e) => set('buyOn', e.target.value)}
              hint={
                kind === 'optin' || pool?.mode === 'optin'
                  ? 'Optional · people can opt in or out until then'
                  : 'Optional · pledges can change until then'
              }
              error={serverField('buyOn')}
            />
          ) : null}
        </div>
      </section>

      <section className="card stack">
        <button
          type="button"
          className="disclosure"
          aria-expanded={more}
          onClick={() => setMore((m) => !m)}
        >
          <span className="row-main">
            <strong>More details</strong>
            <span className="row-sub">Itemized list, notes &amp; photos, store link</span>
          </span>
          <ChevronDown size={20} aria-hidden="true" className="disclosure-icon" />
        </button>
        {more ? (
          <>
            <Items
              items={d.items}
              onChange={(items) => set('items', items)}
              onUseTotal={hasAmount ? (c) => set('amount', amountText(c)) : undefined}
              amountCents={amount.ok ? amount.cents : null}
              goalNoun={amountNoun(kind)}
            />
            <TextArea
              label="Notes"
              value={d.notes}
              onChange={(v) => set('notes', v)}
              error={show(notes) ?? serverField('notes')}
            />
            {pool ? (
              <PoolFiles pool={pool} />
            ) : (
              <div className="field">
                <span className="label">Photos</span>
                <PickedPhotos
                  photos={photos}
                  label={(n) => `Photo ${n + 1}`}
                  onRemove={(p) => setPhotos((list) => list.filter((x) => x !== p))}
                />
                {photos.length < POOL_PHOTOS_MAX ? (
                  <div className="cluster">
                    <PhotoButton
                      label="Add photos"
                      multiple
                      busy={prepare.isPending}
                      onFiles={(f) =>
                        prepare.mutate(f.slice(0, POOL_PHOTOS_MAX - photos.length), {
                          onSuccess: (p) =>
                            setPhotos((list) => [...list, ...p].slice(0, POOL_PHOTOS_MAX)),
                        })
                      }
                    >
                      Add photos
                    </PhotoButton>
                  </div>
                ) : null}
                <p className="hint">Up to {POOL_PHOTOS_MAX}, like last year’s woodpile.</p>
              </div>
            )}
            <Field
              label="Store or product link"
              type="url"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="https://"
              value={d.link}
              onChange={(e) => set('link', e.target.value)}
              error={show(link) ?? serverField('link')}
            />
          </>
        ) : null}
        <FormError
          message={prepare.error ? 'That photo couldn’t be read. Try a JPEG or PNG.' : null}
        />
      </section>

      {editing ? null : (
        <div className="list">
          <SwitchRow
            title="Post in chat when created"
            sub="An automatic post tells the group"
            checked={postInChat}
            onChange={setPostInChat}
          />
        </div>
      )}

      <FormError message={generalError} />
      <Button type="submit" busy={save.isPending}>
        {editing ? 'Save changes' : 'Create pool'}
      </Button>
      {editing ? (
        <p className="footnote muted center">Changes are logged in the history for everyone.</p>
      ) : null}
    </form>
  );
}

/** New pool, for the current trip or the one in the address. */
export function NewPool() {
  const tripParam = useTripParam();
  const money = useMoney(tripParam);
  const back = { to: withTrip('/money', tripParam), label: 'Money' };
  const m = money.data;
  return (
    <div className="page">
      <NavBar back={back} title="New pool" />
      {!m ? (
        money.isPending ? (
          <Spinner label="Loading the trip" />
        ) : (
          <Banner tone="info" title="There’s no trip to add a pool to">
            {errorMessage(money.error)}
          </Banner>
        )
      ) : m.canCreate ? (
        <PoolForm trip={m.trip} pool={null} tripParam={tripParam} />
      ) : (
        <Banner tone="info" title="You can’t start a pool here">
          Members start pools on the current trip and on trips that aren’t over. Guests can still
          pledge, opt in, pay and comment.
        </Banner>
      )}
    </div>
  );
}

/** Edit pool: the same form, filled in. */
export function EditPool() {
  const { id = '' } = useParams();
  // Another pool's form starts from that pool.
  return <EditPoolScreen key={id} id={id} />;
}

function EditPoolScreen({ id }: { id: string }) {
  const tripParam = useTripParam();
  const pool = usePool(id);
  const p = pool.data;
  // Deleted while open: the last copy stays in the cache, but saving it would fail.
  const gone = isApiError(pool.error, 'not_found');
  const back = { to: withTrip(`/money/pools/${id}`, tripParam), label: p?.name ?? 'Pool' };
  return (
    <div className="page">
      <NavBar back={back} title="Edit pool" />
      {!p || gone ? (
        pool.isPending ? (
          <Spinner label="Loading the pool" />
        ) : (
          <Banner tone="info" title={gone ? 'That pool isn’t here' : 'The pool isn’t loading'}>
            {gone
              ? 'It may have been deleted. Deleted pools can be restored from the change history for 30 days.'
              : errorMessage(pool.error)}
          </Banner>
        )
      ) : p.can.manage ? (
        <PoolForm trip={p.trip} pool={p} tripParam={tripParam} />
      ) : (
        <Banner tone="info" title="Only some people can edit this pool">
          The pool’s creator, its collector, the trip’s organizers and admins can.
        </Banner>
      )}
    </div>
  );
}

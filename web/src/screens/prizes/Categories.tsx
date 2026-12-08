// Before voting (mockup Prizes-Categories): the trip's category list, members' suggestions with
// +1s, and the organizer tools (add, edit, remove and reorder categories, loser awards, what
// nominees a category takes, the crown, finalize or reopen suggestions, copy last trip's list).
// The list locks when voting opens; after that /prizes/categories shows it read-only.

import { useId, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  Clock,
  Copy,
  Crown,
  ListChecks,
  Pencil,
  Plus,
  Smile,
  Trash2,
  Trophy,
  Wrench,
} from 'lucide-react';
import {
  CATEGORY_DESCRIPTION_MAX,
  CATEGORY_NAME_MAX,
  checkCategoryDescription,
  checkCategoryEmoji,
  checkCategoryName,
  kindsNote,
  type CategoryKinds,
  type PrizeCategorySummary,
  type PrizeSuggestion,
  type PrizesView,
} from '@dg/shared/client';
import { errorMessage } from '../../api/client';
import { prizesApi, usePrizes, viewChanged, type CategoryInput } from '../../api/prizes';
import { Sheet } from '../../components/Sheet';
import {
  Button,
  FormError,
  NavBar,
  RowButton,
  Segmented,
  SwitchRow,
  cx,
} from '../../components/ui';
import { useNow, useToast } from '../../session';
import { EmojiPicker } from '../chat/EmojiPicker';
import { CloseSheet } from './CloseSheet';
import {
  CategoryEmoji,
  ConfirmSheet,
  Fold,
  LoserTag,
  PrizeAlerts,
  PrizesFallback,
  PrizesHero,
  Reigns,
  useRefetchAt,
  useTripParam,
  withTrip,
} from './parts';
import { KINDS_OPTIONS, campDay, closeLabel, inDays, moveId } from './text';

/** /prizes/categories: the list on its own (organizer tools' "Category list"). */
export function CategoryList() {
  const tripParam = useTripParam();
  const query = usePrizes(tripParam);
  useRefetchAt([query.data?.opensAt]);
  const back = { to: withTrip('/prizes', tripParam), label: 'Prizes' };
  if (!query.data) return <PrizesFallback error={query.error} tripParam={tripParam} back={back} />;
  return <Categories view={query.data} asked={tripParam} standalone />;
}

export function Categories({
  view,
  asked,
  standalone,
}: {
  view: PrizesView;
  asked?: string;
  /** Its own screen (with a back bar), not the Prizes tab's root. */
  standalone?: boolean;
}) {
  const now = useNow(60_000);
  const client = useQueryClient();
  const toast = useToast();
  const tz = view.trip.timeZone;
  const opens = campDay(view.opensAt, tz);
  // No categories and voting would have opened by now: nothing happens this trip (set up too
  // late, or an older trip that never had a list), so no countdown and no organizer tools.
  const missed = view.phase === 'none' && now >= view.opensAt;
  const before = view.phase === 'setup' || (view.phase === 'none' && !missed);
  const [editing, setEditing] = useState<
    | { kind: 'new'; from?: PrizeSuggestion }
    | { kind: 'edit'; category: PrizeCategorySummary }
    | null
  >(null);
  const [suggesting, setSuggesting] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);

  const change = useMutation({
    mutationFn: (fn: () => Promise<PrizesView>) => fn(),
    onSuccess: (next) => viewChanged(client, next, asked),
    onError: (err) => toast(errorMessage(err)),
  });
  const run = (fn: () => Promise<PrizesView>, done?: string) =>
    change.mutate(fn, { onSuccess: () => done && toast(done) });

  const ids = view.categories.map((c) => c.id);
  const move = (c: PrizeCategorySummary, by: -1 | 1) =>
    run(() => prizesApi.reorder(view.trip.id, moveId(ids, c.id, by)));
  const organizer = view.can.editList || view.can.finalize || view.can.moveClose;
  const count = view.categories.length;

  return (
    <div className="pz-page">
      <div className="pz-col pz-col-solo">
        {standalone ? (
          <div className="pz-bar">
            <NavBar back={{ to: withTrip('/prizes', asked), label: 'Prizes' }} title="Categories" />
          </div>
        ) : (
          <PrizesHero
            view={view}
            aside={
              <Link to="/prizes/hall" className="pz-hero-link">
                <Trophy size={16} aria-hidden="true" />
                Hall of Fame
              </Link>
            }
          >
            {missed ? (
              <>
                <p className="pz-hero-line">
                  <Trophy size={16} aria-hidden="true" />
                  <span>No Desert Olympics this trip</span>
                </p>
                <p className="pz-hero-tag">The rivalries will have to wait for next year.</p>
              </>
            ) : (
              <>
                <p className="pz-hero-line">
                  <Clock size={16} aria-hidden="true" />
                  <span>
                    Voting opens {opens} · {inDays(view.opensAt, tz, now)}
                  </span>
                </p>
                <p className="pz-hero-tag">Plenty of time to start a rivalry.</p>
              </>
            )}
          </PrizesHero>
        )}
        <div className="pz-stack">
          {standalone ? null : <PrizeAlerts />}
          <section className="pz-card" aria-labelledby="pz-list">
            <div className="pz-card-head">
              <h2 id="pz-list" className="pz-card-title">
                {view.trip.year} categories
              </h2>
              <p className="pz-card-sub">
                {count ? `${count} ${count === 1 ? 'category' : 'categories'}` : 'None yet'}
              </p>
              {missed ? null : (
                <p className="pz-card-sub">
                  {before
                    ? `The list locks when voting opens ${opens}`
                    : `Locked ${opens}, when voting opened`}
                </p>
              )}
            </div>
            {count ? (
              <ul className="pz-rows">
                {view.categories.map((c, i) => (
                  <li key={c.id} className="pz-row pz-row-static">
                    <CategoryEmoji emoji={c.emoji} />
                    <span className="pz-row-main">
                      <span className="pz-row-title">
                        <span>{c.name}</span>
                        {c.loser ? <LoserTag /> : null}
                        {c.crown ? (
                          <span className="pz-tag pz-tag-crown">
                            <Crown size={12} aria-hidden="true" />
                            Crown
                          </span>
                        ) : null}
                      </span>
                      {c.description || kindsNote(c.kinds) ? (
                        <span className="pz-row-sub">
                          {[c.description, kindsNote(c.kinds)].filter(Boolean).join(' ')}
                        </span>
                      ) : null}
                      {c.crown && c.reigning.length ? <Reigns people={c.reigning} /> : null}
                    </span>
                    {view.can.editList ? (
                      <span className="pz-row-tools">
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Move ${c.name} up`}
                          disabled={i === 0 || change.isPending}
                          onClick={() => move(c, -1)}
                        >
                          <ArrowUp size={18} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Move ${c.name} down`}
                          disabled={i === count - 1 || change.isPending}
                          onClick={() => move(c, 1)}
                        >
                          <ArrowDown size={18} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Edit ${c.name}`}
                          onClick={() => setEditing({ kind: 'edit', category: c })}
                        >
                          <Pencil size={18} aria-hidden="true" />
                        </button>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : view.can.editList ? (
              <div className="pz-empty-list stack-sm">
                <p className="muted">
                  No categories yet. Add some, and members can suggest more until you finalize.
                </p>
                <div className="cluster">
                  <Button
                    small
                    icon={<Plus size={18} aria-hidden="true" />}
                    onClick={() => setEditing({ kind: 'new' })}
                  >
                    Add a category
                  </Button>
                  {view.can.copyCategories ? (
                    <Button
                      small
                      variant="secondary"
                      icon={<Copy size={18} aria-hidden="true" />}
                      busy={change.isPending}
                      onClick={() =>
                        run(() => prizesApi.copyCategories(view.trip.id), 'Copied last trip’s list')
                      }
                    >
                      Copy last trip’s categories
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="pz-none">
                {missed
                  ? 'No prizes were set up for this trip.'
                  : 'No categories yet. Organizers set them up.'}
              </p>
            )}
          </section>

          {before ? (
            <Suggestions
              view={view}
              busy={change.isPending}
              onSuggest={() => setSuggesting(true)}
              onAdd={(s) => setEditing({ kind: 'new', from: s })}
              run={run}
            />
          ) : null}

          {organizer && before ? (
            <Fold
              title="Organizer tools"
              sub="Only organizers and admins see this"
              icon={<Wrench size={18} aria-hidden="true" />}
              startOpen
            >
              <ul className="pz-tools">
                {view.can.editList ? (
                  <li>
                    <RowButton
                      icon={<Plus size={18} aria-hidden="true" />}
                      title="Add a category"
                      sub="New, or from a suggestion"
                      chevron
                      onClick={() => setEditing({ kind: 'new' })}
                    />
                  </li>
                ) : null}
                {view.can.copyCategories ? (
                  <li>
                    <RowButton
                      icon={<Copy size={18} aria-hidden="true" />}
                      title="Copy last trip’s categories"
                      sub="Names, emoji, loser awards and crowns"
                      disabled={change.isPending}
                      onClick={() =>
                        run(() => prizesApi.copyCategories(view.trip.id), 'Copied last trip’s list')
                      }
                    />
                  </li>
                ) : null}
                {view.can.finalize ? (
                  <li>
                    <RowButton
                      icon={<ListChecks size={18} aria-hidden="true" />}
                      title={view.finalized ? 'Reopen suggestions' : 'Finalize list'}
                      sub={
                        view.finalized ? `List finalized · locks ${opens}` : 'Closes suggestions'
                      }
                      disabled={change.isPending}
                      onClick={() =>
                        run(
                          () => prizesApi.finalize(view.trip.id, !view.finalized),
                          view.finalized ? 'Suggestions are open again' : 'List finalized',
                        )
                      }
                    />
                  </li>
                ) : null}
                {view.can.moveClose && count ? (
                  <li>
                    <RowButton
                      icon={<Clock size={18} aria-hidden="true" />}
                      title="Move close time"
                      sub={`Now ${closeLabel(view.closesAt, tz)}`}
                      chevron
                      onClick={() => setCloseOpen(true)}
                    />
                  </li>
                ) : null}
              </ul>
              <p className="pz-fold-foot">
                Use the arrows on each category to set the ceremony order.
              </p>
            </Fold>
          ) : null}
        </div>
      </div>

      {view.can.editList ? (
        <CategorySheet
          view={view}
          asked={asked}
          editing={editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {view.can.suggest ? (
        <SuggestSheet
          view={view}
          asked={asked}
          open={suggesting}
          onClose={() => setSuggesting(false)}
        />
      ) : null}
      {view.can.moveClose ? (
        <CloseSheet
          view={view}
          asked={asked}
          open={closeOpen}
          onClose={() => setCloseOpen(false)}
        />
      ) : null}
    </div>
  );
}

function Suggestions({
  view,
  busy,
  onSuggest,
  onAdd,
  run,
}: {
  view: PrizesView;
  busy: boolean;
  onSuggest: () => void;
  onAdd: (s: PrizeSuggestion) => void;
  run: (fn: () => Promise<PrizesView>, done?: string) => void;
}) {
  const closed = view.finalized;
  if (!view.suggestions.length && !view.can.suggest && !closed) return null;
  return (
    <section className="pz-card" aria-labelledby="pz-sugs">
      <div className="pz-card-head pz-card-head-row">
        <div>
          <h2 id="pz-sugs" className="pz-card-title">
            Suggestions
          </h2>
          <p className="pz-card-sub">
            {closed ? 'Closed: the list is final' : '+1 the ones you want on the list'}
          </p>
        </div>
        {view.can.suggest ? (
          <Button
            small
            variant="secondary"
            icon={<Plus size={16} aria-hidden="true" />}
            aria-label="Suggest a category"
            onClick={onSuggest}
          >
            Suggest
          </Button>
        ) : closed ? (
          <span className="pz-tag">Closed</span>
        ) : null}
      </div>
      {view.suggestions.length ? (
        <ul className="pz-rows">
          {view.suggestions.map((s) => (
            <li key={s.id} className="pz-row pz-row-static">
              <CategoryEmoji emoji={s.emoji} />
              <span className="pz-row-main">
                <span className="pz-row-title">
                  <span>{s.name}</span>
                  <span className="pz-row-by">· by {s.mine ? 'you' : s.by.nickname}</span>
                </span>
                {s.description ? <span className="pz-row-sub">{s.description}</span> : null}
              </span>
              <span className="pz-row-tools">
                {view.can.editList ? (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Add ${s.name} to the list`}
                    onClick={() => onAdd(s)}
                  >
                    <Plus size={18} aria-hidden="true" />
                  </button>
                ) : null}
                {s.canRemove ? (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove the suggestion ${s.name}`}
                    disabled={busy}
                    onClick={() =>
                      run(() => prizesApi.removeSuggestion(s.id), 'Suggestion removed')
                    }
                  >
                    <Trash2 size={18} aria-hidden="true" />
                  </button>
                ) : null}
                <button
                  type="button"
                  className={cx('pz-plus', s.plussed && 'is-on')}
                  aria-pressed={s.plussed}
                  aria-label={`+1 ${s.name}, ${s.plusOnes} so far`}
                  disabled={busy || s.mine || !view.can.suggest}
                  title={s.mine ? 'Your own suggestion' : undefined}
                  onClick={() => run(() => prizesApi.plusOne(s.id, !s.plussed))}
                >
                  +1 <span className="pz-plus-n">{s.plusOnes}</span>
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="pz-none">
          {closed ? 'No suggestions.' : 'No suggestions yet. Got a category in mind?'}
        </p>
      )}
    </section>
  );
}

/** Pure: the category form's values checked, or the first problem. Tested in forms.test.ts. */
export function categoryInput(f: {
  name: string;
  emoji: string;
  description: string;
  kinds: CategoryKinds;
  loser: boolean;
  crown: boolean;
}): { ok: true; body: CategoryInput } | { ok: false; error: string } {
  const name = checkCategoryName(f.name);
  if (!name.ok) return name;
  const emoji = checkCategoryEmoji(f.emoji);
  if (!emoji.ok) return emoji;
  const description = checkCategoryDescription(f.description);
  if (!description.ok) return description;
  return {
    ok: true,
    body: {
      name: name.value,
      emoji: emoji.value,
      description: description.value,
      kinds: f.kinds,
      loser: f.loser,
      crown: f.crown,
    },
  };
}

function CategorySheet({
  view,
  asked,
  editing,
  onClose,
}: {
  view: PrizesView;
  asked?: string;
  editing:
    | { kind: 'new'; from?: PrizeSuggestion }
    | { kind: 'edit'; category: PrizeCategorySummary }
    | null;
  onClose: () => void;
}) {
  const title = editing?.kind === 'edit' ? 'Edit category' : 'Add a category';
  return (
    <Sheet open={editing !== null} onClose={onClose} title={title}>
      {editing ? (
        <CategoryForm view={view} asked={asked} editing={editing} onClose={onClose} />
      ) : null}
    </Sheet>
  );
}

function CategoryForm({
  view,
  asked,
  editing,
  onClose,
}: {
  view: PrizesView;
  asked?: string;
  editing:
    { kind: 'new'; from?: PrizeSuggestion } | { kind: 'edit'; category: PrizeCategorySummary };
  onClose: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const start =
    editing.kind === 'edit'
      ? editing.category
      : {
          name: editing.from?.name ?? '',
          emoji: editing.from?.emoji ?? '',
          description: editing.from?.description ?? '',
          kinds: 'any' as CategoryKinds,
          loser: false,
          crown: false,
        };
  const [name, setName] = useState(start.name);
  const [emoji, setEmoji] = useState(start.emoji);
  const [description, setDescription] = useState(start.description);
  const [kinds, setKinds] = useState<CategoryKinds>(start.kinds);
  const [loser, setLoser] = useState(start.loser);
  const [crown, setCrown] = useState(start.crown);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation({
    mutationFn: (id: string) => prizesApi.removeCategory(id),
    onSuccess: (next) => {
      viewChanged(client, next, asked);
      toast('Category removed');
      onClose();
    },
  });

  const save = async () => {
    const checked = categoryInput({ name, emoji, description, kinds, loser, crown });
    if (!checked.ok) return setError(checked.error);
    setBusy(true);
    setError(null);
    try {
      const next =
        editing.kind === 'edit'
          ? await prizesApi.editCategory(editing.category.id, checked.body)
          : await prizesApi.addCategory(view.trip.id, {
              ...checked.body,
              ...(editing.from ? { suggestionId: editing.from.id } : {}),
            });
      viewChanged(client, next, asked);
      toast(editing.kind === 'edit' ? 'Saved' : `Added ${checked.body.name}`);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="stack pz-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {editing.kind === 'new' && editing.from ? (
        <p className="pz-sheet-sub">Suggested by {editing.from.by.nickname}</p>
      ) : null}
      <CategoryFields
        name={name}
        setName={setName}
        emoji={emoji}
        setEmoji={setEmoji}
        description={description}
        setDescription={setDescription}
      />
      <Segmented label="Nominees" value={kinds} onChange={setKinds} options={KINDS_OPTIONS} />
      <p className="hint">
        {kinds === 'any'
          ? 'Nominees can be people, teams, write-ins, photos or chat messages.'
          : kinds === 'people'
            ? 'Nominees are people, teams and write-ins.'
            : kindsNote(kinds)}
      </p>
      <div className="list">
        <SwitchRow
          title="Loser award"
          sub="All in good fun. It still counts on the leaderboard."
          checked={loser}
          onChange={setLoser}
        />
        <SwitchRow
          title="Crown"
          sub="Winners wear a crown in the chat until the next ceremony."
          checked={crown}
          onChange={setCrown}
          icon={<Crown size={18} aria-hidden="true" />}
        />
      </div>
      <FormError message={error} />
      <Button type="submit" busy={busy}>
        {editing.kind === 'edit' ? 'Save' : 'Add category'}
      </Button>
      {editing.kind === 'edit' ? (
        <>
          <Button
            variant="quiet"
            className="pz-danger-text"
            icon={<Trash2 size={18} aria-hidden="true" />}
            onClick={() => {
              remove.reset();
              setConfirm(true);
            }}
          >
            Remove category
          </Button>
          <ConfirmSheet
            open={confirm}
            onClose={() => setConfirm(false)}
            title={`Remove ${editing.category.name}?`}
            action="Remove category"
            danger
            busy={remove.isPending}
            error={remove.error ? errorMessage(remove.error) : null}
            onConfirm={() => remove.mutate(editing.category.id)}
          >
            <p>It comes off this trip’s list. You can add it again until voting opens.</p>
          </ConfirmSheet>
        </>
      ) : null}
    </form>
  );
}

/** Name, emoji and description: the category form's and the suggestion form's fields. */
function CategoryFields({
  name,
  setName,
  emoji,
  setEmoji,
  description,
  setDescription,
}: {
  name: string;
  setName: (v: string) => void;
  emoji: string;
  setEmoji: (v: string) => void;
  description: string;
  setDescription: (v: string) => void;
}) {
  const nameId = useId();
  const emojiId = useId();
  const emojiHint = useId();
  const descId = useId();
  const [picking, setPicking] = useState(false);
  return (
    <>
      <div className="pz-name-row">
        <div className="field pz-emoji-field">
          <label className="label" htmlFor={emojiId}>
            Emoji
          </label>
          <div className="input-wrap">
            <input
              id={emojiId}
              className="input pz-emoji-input"
              value={emoji}
              maxLength={16}
              placeholder="🏆"
              aria-describedby={emojiHint}
              autoComplete="off"
              onChange={(e) => setEmoji(e.target.value)}
            />
            <button
              type="button"
              className="icon-button"
              aria-label="Choose an emoji"
              title="Choose an emoji"
              onClick={() => setPicking(true)}
            >
              <Smile size={22} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="field pz-name-field">
          <label className="label" htmlFor={nameId}>
            Name
          </label>
          <input
            id={nameId}
            className="input"
            value={name}
            maxLength={CATEGORY_NAME_MAX + 10}
            placeholder="e.g. Best Costume"
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      </div>
      <p className="hint" id={emojiHint}>
        One emoji: tap the smiley to choose, or type one from your keyboard.
      </p>
      <EmojiPicker
        open={picking}
        title="Category emoji"
        custom={false}
        onClose={() => setPicking(false)}
        onPick={(e) => {
          setEmoji(e);
          setPicking(false);
        }}
      />
      <div className="field">
        <label className="label" htmlFor={descId}>
          Description <span className="muted">(optional)</span>
        </label>
        <input
          id={descId}
          className="input"
          value={description}
          maxLength={CATEGORY_DESCRIPTION_MAX + 20}
          placeholder="e.g. Dressed up, for no reason."
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
    </>
  );
}

function SuggestSheet({
  view,
  asked,
  open,
  onClose,
}: {
  view: PrizesView;
  asked?: string;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Suggest a category">
      <SuggestForm view={view} asked={asked} onClose={onClose} />
    </Sheet>
  );
}

function SuggestForm({
  view,
  asked,
  onClose,
}: {
  view: PrizesView;
  asked?: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const checked = categoryInput({
      name,
      emoji,
      description,
      kinds: 'any',
      loser: false,
      crown: false,
    });
    if (!checked.ok) return setError(checked.error);
    setBusy(true);
    setError(null);
    try {
      const next = await prizesApi.suggest(view.trip.id, {
        name: checked.body.name,
        emoji: checked.body.emoji,
        description: checked.body.description,
      });
      viewChanged(client, next, asked);
      toast('Suggested. Now rally some +1s.');
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="stack pz-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className="pz-sheet-sub">Organizers pick from the suggestions with the most +1s.</p>
      <CategoryFields
        name={name}
        setName={setName}
        emoji={emoji}
        setEmoji={setEmoji}
        description={description}
        setDescription={setDescription}
      />
      <FormError message={error} />
      <Button type="submit" busy={busy}>
        Suggest
      </Button>
    </form>
  );
}

// Search (design/mockups/Search.dc.html): one box for the whole app, across all trips. Results
// come grouped Chat (text, voice-note transcripts, GIF titles, polls, automatic posts), Media
// (captions, hashtags, people tagged), Money (pools), Prizes (write-ins, "for" lines and
// reasons) and People, with tabs to see one group, and recent searches kept on this phone.

import { useId, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { SearchResults } from '@dg/shared/client';
import {
  ChevronRight,
  CircleDollarSign,
  CircleX,
  History,
  Images,
  Megaphone,
  MessageCircle,
  Search as SearchIcon,
  Trophy,
  User,
} from 'lucide-react';
import { api, errorMessage } from '../api/client';
import { useHome } from '../api/queries';
import { Avatar } from '../components/art';
import { Banner, NavBar, Segmented, Spinner } from '../components/ui';
import { useDebounced } from '../lib/hooks';
import { backTo } from '../lib/previousPath';
import { useMe, useNow } from '../session';
import { messageSummary } from './chat/layout';
import {
  addRecent,
  chatResultLine,
  chatResultPath,
  excerpt,
  highlight,
  loadRecent,
  mediaResultLine,
  mediaResultTitle,
  personResultLine,
  planSection,
  poolResultLines,
  prizeResultLines,
  saveRecent,
  searchTabs,
  searchWordsOf,
  totalResults,
  SEARCH_PLACEHOLDER,
  type SearchTab,
} from './search';

const TABS: readonly SearchTab[] = ['all', 'chat', 'media', 'money', 'prizes', 'people'];

function Marked({ text, words }: { text: string; words: readonly string[] }) {
  return (
    <>
      {highlight(text, words).map((p, i) =>
        p.hit ? (
          <mark key={i} className="search-mark">
            {p.s}
          </mark>
        ) : (
          <span key={i}>{p.s}</span>
        ),
      )}
    </>
  );
}

function Group({
  icon,
  title,
  count,
  onSeeAll,
  children,
}: {
  icon: ReactNode;
  title: string;
  count: string;
  onSeeAll: (() => void) | null;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="search-group" aria-labelledby={id}>
      <div className="search-group-head">
        <h2 className="search-group-title" id={id}>
          {icon}
          {title}
          <span className="search-group-count">{count}</span>
        </h2>
        {onSeeAll ? (
          <button
            type="button"
            className="search-see-all"
            aria-label={`See all ${title.toLowerCase()} results`}
            onClick={onSeeAll}
          >
            See all
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <ul className="list search-list">{children}</ul>
    </section>
  );
}

/** A chat result's matched title (if it matched a thread, pin, or bookmark title). */
function chatMatchedTitle(hit: SearchResults['chat'][number]): string | null {
  const m = hit.message;
  if ((hit.matchedIn === 'thread_title' || hit.matchedIn === 'pin_title') && m.title) {
    return m.title;
  }
  if (hit.matchedIn === 'bookmark_title' && m.bookmarkTitle) {
    return m.bookmarkTitle;
  }
  return null;
}

/** A chat result's main line: the words that matched (a transcript's excerpt), or the message. */
function chatText(hit: SearchResults['chat'][number], meId: string, words: string[]): string {
  const m = hit.message;
  if (hit.matchedIn === 'transcript' && m.voice?.transcript.status === 'done') {
    return `“${excerpt(m.voice.transcript.text, words)}”`;
  }
  return excerpt(messageSummary(m, meId), words);
}

export function Search() {
  const me = useMe();
  const now = useNow(60_000);
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  // Where Back goes: the screen Search was opened from (worked out once, as it opens).
  const [back] = useState(() => backTo(location.pathname));
  const [text, setText] = useState(() => params.get('q') ?? '');
  const tabParam = params.get('tab') as SearchTab | null;
  const tab: SearchTab = tabParam && TABS.includes(tabParam) ? tabParam : 'all';
  const [recent, setRecent] = useState(() => loadRecent(me.id));
  const home = useHome();
  const currentTripId = home.data?.current?.id ?? null;

  const q = useDebounced(text.trim(), 300);
  const results = useQuery({
    queryKey: ['search', q],
    queryFn: () => api.get<SearchResults>(`/api/search?q=${encodeURIComponent(q)}&kind=all`),
    enabled: q.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  const setQuery = (value: string) => {
    setText(value);
    const next = new URLSearchParams(params);
    if (value.trim()) next.set('q', value.trim());
    else next.delete('q');
    next.delete('tab');
    setParams(next, { replace: true });
  };
  const setTab = (t: SearchTab) => {
    const next = new URLSearchParams(params);
    if (t === 'all') next.delete('tab');
    else next.set('tab', t);
    setParams(next, { replace: true });
  };
  const remember = (value = text) => {
    const list = addRecent(recent, value);
    setRecent(list);
    saveRecent(me.id, list);
  };
  const clearRecent = () => {
    setRecent([]);
    saveRecent(me.id, []);
  };
  const open = (to: string) => {
    remember();
    void navigate(to);
  };

  const data = q && results.data && results.data.query === q ? results.data : null;
  const words = searchWordsOf(data?.query ?? q);
  const typed = text.trim();
  const chat = data ? planSection(data.chat, tab, 'chat') : null;
  const media = data ? planSection(data.media, tab, 'media') : null;
  const pools = data ? planSection(data.pools, tab, 'money') : null;
  const prizes = data ? planSection(data.prizes, tab, 'prizes') : null;
  const people = data ? planSection(data.people, tab, 'people') : null;
  const any = data ? totalResults(data) > 0 : false;

  return (
    <div className="page search-page">
      <NavBar title="Search" back={back} />
      <div role="search" className="search-field">
        <SearchIcon size={20} aria-hidden="true" />
        <input
          type="search"
          className="search-field-input"
          aria-label="Search the whole app"
          placeholder={SEARCH_PLACEHOLDER}
          autoComplete="off"
          enterKeyHint="search"
          // Search opens ready to type.
          autoFocus
          value={text}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && typed) {
              remember();
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
        {text ? (
          <button
            type="button"
            className="search-field-clear"
            aria-label="Clear search"
            onClick={() => setQuery('')}
          >
            <CircleX size={20} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {data && any ? (
        <Segmented
          label="Show results from"
          value={tab}
          options={searchTabs(data)}
          onChange={setTab}
        />
      ) : null}

      {!typed ? (
        <p className="search-hint">
          Searches chat (including thread, pin and bookmark titles, voice-note transcripts and GIF
          titles), photo captions and tags, pools, prize evidence and people, across all trips.
        </p>
      ) : results.isError && !data ? (
        <Banner tone="warning">{errorMessage(results.error)}</Banner>
      ) : !data ? (
        <Spinner label="Searching" />
      ) : !any ? (
        <div className="search-none" role="status">
          <SearchIcon size={28} aria-hidden="true" />
          <span className="search-none-title">No matches for “{data.query}”</span>
          <span className="search-none-sub">
            Not even a tumbleweed. Try a name, a #hashtag or a pool.
          </span>
        </div>
      ) : (
        <>
          {chat ? (
            <Group
              icon={<MessageCircle size={16} aria-hidden="true" />}
              title="Chat"
              count={String(chat.total)}
              onSeeAll={chat.seeAll ? () => setTab('chat') : null}
            >
              {chat.shown.map((hit) => {
                const m = hit.message;
                const to = chatResultPath(hit);
                const title = chatMatchedTitle(hit);
                return (
                  <li key={m.id}>
                    <Link
                      className="row search-row"
                      to={to}
                      onClick={(e) => {
                        e.preventDefault();
                        open(to);
                      }}
                    >
                      {m.author ? (
                        <Avatar person={m.author} size={28} />
                      ) : (
                        <span className="search-auto" aria-hidden="true">
                          <Megaphone size={16} />
                        </span>
                      )}
                      <span className="row-main">
                        {title ? (
                          <>
                            <span className="row-title search-row-strong">
                              <Marked text={title} words={words} />
                            </span>
                            <span className="row-sub search-row-quote">
                              {messageSummary(m, me.id)}
                            </span>
                          </>
                        ) : (
                          <span className="row-title search-row-text">
                            <Marked text={chatText(hit, me.id, words)} words={words} />
                          </span>
                        )}
                        <span className="row-sub">{chatResultLine(hit, me.id, now)}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </Group>
          ) : null}
          {media ? (
            <Group
              icon={<Images size={16} aria-hidden="true" />}
              title="Media"
              count={`${media.total} · captions and tags`}
              onSeeAll={media.seeAll ? () => setTab('media') : null}
            >
              {media.shown.map((hit) => {
                const t = hit.item;
                const to = `/media/item/${encodeURIComponent(t.id)}`;
                return (
                  <li key={t.id}>
                    <Link
                      className="row search-row"
                      to={to}
                      onClick={(e) => {
                        e.preventDefault();
                        open(to);
                      }}
                    >
                      {t.thumb ? (
                        <img className="search-media-thumb" src={t.thumb} alt="" loading="lazy" />
                      ) : (
                        <span className="search-media-thumb" aria-hidden="true" />
                      )}
                      <span className="row-main">
                        <span className="row-title search-row-strong">
                          {t.type === 'video' && t.caption.trim() ? (
                            <span className="visually-hidden">Video: </span>
                          ) : null}
                          <Marked text={mediaResultTitle(hit)} words={words} />
                        </span>
                        <span className="row-sub">
                          <Marked
                            text={mediaResultLine(
                              hit,
                              me.id,
                              currentTripId,
                              data?.people ?? [],
                              words,
                            )}
                            words={words}
                          />
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </Group>
          ) : null}
          {pools ? (
            <Group
              icon={<CircleDollarSign size={16} aria-hidden="true" />}
              title="Money"
              count={pools.total === 1 ? '1 pool' : `${pools.total} pools`}
              onSeeAll={pools.seeAll ? () => setTab('money') : null}
            >
              {pools.shown.map((p) => {
                const lines = poolResultLines(p, me.id, currentTripId);
                const to =
                  p.tripId === currentTripId
                    ? `/money/pools/${encodeURIComponent(p.poolId)}`
                    : `/trips/${encodeURIComponent(p.tripId)}`;
                return (
                  <li key={p.poolId}>
                    <Link
                      className="row search-row"
                      to={to}
                      onClick={(e) => {
                        e.preventDefault();
                        open(to);
                      }}
                    >
                      <span className="search-pool-icon" aria-hidden="true">
                        <CircleDollarSign size={18} />
                      </span>
                      <span className="row-main">
                        <span className="search-pool-head">
                          <span className="row-title search-row-strong">
                            <Marked text={p.name} words={words} />
                          </span>
                          {lines.amount ? (
                            <span className="search-pool-amount">{lines.amount}</span>
                          ) : null}
                        </span>
                        <span className="row-sub">
                          <Marked text={lines.sub} words={words} />
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </Group>
          ) : null}
          {prizes ? (
            <Group
              icon={<Trophy size={16} aria-hidden="true" />}
              title="Games"
              count={`${prizes.total} · evidence and nominees`}
              onSeeAll={prizes.seeAll ? () => setTab('prizes') : null}
            >
              {prizes.shown.map((hit, i) => {
                const lines = prizeResultLines(hit, currentTripId);
                return (
                  <li key={`${hit.nomineeId}:${i}`}>
                    <Link
                      className="row search-row"
                      to={lines.to}
                      onClick={(e) => {
                        e.preventDefault();
                        open(lines.to);
                      }}
                    >
                      {hit.thumb ? (
                        <img className="search-media-thumb" src={hit.thumb} alt="" loading="lazy" />
                      ) : (
                        <span className="search-pool-icon" aria-hidden="true">
                          <Trophy size={18} />
                        </span>
                      )}
                      <span className="row-main">
                        <span className="row-title search-row-strong">
                          <Marked text={lines.title} words={words} />
                        </span>
                        {lines.quote ? (
                          <span className="row-sub search-row-quote">
                            <Marked text={lines.quote} words={words} />
                          </span>
                        ) : null}
                        <span className="row-sub">{lines.sub}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </Group>
          ) : null}
          {people ? (
            <Group
              icon={<User size={16} aria-hidden="true" />}
              title="People"
              count={String(people.total)}
              onSeeAll={people.seeAll ? () => setTab('people') : null}
            >
              {people.shown.map((p) => {
                const to = `/people/${encodeURIComponent(p.id)}`;
                return (
                  <li key={p.id}>
                    <Link
                      className="row search-row"
                      to={to}
                      onClick={(e) => {
                        e.preventDefault();
                        open(to);
                      }}
                    >
                      <Avatar person={p} size={28} />
                      <span className="row-main">
                        <span className="row-title search-row-strong">
                          <Marked text={p.nickname} words={words} />
                        </span>
                        <span className="row-sub">{personResultLine(p, me.id)}</span>
                      </span>
                      <ChevronRight className="row-chevron" size={16} aria-hidden="true" />
                    </Link>
                  </li>
                );
              })}
            </Group>
          ) : null}
        </>
      )}

      {recent.length ? (
        <RecentSearches list={recent} onPick={setQuery} onClear={clearRecent} />
      ) : null}
    </div>
  );
}

function RecentSearches({
  list,
  onPick,
  onClear,
}: {
  list: readonly string[];
  onPick: (q: string) => void;
  onClear: () => void;
}) {
  const id = useId();
  return (
    <section className="search-group" aria-labelledby={id}>
      <div className="search-group-head">
        <h2 className="search-group-title" id={id}>
          Recent searches
        </h2>
        <button
          type="button"
          className="search-see-all"
          aria-label="Clear recent searches"
          onClick={onClear}
        >
          Clear
        </button>
      </div>
      <div role="group" aria-label="Recent searches" className="search-recent">
        {list.map((s) => (
          <button key={s} type="button" className="search-chip" onClick={() => onPick(s)}>
            <History size={15} aria-hidden="true" />
            {s}
          </button>
        ))}
      </div>
    </section>
  );
}

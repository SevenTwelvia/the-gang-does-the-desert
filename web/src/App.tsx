import { Suspense, lazy, useEffect, useRef } from 'react';
import {
  Navigate,
  NavLink,
  Outlet,
  createBrowserRouter,
  useLocation,
  useNavigate,
  type RouteObject,
} from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { useQueryClient } from '@tanstack/react-query';
import { APP_NAME, type Me } from '@dg/shared/client';
import {
  CircleDollarSign,
  CloudOff,
  House,
  Images,
  MessageCircle,
  RefreshCw,
  Search as SearchIcon,
  Trophy,
  type LucideIcon,
} from 'lucide-react';
import { useChatBadge, useOutboxRunner } from './api/chat';
import { useMediaBadge } from './api/media';
import { usePrizesBadge } from './api/prizes';
import { useRefetchAt } from './lib/refetchAt';
import { installDropGuard } from './lib/dropGuard';
import { useMediaQueueRunner } from './lib/mediaQueue';
import { keys, useBootstrap, useHome, usePushStatus } from './api/queries';
import { AppIcon, Avatar } from './components/art';
import { Button, Spinner, cx } from './components/ui';
import { useLiveUpdates } from './lib/live';
// Registers how chat photos, videos and voice notes upload before their message posts, so the
// outbox can finish them from any screen.
import './lib/chatPrepare';
import { useLiveLocationSharing } from './lib/liveLocation';
import { notePath } from './lib/previousPath';
import { syncPush } from './lib/push';
import { applyTripAccent } from './lib/accent';
import { applyAppearance } from './lib/theme';
import { checkForUpdate, useUpdateReady } from './lib/updates';
import { redirectFor } from './routing';
import { MeProvider, ReauthProvider, useMe } from './session';
import { Tour, TOUR_STEPS, useTour } from './screens/Tour';
import { Home } from './screens/Home';
import { MediaBestOf } from './screens/media/BestOf';
import { MediaScreen } from './screens/media/Media';
import { MediaTrash } from './screens/media/Trash';
import { MediaUpload } from './screens/media/Upload';
import { MediaViewer } from './screens/media/Viewer';
import { SetupCode } from './screens/SetupCode';
import { CreateAccount } from './screens/CreateAccount';
import { InviteLanding } from './screens/InviteLanding';
import { SignIn } from './screens/SignIn';
import { RecoverFinish } from './screens/RecoverFinish';
import { WelcomeProfile } from './screens/WelcomeProfile';
import { InstallGuide } from './screens/InstallGuide';
import { WelcomeNotifications } from './screens/WelcomeNotifications';
import { AccountSettings, AdminSettings, Settings, TripSettings } from './screens/Settings';
import { NotificationSettings } from './screens/NotificationSettings';
import { PasskeySettings } from './screens/PasskeySettings';
import { PasswordSettings } from './screens/PasswordSettings';
import { PersonScreen } from './screens/PersonScreen';
import { NotFound } from './screens/NotFound';

// Screens only admins open load when first needed, keeping the first download small.
const Members = lazy(() => import('./screens/Members').then((m) => ({ default: m.Members })));
const Weather = lazy(() => import('./screens/Weather').then((m) => ({ default: m.Weather })));
const Directions = lazy(() =>
  import('./screens/Directions').then((m) => ({ default: m.Directions })),
);
const TripSetup = lazy(() => import('./screens/TripSetup').then((m) => ({ default: m.TripSetup })));
const NewTrip = lazy(() => import('./screens/TripSetup').then((m) => ({ default: m.NewTrip })));
const PastTrip = lazy(() => import('./screens/PastTrip').then((m) => ({ default: m.PastTrip })));
const Money = lazy(() => import('./screens/money/Money').then((m) => ({ default: m.Money })));
const Pools = lazy(() => import('./screens/money/Pools').then((m) => ({ default: m.Pools })));
const MoneyHistory = lazy(() =>
  import('./screens/money/History').then((m) => ({ default: m.MoneyHistory })),
);
const Pool = lazy(() => import('./screens/money/Pool').then((m) => ({ default: m.Pool })));
const NewPool = lazy(() =>
  import('./screens/money/PoolForm').then((m) => ({ default: m.NewPool })),
);
const EditPool = lazy(() =>
  import('./screens/money/PoolForm').then((m) => ({ default: m.EditPool })),
);
const Chat = lazy(() => import('./screens/chat/Chat').then((m) => ({ default: m.Chat })));
const ChatThread = lazy(() => import('./screens/chat/Thread').then((m) => ({ default: m.Thread })));
const ChatPins = lazy(() => import('./screens/chat/Pins').then((m) => ({ default: m.Pins })));
const Prizes = lazy(() => import('./screens/prizes/Prizes').then((m) => ({ default: m.Prizes })));
const PrizeCategories = lazy(() =>
  import('./screens/prizes/Categories').then((m) => ({ default: m.CategoryList })),
);
const PrizesLive = lazy(() => import('./screens/prizes/Live').then((m) => ({ default: m.Live })));
const PrizesPresent = lazy(() =>
  import('./screens/prizes/Present').then((m) => ({ default: m.Present })),
);
const HallOfFame = lazy(() =>
  import('./screens/prizes/HallOfFame').then((m) => ({ default: m.HallOfFame })),
);
const Tv = lazy(() => import('./screens/prizes/Tv').then((m) => ({ default: m.Tv })));
const Search = lazy(() => import('./screens/Search').then((m) => ({ default: m.Search })));
const RecoverySheet = lazy(() =>
  import('./screens/RecoverySheet').then((m) => ({ default: m.RecoverySheet })),
);

export const TABS: ReadonlyArray<{ to: string; label: string; icon: LucideIcon }> = [
  { to: '/', label: 'Home', icon: House },
  { to: '/money', label: 'Money', icon: CircleDollarSign },
  { to: '/media', label: 'Media', icon: Images },
  { to: '/chat', label: 'Chat', icon: MessageCircle },
  { to: '/games', label: 'Games', icon: Trophy },
];

function Splash() {
  return (
    <div className="splash" role="status">
      <AppIcon size={72} />
      <span className="visually-hidden">Loading {APP_NAME}</span>
    </div>
  );
}

function Offline({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  return (
    <main className="screen">
      <div className="screen-hero">
        <AppIcon size={72} />
        <CloudOff size={28} aria-hidden="true" className="muted" />
        <h1 className="h1">Can’t reach the app</h1>
        <p className="lede">Check your connection, then try again.</p>
      </div>
      <Button onClick={onRetry} busy={busy} icon={<RefreshCw size={20} aria-hidden="true" />}>
        Try again
      </Button>
    </main>
  );
}

/** Shown if a screen throws (e.g. a cached app shell talking to a newer server). */
export function RouteError() {
  const apply = useUpdateReady();
  useEffect(() => {
    checkForUpdate();
  }, []);
  const reload = () => {
    if (apply) apply();
    else window.location.reload();
  };
  return (
    <main className="screen">
      <div className="screen-hero">
        <AppIcon size={72} />
        <h1 className="h1">{apply ? 'Update ready' : 'Something went wrong'}</h1>
        <p className="lede">
          {apply
            ? 'A newer version of the app is ready. Reload to open it.'
            : 'Reloading usually fixes this.'}
        </p>
      </div>
      <div className="stack-sm">
        <Button onClick={reload} icon={<RefreshCw size={20} aria-hidden="true" />}>
          {apply ? 'Update & reload' : 'Reload'}
        </Button>
        {window.location.pathname !== '/' ? (
          <Button variant="secondary" onClick={() => window.location.assign('/')}>
            Go home
          </Button>
        ) : null}
      </div>
    </main>
  );
}

/** Things that run while someone is signed in: live updates and keeping push in step. */
function SignedInEffects({ me }: { me: Me }) {
  const client = useQueryClient();
  useLiveUpdates(me.id);
  // Chat messages written with no signal keep trying to send, whichever screen is open.
  useOutboxRunner(me.id);
  // Media uploads keep going, photos first, whichever screen is open.
  useMediaQueueRunner(me.id);
  // A live location someone is sharing keeps updating while the app is open, on any screen.
  useLiveLocationSharing(me.id);
  // Files dropped beside a drop zone don't open in the tab (and unload queued uploads).
  useEffect(() => installDropGuard(), []);
  const push = usePushStatus();
  const home = useHome();
  const cover = home.data?.mode === 'none' ? null : (home.data?.current?.cover ?? null);
  // The current trip's cover photo colours the app.
  useEffect(() => {
    applyTripAccent(cover);
  }, [cover?.accent, cover?.accentInk, cover?.accentInkDark]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => applyTripAccent(null), []);
  const synced = useRef(false);
  useEffect(() => {
    if (!push.data || synced.current) return;
    synced.current = true;
    void syncPush(push.data)
      .then((status) => status && client.setQueryData(keys.push, status))
      .catch(() => undefined);
  }, [push.data, client]);
  return null;
}

/** Notifications that are tapped open their screen in the already-open app. */
function NotificationLinks() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; url?: string } | null;
      if (data?.type !== 'open' || !data.url) return;
      const url = new URL(data.url, window.location.origin);
      if (url.origin === window.location.origin) void navigate(url.pathname + url.search);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [navigate]);
  return null;
}

function UpdateBanner() {
  const apply = useUpdateReady();
  if (!apply) return null;
  return (
    <div className="update-bar" role="status">
      <span>A new version of the app is ready.</span>
      <Button small variant="secondary" onClick={apply}>
        Reload
      </Button>
    </div>
  );
}

const PRIZES_PAGE = /^\/games(\/c\/[^/]+)?$/;

/** Moving between /games and /games/c/:id on a wide screen: the same two-column page. */
function samePrizesPage(from: string, to: string): boolean {
  return (
    from !== to &&
    PRIZES_PAGE.test(from) &&
    PRIZES_PAGE.test(to) &&
    window.matchMedia('(min-width: 1024px)').matches
  );
}

/** /prizes… (before Prizes became Games): the same place under /games, query and hash kept. */
function OldPrizesPath() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={`${pathname.replace(/^\/prizes/, '/games')}${search}${hash}`} replace />;
}

/** Decides what each person may see: setup, sign-in, onboarding or the app. */
function Root() {
  const { data, error, refetch, isFetching } = useBootstrap();
  const location = useLocation();
  const appearance = data?.me?.appearance;

  useEffect(() => {
    if (appearance) applyAppearance(appearance);
  }, [appearance]);

  // Each screen starts at the top and tells screen readers it changed. On wide screens the
  // Prizes tab and its categories are one two-column page: stepping between them only swaps the
  // side panel, so the ballot keeps its place.
  const lastPath = useRef(location.pathname);
  useEffect(() => {
    const from = lastPath.current;
    lastPath.current = location.pathname;
    if (samePrizesPage(from, location.pathname)) return;
    window.scrollTo(0, 0);
  }, [location.pathname]);

  if (!data) {
    // The ceremony's TV needs no account and keeps trying by itself, so it doesn't wait for
    // the app's start-up details (a projector left on "Can't reach the app" stays there). The
    // same tree as signed out below, so the TV isn't remounted when they arrive.
    if (location.pathname === '/tv') {
      return (
        <>
          <NotificationLinks />
          <UpdateBanner />
          <Outlet />
        </>
      );
    }
    return error ? <Offline onRetry={() => void refetch()} busy={isFetching} /> : <Splash />;
  }
  const target = redirectFor(data, location.pathname);
  if (target && target !== location.pathname) {
    const from = (location.state as { from?: string } | null)?.from;
    // After signing in, go back to where the person was headed (e.g. a notification's screen).
    const next = target === '/' && from ? from : target;
    const state =
      target === '/sign-in' && location.pathname !== '/' ? { from: location.pathname } : undefined;
    return <Navigate to={next} replace state={state} />;
  }
  return (
    <>
      <NotificationLinks />
      <UpdateBanner />
      {data.me ? (
        <MeProvider me={data.me}>
          <ReauthProvider>
            <SignedInEffects me={data.me} />
            <Outlet />
          </ReauthProvider>
        </MeProvider>
      ) : (
        <Outlet />
      )}
    </>
  );
}

interface TabBadge {
  count: number;
  label: string;
  /** A dot instead of a number. */
  dot?: boolean;
}

/**
 * Counts on the tabs: Money shows who the viewer owes plus payments waiting for them to confirm;
 * Chat shows unread messages (kept fresh by live updates); Media new items; Prizes a dot.
 */
function useTabBadges(): Record<string, TabBadge> {
  const home = useHome();
  const chat = useChatBadge();
  const media = useMediaBadge();
  const prizes = usePrizesBadge();
  useRefetchAt([prizes.data?.opensAt, prizes.data?.closesAt]);
  const badges: Record<string, TabBadge> = {};
  const money = home.data?.money?.badge ?? 0;
  if (money) badges['/money'] = { count: money, label: `Money, ${money} to do` };
  const unread = chat.data?.unread ?? 0;
  if (unread) badges['/chat'] = { count: unread, label: `Chat, ${unread} unread` };
  const fresh = media.data?.count ?? 0;
  if (fresh) badges['/media'] = { count: fresh, label: `Media, ${fresh} new` };
  // Prizes shows a dot, not a count: a vote is waiting, or the ceremony is live.
  if (prizes.data?.live) badges['/games'] = { count: 0, dot: true, label: 'Games, ceremony live' };
  else if (prizes.data?.waiting)
    badges['/games'] = { count: 0, dot: true, label: 'Games, vote waiting' };
  return badges;
}

function TabBar({ highlight }: { highlight: string | null }) {
  const badges = useTabBadges();
  return (
    <nav className="tabbar" aria-label="Main">
      {TABS.map(({ to, label, icon: Icon }) => (
        <NavLink
          key={to}
          to={to}
          end={to === '/'}
          className={cx('tab', highlight === to && 'is-highlighted')}
          aria-label={badges[to]?.label}
        >
          <span className="tab-icon">
            <Icon size={24} aria-hidden="true" />
            {badges[to] ? (
              <span className={cx('tab-badge', badges[to].dot && 'is-dot')} aria-hidden="true">
                {badges[to].dot ? null : badges[to].count > 99 ? '99+' : badges[to].count}
              </span>
            ) : null}
          </span>
          {label}
        </NavLink>
      ))}
    </nav>
  );
}

function Sidebar({ highlight }: { highlight: string | null }) {
  const me = useMe();
  const badges = useTabBadges();
  return (
    <aside className="sidebar" aria-label="App">
      <NavLink to="/" className="sidebar-brand">
        <AppIcon size={36} />
        <span>{APP_NAME}</span>
      </NavLink>
      <nav className="sidebar-nav" aria-label="Main">
        {TABS.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/'}
            className={cx('sidebar-link', highlight === to && 'is-highlighted')}
            aria-label={badges[to]?.label}
          >
            <Icon size={22} aria-hidden="true" />
            {label}
            {badges[to] ? (
              <span className={cx('sidebar-badge', badges[to].dot && 'is-dot')} aria-hidden="true">
                {badges[to].dot ? null : badges[to].count > 99 ? '99+' : badges[to].count}
              </span>
            ) : null}
          </NavLink>
        ))}
        <NavLink to="/search" className="sidebar-link">
          <SearchIcon size={22} aria-hidden="true" />
          Search
        </NavLink>
      </nav>
      <div className="sidebar-foot">
        <NavLink to="/settings" className="sidebar-link">
          <Avatar person={me} size={32} />
          <span className="row-main">
            <span>{me.nickname}</span>
            <span className="row-sub">Settings</span>
          </span>
        </NavLink>
      </div>
    </aside>
  );
}

/** The signed-in app: tab bar on phones, sidebar on wide screens, and the first-run tour. */
function LoadingScreen() {
  return (
    <div className="page">
      <Spinner />
    </div>
  );
}

function AppLayout() {
  const me = useMe();
  const tour = useTour(me);
  const location = useLocation();
  // Remembers the screen before, for back links on screens opened from several places.
  useEffect(() => {
    notePath(location.pathname + location.search);
  }, [location.pathname, location.search]);
  const highlight = tour.active ? (TABS[tour.step]?.to ?? null) : null;
  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Sidebar highlight={highlight} />
      <main id="main" className="app-main" tabIndex={-1}>
        <Suspense fallback={<LoadingScreen />}>
          <Outlet />
        </Suspense>
      </main>
      <TabBar highlight={highlight} />
      {tour.active ? <Tour {...tour} steps={TOUR_STEPS} /> : null}
    </div>
  );
}

const routes: RouteObject[] = [
  {
    element: <Root />,
    errorElement: <RouteError />,
    children: [
      { path: '/setup', element: <SetupCode /> },
      { path: '/setup/account', element: <CreateAccount mode="setup" /> },
      { path: '/i/:token', element: <InviteLanding /> },
      { path: '/i/:token/account', element: <CreateAccount mode="invite" /> },
      { path: '/sign-in', element: <SignIn /> },
      { path: '/recover/finish', element: <RecoverFinish /> },
      { path: '/welcome/profile', element: <WelcomeProfile /> },
      { path: '/welcome/install', element: <InstallGuide onboarding /> },
      { path: '/welcome/notifications', element: <WelcomeNotifications /> },
      // The ceremony full screen (no tab bar): the TV needs no account; the rest are signed in.
      {
        path: '/tv',
        element: (
          <Suspense fallback={<Splash />}>
            <Tv />
          </Suspense>
        ),
      },
      {
        path: '/games/live',
        element: (
          <Suspense fallback={<Splash />}>
            <PrizesLive />
          </Suspense>
        ),
      },
      {
        path: '/games/present',
        element: (
          <Suspense fallback={<Splash />}>
            <PrizesPresent />
          </Suspense>
        ),
      },
      // Prizes became Games (/prizes → /games): old links, alerts and bookmarks still land.
      { path: '/prizes/*', element: <OldPrizesPath /> },
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <Home /> },
          { path: 'money', element: <Money /> },
          { path: 'money/pools', element: <Pools /> },
          { path: 'money/history', element: <MoneyHistory /> },
          { path: 'money/new', element: <NewPool /> },
          { path: 'money/pools/:id', element: <Pool /> },
          { path: 'money/pools/:id/edit', element: <EditPool /> },
          { path: 'media', element: <MediaScreen /> },
          { path: 'media/best', element: <MediaBestOf /> },
          { path: 'media/trash', element: <MediaTrash /> },
          { path: 'media/upload', element: <MediaUpload /> },
          { path: 'media/item/:id', element: <MediaViewer /> },
          { path: 'chat', element: <Chat /> },
          { path: 'chat/thread/:id', element: <ChatThread /> },
          { path: 'chat/pins', element: <ChatPins /> },
          { path: 'search', element: <Search /> },
          { path: 'games', element: <Prizes /> },
          // The same element as the tab, so wide screens keep the ballot mounted (Prizes.tsx).
          { path: 'games/c/:id', element: <Prizes /> },
          { path: 'games/categories', element: <PrizeCategories /> },
          { path: 'games/hall', element: <HallOfFame /> },
          { path: 'settings', element: <Settings /> },
          { path: 'settings/notifications', element: <NotificationSettings /> },
          { path: 'settings/account', element: <AccountSettings /> },
          { path: 'settings/trips', element: <TripSettings /> },
          { path: 'settings/admin', element: <AdminSettings /> },
          { path: 'settings/passkeys', element: <PasskeySettings /> },
          { path: 'settings/password', element: <PasswordSettings /> },
          { path: 'settings/install', element: <InstallGuide /> },
          { path: 'settings/recovery-sheet', element: <RecoverySheet /> },
          { path: 'admin/members', element: <Members /> },
          { path: 'people/:id', element: <PersonScreen /> },
          { path: 'trips/new', element: <NewTrip /> },
          { path: 'trips/:id', element: <PastTrip /> },
          { path: 'trips/:id/weather', element: <Weather /> },
          { path: 'trips/:id/directions', element: <Directions /> },
          { path: 'trips/:id/setup', element: <TripSetup /> },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
];

const router = createBrowserRouter(routes);

export function App() {
  return <RouterProvider router={router} />;
}

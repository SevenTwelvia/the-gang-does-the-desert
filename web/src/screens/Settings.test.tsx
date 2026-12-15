import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter } from 'react-router';
import type { Bootstrap, HomeData, Me } from '@dg/shared/client';
import { keys } from '../api/queries';
import { MeProvider, ToastProvider } from '../session';
import { AccountSettings, AdminSettings, Settings, TripSettings } from './Settings';

const BASE_ME: Me = {
  id: 'u1',
  nickname: 'Dusty',
  firstName: 'Dustin',
  lastName: 'Hale',
  color: '#9A3412',
  avatarUrl: null,
  isAdmin: true,
  isOwner: true,
  status: 'active',
  username: 'dustin.hale',
  payHandles: { venmo: 'dustin-h' },
  hasPassword: true,
  passkeyCount: 1,
  onboardingStep: 'done',
  appearance: 'system',
  lockScreenPreview: 'full',
  notify: { chat: true, money: true, prizes: true, media: true, trip: true, weather: true },
  needsCredential: false,
  recentAuthUntil: Date.now() + 600_000,
  createdAt: Date.now() - 86_400_000,
};

const HOME: HomeData = {
  current: {
    id: 't1',
    name: 'Golden Hour',
    startDate: '2028-01-27',
    endDate: '2028-01-30',
    timeZone: 'America/Los_Angeles',
    description: '',
    offRamp: null,
    cover: null,
    status: 'upcoming',
    canEdit: true,
    canRsvp: true,
    rsvp: { mine: 'going', going: [], notGoing: [], noAnswer: [] },
    goingCount: 0,
    awardsCount: 0,
    dayNumber: null,
    dayCount: 4,
    createdAt: 0,
  },
  mode: 'before',
  upcoming: [],
  past: [],
  canCreateTrip: true,
  alerts: [],
  hiddenAlerts: [],
  money: null,
  media: null,
  prizes: null,
};

function renderSettings(path = '/settings', overrides: Partial<Me> = {}) {
  const me: Me = { ...BASE_ME, ...overrides };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const boot: Bootstrap = {
    setupRequired: false,
    me,
    secureContext: true,
    version: '1.0.0',
    serverTime: Date.now(),
  };
  client.setQueryData(keys.bootstrap, boot);
  client.setQueryData(keys.home, HOME);
  client.setQueryData(keys.accountAlerts, []);
  client.setQueryData(keys.push, { enabled: false, subscribed: false });

  // JSDOM does not implement showModal on <dialog> or window.matchMedia.
  HTMLDialogElement.prototype.showModal ??= function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function close() {
    this.removeAttribute('open');
  };
  window.matchMedia = () =>
    ({
      matches: false,
      media: '',
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;

  const router = createMemoryRouter(
    [
      { path: '/settings', element: <Settings /> },
      { path: '/settings/account', element: <AccountSettings /> },
      { path: '/settings/trips', element: <TripSettings /> },
      { path: '/settings/admin', element: <AdminSettings /> },
    ],
    { initialEntries: [path] },
  );

  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MeProvider me={me}>
          <RouterProvider router={router} />
        </MeProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Settings screen', () => {
  it('uses "Settings" as the title, omits "Preferences", and lists all submenus directly', () => {
    renderSettings('/settings');
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
    expect(screen.queryByText(/You & settings/i)).toBeNull();
    expect(screen.queryByText('Preferences')).toBeNull();

    // All six submenus are direct rows on the Settings page.
    expect(screen.getByRole('button', { name: /Payment handles/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Notifications/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Appearance/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Account/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Trips/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Admin/ })).toBeTruthy();

    // Sign out remains in its own separate list at the bottom.
    expect(screen.getByRole('button', { name: /Sign out/ })).toBeTruthy();
  });

  it('opens Appearance as a submenu sheet', () => {
    renderSettings('/settings');
    expect(screen.queryByRole('radio', { name: 'Dark' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Appearance/ }));
    expect(screen.getByRole('radio', { name: 'Match phone' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Light' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeTruthy();
  });

  it('renders Account, Trips, and Admin submenu screens and hides Admin from non-admins', () => {
    renderSettings('/settings/account');
    expect(screen.getByRole('heading', { name: 'Account' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Passkeys/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Username & password/ })).toBeTruthy();
    cleanup();

    renderSettings('/settings/trips');
    expect(screen.getByRole('heading', { name: 'Trips' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Plan a new trip/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Edit Golden Hour/ })).toBeTruthy();
    cleanup();

    renderSettings('/settings/admin');
    expect(screen.getByRole('heading', { name: 'Admin' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Members & invites/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Recovery sheet/ })).toBeTruthy();
    cleanup();

    renderSettings('/settings/admin', { isAdmin: false, isOwner: false });
    expect(screen.getByRole('heading', { name: 'Nothing out here' })).toBeTruthy();
  });

  it('shows profile photo upload and remove controls in Edit profile', () => {
    renderSettings('/settings', { avatarUrl: null });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('button', { name: 'Upload photo' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    cleanup();

    renderSettings('/settings', { avatarUrl: '/api/avatars/abc123' });
    fireEvent.click(screen.getByRole('button', { name: 'Change profile photo' }));
    expect(screen.getByRole('button', { name: 'Change photo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  });
});

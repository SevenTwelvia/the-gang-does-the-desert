import { describe, expect, it } from 'vitest';
import type { AppNotification } from '@dg/shared/client';
import { alertLink, alertText, isAccountAlert, isMoneyAlert } from './alerts';

function alert(type: AppNotification['type'], data: Record<string, unknown> = {}): AppNotification {
  return { id: 'n1', type, createdAt: 1, readAt: null, data };
}

describe('kinds of alert', () => {
  it('tells account alerts from money alerts', () => {
    for (const type of ['new_device', 'recovery_used', 'account_change'] as const) {
      expect(isAccountAlert(alert(type))).toBe(true);
      expect(isMoneyAlert(alert(type))).toBe(false);
    }
    for (const type of ['pool_created', 'money_disputed', 'money_due', 'money_debt'] as const) {
      expect(isMoneyAlert(alert(type))).toBe(true);
      expect(isAccountAlert(alert(type))).toBe(false);
    }
    expect(isMoneyAlert(alert('trip_created'))).toBe(false);
    expect(isAccountAlert(alert('weather_alert'))).toBe(false);
  });

  it('shows a money alert as it was sent', () => {
    const n = alert('money_disputed', {
      title: 'Dusty didn’t get your $30',
      body: 'Check your payment app, then tell them it’s sent or cancel it.',
      url: '/money?trip=t1',
    });
    expect(alertText(n, 2)).toEqual({
      title: 'Dusty didn’t get your $30',
      body: 'Check your payment app, then tell them it’s sent or cancel it.',
    });
  });
});

describe('where an alert leads', () => {
  it('follows paths on this site', () => {
    expect(alertLink(alert('money_due', { url: '/money?trip=t1' }))).toBe('/money?trip=t1');
    expect(alertLink(alert('pool_created', { url: '/money/pools/p1' }))).toBe('/money/pools/p1');
  });

  it('doesn’t follow anything else', () => {
    for (const url of [
      '//evil.example/money',
      '/\\evil.example',
      'https://evil.example/',
      'javascript:alert(1)',
      'money',
      '/money pools',
      '',
      null,
      42,
    ]) {
      expect(alertLink(alert('money_due', { url })), String(url)).toBeNull();
    }
    expect(alertLink(alert('money_due'))).toBeNull();
  });
});

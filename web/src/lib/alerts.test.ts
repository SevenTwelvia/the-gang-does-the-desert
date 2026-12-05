import { describe, expect, it } from 'vitest';
import type { AppNotification } from '@dg/shared/client';
import {
  alertLink,
  alertText,
  isAccountAlert,
  isMoneyAlert,
  moneyAlertCards,
  moneyAlertKey,
} from './alerts';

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

describe('money alerts on Home', () => {
  const n = (
    id: string,
    type: AppNotification['type'],
    data: Record<string, unknown> = {},
    readAt: number | null = null,
  ): AppNotification => ({ id, type, createdAt: 1, readAt, data });

  it('groups repeats about the same thing', () => {
    const a = n('a', 'money_disputed', { paymentId: 'p1' });
    const b = n('b', 'money_disputed', { paymentId: 'p1', again: true });
    expect(moneyAlertKey(a)).toBe(moneyAlertKey(b));
    expect(moneyAlertKey(a)).not.toBe(moneyAlertKey(n('c', 'money_disputed', { paymentId: 'p2' })));
    const debt = n('d', 'money_debt', { tripId: 't1' });
    expect(moneyAlertKey(debt)).toBe(moneyAlertKey(n('e', 'money_debt', { tripId: 't1' })));
    expect(moneyAlertKey(debt)).not.toBe(moneyAlertKey(n('f', 'money_debt', { tripId: 't2' })));
    expect(moneyAlertKey(n('g', 'money_due', { poolId: 'x' }))).not.toBe(
      moneyAlertKey(n('h', 'money_last_call', { poolId: 'x' })),
    );
    expect(moneyAlertKey(n('i', 'money_collector'))).toBe('i');
  });

  it('shows the newest of each group, three at most, with every unread id', () => {
    const list = [
      n('a', 'money_disputed', { paymentId: 'p1' }),
      n('b', 'money_disputed', { paymentId: 'p1' }),
      n('c', 'pool_created', { poolId: 'x' }),
      n('d', 'money_disputed', { paymentId: 'p1' }),
      n('e', 'money_disputed', { paymentId: 'p1' }, 5),
      n('f', 'trip_created'),
    ];
    expect(moneyAlertCards(list).map((c) => [c.n.id, c.ids])).toEqual([
      ['a', ['a', 'b', 'd']],
      ['c', ['c']],
    ]);
    const many = ['1', '2', '3', '4'].map((id) => n(id, 'money_due', { poolId: id }));
    expect(moneyAlertCards(many).map((c) => c.n.id)).toEqual(['1', '2', '3']);
  });
});

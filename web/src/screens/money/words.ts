// Words for money to-dos, shared by the Money page, pools and past trips.

import { formatMoney, type DebtLine } from '@dg/shared/client';

const money = (cents: number) => formatMoney(cents);

/** "A payment didn’t arrive", "2 payments didn’t arrive": the viewer's, said the person paid. */
export function didntArrive(n: number): string {
  return n === 1 ? 'A payment didn’t arrive' : `${n} payments didn’t arrive`;
}

/**
 * "A payment can’t be confirmed", "2 payments can’t be confirmed": the viewer's, to someone who
 * can't open the trip anymore, so nobody can confirm them. The viewer cancels them.
 */
export function cantConfirm(n: number): string {
  return n === 1 ? 'A payment can’t be confirmed' : `${n} payments can’t be confirmed`;
}

/**
 * A share the viewer owes that includes money they took in for the pool as its earlier collector
 * (after a hand-off): "your share + $30.00 you collected", or "$30.00 you collected" when that's
 * all of it. Null for an ordinary share or a refund.
 */
export function heldWords(
  line: Pick<DebtLine, 'kind' | 'cents' | 'heldCents'>,
  share = 'your share',
): string | null {
  const held = line.kind === 'share' ? (line.heldCents ?? 0) : 0;
  if (held <= 0) return null;
  return held >= line.cents
    ? `${money(held)} you collected`
    : `${share} + ${money(held)} you collected`;
}

/** "Firewood $60.00", or "Firewood $60.00 (your share + $30.00 you collected)". */
export function oweLineText(line: Pick<DebtLine, 'poolName' | 'kind' | 'cents' | 'heldCents'>) {
  const held = heldWords(line);
  return `${line.poolName} ${money(line.cents)}${held ? ` (${held})` : ''}`;
}

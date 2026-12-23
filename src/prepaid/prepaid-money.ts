// src/prepaid/prepaid-money.ts
/**
 * Prepaid amounts — pure helpers.
 *
 * Stored as integer SATANG everywhere (wallets, requests, ledger). On the
 * wire, amounts go out as 2-place decimal strings ("500.00"), like Event
 * Funds. Coming in, a string ("500", "500.00", "-120.50") or a whole-baht
 * JSON integer (500) is accepted; a fractional JSON number is refused, since
 * it has already been through a float.
 */
import { formatCents } from '../finance/money';
import { invalidAmount } from './prepaid.errors';

export { formatCents };

const AMOUNT_PATTERN = /^(-)?(\d{1,10})(?:\.(\d{1,2}))?$/;

/**
 * Parses a client amount into signed satang, or throws 422 INVALID_AMOUNT.
 *
 * `signed`: whether a leading minus is allowed. `wholeBaht`: refuse satang.
 * Zero is always refused.
 */
export function parseAmountToSatang(
  value: unknown,
  { signed = false, wholeBaht = false } = {},
): number {
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw invalidAmount(
        'A numeric amount must be a whole number of baht; send satang as a string, e.g. "120.50"',
      );
    }
    text = String(value);
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    throw invalidAmount('amount is required');
  }

  const match = AMOUNT_PATTERN.exec(text);
  if (!match) {
    throw invalidAmount(
      'amount must be a number of baht, e.g. "500" or "500.00"',
    );
  }
  const [, minus, whole, frac = ''] = match;
  if (minus && !signed) throw invalidAmount('amount must be positive');

  const satang = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (satang === 0) throw invalidAmount('amount must not be 0');
  if (wholeBaht && satang % 100 !== 0) {
    throw invalidAmount('amount must be a whole number of baht');
  }
  return minus ? -satang : satang;
}

/** "฿500" for whole baht, "฿120.50" otherwise — for notification text. */
export function formatThb(satang: number): string {
  const sign = satang < 0 ? '-' : '';
  const abs = Math.abs(satang);
  const whole = Math.trunc(abs / 100).toLocaleString('en-US');
  const frac = abs % 100;
  return `${sign}฿${whole}${frac ? '.' + String(frac).padStart(2, '0') : ''}`;
}

// All money is stored as integer cents. No floating-point amounts ever reach the ledger.
export type Cents = number;

export function toCents(input: string | number): Cents {
  const s = String(input).replace(/[$,\s]/g, '');
  if (!/^-?\d*(\.\d{0,2})?$/.test(s) || s === '' || s === '-' || s === '.') throw new Error(`Invalid amount: "${input}"`);
  const neg = s.startsWith('-');
  const [whole, frac = ''] = s.replace('-', '').split('.');
  const c = Number(whole || '0') * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(c)) throw new Error('Amount out of range');
  return neg ? -c : c;
}
/** Whole-dollar helper for seed data and tests. */
export const usd = (dollars: number): Cents => Math.round(dollars * 100);
export const sum = (xs: Cents[]): Cents => xs.reduce((a, b) => a + b, 0);

export function fmt(c: Cents, opts: { cents?: boolean; parens?: boolean } = {}): string {
  const { cents = true, parens = true } = opts;
  const abs = Math.abs(c);
  const whole = Math.floor(abs / 100), frac = abs % 100;
  let s = whole.toLocaleString('en-US');
  if (cents) s += '.' + String(frac).padStart(2, '0');
  else if (frac >= 50) s = (whole + 1).toLocaleString('en-US');
  return c < 0 ? (parens ? `($${s})` : `-$${s}`) : `$${s}`;
}
export function fmtCompact(c: Cents): string {
  const d = c / 100, a = Math.abs(d);
  const s = a >= 1e6 ? (a / 1e6).toFixed(2) + 'M' : a >= 1e3 ? (a / 1e3).toFixed(0) + 'K' : a.toFixed(0);
  return (d < 0 ? '-$' : '$') + s;
}
/** Allocate `total` by integer weights; remainder cents go to the largest shares so parts always sum to total. */
export function allocate(total: Cents, weights: number[]): Cents[] {
  const w = sum(weights);
  if (w === 0) return weights.map(() => 0);
  const parts = weights.map((x) => Math.trunc((total * x) / w));
  let rem = total - sum(parts);
  const order = weights.map((x, i) => [x, i]).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
  for (let i = 0; rem !== 0; i = (i + 1) % order.length) { parts[order[i]] += Math.sign(rem); rem -= Math.sign(rem); }
  return parts;
}
/** Percent of a cents amount, rounded half away from zero. `bps` = basis points (500 = 5%). */
export const pctOf = (amount: Cents, bps: number): Cents => Math.sign(amount) * Math.round((Math.abs(amount) * bps) / 10000);

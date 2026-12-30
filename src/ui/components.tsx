import { useEffect, type ReactNode } from 'react';
import { fmt, type Cents } from '../domain/money';

export const Money = ({ v, cents = true, color = false }: { v: Cents; cents?: boolean; color?: boolean }) =>
  <span className={color ? (v < 0 ? 'neg' : v > 0 ? 'pos' : '') : v < 0 ? 'neg' : ''}>{fmt(v, { cents })}</span>;

export function Badge({ children, tone }: { children: ReactNode; tone?: 'ok' | 'warn' | 'bad' | 'info' }) {
  return <span className={`badge ${tone ?? ''}`}>{children}</span>;
}
const STATUS_TONE: Record<string, 'ok' | 'warn' | 'bad' | 'info' | undefined> = {
  paid: 'ok', approved: 'info', scheduled: 'info', awaiting_approval: 'warn', needs_review: 'warn', disputed: 'bad', rejected: 'bad', open: 'warn',
  executed: 'ok', pending: 'warn', active: 'ok', planning: 'info', live: 'ok', sandbox: 'info', simulated: 'warn', planned: undefined, partial: 'info',
};
export const Status = ({ s }: { s: string }) => <Badge tone={STATUS_TONE[s]}>{s.replace(/_/g, ' ')}</Badge>;

export interface Col<T> { header: ReactNode; cell: (row: T) => ReactNode; num?: boolean; foot?: ReactNode; width?: number | string }
export function Table<T>({ cols, rows, onRow, empty = 'Nothing to show.', rowKey, rowClass }: { cols: Col<T>[]; rows: T[]; onRow?: (r: T) => void; empty?: string; rowKey?: (r: T, i: number) => string; rowClass?: (r: T) => string }) {
  return (
    <div className="table-wrap">
      <table>
        <thead><tr>{cols.map((c, i) => <th key={i} className={c.num ? 'num' : ''} style={{ width: c.width }}>{c.header}</th>)}</tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={cols.length} className="muted">{empty}</td></tr>}
          {rows.map((r, i) => (
            <tr key={rowKey ? rowKey(r, i) : i} className={`${onRow ? 'click' : ''} ${rowClass?.(r) ?? ''}`} onClick={onRow ? () => onRow(r) : undefined}
              tabIndex={onRow ? 0 : undefined} onKeyDown={onRow ? (e) => { if (e.key === 'Enter') onRow(r); } : undefined}>
              {cols.map((c, j) => <td key={j} className={c.num ? 'num' : ''}>{c.cell(r)}</td>)}
            </tr>
          ))}
        </tbody>
        {cols.some((c) => c.foot !== undefined) && rows.length > 0 && <tfoot><tr>{cols.map((c, i) => <td key={i} className={c.num ? 'num' : ''}>{c.foot}</td>)}</tr></tfoot>}
      </table>
    </div>
  );
}

export function Modal({ title, onClose, children, foot, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; foot?: ReactNode; wide?: boolean }) {
  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head"><h2 style={{ margin: 0 }}>{title}</h2><button className="btn sm" onClick={onClose} aria-label="Close">Close</button></div>
        <div className="modal-body">{children}</div>
        {foot && <div className="modal-foot">{foot}</div>}
      </div>
    </div>
  );
}

export const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="field"><span>{label}</span>{children}</label>;
export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return <div className="page-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div><div className="row">{children}</div></div>;
}
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  return <div className="tabs" role="tablist">{tabs.map(([k, label]) => <button key={k} role="tab" aria-selected={k === value} className={`tab ${k === value ? 'active' : ''}`} onClick={() => onChange(k)}>{label}</button>)}</div>;
}
export const Card = ({ title, right, children, pad }: { title?: ReactNode; right?: ReactNode; children: ReactNode; pad?: boolean }) => (
  <section className="card">{title && <div className="card-head"><h2>{title}</h2><div className="row">{right}</div></div>}<div style={pad ? { padding: 14 } : undefined}>{children}</div></section>
);
export const Confidence = ({ v }: { v: number }) => <Badge tone={v >= 0.8 ? 'ok' : v >= 0.5 ? 'warn' : 'bad'}>{Math.round(v * 100)}% confidence</Badge>;

/** Builds CSV text. Downloads are not available in the hosted preview, so exports are copied to the clipboard. */
export function toCsv(header: string[], rows: (string | number)[][]): string {
  const esc = (x: string | number) => { const t = String(x); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  return [header, ...rows].map((r) => r.map(esc).join(',')).join('\n');
}
export function CopyCsv({ header, rows, toast }: { header: string[]; rows: (string | number)[][]; toast: (m: string, k?: 'ok' | 'error') => void }) {
  return <button className="btn sm" onClick={() => navigator.clipboard.writeText(toCsv(header, rows)).then(() => toast(`Copied ${rows.length} rows as CSV — paste into Excel or Sheets`), () => toast('Clipboard is not available in this view', 'error'))}>Copy CSV</button>;
}

// Month-end accruals: a worksheet per project and month for work in place that has not been billed, and the register.
import { useEffect, useState } from 'react';
import { suggestAccruals } from '../../ai/accrualAgent';
import { ACCRUED_ACCOUNT, CIP_ACCOUNT, accrualRegister, accrualTrueUp, worksheetView } from '../../domain/accruals';
import { nextPeriod, periodEnd, periodStart } from '../../domain/interest';
import { fmt, toCents } from '../../domain/money';
import type { ID } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, PageHead, Tabs } from '../components';
import { useCtx } from '../ctx';

const parse = (v: string): number | null => { try { return v.trim() ? toCents(v) : null; } catch { return null; } };
const useCan = () => { const { me } = useCtx(); return (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never)); };
const pctOf = (bps?: number) => (bps === undefined ? '' : String(bps / 100));
const TONE = { draft: 'info', submitted: 'warn', posted: 'ok', voided: 'bad' } as const, LABEL = { draft: 'draft', submitted: 'waiting for approval', posted: 'posted', voided: 'voided' } as const;
interface Other { costCodeId: ID; description: string; amount: string }
const Basis = () => <p className="muted small" style={{ margin: 0 }}>Accruals follow general accounting practice and have not been reviewed by a CPA; no claim of GAAP or tax compliance is made. Percent complete is the project team's estimate, entered by a person; the system does not estimate it.</p>;

export function MonthEndAccruals() {
  const { s, me, scope, run, go, toast, asOf, params } = useCtx(); const can = useCan();
  const projects = s.projects.filter((p) => scope.includes(p.entityId));
  const [pid, setPid] = useState<ID>((params.project as ID) ?? projects[0]?.id ?? ''); const [period, setPeriod] = useState<string>((params.period as string) ?? asOf.slice(0, 7));
  const [tab, setTab] = useState<'sheet' | 'register' | 'trueup'>((params.tab as 'sheet') ?? 'sheet'); const [regAsOf, setRegAsOf] = useState(''); const [tuThrough, setTuThrough] = useState('');
  const [hints, setHints] = useState<{ label: string; text: string }[] | null>(null); const [hintNotes, setHintNotes] = useState<string[]>([]);
  const [pct, setPct] = useState<Record<string, string>>({}); const [earned, setEarned] = useState<Record<string, string>>({}); const [others, setOthers] = useState<Other[]>([]); const [dirty, setDirty] = useState(false); const [reason, setReason] = useState('');
  const project = projects.find((p) => p.id === pid) ?? projects[0], ok = /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
  const v = project && ok ? worksheetView(s, project.id, period) : undefined, w = v?.worksheet, stamp = w ? `${w.id}:${w.preparedAt}:${w.status}` : 'none';
  // Load the saved worksheet into the form whenever the project, month or saved version changes.
  useEffect(() => {
    const p: Record<string, string> = {}, e: Record<string, string> = {}, o: Other[] = [];
    for (const r of v?.rows ?? []) { if (!r.line) continue; if (!r.contract) o.push({ costCodeId: r.costCode.id, description: r.line.description ?? '', amount: (r.line.amount / 100).toFixed(2) }); else if (r.line.pctBps !== undefined) p[r.key] = pctOf(r.line.pctBps); else e[r.key] = (r.line.earned / 100).toFixed(2); }
    setPct(p); setEarned(e); setOthers(o); setDirty(false); setReason(''); setHints(null); setHintNotes([]);
  }, [project?.id, period, stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!project || !v) return <div className="grid"><PageHead title="Month-End Accruals" /><Card pad><p className="muted">{project ? 'Pick a month.' : 'No projects in this scope.'}</p></Card></div>;

  const editable = !v.periodClosed && (!w || w.status === 'draft') && can('pm', 'accounting', 'controller'), end = periodEnd(period), revDate = periodStart(nextPeriod(period));
  const rows = v.rows.filter((r) => r.contract).map((r) => {
    const p = pct[r.key] ?? '', e = earned[r.key] ?? '', pn = p.trim() === '' ? null : Number(p), en = parse(e);
    const bad = (pn !== null && !(pn >= 0 && pn <= 100 && Math.round(pn * 100) === pn * 100)) || (e.trim() !== '' && (en === null || en < 0 || en > r.scheduled));
    const earnedNow = pn !== null && !bad ? Math.round((r.scheduled * Math.round(pn * 100)) / 10000) : en !== null && !bad ? en : null;
    return { r, p, e, bad, earnedNow, amount: earnedNow === null ? 0 : Math.max(0, earnedNow - r.billed), over: earnedNow === null ? 0 : Math.max(0, r.billed - earnedNow) };
  });
  const otherRows = others.map((o) => ({ o, amt: parse(o.amount), bad: !o.costCodeId || !o.description.trim() || !((parse(o.amount) ?? 0) > 0) }));
  const total = rows.reduce((a, x) => a + x.amount, 0) + otherRows.reduce((a, x) => a + (x.amt ?? 0), 0), anyBad = rows.some((x) => x.bad) || otherRows.some((x) => x.bad), entered = rows.filter((x) => x.earnedNow !== null).length + otherRows.length;
  const set = (key: string, kind: 'pct' | 'earned', val: string) => { setDirty(true); if (kind === 'pct') { setPct({ ...pct, [key]: val }); const { [key]: _drop, ...rest } = earned; setEarned(rest); } else { setEarned({ ...earned, [key]: val }); const { [key]: _drop, ...rest } = pct; setPct(rest); } };
  const save = () => run('accrual.save', { projectId: project.id, period, lines: [
    ...rows.filter((x) => x.earnedNow !== null).map((x) => ({ contractId: x.r.contract!.id, costCodeId: x.r.costCode.id, ...(x.p.trim() !== '' ? { pctBps: Math.round(Number(x.p) * 100) } : { earned: x.earnedNow! }) })),
    ...otherRows.map((x) => ({ costCodeId: x.o.costCodeId, amount: x.amt!, description: x.o.description.trim() }))] }, 'Accrual worksheet saved as a draft. Nothing is posted yet.');
  const reg = accrualRegister(s, scope, regAsOf || end, period), name = (id?: ID) => s.users.find((u) => u.id === id)?.name ?? '';
  const je = (id?: ID) => id && <button className="link" onClick={() => go('journal', { je: id })}>{id}</button>;
  const mine = w && (w.preparedBy === me.id || w.submittedBy === me.id);
  // Fill empty rows from the rule-based suggestions. Nothing is saved; the person reviews and uses Save draft.
  const suggest = () => {
    const g = suggestAccruals(s, project.id, period), e = { ...earned }, shown: { label: string; text: string }[] = []; let filled = 0;
    for (const l of g.lines) {
      const key = `${l.contractId}|${l.costCodeId}`, c = s.costCodes.find((x) => x.id === l.costCodeId), has = (pct[key] ?? '').trim() !== '' || (earned[key] ?? '').trim() !== '';
      if (!has) { e[key] = (l.earned / 100).toFixed(2); filled++; }
      shown.push({ label: `${c?.code} ${c?.name}`, text: `${fmt(l.earned)} of work in place (${l.pctBps / 100}%), an accrual of ${fmt(l.accrual)}, because ${l.reasons.join('; and ')}.${has ? ' Not filled in: this line already has a figure.' : ''}` });
    }
    setEarned(e); setHints(shown); setHintNotes(g.notes); if (filled) setDirty(true);
    toast(filled ? `${filled} line${filled === 1 ? '' : 's'} filled in from suggestions. Review them, then save.` : 'No lines were filled in.');
  };
  const trueUp = accrualTrueUp(s, scope, tuThrough || undefined), RESULT = { not_billed: ['not billed yet', 'warn'], billed_less: ['billed less than accrued', 'warn'], matched: ['matched', 'ok'], billed_more: ['billed more than accrued', 'info'] } as const;

  return (
    <div className="grid">
      <PageHead title="Month-End Accruals" sub="Work done by month-end that has not been billed yet. The project team enters percent complete by contract line; the accrual is the value of that work less what has been billed. Once a controller approves it, it posts at month-end and reverses on the first day of the next month.">
        <select value={project.id} onChange={(e) => setPid(e.target.value)} aria-label="Project">{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Month" />
      </PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[['sheet', `Worksheet${w ? ` (${LABEL[w.status]})` : ''}`], ['register', `Register${reg.missing.length ? ` (${reg.missing.length} not prepared)` : ''}`], ['trueup', 'True-up']]} />

      {tab === 'sheet' && <>
        {v.periodClosed && <div className="note warn">{period} is closed for this entity. Accruals cannot be prepared or posted in a closed month.</div>}
        {w?.returnNote && w.status === 'draft' && <div className="note warn"><strong>Sent back:</strong> {w.returnNote}</div>}
        {w && w.status !== 'posted' && v.staleCount > 0 && <div className="note warn"><strong>Billing has changed on {v.staleCount} line{v.staleCount === 1 ? '' : 's'} since this worksheet was saved.</strong> A bill, credit or change order was posted in the meantime. {w.status === 'submitted' ? 'It cannot be approved as it stands; send it back so it is saved again on current figures.' : 'Save it again so the accrual is worked out on current figures.'}</div>}
        {w?.status === 'posted' && reg.rows.find((x) => x.worksheet.id === w.id)?.billedSince ? <div className="note warn"><strong>Billing dated in {period} was posted after this accrual.</strong> That work may now be counted twice at month-end. Void this accrual and prepare it again.</div> : null}
        <Card title={<>{project.name}, {period} {w ? <Badge tone={TONE[w.status]}>{LABEL[w.status]}</Badge> : <Badge>not prepared</Badge>}</>}
          right={<CopyCsv toast={toast} header={['Cost code', 'Description', 'Contract', 'Scheduled value', 'Billed through month-end', 'Invoices in approval', 'Percent complete', 'Work in place', 'Accrual']}
            rows={[...rows.map((x) => [x.r.costCode.code, x.r.costCode.name, x.r.contract!.number, x.r.scheduled / 100, x.r.billed / 100, x.r.inApproval / 100, x.earnedNow === null || !x.r.scheduled ? '' : Math.round((x.earnedNow / x.r.scheduled) * 10000) / 100, x.earnedNow === null ? '' : x.earnedNow / 100, x.amount / 100]),
              ...otherRows.map((x) => [s.costCodes.find((c) => c.id === x.o.costCodeId)?.code ?? '', x.o.description, '', '', '', '', '', '', (x.amt ?? 0) / 100])]} />}>
          <div className="table-wrap"><table>
            <thead><tr><th>Cost code</th><th>Contract</th><th className="num">Scheduled value</th><th className="num">Billed through {end}</th><th className="num">Invoices in approval</th><th className="num">Last accrual %</th><th className="num">% complete</th><th className="num">or work in place</th><th className="num">Accrual</th></tr></thead>
            <tbody>{rows.map(({ r, p, e, bad, earnedNow, amount, over }) => <tr key={r.key}>
              <td className="nowrap"><span className="mono">{r.costCode.code}</span> {r.costCode.name}</td><td className="nowrap small">{r.contract!.number}<div className="muted">{r.vendor}</div></td>
              <td className="num">{fmt(r.scheduled, { cents: false })}</td><td className="num">{fmt(r.billed, { cents: false })}<div className="muted small">{Math.round(r.billedPct * 1000) / 10}%</div>{r.stale && <Badge tone="bad">changed since saved</Badge>}</td>
              <td className="num">{r.inApproval ? fmt(r.inApproval, { cents: false }) : ''}</td><td className="num muted">{r.priorPctBps !== undefined ? `${r.priorPctBps / 100}%` : ''}</td>
              <td className="num">{editable ? <input className="num" style={{ width: 70 }} value={p} onChange={(ev) => set(r.key, 'pct', ev.target.value)} inputMode="decimal" placeholder="%" aria-label={`Percent complete ${r.costCode.code}`} /> : r.line?.pctBps !== undefined ? `${r.line.pctBps / 100}%` : ''}</td>
              <td className="num">{editable ? <input className="num" style={{ width: 120 }} value={e} onChange={(ev) => set(r.key, 'earned', ev.target.value)} inputMode="decimal" placeholder={earnedNow !== null && p ? (earnedNow / 100).toFixed(2) : '0.00'} aria-label={`Work in place ${r.costCode.code}`} /> : r.line ? fmt(r.line.earned, { cents: false }) : ''}{bad && <div><Badge tone="bad">0–100%, up to scheduled value</Badge></div>}</td>
              <td className="num">{earnedNow === null ? '' : over > 0 ? <span className="muted small">billed ahead by {fmt(over, { cents: false })}</span> : <strong>{fmt(amount)}</strong>}</td>
            </tr>)}
            {otherRows.map(({ o, bad }, i) => <tr key={`o${i}`}>
              <td>{editable ? <select value={o.costCodeId} onChange={(ev) => { setDirty(true); setOthers(others.map((x, j) => (j === i ? { ...x, costCodeId: ev.target.value } : x))); }} aria-label="Cost code">{s.costCodes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select> : <><span className="mono">{s.costCodes.find((c) => c.id === o.costCodeId)?.code}</span> {s.costCodes.find((c) => c.id === o.costCodeId)?.name}</>}</td>
              <td colSpan={6}>{editable ? <input style={{ width: '100%' }} value={o.description} onChange={(ev) => { setDirty(true); setOthers(others.map((x, j) => (j === i ? { ...x, description: ev.target.value } : x))); }} placeholder="What the cost is (not under a contract)" aria-label="Description" /> : <span className="small">{o.description} <span className="muted">— not under a contract</span></span>}</td>
              <td className="num">{editable && <button className="btn sm" onClick={() => { setDirty(true); setOthers(others.filter((_, j) => j !== i)); }}>Remove</button>}{bad && <div><Badge tone="bad">needs a description and an amount</Badge></div>}</td>
              <td className="num">{editable ? <input className="num" style={{ width: 120 }} value={o.amount} onChange={(ev) => { setDirty(true); setOthers(others.map((x, j) => (j === i ? { ...x, amount: ev.target.value } : x))); }} placeholder="0.00" inputMode="decimal" aria-label="Amount to accrue" /> : <strong>{fmt(parse(o.amount) ?? 0)}</strong>}</td>
            </tr>)}</tbody>
            <tfoot><tr><td colSpan={8}>Accrual for {period}{dirty && <> <Badge tone="warn">unsaved changes</Badge></>}</td><td className="num">{fmt(editable ? total : v.total)}</td></tr></tfoot>
          </table></div>
          <div className="row" style={{ padding: '10px 14px', flexWrap: 'wrap' }}>
            {editable && <><button className="btn" onClick={suggest} title="Fills empty lines from invoices in approval, a saved monthly forecast, and the last accrual. Rules, not a language model. Nothing is saved.">Suggest work in place</button>
              <button className="btn" onClick={() => { setDirty(true); setOthers([...others, { costCodeId: s.costCodes[0]?.id ?? '', description: '', amount: '' }]); }}>Add a cost not under a contract</button>
              <button className="btn primary" disabled={anyBad || entered === 0 || (!dirty && !!w)} onClick={save}>Save draft</button></>}
            {w?.status === 'draft' && <button className="btn primary" disabled={dirty || w.total <= 0 || v.staleCount > 0 || !can('pm', 'accounting', 'controller')} title={dirty ? 'Save the changes first' : v.staleCount ? 'Save again on current billing first' : ''} onClick={() => run('accrual.submit', { worksheetId: w.id }, 'Submitted for approval')}>Submit for approval</button>}
            {w?.status === 'submitted' && <>
              <button className="btn primary" disabled={!can('controller', 'executive') || !!mine || v.staleCount > 0} title={!can('controller', 'executive') ? 'Controller or executive' : mine ? 'The person who prepared or submitted it cannot approve it' : v.staleCount ? 'Billing has changed; send it back' : ''}
                onClick={() => run('accrual.approve', { worksheetId: w.id }, `Accrual of ${fmt(w.total)} posted on ${end}; reversal posted on ${revDate}`)}>Approve and post {fmt(w.total)}</button>
              <input value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder="Reason for sending back" style={{ minWidth: 220 }} aria-label="Reason for sending back" />
              <button className="btn" disabled={!can('controller', 'executive') || !reason.trim()} onClick={() => run('accrual.return', { worksheetId: w.id, reason }, 'Sent back to draft')}>Send back</button></>}
            {w?.status === 'posted' && <>
              <input value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder="Reason for voiding" style={{ minWidth: 220 }} aria-label="Reason for voiding" />
              <button className="btn danger" disabled={!can('controller') || !reason.trim()} title={can('controller') ? '' : 'Controller'} onClick={() => run('accrual.void', { worksheetId: w.id, reason }, 'Accrual voided with reversing entries')}>Void this accrual</button></>}
          </div>
          {hints && <div className="note" style={{ margin: '0 14px 10px' }}><strong>Suggestions (rules, not a language model). Nothing is saved until you review the figures and use Save draft.</strong>
            {hints.length === 0 && <div className="small">No suggestions.</div>}{hints.map((h) => <div key={h.label} className="small"><strong>{h.label}:</strong> {h.text}</div>)}{hintNotes.map((n) => <div key={n} className="small muted">{n}</div>)}</div>}
          <div style={{ padding: '0 14px 10px' }}>
            {w?.status === 'submitted' && <p className="small" style={{ margin: '0 0 6px' }}>Approving posts one entry dated <strong>{end}</strong>: debit Construction in Progress ({CIP_ACCOUNT}) by cost code, credit Accrued Liabilities ({ACCRUED_ACCOUNT}) {fmt(w.total)}; and its reversal dated <strong>{revDate}</strong>. Both post together or neither does. Prepared by {name(w.preparedBy)}, submitted by {name(w.submittedBy)}.</p>}
            {w?.status === 'posted' && <p className="small" style={{ margin: '0 0 6px' }}>Posted as {je(w.jeId)} on {end} and reversed by {je(w.reversalJeId)} on {revDate}. Approved by {name(w.approvedBy)}; prepared by {name(w.preparedBy)}. A posted accrual is never edited: void it and prepare a new one.</p>}
            {v.voided.map((x) => <p key={x.id} className="small muted" style={{ margin: '0 0 6px' }}>Earlier accrual {x.id} of {fmt(x.total)} was voided by {name(x.voidedBy)}: {x.voidReason}. Entries {je(x.jeId)}, {je(x.reversalJeId)}, {je(x.voidJeId)}, {je(x.voidReversalJeId)} stay on file.</p>)}
            <p className="muted small" style={{ margin: 0 }}>Saving and submitting post nothing. “Billed” is posted bills dated on or before month-end, less approved credits. “Invoices in approval” are entered but not yet posted; work they cover belongs in the accrual until they post. Work in place cannot be more than the contract line including approved change orders. A line billed ahead of the work accrues nothing; it is not turned into a negative accrual. Because the reversal posts with the accrual, the job cost report and the forecast (which are not dated) do not change; the accrual shows on statements dated at month-end.</p>
          </div>
        </Card></>}

      {tab === 'register' && <>
        {reg.missing.length > 0 && <div className="note warn"><strong>No accrual prepared for {period}:</strong> {reg.missing.map((m) => m.project.name).join(', ')}. {reg.missing.length === 1 ? 'This project has' : 'These projects have'} contract value not yet billed at month-end. This is a reminder, not a block on closing.</div>}
        <Card title="Accrual register" right={<span className="row"><label className="small muted">Outstanding as of <input type="date" value={regAsOf || end} onChange={(e) => setRegAsOf(e.target.value)} aria-label="As of" /></label>
            {reg.difference === 0 ? <Badge tone="ok">ties to the ledger</Badge> : <Badge tone="bad">off by {fmt(reg.difference)}</Badge>}
            <CopyCsv toast={toast} header={['Project', 'Month', 'Status', 'Accrual', 'Accrual date', 'Reversal date', 'Outstanding at as-of date', 'Entry', 'Reversal', 'Prepared by', 'Approved by']} rows={reg.rows.map((r) => [r.project.name, r.worksheet.period, r.worksheet.status, r.worksheet.total / 100, r.accrualDate ?? '', r.reversalDate ?? '', r.outstanding / 100, r.worksheet.jeId ?? '', r.worksheet.reversalJeId ?? '', name(r.worksheet.preparedBy), name(r.worksheet.approvedBy)])} /></span>}>
          <div className="table-wrap"><table>
            <thead><tr><th>Project</th><th>Month</th><th>Status</th><th className="num">Accrual</th><th>Posted</th><th>Reverses</th><th className="num">Outstanding {regAsOf || end}</th><th>Prepared</th><th>Approved</th><th /></tr></thead>
            <tbody>{reg.rows.length === 0 && <tr><td colSpan={10} className="muted">No accrual worksheets yet.</td></tr>}
              {reg.rows.map((r) => <tr key={r.worksheet.id}><td>{r.project.name}</td><td>{r.worksheet.period}</td><td><Badge tone={TONE[r.worksheet.status]}>{LABEL[r.worksheet.status]}</Badge>{r.billedSince > 0 && <div><Badge tone="bad">billed since posting</Badge></div>}</td><td className="num">{fmt(r.worksheet.total)}</td>
                <td className="small">{r.accrualDate} {je(r.worksheet.jeId)}</td><td className="small">{r.reversalDate} {je(r.worksheet.reversalJeId)}</td><td className="num">{r.outstanding ? fmt(r.outstanding) : ''}</td><td className="small">{name(r.worksheet.preparedBy)}</td><td className="small">{name(r.worksheet.approvedBy)}</td>
                <td><button className="btn sm" onClick={() => { setPid(r.project.id); setPeriod(r.worksheet.period); setTab('sheet'); }}>Open</button></td></tr>)}</tbody>
            <tfoot><tr><td colSpan={6}>Accrued and not yet reversed</td><td className="num">{fmt(reg.outstanding)}</td><td colSpan={3} className="small">Accrued Liabilities ({ACCRUED_ACCOUNT}) from these entries: {fmt(reg.ledger)}</td></tr></tfoot>
          </table></div>
          <p className="muted small" style={{ padding: '0 14px 10px' }}>An accrual is outstanding from its month-end until its reversal date. The tie-out compares that with what the accrual entries themselves put on Accrued Liabilities by the as-of date; other entries on that account are not part of it.</p>
        </Card></>}
      {tab === 'trueup' && <>
        <Card title="Accrued versus billed" right={<span className="row"><label className="small muted">Count billing through <input type="date" value={tuThrough} onChange={(e) => setTuThrough(e.target.value)} aria-label="Billing through" /></label><span className="small muted">{tuThrough ? '' : 'default: the end of the month after each accrual'}</span>
            <CopyCsv toast={toast} header={['Project', 'Month', 'Cost code', 'Description', 'Contract', 'Accrued', 'Billed late (dated in the month)', 'Billed after month-end', 'Accrued less billed', 'Result', 'Billing counted through']}
              rows={trueUp.flatMap((t) => t.lines.map((l) => [t.project.name, t.worksheet.period, l.costCode.code, l.description ?? l.costCode.name, l.contract?.number ?? '', l.accrued / 100, l.billedLate / 100, l.billedAfter / 100, l.difference / 100, RESULT[l.result][0], t.through]))} /></span>}>
          {trueUp.length === 0 && <p className="muted" style={{ padding: '10px 14px' }}>No posted accruals yet. Once an accrual is approved, this report compares each line with the billing that follows.</p>}
          {trueUp.map((t) => <div key={t.worksheet.id} className="table-wrap"><table>
            <thead><tr><th>{t.project.name}, {t.worksheet.period} <span className="muted small">billing through {t.through}</span></th><th className="num">Accrued</th><th className="num">Billed late<div className="small muted">dated in {t.worksheet.period}</div></th><th className="num">Billed after month-end</th><th className="num">Accrued less billed</th><th>Result</th></tr></thead>
            <tbody>{t.lines.map((l, i) => <tr key={i}><td><span className="mono">{l.costCode.code}</span> {l.costCode.name}<span className="muted small"> {l.contract ? l.contract.number : `— ${l.description}`}</span></td><td className="num">{fmt(l.accrued)}</td><td className="num">{l.billedLate ? fmt(l.billedLate) : ''}</td><td className="num">{l.billedAfter ? fmt(l.billedAfter) : ''}</td>
              <td className="num">{l.difference < 0 ? <span className="neg">{fmt(l.difference)}</span> : fmt(l.difference)}</td><td><Badge tone={RESULT[l.result][1]}>{RESULT[l.result][0]}</Badge></td></tr>)}</tbody>
            <tfoot><tr><td>Total</td><td className="num">{fmt(t.accrued)}</td><td /><td className="num">{fmt(t.billed)}</td><td className="num">{fmt(t.difference)}</td><td><button className="btn sm" onClick={() => { setPid(t.project.id); setPeriod(t.worksheet.period); setTab('sheet'); }}>Open worksheet</button></td></tr></tfoot>
          </table></div>)}
          <p className="muted small" style={{ padding: '0 14px 10px' }}>For each posted accrual line: posted billing on the same contract line that was dated in the accrual month but posted after the accrual, plus billing dated after month-end up to the date shown. Billing after month-end usually includes the next month's new work too, so “billed more than accrued” is normal. “Not billed yet” or “billed less” a month later suggests the estimate was high or an invoice has not arrived. Lines not under a contract are compared with later bills on the same cost code that are not under a contract. This report reads the records and changes nothing.</p>
        </Card></>}
      <Basis />
    </div>
  );
}

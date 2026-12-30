import { useState } from 'react';
import { SAMPLE_QUESTIONS, type Answer } from '../../ai/assistant';
import { AI_GUARDRAILS, rulesProvider } from '../../ai/provider';
import { nextId } from '../../domain/core';
import { Badge, Card, PageHead } from '../components';
import { useCtx } from '../ctx';

// Conversation is kept at module level so it survives navigating away and back within a session.
let history: { q: string; a: Answer }[] = [];

export function Assistant() {
  const { s, me, scope, scopeLabel, asOf, go, act } = useCtx();
  const [q, setQ] = useState(''); const [, bump] = useState(0);
  const send = (text: string) => {
    const question = text.trim(); if (!question) return;
    const a = rulesProvider.answer(s, me, question, scope, asOf);
    history = [...history, { q: question, a }]; setQ(''); bump((n) => n + 1);
    act((d) => { d.aiLog.push({ id: nextId(d, 'AI'), at: new Date().toISOString(), agent: 'AI CFO (rules-v1)', subject: question.slice(0, 80), recommendation: a.headline.slice(0, 160), confidence: a.understood ? 1 : 0, outcome: 'info' }); });
  };
  return (
    <div className="grid">
      <PageHead title="AI Assistant" sub={<>Ask about cash, projects, payables, tenants, debt and specific invoices. Answers are computed from the records you are allowed to see ({scopeLabel}) and show their working.</>}>
        <Badge tone="warn">simulated · rules engine · no language model connected</Badge>
      </PageHead>
      <div className="chat">
        {history.length === 0 && <Card title="Try a question" pad><div className="row">{SAMPLE_QUESTIONS.map((x) => <button key={x} className="btn sm" onClick={() => send(x)}>{x}</button>)}</div></Card>}
        {history.map((h, i) => (
          <div key={i} className="grid">
            <div className="bubble-q">{h.q}</div>
            <div className="card pad">
              <p style={{ margin: 0, fontSize: 14 }}><strong>{h.a.headline}</strong></p>
              {h.a.detail.length > 0 && <div style={{ marginTop: 8 }}>{h.a.detail.map((d, j) => <div key={j}>{d}</div>)}</div>}
              {h.a.calc.length > 0 && <><h3 style={{ marginTop: 12 }}>Calculation</h3><table><tbody>{h.a.calc.map((c, j) => <tr key={j}><td>{c.label}</td><td className="num">{c.value}</td></tr>)}</tbody></table></>}
              {h.a.assumptions.length > 0 && <><h3 style={{ marginTop: 12 }}>Assumptions</h3><ul className="plain muted">{h.a.assumptions.map((x, j) => <li key={j}>{x}</li>)}</ul></>}
              {h.a.sources.length > 0 && <><h3 style={{ marginTop: 12 }}>Source records</h3><div className="row">{h.a.sources.slice(0, 12).map((x, j) => <button key={j} className="btn sm" onClick={() => x.page && go(x.page, x.type === 'Bill' ? { bill: x.id } : x.type === 'Journal entry' ? { je: x.id } : x.type === 'Project' ? { project: x.id } : x.type === 'Contract' ? { contract: x.id } : x.type === 'GL account' ? { entityId: x.id.split(':')[0], number: x.id.split(':')[1] } : {})}>{x.type}: {x.label}</button>)}{h.a.sources.length > 12 && <span className="muted small">+{h.a.sources.length - 12} more</span>}</div></>}
              <p className="faint small" style={{ margin: '10px 0 0' }}>As of {h.a.asOf} · Scope: {h.a.scope} · Engine: {h.a.engine}{!h.a.understood && ' · no figures were generated'}</p>
            </div>
          </div>
        ))}
        <form className="row" onSubmit={(e) => { e.preventDefault(); send(q); }}>
          <input style={{ flex: 1 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask a question, or name an invoice number, contract number or project" aria-label="Question" />
          <button className="btn primary" type="submit">Ask</button>
          {history.length > 0 && <button className="btn" type="button" onClick={() => { history = []; bump((n) => n + 1); }}>Clear</button>}
        </form>
        {history.length > 0 && <div className="row">{SAMPLE_QUESTIONS.slice(0, 6).map((x) => <button key={x} className="btn sm" onClick={() => send(x)}>{x}</button>)}</div>}
      </div>
      <Card title="What the AI agents can and cannot do" pad><ul className="plain">{AI_GUARDRAILS.map((g) => <li key={g}>{g}</li>)}</ul>
        <p className="muted small" style={{ marginBottom: 0 }}>{rulesProvider.description} It recognizes a fixed set of question types and says so when a question is outside them. Connecting Claude or another model is a server-side change (see docs/ARCHITECTURE.md); the model would phrase answers but numbers would still come from these same calculations.</p></Card>
    </div>
  );
}

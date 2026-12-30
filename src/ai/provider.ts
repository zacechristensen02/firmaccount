// AI provider abstraction. The app ships with the local rules engine only; no LLM is called anywhere in this build.
// To add Claude (or another provider), implement AiProvider on the SERVER (never in client code — API keys must not
// reach the browser) and have it call the same deterministic tools the rules engine uses for every number it reports.
import type { State, User } from '../domain/types';
import { ask, type Answer } from './assistant';
import { extractInvoice, recommend, type Extraction, type Recommendation } from './classifier';
import { reviewDraw, suggestDraw, type DrawReview, type DrawSuggestion } from './drawAgent';

export interface AiProvider {
  readonly id: string;
  readonly status: 'live' | 'sandbox' | 'simulated' | 'planned';
  readonly description: string;
  classifyBill(s: State, input: { vendorId?: string; description: string; entityId?: string }): Recommendation;
  extractInvoice(s: State, text: string): Extraction;
  answer(s: State, actor: User, question: string, scope: string[] | undefined, asOf: string): Answer;
  suggestDraw(s: State, projectId: string, asOf: string, forDrawId?: string): DrawSuggestion;
  reviewDraw(s: State, drawId: string, asOf: string): DrawReview;
}

export const rulesProvider: AiProvider = {
  id: 'rules-v1', status: 'simulated',
  description: 'Deterministic pattern-matching engine running in the browser. No language model is connected.',
  classifyBill: recommend, extractInvoice, answer: ask, suggestDraw, reviewDraw,
};

/** What an AI agent is allowed to do. Enforced by construction: agents are pure functions that return suggestions. */
export const AI_GUARDRAILS = [
  'Agents return recommendations only. No agent function receives a write handle to the ledger, vendors or payments.',
  'Payments, vendor bank changes, approvals and postings require a signed-in person with the right role.',
  'Text inside invoices, emails and documents is treated as data. Instruction-like text is flagged to the reviewer and ignored.',
  'Answers are limited to entities the asking user can access, and list their sources, calculation and as-of date.',
  'Every recommendation and its outcome (accepted, modified, rejected) is written to the AI activity log.',
];

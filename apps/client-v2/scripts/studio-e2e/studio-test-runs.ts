import { randomUUID } from 'node:crypto';
import type { AuthTestAccount } from '../auth-e2e/auth-test-types';
import type { StudioTestIntent } from './read-studio-test-intent';

interface StudioTestRun {
  intent: StudioTestIntent;
  requestId: string;
  createdAt: string;
  reads: number;
}

const accounts = new WeakMap<AuthTestAccount, Map<string, StudioTestRun>>();

export function studioTestRuns(account: AuthTestAccount) {
  let runs = accounts.get(account);
  if (!runs) {
    runs = new Map();
    accounts.set(account, runs);
  }
  return runs;
}

export function createStudioTestRun(intent: StudioTestIntent): StudioTestRun {
  return { intent, requestId: randomUUID(), createdAt: new Date().toISOString(), reads: 0 };
}

function lastMessage(run: StudioTestRun) {
  return run.intent.input.messages.at(-1)?.content ?? '';
}

function executionState(run: StudioTestRun) {
  const prompt = lastMessage(run);
  if (prompt.includes('[studio-unknown]')) return 'unknown';
  if (prompt.includes('[studio-rejected]')) return 'rejected';
  if (run.reads <= 1) return 'queued';
  return prompt.includes('[studio-hold]') || run.reads === 2 ? 'running' : 'completed';
}

function coreRequest(run: StudioTestRun, state: ReturnType<typeof executionState>) {
  if (state === 'queued') return null;
  const billed = state === 'completed' || state === 'unknown';
  let billingState = 'reserved';
  let charge: string | null = null;
  if (billed) {
    billingState = 'settled';
    charge = '12345';
  }
  if (state === 'rejected') {
    billingState = 'released';
    charge = '0';
  }
  return {
    id: run.requestId,
    model: run.intent.input.model,
    state: state === 'running' ? 'forwarding' : state,
    billing_state: billingState,
    reservation_micro: '20000',
    charge_micro: charge,
    prompt_tokens: billed ? '12' : null,
    completion_tokens: billed ? '34' : null,
  };
}

function output(run: StudioTestRun) {
  const text = `Studio fixture reply: ${lastMessage(run).slice(0, 24)}`;
  return run.intent.input.stream
    ? { text }
    : { choices: [{ message: { role: 'assistant', content: text } }] };
}

function partialText(run: StudioTestRun) {
  if (!lastMessage(run).includes('[studio-scroll]')) return 'Studio fixture partial text';
  return Array.from(
    { length: Math.min(run.reads, 10) * 30 },
    (_, index) => `Studio fixture scroll line ${index + 1}`,
  ).join('\n');
}

export function studioTestRunDetail(run: StudioTestRun, ownerId: string, observe = true) {
  if (observe) run.reads += 1;
  const state = executionState(run);
  return {
    id: run.intent.id,
    user_id: ownerId,
    token_id: run.intent.token_id,
    protocol: 'chat',
    model: run.intent.input.model,
    state,
    input: run.intent.input,
    output: state === 'completed' ? output(run) : null,
    partial_text: state === 'running' || state === 'unknown' ? partialText(run) : '',
    request_id: state === 'queued' ? null : run.requestId,
    created_at: run.createdAt,
    updated_at: new Date().toISOString(),
    core_lookup: state === 'queued' ? 'not_recorded' : 'available',
    core_request: coreRequest(run, state),
  };
}

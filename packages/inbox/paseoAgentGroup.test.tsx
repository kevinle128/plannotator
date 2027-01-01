/**
 * Settings → Agents' Paseo group: after Codex's, one row, Your replies, in
 * each state of the approved design. It asks the Inbox once when it is drawn,
 * apart from the agents read that the open section repeats.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgentRow, InboxAgentsModel, InboxPaseoStatus } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { AgentsSettings } = (hasDom ? await import('./components/AgentsSettings') : {}) as typeof import('./components/AgentsSettings');
const { inboxApi } = (hasDom ? await import('./api') : {}) as typeof import('./api');

const realStatus = hasDom ? inboxApi.paseoStatus : undefined;
/** The requests made, each answered by the test. */
let requests: { answer: (status: InboxPaseoStatus) => void; refuse: () => void }[] = [];
beforeEach(() => {
  if (!hasDom) return;
  requests = [];
  inboxApi.paseoStatus = () => new Promise((answer, reject) => requests.push({ answer, refuse: () => reject(new Error('refused')) }));
});

let root: Root | null = null;
let host: HTMLElement | null = null;
const unmount = () => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = '';
};
afterEach(() => {
  if (!hasDom) return;
  unmount();
  inboxApi.paseoStatus = realStatus!;
});

const row = (id: InboxAgentRow['id'], label: string, kind: 'tool' | 'mcp'): InboxAgentRow => ({
  id,
  label,
  detected: true,
  reach: { kind, on: true, state: 'connected', path: null, locked: false, reason: null },
  reminder: null,
  note: null,
});

const model = (): InboxAgentsModel => ({
  agents: [row('claude-code', 'Claude Code', 'tool'), row('codex', 'Codex', 'mcp'), row('pi', 'Pi', 'tool')],
  last_report: null,
  connecting: false,
  connect_env_off: false,
  tool_env: null,
  notes_offered: true,
  note_text: 'note',
});

function mount(): (next: InboxAgentsModel) => void {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const draw = (next: InboxAgentsModel) => act(() => root!.render(<AgentsSettings model={next} onModel={() => {}} context={null} />));
  act(() => {
    root = createRoot(host!);
  });
  draw(model());
  return draw;
}

const group = () => host!.querySelector('[data-agent="paseo"]')!;
const read = () => ({
  head: group().querySelector('.ib-agstate')?.textContent,
  replies: group().querySelector('.ib-agv')?.textContent,
  line: group().querySelector('.ib-agsub')?.textContent ?? null,
});
const answer = async (status: InboxPaseoStatus) => act(async () => requests.at(-1)!.answer(status));

const WAKES = 'arrive as a new turn';
const CHECKS = "seen when it checks the Inbox; it can't be woken";

test.skipIf(!hasDom)('while it asks: Checking…, an empty row, and the other rows already drawn', () => {
  mount();
  expect([...host!.querySelectorAll('[data-agent]')].map((g) => g.getAttribute('data-agent'))).toEqual(['claude-code', 'codex', 'paseo', 'pi']);
  expect(group().querySelector('.ib-aghead b')?.textContent).toBe('Paseo');
  expect(group().querySelector('.ib-agvia')?.textContent).toBe('Claude and Codex agents');
  expect(read()).toEqual({ head: 'Checking…', replies: '', line: null });
  expect(host!.querySelector('[data-agent="codex"] .ib-agstate')?.textContent).toBe('Connected');
});

for (const [status, head, replies, line] of [
  [{ state: 'connected' }, 'Connected', WAKES, null],
  [{ state: 'not_running' }, 'Not running', WAKES, 'Start Paseo. Waiting answers then go in by themselves, within 10 minutes.'],
  [{ state: 'too_old', path: '~/bin/paseo' }, 'Too old', CHECKS, 'Paseo is too old, update it. ~/bin/paseo'],
  [{ state: 'not_found' }, 'Not found on this computer', CHECKS, 'The paseo command is missing.'],
  [{ state: 'unknown' }, "Couldn't check", '', 'Paseo did not answer the check. Open this page again to repeat it.'],
] as const) {
  test.skipIf(!hasDom)(`${status.state}: its head, row and line`, async () => {
    mount();
    await answer(status);
    expect(read()).toEqual({ head, replies, line });
    // It only shows a state.
    expect(group().querySelector('button, input, [role="switch"]')).toBeNull();
  });
}

test.skipIf(!hasDom)("a refused request says Couldn't check", async () => {
  mount();
  await act(async () => requests.at(-1)!.refuse());
  expect(read().head).toBe("Couldn't check");
});

test.skipIf(!hasDom)('new agents reads do not ask again; opening the section again does', async () => {
  const draw = mount();
  await answer({ state: 'connected' });
  draw(model());
  draw(model());
  expect(requests).toHaveLength(1);
  expect(read().head).toBe('Connected');
  unmount();
  mount();
  expect(requests).toHaveLength(2);
});

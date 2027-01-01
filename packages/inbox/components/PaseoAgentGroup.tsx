/**
 * Settings → Agents' Paseo group, after T3 Code's or Codex's: one row, Your
 * replies, and what to do when they cannot wake a Paseo agent. It only shows a
 * state. It asks the Inbox once when it is drawn: the check runs programs, so
 * the agents read that the open section repeats does not carry it.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { INBOX_PASEO_HOST, INBOX_PASEO_NAME, type InboxPaseoStatus } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { HostMark } from '../icons';
import { agentWords, Row } from './AgentsSettings';

export function PaseoAgentGroup() {
  const [status, setStatus] = useState<InboxPaseoStatus | null>(null);
  useEffect(() => {
    let drawn = true;
    void inboxApi.paseoStatus().then(
      (next) => drawn && setStatus(next),
      () => drawn && setStatus({ state: 'unknown' }),
    );
    return () => {
      drawn = false;
    };
  }, []);

  const state = status?.state ?? 'checking';
  const wakes = state === 'connected' || state === 'not_running';
  const checks = state === 'too_old' || state === 'not_found';
  const words: Record<typeof state, { head: string; line?: ReactNode }> = {
    checking: { head: 'Checking…' },
    connected: { head: agentWords.connected },
    not_running: { head: 'Not running', line: 'Start Paseo. Waiting answers then go in by themselves, within 10 minutes.' },
    too_old: {
      head: 'Too old',
      line: (
        <>
          Paseo is too old, update it. <code className="text-foreground">{status?.path}</code>
        </>
      ),
    },
    not_found: {
      head: 'Not found on this computer',
      line: (
        <>
          The <code className="text-foreground">paseo</code> command is missing.
        </>
      ),
    },
    unknown: { head: "Couldn't check", line: 'Paseo did not answer the check. Open this page again to repeat it.' },
  };

  return (
    <div className="ib-agent" data-agent={INBOX_PASEO_HOST} data-paseo-state={state}>
      <div className="ib-aghead">
        <HostMark host={INBOX_PASEO_HOST} big />
        <b>{INBOX_PASEO_NAME}</b>
        <span className="ib-agvia">Claude and Codex agents</span>
        <span className={`ib-agstate${state === 'connected' ? '' : ' ib-agoff'}`}>
          <span className="ib-agdot" />
          {words[state].head}
        </span>
      </div>
      <Row
        k={agentWords.replies}
        v={wakes ? agentWords.repliesWake : checks ? agentWords.repliesCheck : ''}
        {...(wakes || checks ? { data: { 'data-agent-replies': wakes ? 'wake' : 'check' } } : {})}
        warn={checks}
        sub={words[state].line}
      />
    </div>
  );
}

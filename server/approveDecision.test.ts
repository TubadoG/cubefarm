import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Brief } from '../shared/brief.ts';
import type { DoctorFinding, PullInfo } from '../shared/types.ts';
import type { DecisionView } from '../shared/decisions.ts';
import { createDemoBackend } from './demo.ts';
import { Swarm } from './swarm.ts';
import type { FixRecord } from './fixOutcome.ts';
import type { DecisionRecord } from './decisionClock.ts';
import { MAX_MERGE_FIXES, MERGE_RETRY_MS } from './mergeGate.ts';
import type { Problem, Remedy } from './watchdog.ts';
import type { LeadJob, LeadState } from './lead.ts';
import type { PrDecision } from './approval.ts';
import { parseTeamsDecisions, type TeamsDecisionCommand } from './teamsDecision.ts';

const REPO = 'demo-co/weather-api';
const PR = 79;
type Rec = FixRecord & {
  status: string; passedPatch?: string | null; heldFor?: string | null;
  conflictFixSha?: string | null; mergeRetryAt: number | null; mergeFixes: number; updatedAt: number; escalated: boolean; triages: number;
};
type Internals = {
  state: { decisions: DecisionRecord[]; prDecisions: PrDecision[]; mergeDenied: string[]; qa: Rec[]; messages: { text: string }[]; agents: { id: string; status: string; prNumber: number | null }[]; leads: Record<string, LeadState> };
  repoRt: Map<string, { pulls: PullInfo[]; syncing: boolean; fetchedAt: number }>;
  briefs: Map<string, Brief>;
  repo(id: string): { autoMerge: boolean; floor: number };
  queueQa(repo: unknown, number: number, dev: null, issue: null): void;
  advanceMerges(repo: unknown): Promise<void>;
  reconcileDecisionConflicts(repo: unknown): void;
  openDecisions(): { number: number; reason: string }[];
  setQa(rec: Rec, patch: object): void;
  onFixFinished(agent: unknown, repo: unknown, result: object): Promise<void>;
  onQaFinished(agent: unknown, repo: unknown, result: object): Promise<void>;
  decisionViews(): DecisionView[];
  approveMerge(repo: unknown, number: number): Promise<string | null>;
  doctor: DoctorFinding[];
  remedy(problem: Problem, remedy: Remedy, now: number): string | null;
  triageRetryQa(input: { floor: number; pr: number; repoId: string }): Promise<string>;
  triageRerunChecks(input: { floor: number; pr: number; repoId: string }): Promise<string>;
  triageSendBack(input: { floor: number; pr: number; repoId: string; note: string }): Promise<string>;
  returnHeldPr(rec: Rec, instructions: string): void;
  runQa(agent: unknown, repo: unknown, rec: Rec): Promise<void>;
  stuckRecord(repoId: string, job: LeadJob): Rec | undefined;
  endTriage(repoId: string, job: LeadJob): void;
  chatDecisions(commands: TeamsDecisionCommand[], who: { via: 'teams' | 'email'; managerName: string }): Promise<string[]>;
  clearStaleCards(): void;
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

async function office(details: Partial<PullInfo> = {}) {
  const listed: PullInfo = {
    number: PR, title: 'Visit schedule', url: `https://github.com/${REPO}/pull/${PR}`, headRefName: 'swarm/issue-12-kim',
    state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', reviewDecision: null, closesIssues: [],
    createdAt: new Date().toISOString(), mergedAt: null, additions: 30, deletions: 4, checks: 'passing',
    headSha: 'approved-head', mergeState: 'CLEAN', failedChecks: [], pendingChecks: [], labels: [],
  };
  const live = { ...listed, ...details };
  const change = { own: 'v1' }; // the PR's own change: main merged in leaves it, a developer's edit changes it
  const backend = createDemoBackend();
  const merge = vi.fn(async () => { live.state = 'MERGED'; });
  const update = vi.fn(async () => { Object.assign(live, { headSha: 'updated-head', mergeState: 'CLEAN', checks: 'pending' }); });
  Object.assign(backend, {
    listIssues: async () => [], listPulls: async () => [],
    prDetails: vi.fn(async () => ({ ...live, body: '', failedChecks: live.failedChecks.map((c) => c.name) })),
    commentIssue: vi.fn(async () => undefined), mergePull: merge, updateBranch: update,
    editIssue: vi.fn(async (_r: string, _n: number, e: { addLabels?: string[]; removeLabels?: string[] }) => {
      for (const p of [listed, live]) p.labels = [...(p.labels ?? []).filter((l) => !e.removeLabels?.includes(l)), ...(e.addLabels ?? [])];
    }),
    rerunFailedJobs: vi.fn(async () => undefined), discussion: async () => ({ body: '', comments: [] }),
    prPatch: vi.fn(async () => [{ filename: 'src/components/Toolbar.tsx', status: 'modified', patch: `@@ -1 +1 @@\n-old\n+${change.own}` }]),
  });
  const swarm = new Swarm(backend);
  const x = swarm as unknown as Internals;
  await swarm.connectRepo(REPO);
  const rt = x.repoRt.get(REPO)!;
  while (rt.syncing) await Promise.resolve();
  rt.pulls = [listed]; // the card was mergeable when displayed; details may now disagree
  const repo = x.repo(REPO) as { autoMerge: boolean; floor: number; holdPaths: string[] };
  repo.holdPaths = ['src/']; // held for the manager by a hold path (swarm:hold would freeze it)
  x.queueQa(repo, PR, null, null);
  const rec = x.state.qa[0];
  x.setQa(rec, { status: 'passed', passedSha: listed.headSha, heldFor: 'src/components/Toolbar.tsx' });
  x.briefs.set(`${REPO}#pr#${PR}`, { background: '', decision: 'Merge?', options: ['Merge it.'], recommendation: 'Merge it.', risk: '', ifNoReply: '' });
  const approve = () => swarm.answerDecision(REPO, PR, { choice: 'approve' });
  const advance = async () => {
    rt.pulls = [{ ...live }];
    rt.fetchedAt = Date.now();
    await x.advanceMerges(repo);
  };
  const approval = () => x.state.prDecisions.find((d) => d.pr === PR);
  return { swarm, x, repo, rec, listed, live, rt, backend, merge, update, approve, advance, change, approval };
}

describe('approving a PR through the merge gate', () => {
  it('queues a conflict fix and keeps approval through its outcome, with no second card', async () => {
    const o = await office({ mergeable: 'CONFLICTING', mergeState: 'DIRTY' });
    const result = await o.approve();
    expect(result).toMatchObject({ ok: true, answer: expect.stringContaining('a developer resolves that first') });
    expect(o.merge).not.toHaveBeenCalled();
    expect(o.rec).toMatchObject({ status: 'failed', fixReason: 'conflict', passedSha: 'approved-head', mergeFixes: 1, heldFor: null });
    expect(o.approval()).toMatchObject({ verdict: 'approve', headSha: 'approved-head', via: 'room', at: Date.now(), fingerprint: expect.any(String) });
    expect(o.x.state.messages.at(-1)?.text).toContain(result.answer);
    Object.assign(o.live, { headSha: 'resolved-head', mergeable: 'MERGEABLE', mergeState: 'CLEAN' });
    const dev = o.x.state.agents[0];
    Object.assign(dev, { status: 'working', prNumber: PR });
    o.rec.status = 'fixing';
    await o.x.onFixFinished(dev, o.repo, { ok: true, text: '', costUsd: 0, turns: 1, errors: [] });
    expect(o.rec).toMatchObject({ status: 'passed' });
    expect(o.approval()?.verdict).toBe('approve');
    expect(o.x.decisionViews()).toEqual([]);
    await o.advance(); // the resolution left the PR's own changes as they were: no QA round, it merges
    expect(o.rec.passedSha).toBe('resolved-head');
    expect(o.merge).toHaveBeenCalledExactlyOnceWith(REPO, PR, 'squash', 'resolved-head');
  });

  it('merges a clean PR once, preserving the existing answer', async () => {
    const o = await office();
    expect(await o.approve()).toEqual({ ok: true, answer: 'approved the recommendation: Merge it.' });
    expect(o.merge).toHaveBeenCalledExactlyOnceWith(REPO, PR, 'squash');
  });

  it('updates a BEHIND branch even while checks run, then waits for fresh checks', async () => {
    const o = await office({ mergeState: 'BEHIND', checks: 'pending' });
    expect((await o.approve()).answer).toContain('brought up to date');
    expect(o.update).toHaveBeenCalledExactlyOnceWith(REPO, PR);
    expect(o.merge).not.toHaveBeenCalled();
    expect(o.rec).toMatchObject({ passedSha: 'updated-head', status: 'passed' });
    expect(o.approval()).toMatchObject({ verdict: 'approve', headSha: 'approved-head' });
    await o.advance();
    expect(o.merge).not.toHaveBeenCalled();
    o.live.checks = 'passing';
    await o.advance();
    expect(o.merge).toHaveBeenCalledOnce();
  });

  it('waits for pending checks, including when the floor has auto-merge turned off', async () => {
    const o = await office({ checks: 'pending' });
    o.repo.autoMerge = false;
    await o.approve();
    expect(o.approval()?.headSha).toBe('approved-head');
    expect(o.merge).not.toHaveBeenCalled();
    o.live.checks = 'passing';
    await o.advance();
    expect(o.merge).toHaveBeenCalledOnce();
  });

  it.each(['mergeable', 'mergeState'] as const)('asks twice and waits while %s is UNKNOWN', async (field) => {
    const o = await office({ [field]: 'UNKNOWN' });
    await o.approve();
    expect(o.backend.prDetails).toHaveBeenCalledTimes(3); // twice about mergeability, once to pin the fingerprint to the head
    expect(o.merge).not.toHaveBeenCalled();
    await o.advance();
    expect(o.merge).not.toHaveBeenCalled();
    Object.assign(o.live, { mergeable: 'MERGEABLE', mergeState: 'CLEAN' });
    await o.advance();
    expect(o.merge).toHaveBeenCalledOnce();
  });

  it('re-runs failed checks, or queues a checks fix when they cannot be re-run', async () => {
    const o = await office({ checks: 'failing', failedChecks: [{ name: 'build', url: 'https://github.com/o/r/actions/runs/1/job/2' }] });
    o.listed.failedChecks = o.live.failedChecks;
    await o.approve();
    expect(o.backend.rerunFailedJobs).toHaveBeenCalledWith(REPO, [1]);
    expect(o.merge).not.toHaveBeenCalled();
    o.live.headSha = 'new-checks-head';
    o.live.failedChecks = [];
    o.x.setQa(o.rec, { status: 'passed', heldFor: 'held', passedSha: o.live.headSha });
    await o.x.approveMerge(o.repo, PR); // approved again (the first approval keeps its card closed)
    expect(o.rec).toMatchObject({ status: 'failed', fixReason: 'checks' });
    expect(o.approval()?.headSha).toBe('new-checks-head');
  });

  it('saves approval and retries through the gate after a merge race', async () => {
    const o = await office();
    o.merge.mockRejectedValueOnce(new Error('not mergeable'));
    expect((await o.approve()).answer).toContain('approval is saved');
    expect(o.rec).toMatchObject({ mergeRetryAt: Date.now() + MERGE_RETRY_MS });
    expect(o.approval()?.headSha).toBe('approved-head');
    await o.advance();
    expect(o.merge).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + MERGE_RETRY_MS);
    await o.advance();
    expect(o.merge).toHaveBeenCalledTimes(2);
  });

  it('creates the normal QA record when an approved swarm PR has none', async () => {
    const o = await office({ checks: 'pending' });
    o.x.state.qa = [];
    await o.x.approveMerge(o.repo, PR);
    expect(o.x.state.qa[0]).toMatchObject({ status: 'passed', passedSha: 'approved-head', mergeFixes: 0 });
    expect(o.approval()).toMatchObject({ verdict: 'approve', headSha: 'approved-head' });
  });

  it('keeps the direct merge behavior for a non-swarm PR', async () => {
    const o = await office({ headRefName: 'bryan/change', mergeable: 'CONFLICTING' });
    await o.approve();
    expect(o.merge).toHaveBeenCalledExactlyOnceWith(REPO, PR, 'squash');
    expect(o.approval()).toBeUndefined();
  });
});


describe('QA passes reset the merge-fix budget', () => {
  async function finishQa(o: Awaited<ReturnType<typeof office>>, pass: boolean) {
    const tester = o.x.state.agents[0];
    Object.assign(tester, { status: 'working', prNumber: PR });
    o.x.setQa(o.rec, { status: 'testing', testedSha: o.live.headSha });
    await o.x.onQaFinished(tester, o.repo, {
      ok: true, text: '', costUsd: 0, turns: 1, errors: [],
      structured: { verdict: pass ? 'pass' : 'fail', summary: 'QA result', checks: [], commands: [], screenshots: [] },
    });
  }

  it.each([false, true])('allows six conflict fixes that each pass QA (held: %s)', async (held) => {
    const o = await office();
    o.repo.holdPaths = held ? ['src/'] : [];
    for (let round = 1; round <= 6; round++) {
      Object.assign(o.live, { mergeable: 'CONFLICTING', mergeState: 'DIRTY' });
      await o.advance();
      expect(o.rec).toMatchObject({ status: 'failed', mergeFixes: 1 });
      Object.assign(o.live, { headSha: `fixed-${round}`, mergeable: 'MERGEABLE', mergeState: 'CLEAN' });
      await finishQa(o, true);
      expect(o.rec).toMatchObject({ status: 'passed', passedSha: `fixed-${round}`, mergeFixes: 0 });
      // Pending CI keeps an ordinary PR open while the held path also weighs its manager hold.
      o.live.checks = 'pending';
      await o.advance();
      expect(o.rec.status).toBe('passed');
      if (held) expect(o.rec.heldFor).toBeTruthy();
    }
  });

  it('hands five consecutive failed conflict fixes to the lead without a manager card', async () => {
    const o = await office({ mergeable: 'CONFLICTING', mergeState: 'DIRTY' });
    await o.advance();
    expect(o.rec.mergeFixes).toBe(1);
    o.rec.round = 6; // QA has used its own rounds; remaining conflict fixes use the merge budget.
    for (let fix = 1; fix <= 5; fix++) {
      o.live.headSha = `still-broken-${fix}`;
      await finishQa(o, false);
      expect(o.rec.mergeFixes).toBe(fix === 5 ? 0 : fix + 1);
      expect(o.rec.status).toBe('failed');
    }
    expect(o.x.state.leads[REPO].queue).toContainEqual({ kind: 'triage', prNumber: PR, at: Date.now() });
    expect(o.x.state.messages.filter((m) => m.text.includes('the floor lead takes it over'))).toHaveLength(1);
    expect(o.x.decisionViews()).toEqual([]);
  });

  it('keeps exhausted conflict triage live while a developer fixes it and permits lead tools', async () => {
    const o = await office({ mergeable: 'CONFLICTING', mergeState: 'DIRTY' });
    o.rec.mergeFixes = MAX_MERGE_FIXES;
    await o.advance();
    expect(o.rec).toMatchObject({ status: 'failed', fixReason: 'conflict', mergeFixes: 0, escalated: false });
    const job = o.x.state.leads[REPO].queue.find((j) => j.kind === 'triage')!;
    expect(o.x.stuckRecord(REPO, job)).toBe(o.rec);
    o.rec.status = 'fixing';
    expect(o.x.stuckRecord(REPO, job)).toBe(o.rec);
    o.rec.status = 'failed';
    o.x.state.leads[REPO].job = job;
    await o.x.triageSendBack({ repoId: REPO, floor: o.repo.floor, pr: PR, note: 'Resolve both sides of the merge' });
    o.x.endTriage(REPO, job);
    expect(o.rec).toMatchObject({ status: 'failed', mergeFixes: 0, escalated: false });
    expect(o.x.decisionViews()).toEqual([]);
    o.rec.status = 'passed';
    expect(o.x.stuckRecord(REPO, job)).toBeUndefined();
  });

  it('hands an exhausted pre-QA conflict to the lead and preserves the pending QA findings', async () => {
    const o = await office({ mergeable: 'CONFLICTING', mergeState: 'DIRTY' });
    o.x.setQa(o.rec, { status: 'queued', mergeFixes: MAX_MERGE_FIXES, fixReason: 'qa', fixInstructions: 'Fix the toolbar' });
    await o.x.runQa(o.x.state.agents[0], o.repo, o.rec);
    expect(o.rec).toMatchObject({ status: 'failed', mergeFixes: 0, preQa: { sha: o.live.headSha, fixReason: 'qa' }, fixInstructions: 'Fix the toolbar' });
    expect(o.x.state.leads[REPO].queue).toContainEqual({ kind: 'triage', prNumber: PR, at: Date.now() });
    expect(o.x.decisionViews()).toEqual([]);
  });

  it('still brings five failed checks fixes to the manager after ordinary triage is spent', async () => {
    const o = await office({ checks: 'failing' });
    o.rec.triages = 2;
    for (let fix = 0; fix <= 5; fix++) {
      o.x.setQa(o.rec, { status: 'passed' }); // checks fixes return to the merge gate without a new QA pass
      await o.advance();
      expect(o.rec.mergeFixes).toBe(Math.min(fix + 1, 5));
      expect(o.rec.status).toBe(fix === 5 ? 'needs-human' : 'failed');
    }
    for (let i = 0; i < 100 && !o.rec.escalated; i++) await Promise.resolve();
    expect(o.rec.escalated).toBe(true);
    expect(o.x.decisionViews()).toContainEqual(expect.objectContaining({ number: PR, reason: 'stuck' }));
  });
});


describe('manager retries reset the merge-fix budget', () => {
  it('resets an exhausted budget through the stuck card Retry QA action', async () => {
    const o = await office();
    o.x.setQa(o.rec, { status: 'needs-human', mergeFixes: MAX_MERGE_FIXES });
    await o.swarm.sendToQa(REPO, PR);
    expect(o.rec).toMatchObject({ status: 'queued', mergeFixes: 0 });
  });

  it('resets the stuck card send-back action', async () => {
    const o = await office();
    o.x.setQa(o.rec, { status: 'needs-human', mergeFixes: MAX_MERGE_FIXES });
    await o.swarm.sendBackToDev(REPO, PR, 'Try again');
    expect(o.rec).toMatchObject({ status: 'failed', mergeFixes: 0 });
  });

  it.each([
    ['retry-qa', 'needs-human', 'queued'],
    ['send-back', 'needs-human', 'failed'],
    ['send-back', 'testing', 'failed'],
    ['send-back', 'fixing', 'failed'],
  ] as const)('resets doctor %s for a %s PR', async (fix, status, next) => {
    const o = await office();
    o.x.setQa(o.rec, { status, mergeFixes: MAX_MERGE_FIXES });
    o.x.doctor = [{ id: 'stuck-pr', kind: 'qa-orphan', repoId: REPO, agentId: null, prNumber: PR, issueNumber: null, text: 'Retry', fixes: [fix], since: 0 }];
    await o.swarm.doctorFix('stuck-pr', fix);
    expect(o.rec).toMatchObject({ status: next, mergeFixes: 0 });
  });

  it.each(['needs-human', 'passed'])('resets a Decision room send-back for a %s PR', async (status) => {
    const o = await office();
    o.x.setQa(o.rec, { status, escalated: true, mergeFixes: MAX_MERGE_FIXES });
    await o.swarm.answerDecision(REPO, PR, { choice: 'send-back', note: 'Try again' });
    expect(o.rec).toMatchObject({ status: 'failed', mergeFixes: 0 });
  });

  it('keeps the budget on a watchdog retry', async () => {
    const o = await office();
    o.x.setQa(o.rec, { status: 'testing', mergeFixes: MAX_MERGE_FIXES });
    o.x.remedy({ key: 'orphan', kind: 'qa-orphan', repoId: REPO, prNumber: PR, agentId: null, issueNumber: null, since: 0 }, 'retry-qa', Date.now());
    expect(o.rec).toMatchObject({ status: 'queued', mergeFixes: MAX_MERGE_FIXES });
  });

  it.each(['triageRetryQa', 'triageRerunChecks', 'triageSendBack'] as const)('keeps the budget on automatic %s', async (action) => {
    const o = await office();
    o.x.setQa(o.rec, { status: 'needs-human', passedSha: null, mergeFixes: MAX_MERGE_FIXES });
    o.x.state.leads[REPO].job = { kind: 'triage', prNumber: PR, at: Date.now() };
    o.listed.failedChecks = [{ name: 'test', url: 'https://github.com/o/r/actions/runs/1/job/2' }];
    await o.x[action]({ floor: o.repo.floor, repoId: REPO, pr: PR, note: 'Try again' });
    expect(o.rec).toMatchObject({ status: action === 'triageSendBack' ? 'failed' : 'queued', mergeFixes: MAX_MERGE_FIXES });
  });

  it('keeps the budget when the office returns a held PR after the decision deadline', async () => {
    const o = await office();
    o.rec.mergeFixes = MAX_MERGE_FIXES;
    o.x.returnHeldPr(o.rec, 'The decision deadline passed');
    expect(o.rec).toMatchObject({ status: 'failed', mergeFixes: MAX_MERGE_FIXES });
  });
});


describe('conflicts in the Decision room', () => {
  it.each(['held', 'stuck'] as const)('hides a %s card for conflicts or DIRTY, but shows MERGEABLE and UNKNOWN', async (reason) => {
    const o = await office();
    if (reason === 'stuck') o.x.setQa(o.rec, { status: 'needs-human', escalated: true });
    for (const patch of [
      { mergeable: 'CONFLICTING', mergeState: 'CLEAN' },
      { mergeable: 'MERGEABLE', mergeState: 'DIRTY' },
    ]) {
      Object.assign(o.listed, patch);
      expect(o.x.openDecisions()).toEqual([]);
    }
    for (const mergeable of ['MERGEABLE', 'UNKNOWN']) {
      Object.assign(o.listed, { mergeable, mergeState: 'UNKNOWN' });
      expect(o.x.openDecisions()).toContainEqual(expect.objectContaining({ number: PR, reason }));
    }
  });

  it('sends a stuck conflict back once per head, even when the same record is stuck again', async () => {
    const o = await office();
    Object.assign(o.listed, { mergeable: 'CONFLICTING', mergeState: 'DIRTY' });
    o.x.setQa(o.rec, { status: 'needs-human', escalated: true });
    o.x.reconcileDecisionConflicts(o.repo);
    expect(o.rec).toMatchObject({ status: 'failed', fixReason: 'conflict', mergeFixes: 1, conflictFixSha: 'approved-head' });
    o.x.setQa(o.rec, { status: 'needs-human', escalated: true });
    o.x.reconcileDecisionConflicts(o.repo);
    expect(o.rec).toMatchObject({ status: 'needs-human', mergeFixes: 1 });
    o.listed.headSha = 'new-head';
    o.x.reconcileDecisionConflicts(o.repo);
    expect(o.rec).toMatchObject({ status: 'failed', mergeFixes: 2, conflictFixSha: 'new-head' });
  });

  it('hands an existing exhausted conflict to the lead and leaves non-swarm branches with their owners', async () => {
    const o = await office();
    o.listed.mergeable = 'CONFLICTING';
    o.x.setQa(o.rec, { status: 'needs-human', escalated: true, mergeFixes: MAX_MERGE_FIXES });
    o.x.reconcileDecisionConflicts(o.repo);
    expect(o.rec).toMatchObject({ status: 'failed', mergeFixes: 0 });
    expect(o.x.state.leads[REPO].queue).toContainEqual({ kind: 'triage', prNumber: PR, at: Date.now() });
    o.x.setQa(o.rec, { status: 'needs-human', escalated: true });
    o.listed.headRefName = 'bryan/change';
    o.x.reconcileDecisionConflicts(o.repo);
    expect(o.rec).toMatchObject({ status: 'needs-human', mergeFixes: 0 });
  });

  it('leaves held conflict fixes to advanceMerges without double-sending', async () => {
    const o = await office({ mergeable: 'CONFLICTING', mergeState: 'DIRTY' });
    o.rt.pulls = [o.live];
    o.x.reconcileDecisionConflicts(o.repo);
    expect(o.rec).toMatchObject({ status: 'passed', mergeFixes: 0 });
    await o.advance();
    o.x.reconcileDecisionConflicts(o.repo);
    expect(o.rec).toMatchObject({ status: 'failed', fixReason: 'conflict', mergeFixes: 1 });
  });

  it('restarts a returning card deadline even if it disappeared between clock ticks; other deadlines stay put', async () => {
    const o = await office();
    const second = { ...o.listed, number: PR + 1 };
    o.rt.pulls.push(second);
    o.x.queueQa(o.repo, second.number, null, null);
    o.x.setQa(o.x.state.qa[1], { status: 'passed', heldFor: 'held' });
    await o.swarm.decisionTick();
    const firstDeadline = o.x.decisionViews().find((d) => d.number === PR)!.deadline!;
    const otherDeadline = o.x.decisionViews().find((d) => d.number === second.number)!.deadline;
    vi.setSystemTime(firstDeadline + 1);
    o.listed.mergeable = 'CONFLICTING';
    o.x.reconcileDecisionConflicts(o.repo); // sync saw the hidden card before the next clock tick
    expect(o.x.state.decisions.some((d) => d.number === PR)).toBe(false);
    o.listed.mergeable = 'MERGEABLE';
    await o.swarm.decisionTick();
    expect(o.x.decisionViews().find((d) => d.number === PR)!.deadline).toBe(Date.now() + 48 * 3_600_000);
    expect(o.x.decisionViews().find((d) => d.number === second.number)!.deadline).toBe(otherDeadline);
  });

  it('does not restart a default that was already applied', async () => {
    const o = await office();
    await o.swarm.decisionTick();
    const clock = o.x.state.decisions.find((d) => d.number === PR)!;
    clock.appliedAt = Date.now();
    o.listed.mergeable = 'CONFLICTING';
    o.x.reconcileDecisionConflicts(o.repo);
    o.listed.mergeable = 'MERGEABLE';
    await o.swarm.decisionTick();
    expect(o.x.state.decisions.find((d) => d.number === PR)).toBe(clock);
    expect(o.x.decisionViews()[0].deadline).toBeNull();
  });
});


async function finishQa(o: Awaited<ReturnType<typeof office>>, pass: boolean, businessChange?: string) {
  const tester = o.x.state.agents[0];
  Object.assign(tester, { status: 'working', prNumber: PR });
  o.x.setQa(o.rec, { status: 'testing', testedSha: o.live.headSha });
  await o.x.onQaFinished(tester, o.repo, {
    ok: true, text: '', costUsd: 0, turns: 1, errors: [],
    structured: { verdict: pass ? 'pass' : 'fail', summary: 'QA result', checks: [], commands: [], screenshots: [], ...(businessChange ? { businessChange } : {}) },
  });
}

/** main moves: the PR is behind, and the office's update merges main in (GitHub may finish it a little later). */
function mainMoves(o: Awaited<ReturnType<typeof office>>, head: string, lag = false) {
  Object.assign(o.live, { mergeState: 'BEHIND', checks: 'passing' });
  o.update.mockImplementationOnce(async () => {
    if (!lag) Object.assign(o.live, { headSha: head, mergeState: 'CLEAN', checks: 'pending' });
  });
  return () => Object.assign(o.live, { headSha: head, mergeState: 'CLEAN', checks: 'pending' }); // the lagging update lands
}

describe('approval by PR number and fingerprint', () => {
  it('merges an approved PR after main moves twice, with no new card and no new QA round', async () => {
    const o = await office({ checks: 'pending' });
    await o.approve();
    const round = o.rec.round;
    const statuses: string[] = [];
    const setQa = o.x.setQa.bind(o.x);
    o.x.setQa = (rec, patch) => {
      if ('status' in patch) statuses.push(String((patch as { status: string }).status));
      setQa(rec, patch);
    };
    mainMoves(o, 'main-1');
    await o.advance(); // updated with main at once
    expect(o.update).toHaveBeenCalledTimes(1);
    expect(o.rec.passedSha).toBe('main-1');
    const lands = mainMoves(o, 'main-2', true);
    await o.advance(); // GitHub finishes this update after the office looked
    lands();
    await o.advance(); // pending checks on the new head: it waits
    expect(o.merge).not.toHaveBeenCalled();
    o.live.checks = 'passing';
    await o.advance();
    expect(o.merge).toHaveBeenCalledExactlyOnceWith(REPO, PR, 'squash', 'main-2');
    expect(statuses.filter((st) => st === 'queued')).toEqual([]);
    expect(o.rec.round).toBe(round);
    expect(o.x.decisionViews()).toEqual([]);
    expect(o.x.state.messages.filter((m) => m.text.includes('held for you'))).toEqual([]);
  });

  it('sends an approved PR whose own changes moved back to QA, and keeps the approval when QA finds no business change', async () => {
    const o = await office({ checks: 'pending' });
    await o.approve();
    const before = o.approval()!.fingerprint;
    o.change.own = 'v2'; // a developer changed the PR itself
    Object.assign(o.live, { headSha: 'dev-push', checks: 'passing' });
    await o.advance();
    expect(o.rec.status).toBe('queued');
    expect(o.approval()?.verdict).toBe('approve');
    expect(o.x.decisionViews()).toEqual([]);
    await finishQa(o, true);
    expect(o.approval()!.fingerprint).not.toBe(before);
    await o.advance();
    expect(o.merge).toHaveBeenCalledExactlyOnceWith(REPO, PR, 'squash', 'dev-push');
    expect(o.x.decisionViews()).toEqual([]);
  });

  it('brings a changed approved PR back to the card only when QA reports a business-level change', async () => {
    const o = await office({ checks: 'pending' });
    await o.approve();
    o.change.own = 'v2';
    Object.assign(o.live, { headSha: 'dev-push', checks: 'passing' });
    await o.advance();
    await finishQa(o, true, 'Pricing now shows in euros.');
    expect(o.approval()).toBeUndefined();
    expect(o.x.state.messages.at(-1)?.text).toContain('Pricing now shows in euros.');
    await o.advance();
    expect(o.merge).not.toHaveBeenCalled();
    expect(o.x.decisionViews()).toContainEqual(expect.objectContaining({ number: PR, reason: 'held' }));
  });

  it('freezes a swarm:hold PR: no main merges, QA rounds, send-backs or new cards until the label goes', async () => {
    const o = await office();
    o.repo.holdPaths = [];
    o.listed.labels = o.live.labels = ['swarm:hold'];
    await o.advance();
    expect(o.rec.heldFor).toBe('label swarm:hold');
    expect(o.x.decisionViews()).toHaveLength(1);
    const told = o.x.state.messages.filter((m) => m.text.includes('held for you')).length;
    mainMoves(o, 'main-1');
    await o.advance();
    Object.assign(o.live, { mergeable: 'CONFLICTING', mergeState: 'DIRTY' });
    await o.advance();
    Object.assign(o.live, { headSha: 'dev-push', mergeable: 'MERGEABLE', mergeState: 'CLEAN' });
    o.change.own = 'v2';
    await o.advance();
    expect(o.update).not.toHaveBeenCalled();
    expect(o.rec).toMatchObject({ status: 'passed', fixReason: null, mergeFixes: 0 });
    expect(o.x.state.messages.filter((m) => m.text.includes('held for you'))).toHaveLength(told);
    expect(o.x.decisionViews()).toHaveLength(1); // the one card, never a second
    o.listed.labels = o.live.labels = []; // released
    await o.advance();
    expect(o.rec.status).toBe('queued'); // its new changes get their QA round now
  });

  it('keeps a PR paused from a Teams "#79 keep paused": labelled, frozen, no card, released by removing the label', async () => {
    const o = await office();
    expect(await o.x.chatDecisions(parseTeamsDecisions(`#${PR} keep paused`), { via: 'teams', managerName: 'Bryan' })).toEqual([`Done: #${PR} kept it paused.`]);
    expect(o.live.labels).toEqual(['swarm:hold']);
    expect(o.approval()).toMatchObject({ verdict: 'hold', via: 'teams', by: expect.any(String) });
    expect(o.x.decisionViews()).toEqual([]);
    mainMoves(o, 'main-1');
    await o.advance();
    expect(o.update).not.toHaveBeenCalled();
    o.listed.labels = o.live.labels = [];
    await o.advance();
    expect(o.approval()).toBeUndefined();
    expect(o.update).toHaveBeenCalledOnce();
  });

  it('records "#79 Merge" by email as an approval, even with no card open while QA tests it', async () => {
    const o = await office({ checks: 'pending' });
    o.x.setQa(o.rec, { status: 'queued' });
    expect(o.x.decisionViews()).toEqual([]);
    const [result] = await o.x.chatDecisions(parseTeamsDecisions(`#${PR} Merge`), { via: 'email', managerName: 'Bryan' });
    expect(result).toBe(`Done: #${PR} approved the merge; it merges once QA passes and the checks are green.`);
    expect(o.approval()).toMatchObject({ verdict: 'approve', via: 'email', headSha: 'approved-head' });
    expect(o.rec.status).toBe('queued'); // QA still tests it
    await finishQa(o, true);
    o.live.checks = 'passing';
    await o.advance();
    expect(o.merge).toHaveBeenCalledOnce();
    expect(o.x.decisionViews()).toEqual([]);
  });

  it('says once, plainly, when the office may not merge, instead of asking again', async () => {
    const o = await office();
    o.merge.mockRejectedValue(new Error('gh pr merge failed: GraphQL: Resource not accessible by integration (mergePullRequest)'));
    await o.approve();
    vi.setSystemTime(Date.now() + MERGE_RETRY_MS);
    await o.advance();
    expect(o.x.state.messages.filter((m) => m.text.includes('may not merge'))).toHaveLength(1);
    expect(o.x.state.mergeDenied).toEqual([REPO]);
    expect(o.x.decisionViews()).toEqual([]);
  });

  it('clears stale cards at start for PRs already decided, and decisions for PRs that left', async () => {
    const o = await office();
    await o.swarm.decisionTick();
    expect(o.x.state.decisions.some((d) => d.number === PR)).toBe(true);
    o.x.state.prDecisions.push(
      { repoId: REPO, pr: PR, verdict: 'approve', fingerprint: null, headSha: 'approved-head', by: 'Bryan', via: 'migrated', at: 0 },
      { repoId: REPO, pr: 4242, verdict: 'approve', fingerprint: null, headSha: 'x', by: 'Bryan', via: 'email', at: 0 },
    );
    o.x.clearStaleCards();
    expect(o.x.state.decisions.some((d) => d.number === PR)).toBe(false);
    expect(o.rec.heldFor).toBeNull();
    expect(o.x.state.prDecisions.map((d) => d.pr)).toEqual([PR]);
    expect(o.x.decisionViews()).toEqual([]);
  });
});

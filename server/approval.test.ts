import { describe, expect, it } from 'vitest';
import { decisionLine, decisionStands, loadPrDecisions, patchFingerprint, type PrDecision } from './approval.ts';

const file = (patch: string, extra = {}) => ({ filename: 'src/a.ts', status: 'modified', patch, ...extra });

describe('patchFingerprint', () => {
  it('ignores line numbers, context and trailing spaces: main moving under the PR keeps it', () => {
    const before = patchFingerprint([file('@@ -10,3 +10,3 @@ fn\n ctx\n-old\n+new\n ctx2')]);
    const after = patchFingerprint([file('@@ -42,4 +42,4 @@ other\n other ctx\n-old\n+new  \n more')]);
    expect(after).toBe(before);
  });

  it('changes when the PR\'s own lines, files or renames change', () => {
    const base = patchFingerprint([file('@@ -1 +1 @@\n-old\n+new')]);
    expect(patchFingerprint([file('@@ -1 +1 @@\n-old\n+newer')])).not.toBe(base);
    expect(patchFingerprint([file('@@ -1 +1 @@\n-old\n+new', { filename: 'src/b.ts' })])).not.toBe(base);
    expect(patchFingerprint([file('@@ -1 +1 @@\n-old\n+new', { status: 'renamed', previous: 'src/z.ts' })])).not.toBe(base);
  });

  it('does not depend on file order, and uses the blob for files without a patch', () => {
    const a = file('@@ -1 +1 @@\n+a');
    const b = { filename: 'img.png', status: 'added', patch: null, sha: 'abc' };
    expect(patchFingerprint([a, b])).toBe(patchFingerprint([b, a]));
    expect(patchFingerprint([a, { ...b, sha: 'def' }])).not.toBe(patchFingerprint([a, b]));
  });
});

describe('decisionStands', () => {
  const d = (verdict: PrDecision['verdict'], fingerprint: string | null): PrDecision => ({ repoId: 'o/r', pr: 1, verdict, fingerprint, headSha: null, by: 'Bryan', via: 'room', at: 0 });

  it('keeps an approval whatever the diff (a changed diff goes to QA, not to the manager)', () => {
    expect(decisionStands(d('approve', 'x'), 'y')).toBe(true);
  });

  it('keeps a hold only for the changes the manager saw', () => {
    expect(decisionStands(d('hold', 'x'), 'x')).toBe(true);
    expect(decisionStands(d('hold', 'x'), 'y')).toBe(false);
    expect(decisionStands(d('hold', null), 'y')).toBe(true);
    expect(decisionStands(undefined, 'x')).toBe(false);
  });

  it('says who decided what, where', () => {
    expect(decisionLine({ ...d('approve', 'abcdef123456'), via: 'email' }, 'o/r')).toBe('Bryan approved PR #1 on o/r by email (changes abcdef12)');
  });
});

describe('loadPrDecisions', () => {
  it('keeps valid records once and turns old approvedSha records into approvals fingerprinted later', () => {
    const saved = [{ repoId: 'o/r', pr: 1, verdict: 'hold', fingerprint: 'f', headSha: 'h', by: 'Bryan', via: 'teams', at: 5 }, { repoId: 'o/r', pr: 1, verdict: 'approve' }, { pr: 2 }];
    const out = loadPrDecisions(saved, [{ repoId: 'o/r', prNumber: 7, approvedSha: 'abc', approvedAt: 9 }, { repoId: 'o/r', prNumber: 1, approvedSha: 'zzz' }, { repoId: 'o/r', prNumber: 8, approvedSha: null }], 'Bryan');
    expect(out).toEqual([
      { repoId: 'o/r', pr: 1, verdict: 'hold', fingerprint: 'f', headSha: 'h', by: 'Bryan', via: 'teams', at: 5 },
      { repoId: 'o/r', pr: 7, verdict: 'approve', fingerprint: null, headSha: 'abc', by: 'Bryan', via: 'migrated', at: 9 },
    ]);
  });
});

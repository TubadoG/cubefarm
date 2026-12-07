// The manager's decision on a PR, kept by PR number with a fingerprint of the PR's own changes rather than its head
// commit. The office brings waiting branches up to date with main (repos that only merge up-to-date branches), which
// moves the head but not the change: an approval must survive that, and only a change to the PR's own diff may send it
// back to QA. The fingerprint works like `git patch-id`: the added and removed lines of each file of the PR's
// merge-base..head diff, without line numbers or context, so main moving under the PR leaves it as it was.
// Pure, for swarm.ts and the tests.
import { createHash } from 'node:crypto';

/** One file of a PR's diff as GitHub's PR files API lists it (merge-base..head). */
export interface PatchFile {
  filename: string;
  previous?: string | null; // a rename's old path
  status?: string;
  patch?: string | null; // absent for binary or very large files
  sha?: string | null; // the file's blob at the head: the stand-in when there is no patch
}

/** Who answered: the Decision room, a Teams or email command from the manager, the decision clock, or a record from before fingerprints. */
export type DecisionVia = 'room' | 'teams' | 'email' | 'clock' | 'migrated';

/** What the manager decided: merge it, or keep it paused (swarm:hold) as it is. */
export type PrVerdict = 'approve' | 'hold';

/** A decision on one PR. Kept in state.json (prDecisions) until the PR closes or the manager decides again. */
export interface PrDecision {
  repoId: string;
  pr: number;
  verdict: PrVerdict;
  fingerprint: string | null; // the PR's own changes when decided (patchFingerprint); null: from before fingerprints, taken at the next look
  headSha: string | null; // the head when decided, for the record only
  by: string;
  via: DecisionVia;
  at: number;
}

/**
 * A fingerprint of a PR's own changes: each file's status, path and the lines it adds and removes. Line numbers, hunk
 * context and trailing whitespace are left out, and files are sorted, so merging main into the branch leaves it alone
 * unless main's changes overlap the PR's own lines (a real conflict fix, which QA re-checks).
 */
export function patchFingerprint(files: readonly PatchFile[]): string {
  const parts = files.map((f) => {
    const own =
      typeof f.patch === 'string'
        ? f.patch
            .split(/\r?\n/)
            .filter((l) => (l.startsWith('+') || l.startsWith('-')) && !l.startsWith('+++') && !l.startsWith('---'))
            .map((l) => l.replace(/\s+$/, ''))
            .join('\n')
        : `blob ${f.sha ?? ''}`;
    return `${f.status ?? ''} ${f.previous ?? ''} ${f.filename}\n${own}`;
  });
  return createHash('sha256').update(parts.sort().join('\0')).digest('hex').slice(0, 24);
}

export const prDecisionKey = (repoId: string, pr: number) => `${repoId}#${pr}`;

/**
 * Whether a decision still stands for the PR's changes now. An approval stands until the manager decides again, QA
 * reports a business-level change, or the PR closes: a changed diff goes back to QA, not to the manager. A hold
 * stands while the changes are the ones the manager saw (an unknown fingerprint counts as the same).
 */
export function decisionStands(d: PrDecision | undefined, fingerprint: string | null): boolean {
  if (!d) return false;
  if (d.verdict === 'approve') return true;
  return d.fingerprint === null || fingerprint === null || d.fingerprint === fingerprint;
}

/** One line for the log and the phone: who decided what on which PR, and how. */
export function decisionLine(d: PrDecision, fullName: string): string {
  const what = d.verdict === 'approve' ? 'approved' : 'kept paused';
  const how = { room: 'in the Decision room', teams: 'in Teams', email: 'by email', clock: 'by the decision clock', migrated: 'before fingerprints' }[d.via];
  return `${d.by} ${what} PR #${d.pr} on ${fullName} ${how}${d.fingerprint ? ` (changes ${d.fingerprint.slice(0, 8)})` : ''}`;
}

/**
 * The saved decisions, plus approvals from before fingerprints: a QA record's approvedSha becomes an approval whose
 * fingerprint is taken at the office's next look at the PR (the old rule cleared an approval on any new commit that
 * was not a conflict fix, so a surviving one is for the PR's changes as they are now).
 */
export function loadPrDecisions(raw: unknown, legacy: readonly { repoId: string; prNumber: number; approvedSha?: string | null; approvedAt?: number | null }[], manager: string): PrDecision[] {
  const out: PrDecision[] = [];
  const seen = new Set<string>();
  for (const d of Array.isArray(raw) ? raw : []) {
    if (!d || typeof d !== 'object') continue;
    const x = d as Partial<PrDecision>;
    if (typeof x.repoId !== 'string' || typeof x.pr !== 'number' || (x.verdict !== 'approve' && x.verdict !== 'hold')) continue;
    const key = prDecisionKey(x.repoId, x.pr);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      repoId: x.repoId,
      pr: x.pr,
      verdict: x.verdict,
      fingerprint: typeof x.fingerprint === 'string' ? x.fingerprint : null,
      headSha: typeof x.headSha === 'string' ? x.headSha : null,
      by: typeof x.by === 'string' && x.by ? x.by : manager,
      via: x.via ?? 'room',
      at: typeof x.at === 'number' ? x.at : 0,
    });
  }
  for (const q of legacy) {
    if (!q.approvedSha || seen.has(prDecisionKey(q.repoId, q.prNumber))) continue;
    seen.add(prDecisionKey(q.repoId, q.prNumber));
    out.push({ repoId: q.repoId, pr: q.prNumber, verdict: 'approve', fingerprint: null, headSha: q.approvedSha, by: manager, via: 'migrated', at: q.approvedAt ?? 0 });
  }
  return out;
}

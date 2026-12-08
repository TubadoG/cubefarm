import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import type { Backend } from './backend.ts';
import type { LogEntry, SessionHandle, SessionResult } from './agentRunner.ts';
import type { PrDetails } from './github.ts';
import { defaultProjectsDir, DESK_SWEEP_INTERVAL_MS, HOME_DIR, LOG_BUFFER, SCHEDULER_INTERVAL_MS, STATE_FILE, SYNC_INTERVAL_MS, VERSION } from './config.ts';
import { askedFor, ceoJobPrompt, ceoReply, ceoSystemPrompt, checkCloseIssue, COLLEAGUE_NO_DECISION, colleagueOnly, createOfficeTools, TEAMS_NO_DECISION, floorCapacity, IssueCap, jobLabel, mayFileIssue, NOT_ASKED, parseMinReady, planDependencies, plannedSize, planReviewDue, scalePlan, DEFAULT_MIN_READY, type CeoJob, type DecisionContext, type OfficeTools, type ReviewInput, type TeamNow } from './ceo.ts';
import { alertStep, clockStep, decisionKey, deadlineOf, defaultComment, DEFAULT_DECISION_TIMEOUT_HOURS, managerReply, parseTimeoutHours, trackDecisions, whenLabel, type DecisionRecord } from './decisionClock.ts';
import { DECIDED_DEFAULT, findBrief, NEEDS_INPUT, OFFICE_MARK, parseBrief, renderBrief, usableBrief, type Brief } from '../shared/brief.ts';
import { afterClose, ASK_AGAIN_MS, closedWhy, closuresHeld, forgettable, issueOpen, nameList, pullNow, stillOpen, stoppedMessage, toAsk, toHold, type Closure, type FloorState, type KnownPull, type LearnedPull } from './closeCleanup.ts';
import { depsPromptLine, type DepsOutcome } from './deps.ts';
import { setUpDesk } from './deskSetup.ts';
import { fixOutcome, MAX_FIX_FAILURES } from './fixOutcome.ts';
import { fixGoesTo, pickTester, PREP_HOLD_MS, prepFailure, prepHeld, type PrepStrikes } from './handOut.ts';
import { HttpError } from './httpError.ts';
import { IssueAges } from './issueAges.ts';
import { issuesResolvedBy, issueTaken } from './issueClaims.ts';
import { CHECKS_ALERT_MS, failedRunIds, MAX_MERGE_FIXES, MERGE_RETRY_MS, approvedMergeStep, mergeStep } from './mergeGate.ts';
import { orphanedQa } from './qaOrphans.ts';
import { catchUp, failedRunId, logTail, noChangeReason, PR_LIMITS_VERSION, QA_STOPPED, unpushedFix } from './prOwnership.ts';
import { conflictFixInstructions, MAX_QA_ROUNDS, qaGate, qaOutcome, type PreQa, type QaNext } from './qaOutcome.ts';
import { qaInstructions } from './qaPrompt.ts';
import { followKeptCli, resumeNote, resumesAfterRestart } from './restartRecovery.ts';
import { emptyKimai, KimaiSync, loadKimai, type KimaiState } from './kimai.ts';
import { findLogo, logoProblem, removeLogo, saveLogo } from './logo.ts';
import { emptyInbox, loadInbox, MailInbox, type InboxState } from './mailInbox.ts';
import { emptyTeams, loadTeams, TeamsChannel, type TeamsState } from './teamsChannel.ts';
import type { TeamsDecisionCommand } from './teamsDecision.ts';
import { decisionLine, decisionStands, loadPrDecisions, patchFingerprint, prDecisionKey, type DecisionVia, type PrDecision, type PrVerdict } from './approval.ts';
import { DEFAULT_TEAMS, postsToday, teamsOn, teamsProblem, teamsSettings } from '../shared/teams.ts';
import type { WorkSession } from './timesheets.ts';
import { sessionTranscriptTokens } from './transcript.ts';
import { DEFAULT_KIMAI, kimaiProblem, kimaiSettings } from '../shared/kimai.ts';
import { reconcileStep, restartMessage, sessionStart, workState, type ReconcileStep, type RestartCounts, type WorkState } from './reconcile.ts';
import { diagnose, finding, forget, NUDGE_WAIT_MS, nudgeText, QUIET_MS, triage, unclosedIssues, type Problem, type Remedy, type WatchAgent, type WatchMemory } from './watchdog.ts';
import { sendBackPatch } from './sendBack.ts';
import { checkTriageTarget, triageStep, type TriagePr } from './triage.ts';
import { boardWake, checkRelabel, createLeadTools, DEFAULT_LEAD_SETTINGS, enqueueLead, escalationBrief, issueBusinessHold, leadJobLabel, leadJobPrompt, leadModel, leadSettings, leadSystemPrompt, loadLeads, newLeadState, nextLeadJob, stuckStep, type BoardFacts, type LeadJob, type LeadState } from './lead.ts';
import { boardView, isDigestMonday, lastWeek, newOrder, orderRank, pruneBoardLog, undoLink, undoSteps, withMergeNote, withoutMergeNote, type BoardChange, type BoardEntry } from './boardLog.ts';
import { errorDesksToClear, failingRetryDue, heldReleaseDue } from './waits.ts';
import { DEFAULT_PREVIEW, Previews, parsePreviewPatch } from './previews.ts';
import { PREVIEW_SLUG } from './previewRunner.ts';
import { pruneQaShots, qaShotsDir, readQaShot, removeQaShots, saveQaShots } from './qaShots.ts';
import { agentPromptPreview, ceoPromptPreview, devBranch, devSystemPrompt, failedLogLines, noPushNudge, ownPrLine, qaBranch, qaSystemPrompt } from './prompts.ts';
import { QA_RESUME_PROMPT, qaRetry } from './qaRetry.ts';
import { drainDecision, lastUpdateMessage, POSTPONE_MS, type DrainInput, type LastUpdate } from './officeUpdate.ts';
import { clampPacingSessions, DEFAULT_PACING_SESSIONS, mayStart, PACING_MS, pacingMessage, resumeRefusal, usageLabel, usageView, waived, warningView, type UsageWarning, type Waiver, type WorkKind } from './pacing.ts';
import { emptyHistory, loadHistory, opsView, recordChecks, recordCost, recordMerges, recordQa, type OpsFloorState, type OpsHistory } from './metrics.ts';
import { clampTrimIdleMin, DEFAULT_TRIM_IDLE_MIN, desksToTrim, formatBytes, freedMessage, idleSince, TRIM_SWEEP_MS } from './deskTrim.ts';
import { clampStuckMinutes, DEFAULT_STUCK_MIN, isMcpDialog, lastScreenLine, MAX_STUCK_MIN, SCREEN_TICK_MS, screenHash, stuckDecision, stuckMessage, type StuckAction } from './stuckScreen.ts';
import { cliLabel, isCli } from './clis.ts';
import { machineName } from './machines.ts';
import { MACHINES_DIR, type DeskTrim } from './workspace.ts';
import { envSecrets, Journal } from './journal.ts';
import { sampleDay, seeded } from './journalSample.ts';
import { addTenure, apply as applyLedger, buy as buyDecor, emptyLedger, grant as grantCoins, loadLedger, place as placeDecor, progressView, type CommandResult, type Effects, type LedgerEvent, type LedgerState } from './ledger.ts';
import { AgentTerminal } from './terminal.ts';
import { Ticker } from './ticker.ts';
import { Outbox } from './outbox.ts';
import { DEFAULT_LISTEN, DEFAULT_VOICE, listenSettings, speaks, Voice, voiceSettings } from './voice.ts';
import { Notifier } from './notifier.ts';
import { clip, DECISION_MAX, plainText, stuckAgents } from './notify.ts';
import { DEFAULT_NOTIFY, notifySettings, officeUrl } from '../shared/notify.ts';
import { capRefusal, countsToday, dailyCap, DEFAULT_EMAIL, emailHtml, emailProblem, emailSettings, emailsToday, emailText, findRecipient, replyNote } from '../shared/email.ts';
import { Mailer } from './email.ts';
import { briefAlert, decisionNote, stuckPickView, stuckPrDecision, waitsOnDecision } from './decision.ts';
import { businessHold, closeComment, MAX_REBUILDS, giveUpStep, REBUILD_RETRY_MS, issueComment, parkBrief, parkDue, parkedComment, rebuildIssue, rebuildNote, rebuildSlug } from './rebuild.ts';
import { answerPlan } from './decisionAnswer.ts';
import { decisionKeyOf, decisionLink, MAX_DECISION_TEXT, parseDecisionChoice, type DecisionMessage, type DecisionReason, type DecisionView } from '../shared/decisions.ts';
import { buildDigest, digestDay, digestDue, excerpt, MERGED_WINDOW_MS, mergedSince, needsInputIssues, waitingPulls, type DecisionInfo, type DigestFloor } from './digest.ts';
import { agentActivity, lineActivity, sameActivity, type SeenActivity } from '../shared/activity.ts';
import { WeatherService } from './weather.ts';
import { blockers, HOLD_LABEL, holdUps, setDependsOn, waitsMessage } from '../shared/issues.ts';
import { holdReason, notRoutine, parseHoldPaths } from '../shared/holds.ts';
import { dayKey, journalFrame, legacyAgent, legacyRequest } from '../shared/journal.ts';
import { cleanStyle, HAIR_COLORS, SKIN_TONES, type AgentStyle } from '../shared/looks.ts';
import { achievementDef, type ProgressView } from '../shared/progress.ts';
import { parsePongResult, PONG_PLAYER, recordGame } from '../shared/pong.ts';
import { effectiveModel } from '../shared/models.ts';
import { DEFAULT_WEATHER, DEFAULT_WORLD_EVENTS, weatherSettings, worldEventSettings } from '../shared/outside.ts';
import { DEFAULT_THEME_SETTINGS, dueGreeting, themeSettings } from '../shared/themes.ts';
import { CEO_ID, DEFAULT_DOG_NAME, DEFAULT_MAX_AGENTS, FLOOR_SEATS, INSTALL_STEP, isWorker } from '../shared/types.ts';
import type {
  AgentActivity,
  AgentCli,
  AgentLook,
  AgentPromptView,
  AgentRole,
  AgentStatus,
  AgentTask,
  AgentView,
  CeoInfo,
  CliView,
  ClientEvent,
  DoctorFinding,
  DoctorFix,
  EffortLevel,
  EmailView,
  HireRequestView,
  IssueInfo,
  LogLine,
  OfficeUpdateView,
  OpsView,
  PhoneMessage,
  PongRow,
  PreviewConfig,
  PreviewView,
  PrPreviewView,
  ProjectFolderView,
  PullInfo,
  QaCheck,
  QaView,
  RepoView,
  ServerEvent,
  SwarmSettings,
  UsageView,
  UsageWarningView,
  WorldSnapshot,
} from '../shared/types.ts';

// ---------- persisted shape ----------

interface PersistedRepo {
  id: string;
  fullName: string;
  description: string;
  url: string;
  defaultBranch: string;
  floor: number;
  color: string;
  autoAssign: boolean;
  autoMerge: boolean; // PRs merge themselves once QA passes and GitHub's checks are green
  holdPaths: string[]; // PRs changing these (shared/holds.ts), or labelled swarm:hold, wait for the manager anyway
  routineOnly: boolean; // only routine work merges itself (shared/holds.ts notRoutine); the rest waits for the manager
  autoPlan: boolean; // the CEO files issues for this floor in its reviews, from the brief and roadmap (ceo.ts mayFileIssue)
  minReady: number; // with autoPlan: the issues ready to start the CEO keeps in stock
  decisionTimeoutHours: number; // a decision the manager doesn't answer in this long gets the brief's recommendation (0 = never)
  floorLead: boolean; // a standing floor lead (lead.ts), extra to the team, triages the floor's stuck PRs
  browserTesting: boolean;
  links: string[]; // other connected repos this floor's agents may read
  localPath: string | null; // the manager's own project folder (null: a clone under WORKSPACE_ROOT)
  mission: string;
  summary: string;
  qaBrief: string;
  preview: PreviewConfig; // how the floor's app runs for the preview monitor
  addedAt: number;
}

interface PersistedAgent {
  id: string;
  name: string;
  repoId: string; // '' for the CEO, who works in the lobby; the floor lead's is its floor
  role: AgentRole;
  look: AgentLook;
  task: AgentTask | null;
  desk: number; // one numbering per floor, 0 to FLOOR_SEATS - 1
  color: string;
  hair: string;
  skin: string;
  style: AgentStyle | null; // the look editor's picks (null: seeded from the id)
  model: string;
  effort: EffortLevel | '';
  cli: AgentCli | ''; // '' = the office's default CLI
  machine: string | null; // their machine (machines.ts); null for an agent from before machines, until their next task
  status: AgentStatus;
  issueNumber: number | null;
  issueTitle: string | null;
  branch: string | null;
  prNumber: number | null;
  prUrl: string | null;
  startedAt: number | null;
  endedAt: number | null;
  costUsd: number;
  turns: number;
  sessionId: string | null;
  sessionCli: AgentCli | null; // the CLI whose session sessionId is: only it can resume it
  lastError: string | null;
  logTail: LogLine[];
}

/** A pull request's trip through QA. */
interface QaRecord extends Omit<QaView, 'ceoLooking' | 'stuckPick'> {
  issueNumber: number | null;
  devSessionId: string | null; // the dev's Claude Code session, resumed to fix QA findings
  fixInstructions: string | null;
  sessionFailures: number;
  testedSha: string | null; // the head commit QA is testing
  passedSha: string | null; // the head commit QA signed off on: auto-merge merges exactly that
  passedPatch?: string | null; // the fingerprint of the PR's own changes at passedSha (approval.ts): main merged in keeps it
  conflictFixSha?: string | null; // a stuck PR has already been sent for conflict resolution on this head
  fixReason: 'qa' | 'checks' | 'conflict' | null; // why it was last sent back to a developer
  mergeFixes: number; // fix rounds since the last QA pass, manager retry or conflict handoff to the lead
  retests: number; // QA rounds caused by merge fixes or new commits rather than by QA failing it
  preQa: PreQa | null; // a conflict found before QA tested the head is being fixed
  noChangeSha: string | null; // the head a developer last said needed no change (one free re-test per commit)
  pendingSince: number | null; // when auto-merge started waiting on its checks
  mergeRetryAt: number | null; // GitHub refused the merge: try again after this
  alerted: boolean; // the manager has been told it's stuck
  rerunSha: string | null; // the head commit whose failed checks the office re-ran (once per commit)
  rerunAt: number | null;
  qaChecks: PullInfo['checks'] | null; // GitHub's checks when QA last failed it: a later re-run can be the fix
  stuckWhy: string | null; // why it last became needs-human, for the floor lead's triage and the manager's alert
  triages: number; // floor lead triage jobs it has had (triage.ts caps them)
  rebuildRetryAt: number | null; // GitHub refused its rebuild: the office tries again at this time instead of asking the manager
  escalated: boolean; // needs-human and the manager has been told; cleared when it leaves needs-human
  parkBy: number | null; // a rebuild stuck again went to the manager with a park brief (rebuild.ts): closed at this time if nobody answers; null: no deadline
  parked: boolean; // it went to the manager with that brief
}

/** A QA record as saved before fingerprints: its approval becomes a PrDecision (approval.ts loadPrDecisions). */
type LegacyApproval = { repoId: string; prNumber: number; approvedSha?: string | null; approvedAt?: number | null };

/** An issue whose stuck PR the office closed and built again (rebuild.ts). */
interface RebuildRecord {
  repoId: string;
  issue: number;
  count: number; // times it was rebuilt
  pr: number; // the PR closed last
  branch: string; // that PR's branch, kept for reference
  at: number;
}

/** The PR work a desk is being set up for. author: the PR's author before a fix was handed out (restored if it can't start). */
type PrepJob = { rec: QaRecord; task: 'qa' } | { rec: QaRecord; task: 'fix'; author: string | null };
const prepKey = (repoId: string, prNumber: number, task: PrepJob['task']) => `${repoId}#${prNumber}:${task}`;

/** Choices made when a project moves into the office. */
interface FloorOptions {
  mission?: string; // brief for the CEO to plan from
  autoAssign?: boolean; // free agents pick up backlog issues as soon as they're filed
}

interface CeoState {
  queue: CeoJob[];
  job: CeoJob | null; // the job the CEO is on right now
  lastReviewAt: number | null;
  lastFingerprint: string | null; // company state at the last review; unchanged means the next review is skipped
}

/**
 * An open issue whose PR was closed: auto-assign leaves it until the floor lead decides, or HELD_RELEASE_MS pass
 * (waits.ts). parked: a decision brief parked it, the manager's call: it stays until they hand it out.
 */
interface HeldIssue {
  repoId: string;
  issue: number;
  pr: number;
  since?: number; // absent: held before the floor lead (counts from the office's start)
  parked?: boolean;
}

interface Persisted {
  settings: SwarmSettings;
  repos: PersistedRepo[];
  agents: PersistedAgent[];
  qa: QaRecord[];
  requests: HireRequestView[];
  emails: EmailView[]; // the CEO's emails: every pending one and the latest decided (KEEP_DECIDED_EMAILS)
  ceo: CeoState;
  messages: PhoneMessage[];
  phoneReadAt: number;
  prLimits: number; // the PR budgets (PR_LIMITS_VERSION) needs-human records were judged by
  ops: OpsHistory; // mission control's rolling week of merges, QA verdicts, check runs and costs
  held: HeldIssue[];
  rebuilds: RebuildRecord[];
  progress: LedgerState; // coins, decorations, achievements and careers (ledger.ts)
  pong: Record<string, PongRow[]>; // each floor's ping-pong leaderboard, by repo id
  digestSentDay: string | null; // the local day (YYYY-MM-DD) the daily digest last went out (or was refused)
  decisions: DecisionRecord[]; // decisions waiting for the manager, and when the office first saw them (decisionClock.ts)
  decisionNotes: Record<string, DecisionNotes>; // the Decision room's threads and answers, by decisionKeyOf
  leads: Record<string, LeadState>; // each floor lead's queue and current job, by repo id (lead.ts)
  boardLog: BoardEntry[]; // the floor leads' board changes and their undo (boardLog.ts)
  order: Record<string, number[]>; // each floor's backlog order set by its lead (reorder_backlog), by repo id
  kimai: KimaiState; // time tracking's outbox (kimai.ts)
  emailInbox: InboxState; // replies read from the office mailbox (mailInbox.ts)
  teams: TeamsState; // the Teams channel: what was read, the CEO's posts and threads (teamsChannel.ts)
  prDecisions: PrDecision[]; // the manager's decisions on PRs, by PR number and fingerprint (approval.ts)
  mergeDenied: string[]; // repos where GitHub refused the office's merge for lack of permission: the manager was told once
}

/** A Decision room card's own state: its thread with the CEO, and the manager's answer. */
interface DecisionNotes {
  thread: DecisionMessage[];
  answer: string | null;
  answeredAt: number | null;
}

interface Shot {
  data: Buffer;
  mime: string;
  url: string | null;
  at: number;
}

interface AgentRuntime {
  log: LogLine[];
  session: SessionHandle | null;
  currentTool: string | null;
  browserUrl: string | null;
  screenshot: { data: Buffer; mime: string; at: number } | null;
  shots: Shot[]; // every screenshot of the current session (QA evidence)
  terminal: AgentTerminal | null; // their terminal, once they've run in the terminal runtime
  qaResume?: { cwd: string; systemAppend: string } | null; // the QA run's one resume for a missing report, until used
  sessionModel?: string; // the model the current session runs on, for its timesheet
}

interface RepoRuntime {
  issues: IssueInfo[];
  pulls: PullInfo[];
  lastSync: number | null;
  syncError?: string;
  syncing: boolean;
  cloneStatus: RepoView['cloneStatus'];
  cloneError?: string;
  fetchedAt?: number; // when the latest issues/PRs fetch started
  lastMergedAt: string | null; // newest merge seen: a newer one means the folder needs a sync
  folderSync: string | null;
  merging: boolean;
  closedIssues: Map<number, number>; // issues the office learned are closed, and when (closeCleanup.ts)
  closedPulls: Map<number, LearnedPull>; // PRs it learned are closed or merged
  openAt: Map<string, number>; // `issue#<n>` / `pr#<n>` -> when GitHub said one the sync doesn't list is open
}

/** What startup reconciliation decided (reconcileRestart), for finishRestart once the floors have synced. */
interface Restart {
  carryOn: PersistedAgent[];
  interrupted: PersistedAgent[];
  preparing: Set<PersistedAgent>;
  requeue: Set<PersistedAgent>;
  counts: RestartCounts;
}

interface QaReport {
  verdict: 'pass' | 'fail';
  summary: string;
  checks: QaCheck[];
  commands: { command: string; result: string }[];
  screenshots: string[];
  fixInstructions?: string;
  businessChange?: string; // asked only after the manager approved an earlier version: what changed for the business
}

// ---------- flavour ----------

const FLOOR_COLORS = ['#6699cc', '#5fa8a0', '#8c9fd9', '#7fb7d9', '#9c8fc4', '#86b39a', '#aabfd5', '#b4a7d6'];
const SHIRTS = ['#6699cc', '#4d7399', '#26394d', '#5fa8a0', '#8c9fd9', '#9c8fc4', '#7fb7d9', '#3d6b8c', '#86b39a', '#aabfd5', '#6b7580', '#b4a7d6'];
const HAIR = HAIR_COLORS;
const SKIN = SKIN_TONES;
// New agents are named after computing pioneers, then fictional detectives.
const NAMES = [
  'Ada', 'Linus', 'Grace', 'Alan', 'Margaret', 'Dennis', 'Barbara', 'Ken', 'Radia', 'Guido', 'Hedy', 'Tim', 'Katherine',
  'Bjarne', 'Frances', 'Edsger', 'Anita', 'Donald', 'Sophie', 'Yukihiro', 'Jean', 'Niklaus', 'Karen', 'Brendan',
  'Sherlock', 'Marple', 'Poirot', 'Nancy', 'Columbo', 'Fletcher', 'Watson', 'Morse', 'Holmes', 'Maigret',
];

// Names that get the feminine character look: everyone in the name pool above, plus common first names
// for agents the manager names themselves. The manager can always change an agent's look in the console.
const FEMININE_NAMES = new Set(
  (
    'ada grace margaret barbara radia hedy katherine frances anita sophie jean karen marple nancy fletcher ' +
    'alice amanda amelia amy ana anna anne aisha astrid ava bella beth carla caroline charlotte chloe claire clara ' +
    'diana elena elizabeth ella ellie emily emma eva fatima fiona freya georgia hannah harper helen holly ingrid iris ' +
    'isabella ivy jane jasmine jessica julia kate laura leah leila lena lily linda lisa lucy maria marie mary maya mei ' +
    'mia mila monica naomi natalie nina nora olivia paula priya rachel rose ruby sandra sara sarah scarlett sofia ' +
    'stella susan tess tessa tina vera victoria yuki zara zoe'
  ).split(' '),
);
const lookFor = (name: string): AgentLook => (FEMININE_NAMES.has(name.trim().split(/\s+/)[0].toLowerCase()) ? 'feminine' : 'masculine');
const LOOKS: AgentLook[] = ['feminine', 'masculine'];
// Every agent runs Claude Opus 5.5 at medium effort unless the manager overrides it.
const DEFAULT_MODEL = 'claude-opus-5-5';
const EFFORTS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
// The CEO thinks harder than the staff: Opus 5.5 at xhigh effort unless the manager changes it.
const CEO_MODEL = 'claude-opus-5-5';
const CEO_EFFORT: EffortLevel = 'xhigh';
const CEO_NAME = 'Morgan';
// The CEO's own folder: its notes about the company live here. Repos are read through their clones.
const CEO_DIR = path.join(HOME_DIR, 'ceo');
// Each floor lead's folder (its notes on the floor), by floor repo.
const LEADS_DIR = path.join(HOME_DIR, 'leads');
// Floor leads' names: from their own pool, so a lead is told apart from the team at a glance.
const LEAD_NAMES = ['Quinn', 'Rowan', 'Harper', 'Sasha', 'Jordan', 'Avery', 'Reese', 'Emerson', 'Blake', 'Kendall', 'Parker', 'Sydney'];
const DEFAULT_PROJECTS_DIR = defaultProjectsDir(path.resolve(import.meta.dirname, '..'));
const MAX_ISSUES_PER_JOB = 12;
const KEEP_MESSAGES = 200;
const KEEP_DECIDED_REQUESTS = 40;
const KEEP_DECIDED_EMAILS = 50;

const pick = <T>(arr: T[]) => arr[Math.floor(Math.random() * arr.length)];
const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'agent';

const BUSY: AgentStatus[] = ['preparing', 'working'];
const FREE: AgentStatus[] = ['idle', 'done'];
// An agent whose session failed sits out this long before taking new work, so a broken setup can't burn through the queue.
const ERROR_COOLDOWN_MS = 2 * 60_000;
// Auto-assign stops retrying an issue after this many failed sessions; the manager can still assign it by hand.
const MAX_ISSUE_FAILURES = 2;
// Failed QA runs (sessions, or desks that couldn't be set up) before a PR goes to the manager.
const MAX_QA_FAILURES = 2;
// How long the office waits after Claude's usage limit is hit when Claude doesn't say when it resets.
const LIMIT_PAUSE_MS = 15 * 60_000;
const TRANSCRIPT_READ_MS = 20_000; // a terminal session's transcript read for its tokens: then it's logged without
// Everyone on a floor this size or bigger busy at once is a full house (an achievement).
const FULL_HOUSE = 4;
// Mission control's numbers are recomputed after these events (debounced), and every half minute for the clock's sake.
const OPS_EVENTS = new Set<ServerEvent['type']>(['repo', 'repoRemoved', 'agent', 'agentRemoved', 'qa', 'qaRemoved', 'ceo']);
const OPS_TICK_MS = 30_000;
const TEAMS_TICK_MS = 15_000; // the Teams channel checks whether a read is due (teamsChannel.ts: every 30 s or more)
/** GitHub's answers when the office's account may not merge (as opposed to a merge GitHub refuses for now). */
const NO_MERGE_RIGHTS = /\b(permission|not authori[sz]ed|must have (?:admin|write|maintain)|resource not accessible|forbidden|HTTP 403)\b/i;
const INBOX_TICK_MS = 30_000; // the inbox checks whether a read is due (mailInbox.ts: every 2 minutes, 30 after a 403)
const DIGEST_TICK_MS = 60_000; // the daily digest checks whether it is due (server/digest.ts digestDue)
const DECISION_TICK_MS = 5 * 60_000; // the decision clock reads briefs and replies, and applies defaults (decisionClock.ts)
// How often the watchdog looks for stuck work (watchdog.ts).
const WATCHDOG_MS = 60_000;
const oneLine = (err: unknown) => (err instanceof Error ? err.message : String(err)).split(/\r?\n/)[0].slice(0, 200);

// The latest browser screenshot per agent is kept on disk so monitors survive a server restart.
const SCREENS_DIR = path.join(HOME_DIR, 'screens');
const MIME_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg' };
const screenFile = (agentId: string, mime: string) => path.join(SCREENS_DIR, `${agentId}.${MIME_EXT[mime] ?? 'img'}`);

async function loadScreen(agentId: string): Promise<{ data: Buffer; mime: string; at: number } | null> {
  for (const [mime, ext] of Object.entries(MIME_EXT)) {
    const file = path.join(SCREENS_DIR, `${agentId}.${ext}`);
    try {
      const [data, stat] = await Promise.all([fs.readFile(file), fs.stat(file)]);
      return { data, mime, at: stat.mtimeMs };
    } catch {
      // try the next extension
    }
  }
  return null;
}

// QA's screenshots of each PR's latest round, for the app viewer's QA panel (qaShots.ts).
const QA_SHOTS_DIR = path.join(HOME_DIR, 'qa-shots');

async function removeScreens(agentId: string) {
  await Promise.all(Object.values(MIME_EXT).map((ext) => fs.rm(path.join(SCREENS_DIR, `${agentId}.${ext}`), { force: true })));
}

// Each agent's terminal (screen and scrollback) is saved too, so the office shows what they did after a restart.
const TERMINALS_DIR = path.join(HOME_DIR, 'terminals');
const terminalFile = (agentId: string) => path.join(TERMINALS_DIR, `${agentId}.ansi`);
const TERMINAL_SAVE_MS = 20_000;

// ---------- QA report ----------

const QA_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'summary', 'checks', 'commands', 'screenshots'],
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail'], description: 'pass only if the change works and meets the issue requirements' },
    summary: { type: 'string', description: 'Two to four sentences for the pull request comment.' },
    checks: {
      type: 'array',
      description: 'Each acceptance criterion, test run or scenario you verified.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'result', 'details'],
        properties: {
          name: { type: 'string' },
          result: { type: 'string', enum: ['pass', 'fail', 'skip'] },
          details: { type: 'string', description: 'What you did and what you observed.' },
        },
      },
    },
    commands: {
      type: 'array',
      description: 'Test suites, linters, builds and other commands you ran.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['command', 'result'],
        properties: { command: { type: 'string' }, result: { type: 'string', description: 'e.g. "42 passed, 0 failed"' } },
      },
    },
    screenshots: {
      type: 'array',
      description: 'One short caption per screenshot you took with browser_take_screenshot, in the order you took them.',
      items: { type: 'string' },
    },
    fixInstructions: { type: 'string', description: 'When the verdict is fail: precise, actionable instructions for the developer.' },
    businessChange: { type: 'string', description: 'Only when told the manager approved an earlier version: the business-level change since then, in one sentence. Leave out when there is none.' },
  },
};

function parseReport(result: SessionResult): QaReport | null {
  let raw: unknown = result.structured;
  if (!raw && result.text) {
    // Terminal agents end their last message with the report, usually in a ```json block.
    const fenced = [...result.text.matchAll(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/g)].map((m) => m[1]).reverse();
    for (const json of [...fenced, result.text.match(/\{[\s\S]*\}/)?.[0]].filter((j): j is string => !!j)) {
      try {
        raw = JSON.parse(json);
        break;
      } catch {
        raw = null;
      }
    }
  }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<QaReport>;
  if (r.verdict !== 'pass' && r.verdict !== 'fail') return null;
  return {
    verdict: r.verdict,
    summary: String(r.summary ?? ''),
    checks: Array.isArray(r.checks) ? r.checks.map((c) => ({ name: String(c.name ?? ''), result: c.result === 'fail' ? 'fail' : c.result === 'skip' ? 'skip' : 'pass', details: String(c.details ?? '') })) : [],
    commands: Array.isArray(r.commands) ? r.commands.map((c) => ({ command: String(c.command ?? ''), result: String(c.result ?? '') })) : [],
    screenshots: Array.isArray(r.screenshots) ? r.screenshots.map(String) : [],
    fixInstructions: r.fixInstructions ? String(r.fixInstructions) : undefined,
    businessChange: typeof r.businessChange === 'string' && r.businessChange.trim() ? r.businessChange.trim().slice(0, 500) : undefined,
  };
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');

/** A tab's message on /ws asking for the live office again (ClientEvent 'resync'). */
function isResync(raw: unknown): boolean {
  try {
    return (JSON.parse(String(raw)) as Partial<ClientEvent> | null)?.type === 'resync';
  } catch {
    return false;
  }
}

const ICON = { pass: '✅', fail: '❌', skip: '⏭️' } as const;

const clampMaxAgents = (n: unknown) => Math.max(1, Math.min(FLOOR_SEATS, Math.round(Number(n)) || DEFAULT_MAX_AGENTS));

export { HttpError };

export class Swarm {
  private state: Persisted = {
    settings: {
      sessionLimit: 0,
      defaultModel: DEFAULT_MODEL,
      defaultEffort: 'medium',
      runtime: 'terminal',
      defaultCli: 'claude',
      scaling: 'approve',
      maxAgents: DEFAULT_MAX_AGENTS,
      ceoHeartbeatMin: 60,
      managerName: '',
      companyName: '',
      logoAt: null,
      dogName: DEFAULT_DOG_NAME,
      projectsDir: DEFAULT_PROJECTS_DIR,
      setupDone: false,
      tutorialStep: 0,
      autoUpdate: true,
      pacingSessions: DEFAULT_PACING_SESSIONS,
      trimIdleDesksMin: DEFAULT_TRIM_IDLE_MIN,
      stuckMinutes: DEFAULT_STUCK_MIN,
      voice: { ...DEFAULT_VOICE },
      themes: DEFAULT_THEME_SETTINGS,
      weather: { ...DEFAULT_WEATHER },
      worldEvents: { ...DEFAULT_WORLD_EVENTS },
      listen: { ...DEFAULT_LISTEN },
      notify: notifySettings(DEFAULT_NOTIFY, {}),
      email: emailSettings(DEFAULT_EMAIL, {}),
      kimai: kimaiSettings(DEFAULT_KIMAI, {}),
      teams: teamsSettings(DEFAULT_TEAMS, {}),
      lead: { ...DEFAULT_LEAD_SETTINGS },
    },
    repos: [],
    agents: [],
    qa: [],
    requests: [],
    emails: [],
    ceo: { queue: [], job: null, lastReviewAt: null, lastFingerprint: null },
    messages: [],
    phoneReadAt: 0,
    prLimits: PR_LIMITS_VERSION,
    ops: emptyHistory(),
    held: [],
    rebuilds: [],
    progress: emptyLedger(),
    pong: {},
    digestSentDay: null,
    decisions: [],
    decisionNotes: {},
    leads: {},
    boardLog: [],
    order: {},
    kimai: emptyKimai(),
    emailInbox: emptyInbox(),
    teams: emptyTeams(),
    prDecisions: [],
    mergeDenied: [],
  };
  /**
   * The CEO's office tools. Every session gets its own server: one can only be connected to one session at a time, so
   * a shared one left the next session connected but without any tools while an earlier session still held it.
   */
  private officeTools(): OfficeTools {
    return createOfficeTools({
      companyStatus: () => this.companyStatus(),
      agentDetail: (a) => this.agentDetail(a),
      setFloorProfile: (a) => this.setFloorProfile(a),
      scaleTeam: (a) => this.scaleTeam(a),
      configureAgent: (a) => this.configureAgent(a),
      fileIssue: (a) => this.fileIssue(a),
      writeBrief: (a) => this.writeBrief(a),
      setDependencies: (a) => this.setDependencies(a),
      closeIssue: (a) => this.closeIssue(a),
      sendEmail: (a) => this.ceoEmail(a),
      postTeams: (a) => this.teams.post(a),
    });
  }

  /** A floor lead's office tools: its own floor only, and only what a lead may do (lead.ts). */
  private leadTools(repo: PersistedRepo): OfficeTools {
    const on = <T,>(a: T) => ({ ...a, floor: repo.floor, repoId: repo.id });
    return createLeadTools(repo.floor, {
      floorStatus: () => this.floorStatus(repo),
      writeBrief: (a) => this.writeBrief(on(a), `${this.leadOf(repo)?.name ?? 'The floor lead'}, the cubefarm floor lead`),
      retryQa: (a) => this.triageRetryQa(on(a)),
      sendBack: (a) => this.triageSendBack(on(a)),
      rerunChecks: (a) => this.triageRerunChecks(on(a)),
      closePull: (a) => this.triageClosePull(on(a)),
      rebuild: (a) => this.triageRebuild(on(a)),
      escalate: (a) => this.triageEscalate(on(a)),
      closeIssue: (a) => this.boardCloseIssue(repo, a),
      mergeDuplicates: (a) => this.boardMerge(repo, a),
      relabel: (a) => this.boardRelabel(repo, a),
      reorderBacklog: (a) => this.boardReorder(repo, a),
      splitIssue: (a) => this.boardSplit(repo, a),
      setDependencies: (a) => this.boardDepends(repo, a),
      releaseIssue: (a) => this.boardRelease(repo, a),
    });
  }
  private ceoIssues = new IssueCap(MAX_ISSUES_PER_JOB); // issues filed during the current CEO job
  private ceoTeams = false; // a Teams message is in the current CEO job: no decision is closed in it (TEAMS_NO_DECISION)
  private ceoAsked = false; // the manager asked for work in the current CEO job (a plan, or a message): only then are issues filed
  private planIdle = new Set<string>(); // autoPlan floors a review left without new issues: no forced review until something changes
  private reviewPlanning: string[] = []; // autoPlan floors the running review was asked to stock
  private briefs = new Map<string, Brief | null>(); // decisionKey -> its brief at the last look (decision clock)
  private deciding = false;
  private decisionTimer: ReturnType<typeof setTimeout> | null = null;
  private messageSeq = 1;
  private agentRt = new Map<string, AgentRuntime>();
  private seenActivity = new Map<string, SeenActivity>(); // agent id -> their latest action in the log
  private shownActivity = new Map<string, AgentActivity | null>(); // agent id -> the activity clients last heard
  private ticker = new Ticker({
    name: (id) => this.state.agents.find((a) => a.id === id)?.name ?? null,
    author: (repoId, pr) => this.state.agents.find((a) => a.repoId === repoId && a.role !== 'ceo' && a.task !== 'qa' && a.prNumber === pr)?.name ?? null,
  });
  private repoRt = new Map<string, RepoRuntime>();
  private issueAges = new IssueAges(); // when the issues behind recent merges were filed, for the whiteboard
  private deskAlerts = new Map<string, string>(); // agent id -> the desk setup error the manager was last told about
  private prepStrikes = new Map<string, PrepStrikes>(); // `${repoId}#${pr}:${task}` -> its desks that couldn't be set up
  private dropping = new Map<string, string>(); // agent id -> why their task's issue or PR closed: the desk clears once the session ends
  // Everything sent to the tabs on /ws: agent and floor changes batched as patches, terminal lines only where shown.
  private outbox = new Outbox({
    agents: () => this.state.agents.map((a) => ({ id: a.id, floor: this.floorOf(a) })),
    log: (id) => this.agentRt.get(id)?.log ?? [],
    beforeFlush: (ids) => this.updateSigns(ids),
  });
  private user: string | null = null;
  private ghError: string | undefined;
  private saveTimer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve(); // state file writes, one at a time: they share its temp file
  private logSeq = 1;
  private previews: Previews;
  private officeHead: string | null = null; // the commit the office runs (null: not a git checkout, so no self-update)
  private officeUpdate = {
    behind: 0,
    requested: false,
    postponedUntil: null as number | null,
    postponedBehind: 0,
    failed: null as string | null,
    failedBehind: null as number | null,
    drainingSince: null as number | null,
    sent: false,
    handedOver: false, // sessions cut off by the hand-over are the restarted office's to recover
  };
  private lastOfficeView = '';
  private clis: CliView[] = []; // coding-agent CLIs found on this machine (detected at startup)
  /** Phone messages read aloud. The demo keeps its own key and clips, so it never touches the real ones. */
  readonly voice: Voice;
  /** The real local weather (Settings → Weather), read by the server so it's cached and survives a restart. */
  readonly weather: WeatherService;
  /** What the office looked like over the last week, for the time-lapse replay. The demo keeps its own. */
  readonly journal: Journal;
  private readonly envSecrets = envSecrets(process.env);
  /** Notifications to the manager's devices and chat apps (docs/pocket.md). The demo's only log what they'd send. */
  readonly notifier: Notifier;
  /** The CEO's outbound email's sender (docs/email.md). The demo's only logs what it would send. */
  readonly mailer: Mailer;
  /** Time tracking (docs/kimai.md): finished sessions as Kimai timesheets. The demo's never leave the office. */
  readonly kimai: KimaiSync;
  /** Replies to the office mailbox (docs/email.md): the manager's own reach the CEO. The demo's are made up. */
  readonly inbox: MailInbox;
  /** The CEO in one Teams channel (docs/teams.md): the manager's messages reach it, colleague bots' as theirs. The demo's are made up. */
  readonly teams: TeamsChannel;
  private emailSeq = 0;
  private sendingEmails = new Set<string>(); // ids the manager approved that are on their way
  private toldStuck = new Set<string>(); // `${agentId}:${endedAt}`: agents in an error the manager was notified about

  constructor(private backend: Backend) {
    this.weather = new WeatherService({
      api: backend.weather,
      file: path.join(HOME_DIR, backend.demo ? 'demo-weather.json' : 'weather.json'),
      settings: () => this.state.settings.weather,
      changed: (weather) => this.broadcast({ type: 'weather', weather }),
      log: (line) => console.log(line),
    });
    this.voice = new Voice({
      api: backend.voice,
      secretsFile: path.join(HOME_DIR, backend.demo ? 'demo-secrets.json' : 'secrets.json'),
      cacheDir: path.join(HOME_DIR, backend.demo ? 'demo-voice' : 'voice'),
      settings: () => this.state.settings.voice,
      listen: () => this.state.settings.listen,
      messages: () => this.state.messages,
      officeNote: (text) => this.postMessage('office', text),
      keyChanged: (view) => this.broadcast({ type: 'voiceKey', ...view }),
      cacheChanged: (voiceCache) => this.broadcast({ type: 'voiceCache', voiceCache }),
      log: (line) => console.log(line),
    });
    this.journal = new Journal({
      dir: path.join(HOME_DIR, backend.demo ? 'demo-journal' : 'journal'),
      frame: () => journalFrame(this.snapshot(), this.secrets()),
      secrets: () => this.secrets(),
    });
    this.notifier = new Notifier({
      transport: backend.notify,
      secretsFile: path.join(HOME_DIR, backend.demo ? 'demo-secrets.json' : 'secrets.json'),
      pushFile: path.join(HOME_DIR, backend.demo ? 'demo-push.json' : 'push.json'),
      settings: () => this.state.settings.notify,
      broadcast: (note) => this.broadcast({ type: 'notify', note }),
      channelsChanged: (notifyChannels) => this.broadcast({ type: 'notifyChannels', notifyChannels }),
      log: (line) => console.warn(line),
    });
    this.mailer = new Mailer({
      transport: backend.email,
      secretsFile: path.join(HOME_DIR, backend.demo ? 'demo-secrets.json' : 'secrets.json'),
      changed: (emailSender) => this.broadcast({ type: 'emailSender', emailSender }),
    });
    this.inbox = new MailInbox({
      state: () => this.state.emailInbox,
      settings: () => this.state.settings.email,
      ready: () => this.mailer.ready,
      get: (url, fresh) => this.mailer.get(url, fresh),
      persist: () => this.writeState(),
      deliver: (text, colleague) => (colleague ? this.colleagueEmail(text) : this.messageCeo(text, 'email')),
      note: (text) => this.postMessage('office', text),
      decide: (cmds) => this.chatDecisions(cmds, { via: 'email', managerName: this.state.settings.managerName || 'the manager' }),
      // The manager's own address: their reply goes back to them, never to anyone else.
      reply: (to, subject, text) => this.mailer.send({ from: this.state.settings.email.from, to, toName: this.state.settings.managerName || to, subject, text: emailText(text, this.state.settings.companyName, replyNote(this.state.settings.email, to)) }),
      changed: (emailInbox) => {
        this.save();
        this.broadcast({ type: 'emailInbox', emailInbox });
      },
      log: (line) => console.log(line),
    });
    this.teams = new TeamsChannel({
      state: () => this.state.teams,
      settings: () => this.state.settings.teams,
      app: () => this.mailer.app,
      ceoName: () => this.ceo().name,
      managerName: () => this.state.settings.managerName,
      get: (url, fresh) => this.mailer.get(url, fresh),
      post: (url, body, fresh) => this.mailer.botPost(url, body, fresh),
      persist: () => this.writeState(),
      decide: (cmds, ctx) => this.chatDecisions(cmds, { via: 'teams', managerName: ctx.managerName }),
      deliverManager: (text, framed, via) => this.messageCeo(text, via, framed),
      deliverColleague: (framed) => this.colleagueTeams(framed),
      note: (text) => this.postMessage('office', text),
      changed: (teams) => {
        this.save();
        this.broadcast({ type: 'teams', teams });
      },
      log: (line) => console.log(line),
    });
    this.kimai = new KimaiSync({
      transport: backend.kimai,
      secretsFile: path.join(HOME_DIR, backend.demo ? 'demo-secrets.json' : 'secrets.json'),
      state: () => this.state.kimai,
      settings: () => this.state.settings.kimai,
      persist: () => this.writeState(),
      changed: (kimai) => {
        this.save();
        this.broadcast({ type: 'kimai', kimai });
      },
      log: (line) => console.warn(line),
    });
    this.previews = new Previews(backend, {
      emit: (id) => {
        const r = this.state.repos.find((x) => x.id === id);
        if (r && this.repoRt.has(id)) this.emitRepo(r);
      },
      pulls: (id) => this.repoRt.get(id)?.pulls ?? [],
      emitPr: (preview) => this.broadcast({ type: 'prPreview', preview }),
      prRemoved: (repoId, pr) => this.broadcast({ type: 'prPreviewRemoved', repoId, pr }),
      note: (text) => this.toast('info', text),
    });
  }

  // ---------- lifecycle ----------

  async init() {
    let emailSaved = false;
    let kimaiSaved = false;
    let teamsSaved = false;
    try {
      const raw = await fs.readFile(STATE_FILE, 'utf8');
      const loaded = JSON.parse(raw) as Partial<Persisted>;
      this.state = {
        settings: { ...this.state.settings, ...loaded.settings },
        repos: (loaded.repos ?? []).map((r) => ({
          ...r,
          autoMerge: r.autoMerge ?? true,
          holdPaths: r.holdPaths ?? [],
          routineOnly: r.routineOnly ?? true,
          autoPlan: r.autoPlan ?? false,
          minReady: r.minReady ?? DEFAULT_MIN_READY,
          decisionTimeoutHours: r.decisionTimeoutHours ?? DEFAULT_DECISION_TIMEOUT_HOURS,
          floorLead: r.floorLead ?? true,
          links: r.links ?? [],
          mission: r.mission ?? '',
          summary: r.summary ?? '',
          qaBrief: r.qaBrief ?? '',
          localPath: r.localPath ?? null,
          preview: { command: r.preview?.command ?? null, env: { ...r.preview?.env } },
        })),
        // Developers and QA testers became agents (docs/agents.md): testers keep their seats, now the east-wall desks.
        agents: (loaded.agents ?? []).map((raw) => legacyAgent<PersistedAgent>(raw)).map((a) => ({
          ...a,
          machine: a.machine ?? null,
          effort: a.effort ?? '',
          look: a.look ?? lookFor(a.name),
          style: cleanStyle(a.style),
          task: a.task ?? (a.issueNumber ? 'issue' : null),
          cli: isCli(a.cli) ? a.cli : '',
          sessionCli: a.sessionCli ?? (a.sessionId ? 'claude' : null),
        })),
        qa: (loaded.qa ?? []).map(({ approvedSha: _sha, approvedAt: _at, ...q }: QaRecord & LegacyApproval) => ({
          ...q,
          testedSha: q.testedSha ?? null,
          passedSha: q.passedSha ?? null,
          passedPatch: q.passedPatch ?? null,
          conflictFixSha: q.conflictFixSha ?? null,
          fixReason: q.fixReason ?? null,
          mergeFixes: q.mergeFixes ?? 0,
          retests: q.retests ?? 0,
          pendingSince: q.pendingSince ?? null,
          mergeRetryAt: q.mergeRetryAt ?? null,
          alerted: q.alerted ?? false,
          preQa: q.preQa ?? null,
          noChangeSha: q.noChangeSha ?? null,
          rerunSha: q.rerunSha ?? null,
          rerunAt: q.rerunAt ?? null,
          qaChecks: q.qaChecks ?? null,
          stuckWhy: q.stuckWhy ?? null,
          triages: q.triages ?? 0,
          rebuildRetryAt: q.rebuildRetryAt ?? null,
          escalated: q.escalated ?? q.status === 'needs-human', // stuck before triage existed: the manager was told
          parkBy: q.parkBy ?? null,
          parked: q.parked ?? false,
          mergeNote: null,
        })),
        requests: (loaded.requests ?? []).map((raw) => legacyRequest<HireRequestView>(raw)),
        emails: Array.isArray(loaded.emails) ? loaded.emails : [],
        ceo: { ...this.state.ceo, ...loaded.ceo },
        messages: loaded.messages ?? [],
        phoneReadAt: loaded.phoneReadAt ?? 0,
        prLimits: loaded.prLimits ?? 1,
        ops: loadHistory(loaded.ops, Date.now()),
        held: loaded.held ?? [],
        rebuilds: Array.isArray(loaded.rebuilds) ? loaded.rebuilds : [],
        progress: loadLedger(loaded.progress),
        pong: loaded.pong && typeof loaded.pong === 'object' ? loaded.pong : {},
        digestSentDay: typeof loaded.digestSentDay === 'string' ? loaded.digestSentDay : null,
        decisions: Array.isArray(loaded.decisions) ? loaded.decisions : [],
        decisionNotes: loaded.decisionNotes && typeof loaded.decisionNotes === 'object' ? loaded.decisionNotes : {},
        leads: loadLeads(loaded.leads),
        boardLog: Array.isArray(loaded.boardLog) ? pruneBoardLog(loaded.boardLog, Date.now()) : [],
        order: loaded.order && typeof loaded.order === 'object' ? loaded.order : {},
        kimai: loadKimai(loaded.kimai),
        emailInbox: loadInbox(loaded.emailInbox),
        teams: loadTeams(loaded.teams),
        prDecisions: loadPrDecisions(loaded.prDecisions, (loaded.qa ?? []) as LegacyApproval[], loaded.settings?.managerName || 'the manager'),
        mergeDenied: Array.isArray(loaded.mergeDenied) ? loaded.mergeDenied.filter((r) => typeof r === 'string') : [],
      };
      for (const m of this.state.messages) this.messageSeq = Math.max(this.messageSeq, m.id + 1);
      if (!EFFORTS.includes(this.state.settings.defaultEffort)) this.state.settings.defaultEffort = 'medium';
      if (this.state.settings.runtime !== 'sdk') this.state.settings.runtime = 'terminal';
      if (!isCli(this.state.settings.defaultCli)) this.state.settings.defaultCli = 'claude';
      this.state.settings.trimIdleDesksMin = clampTrimIdleMin(this.state.settings.trimIdleDesksMin);
      this.state.settings.stuckMinutes = clampStuckMinutes(this.state.settings.stuckMinutes ?? DEFAULT_STUCK_MIN);
      if (!this.state.settings.defaultModel && this.state.settings.defaultCli === 'claude') this.state.settings.defaultModel = DEFAULT_MODEL;
      // "Max concurrent sessions" (default 4) became an optional session limit. The old default goes; a limit the manager chose stays.
      const old = this.state.settings as SwarmSettings & { maxConcurrent?: number; permissionMode?: string };
      if (old.maxConcurrent !== undefined) {
        if (loaded.settings?.sessionLimit === undefined) old.sessionLimit = old.maxConcurrent === 4 ? 0 : old.maxConcurrent;
        delete old.maxConcurrent;
      }
      delete old.permissionMode; // the office's rules are instructions now, not a permission mode
      // Hiring titled roles became team changes: the approval choice carries over, the team cap (an auto-approve limit) doesn't.
      const hiring = old as SwarmSettings & { hiring?: string; teamCap?: number };
      if (hiring.hiring !== undefined) {
        if (loaded.settings?.scaling === undefined) this.state.settings.scaling = hiring.hiring === 'auto' ? 'auto' : 'approve';
        // Teams hired before the limit existed stay whole: the CEO isn't asked to shrink them to fit a new default.
        const biggest = Math.max(0, ...this.state.repos.map((r) => this.state.agents.filter((a) => a.repoId === r.id).length));
        if (loaded.settings?.maxAgents === undefined) this.state.settings.maxAgents = Math.max(DEFAULT_MAX_AGENTS, biggest);
        delete hiring.hiring;
        delete hiring.teamCap;
      }
      if (this.state.settings.scaling !== 'auto') this.state.settings.scaling = 'approve';
      this.state.settings.maxAgents = clampMaxAgents(this.state.settings.maxAgents);
      this.state.settings.lead = leadSettings(DEFAULT_LEAD_SETTINGS, loaded.settings?.lead);
      this.state.settings.voice = voiceSettings(DEFAULT_VOICE, loaded.settings?.voice);
      this.state.settings.themes = themeSettings(DEFAULT_THEME_SETTINGS, loaded.settings?.themes);
      this.state.settings.weather = weatherSettings(DEFAULT_WEATHER, loaded.settings?.weather);
      this.state.settings.worldEvents = worldEventSettings(DEFAULT_WORLD_EVENTS, loaded.settings?.worldEvents);
      this.state.settings.listen = listenSettings(DEFAULT_LISTEN, loaded.settings?.listen);
      this.state.settings.notify = notifySettings(DEFAULT_NOTIFY, loaded.settings?.notify);
      this.state.settings.email = emailSettings(DEFAULT_EMAIL, loaded.settings?.email ?? this.backend.email.demoSettings);
      emailSaved = true;
      this.state.settings.kimai = kimaiSettings(DEFAULT_KIMAI, loaded.settings?.kimai);
      kimaiSaved = loaded.settings?.kimai !== undefined;
      // Offices from before Teams start with it off; a demo office with its made-up channel (off too).
      this.state.settings.teams = teamsSettings(DEFAULT_TEAMS, loaded.settings?.teams ?? this.backend.email.demoTeams);
      teamsSaved = true;
      // Offices that were set up before the setup wizard existed skip it.
      if (loaded.settings && loaded.settings.setupDone === undefined && this.state.repos.length > 0) {
        Object.assign(this.state.settings, { setupDone: true, tutorialStep: -1 });
      }
    } catch {
      // first run
    }
    this.clearStaleCards();
    await this.voice.init();
    await this.weather.init();
    await this.notifier.init();
    await this.mailer.init();
    await this.kimai.init();
    const cutOffAt = this.state.kimai.aliveAt; // the last state write before this start: when cut-off sessions ended
    if (!emailSaved && this.backend.email.demoSettings) {
      this.state.settings.email = emailSettings(DEFAULT_EMAIL, this.backend.email.demoSettings);
    }
    if (!teamsSaved && this.backend.email.demoTeams) this.state.settings.teams = teamsSettings(DEFAULT_TEAMS, this.backend.email.demoTeams);
    for (const r of this.state.repos) if (r.localPath) this.backend.setLocalPath(r.fullName, r.localPath);
    const interrupted: PersistedAgent[] = [];
    for (const a of this.state.agents) {
      const tail = a.logTail ?? [];
      for (const l of tail) this.logSeq = Math.max(this.logSeq, l.id + 1);
      this.agentRt.set(a.id, { log: tail, session: null, currentTool: null, browserUrl: null, screenshot: await loadScreen(a.id), shots: [], terminal: await this.loadTerminal(a.id) });
    }
    // CLIs the terminal keeper kept running through the restart go back into their terminals, and busy ones carry on.
    // (The CEO's and the floor leads' jobs start again instead: their office tools live in this process.)
    const back = await this.backend
      .reconnectClis((id) => {
        const a = this.state.agents.find((x) => x.id === id);
        return a && isWorker(a) ? this.terminalFor(a) : null;
      })
      .catch((err) => {
        console.warn('could not reconnect to the terminal keeper', err);
        return [];
      });
    for (const r of this.state.repos) this.repoRt.set(r.id, { issues: [], pulls: [], lastSync: null, syncing: false, cloneStatus: 'pending', lastMergedAt: null, folderSync: null, merging: false, closedIssues: new Map(), closedPulls: new Map(), openAt: new Map() });
    const restart = await this.reconcileRestart((a) => followKeptCli(a, back.find((c) => c.agentId === a.id)));
    for (const a of restart.interrupted) if (!restart.preparing.has(a)) this.logCutOff(a, cutOffAt);
    interrupted.push(...restart.interrupted);
    for (const c of back) if (c.busy && !restart.carryOn.some((a) => a.id === c.agentId)) this.agentRt.get(c.agentId)?.terminal?.releaseIdle?.();
    for (const a of restart.carryOn) this.reattachSession(a);
    this.backend.hooksReady();

    try {
      this.user = await this.backend.user();
    } catch (err) {
      this.ghError = `GitHub CLI is not ready: ${(err as Error).message}. Run "gh auth login".`;
      console.warn(this.ghError);
    }

    if (this.backend.demo && this.state.repos.length === 0) {
      // The demo opens on a busy office; the tutorial still runs so it can be tried.
      Object.assign(this.state.settings, { setupDone: true, managerName: 'Demo Manager', companyName: 'Demo Co.' });
      for (const r of await this.backend.listMyRepos()) {
        const repo = await this.connectRepo(r.nameWithOwner);
        const size = Math.min(this.backend.demoTeam?.(repo.floor) ?? 4, FLOOR_SEATS);
        if (size > this.state.settings.maxAgents) this.state.settings.maxAgents = size; // the big-company demo fills its floors
        for (let i = 1; i < size; i++) this.hireAgent(repo.id, {}); // connecting hired the first
        this.updateRepo(repo.id, { autoAssign: true });
      }
      // Mission control opens on a week that already happened.
      this.state.ops = this.backend.seedOps?.(this.state.repos.map((r) => r.id), Date.now()) ?? this.state.ops;
    }
    // A demo office starts in dry-run with made-up mappings, so Settings → Time tracking shows what it would send.
    if (!kimaiSaved && this.backend.kimai.demoSettings) this.state.settings.kimai = this.backend.kimai.demoSettings(this.state.repos.map((r) => r.id));
    this.kimai.start();
    for (const r of this.state.repos) this.ensureAgent(r);
    this.ensureCeo(interrupted);
    this.ensureLeads(interrupted);
    // Agents from before the ledger start their careers now.
    for (const a of this.state.agents) if (isWorker(a)) applyLedger(this.state.progress, { kind: 'hired', agentId: a.id, at: Date.now() });

    for (const r of this.state.repos) void this.cloneRepo(r.id);
    await Promise.all(this.state.repos.map((r) => this.syncRepo(r.id)));
    // Anything still alive in a desk (or a preview) is left over from before the restart, except around the CLIs that
    // kept running through it: their dev servers and commands are theirs.
    await Promise.all([
      ...this.state.agents.map((a) => {
        const repo = this.state.repos.find((r) => r.id === a.repoId);
        if (!repo || back.some((c) => c.agentId === a.id)) return undefined;
        return this.releaseDesk(a, repo).catch(() => undefined);
      }),
      this.previews.clearOrphans(this.state.repos),
    ]);
    for (const r of this.state.repos) void this.previews.refreshDefault(r);
    void pruneQaShots(QA_SHOTS_DIR, new Set(this.state.qa.map((q) => `${q.repoId}#${q.prNumber}`)));
    this.finishRestart(restart);
    // A PR the restart left in "testing" with nobody on it: test it again (the result, if any, was lost).
    for (const rec of orphanedQa(this.state.qa, this.state.agents, BUSY)) this.setQa(rec, { status: 'queued', qaAgentId: null });
    if (this.state.prLimits < PR_LIMITS_VERSION) this.catchUpPrs();
    this.officeHead = await this.backend.office.head();
    const updated = await this.backend.office.takeLastUpdate().catch(() => null);
    if (updated) await this.reportUpdate(updated);
    setInterval(() => this.state.repos.forEach((r, i) => setTimeout(() => void this.syncRepo(r.id), i * 1500)), SYNC_INTERVAL_MS);
    setInterval(() => this.schedule(), SCHEDULER_INTERVAL_MS);
    setInterval(() => this.previews.sweepPrs(), 15_000);
    setInterval(() => void this.saveTerminals(), TERMINAL_SAVE_MS);
    // Every minute in the demo, so a short idle time shows its phone message soon.
    setInterval(() => {
      void this.trimIdleDesks();
      void this.voice.prune();
      void this.journal.prune().catch((err) => console.warn('could not prune the journal', err));
    }, this.backend.demo ? 60_000 : TRIM_SWEEP_MS);
    setInterval(() => {
      this.state.repos.forEach((r, i) => setTimeout(() => void this.sweepFloor(r.id), i * 1500));
      void this.sweepMachines();
    }, DESK_SWEEP_INTERVAL_MS);
    void this.sweepMachines();
    setInterval(() => this.greet(), 60_000);
    setTimeout(() => this.greet(), 5000);
    setInterval(() => this.emitOps(), OPS_TICK_MS); // the clock moves the numbers too: the last hour, today, errors turning into alarms
    setInterval(() => this.notifyStuck(), 60_000);
    setInterval(() => this.watchdogTick(), WATCHDOG_MS);
    setInterval(() => this.screenTick(), SCREEN_TICK_MS);
    setInterval(() => void this.digestTick(), DIGEST_TICK_MS);
    setInterval(() => this.inbox.tick(), INBOX_TICK_MS);
    setTimeout(() => this.inbox.tick(), 10_000);
    setInterval(() => this.teams.tick(), TEAMS_TICK_MS);
    setInterval(() => void this.decisionTick(), DECISION_TICK_MS);
    void this.backend
      .detectClis()
      .then((clis) => {
        this.clis = clis;
        this.broadcast({ type: 'clis', clis });
      })
      .catch((err) => console.warn('could not look for agent CLIs', err));
    await this.journal.start();
    // A fresh demo office has yesterday to replay too.
    if (this.backend.demo) void this.journal.hasPastDays().then((has) => (has ? undefined : this.journalSample())).catch((err) => console.warn('could not write the sample day', err));
    this.save();
    // Tabs connect after this, so each one's snapshot has at least these: later changes go out as patches on them.
    this.outbox.seed(
      this.state.agents.map((a) => {
        const { log: _log, ...view } = this.agentView(a, false);
        return view;
      }),
      this.state.repos.map((r) => this.repoView(r)),
    );
    setTimeout(() => this.schedule(), 1000);
  }

  /**
   * Startup reconciliation (reconcile.ts), before anything is reattached or scheduled: GitHub is asked about every task
   * and each desk is looked for. Finished work is cleared now (as its closure would); CLIs the keeper kept are followed
   * again only on open work at a desk that's still there; everyone else who was busy is stopped, to resume or start
   * over once the floors have synced (finishRestart). alive: the agent's CLI kept working on this task.
   */
  private async reconcileRestart(alive: (a: PersistedAgent) => boolean): Promise<Restart> {
    const plan = new Map<PersistedAgent, ReconcileStep>();
    await Promise.all(
      this.state.agents.map(async (a) => {
        const repo = this.state.repos.find((r) => r.id === a.repoId);
        const rt = repo && this.repoRt.get(repo.id);
        if (!repo || !rt || a.role === 'ceo' || !a.task) return;
        const [issue, pr] = await Promise.all([
          a.task === 'issue' && a.issueNumber ? this.backend.issueState(repo.fullName, a.issueNumber).catch(() => null) : null,
          a.prNumber ? this.backend.prDetails(repo.fullName, a.prNumber).catch(() => null) : null,
        ]);
        // What GitHub said is learned like a sync's asks, so cleanUpClosed clears the desks, QA records and holds.
        if (issue === 'CLOSED' && a.issueNumber) rt.closedIssues.set(a.issueNumber, Date.now());
        if (pr && pr.state !== 'OPEN' && !rt.closedPulls.has(pr.number)) {
          rt.closedPulls.set(pr.number, { number: pr.number, state: pr.state, headRefName: pr.headRefName, closesIssues: pr.closesIssues, at: Date.now() });
          this.holdIssues(repo, rt.closedPulls.get(pr.number)!);
        }
        plan.set(
          a,
          reconcileStep({
            role: a.role,
            status: a.status,
            task: a.task,
            work: workState(issue, pr?.state ?? null),
            deskExists: this.backend.deskExists(this.deskOf(a, repo)),
            cliAlive: alive(a),
            resumable: resumesAfterRestart(a, a.status === 'preparing', this.backend.demo),
          }),
        );
      }),
    );
    const out: Restart = { carryOn: [], interrupted: [], preparing: new Set(), requeue: new Set(), counts: { cleared: 0, reattached: 0, resumed: 0, requeued: 0 } };
    for (const a of this.state.agents) {
      const step = plan.get(a);
      if (step === 'requeue') out.requeue.add(a);
      if (!BUSY.includes(a.status)) continue;
      if (step === 'reattach' || (step === undefined && alive(a))) {
        out.carryOn.push(a);
        continue;
      }
      if (a.status === 'preparing') out.preparing.add(a);
      a.status = 'stopped';
      a.lastError = 'The swarm server restarted while this agent was working.';
      out.interrupted.push(a);
    }
    for (const r of this.state.repos) this.cleanUpClosed(r);
    for (const [a, step] of plan) if (step === 'clear' && !a.task) out.counts.cleared++;
    out.counts.reattached = out.carryOn.filter((a) => a.role !== 'ceo').length;
    return out;
  }

  /** After the startup sync: the restart's interrupted work resumes or goes back in line, and the phone hears what happened. */
  private finishRestart(r: Restart) {
    this.recover([...r.interrupted, ...[...r.requeue].filter((a) => !r.interrupted.includes(a))], r.preparing, r.requeue, r.counts);
    const text = restartMessage(r.counts);
    if (text) this.postMessage('office', text);
  }

  /**
   * Agents cut off by a server restart pick their session back up, told what they were doing. QA, demo agents, tasks
   * still being prepared and work whose desk is gone (requeue) start over from the queue, without a strike.
   */
  private recover(agents: PersistedAgent[], preparing: Set<PersistedAgent>, requeue = new Set<PersistedAgent>(), counts: RestartCounts = { cleared: 0, reattached: 0, resumed: 0, requeued: 0 }) {
    for (const a of agents) {
      if (!a.task) continue; // its issue or PR closed while the office was down: the startup sync cleared the desk
      const fix = a.task === 'fix' ? this.state.qa.find((q) => q.devAgentId === a.id && q.status === 'fixing') : undefined;
      if (requeue.has(a) || !resumesAfterRestart(a, preparing.has(a), this.backend.demo)) {
        this.appendLog(a, [{ kind: 'system', text: '↺ The office server restarted. Starting over from the queue.' }]);
        const rec = a.task === 'qa' ? this.state.qa.find((q) => q.qaAgentId === a.id && q.status === 'testing') : undefined;
        if (rec) this.setQa(rec, { status: 'queued' });
        if (fix) this.setQa(fix, { status: 'failed' });
        this.clearTask(a);
        counts.requeued++;
        continue;
      }
      if (this.slotsFull()) continue; // stays 'stopped'; the manager can resume it later
      counts.resumed++;
      void this.message(a.id, resumeNote(a, fix)).catch((err) => console.warn(`could not resume ${a.name}`, err));
    }
  }

  /** One-off, on the first start with bigger PR budgets: PRs the manager got under the old ones go back to work. */
  private catchUpPrs() {
    const back: string[] = [];
    for (const rec of this.state.qa) {
      const status = catchUp(rec);
      if (!status) continue;
      const repo = this.state.repos.find((r) => r.id === rec.repoId);
      this.setQa(rec, { status, mergeNote: null, pendingSince: null, mergeRetryAt: null, alerted: false });
      back.push(`#${rec.prNumber}${repo ? ` on ${repo.fullName}` : ''}`);
    }
    this.state.prLimits = PR_LIMITS_VERSION;
    if (back.length) this.postMessage('office', `↩️ Developers now get more tries at their PRs, so ${back.join(', ')} went back to them instead of waiting for you.`);
  }

  // ---------- views ----------

  private repoView(r: PersistedRepo): RepoView {
    const rt = this.repoRt.get(r.id)!;
    return {
      id: r.id,
      fullName: r.fullName,
      description: r.description,
      url: r.url,
      defaultBranch: r.defaultBranch,
      floor: r.floor,
      color: r.color,
      autoAssign: r.autoAssign,
      autoMerge: r.autoMerge,
      holdPaths: r.holdPaths,
      routineOnly: r.routineOnly,
      autoPlan: r.autoPlan,
      minReady: r.minReady,
      decisionTimeoutHours: r.decisionTimeoutHours,
      floorLead: r.floorLead,
      folderSync: rt.folderSync,
      browserTesting: r.browserTesting,
      links: r.links,
      mission: r.mission,
      summary: r.summary,
      qaBrief: r.qaBrief,
      localPath: r.localPath,
      checkoutPath: this.backend.mainDir(r.fullName),
      cloneStatus: rt.cloneStatus,
      cloneError: rt.cloneError,
      issues: rt.issues,
      pulls: rt.pulls,
      held: this.state.held.filter((h) => h.repoId === r.id).map((h) => ({ issue: h.issue, pr: h.pr })),
      lastSync: rt.lastSync,
      syncError: rt.syncError,
      previewConfig: r.preview,
      preview: this.previews.view(r),
    };
  }

  private agentView(a: PersistedAgent, withLog: boolean): AgentView {
    const rt = this.agentRt.get(a.id)!;
    return {
      id: a.id,
      name: a.name,
      repoId: a.repoId,
      role: a.role,
      look: a.look,
      task: a.task,
      desk: a.desk,
      color: a.color,
      hair: a.hair,
      skin: a.skin,
      style: a.style,
      model: a.model,
      effort: a.effort,
      cli: a.cli,
      terminal: !!rt.terminal,
      status: a.status,
      issueNumber: a.issueNumber,
      issueTitle: a.issueTitle,
      branch: a.branch,
      prNumber: a.prNumber,
      prUrl: a.prUrl,
      currentTool: rt.currentTool,
      startedAt: a.startedAt,
      endedAt: a.endedAt,
      costUsd: a.costUsd,
      turns: a.turns,
      browserUrl: rt.browserUrl,
      hasScreenshot: !!rt.screenshot,
      screenshotAt: rt.screenshot?.at ?? null,
      lastError: a.lastError,
      career: isWorker(a) ? (this.state.progress.careers[a.id] ?? null) : null,
      log: withLog ? rt.log : [],
      activity: this.activityOf(a),
    };
  }

  /** What the sign over their head says (shared/activity.ts): from their status and latest action, never raw input. */
  private activityOf(a: PersistedAgent): AgentActivity | null {
    const chat = a.role === 'ceo' && this.state.ceo.job?.kind === 'chat';
    const { status, task, issueNumber, prNumber, startedAt } = a;
    const currentTool = this.agentRt.get(a.id)?.currentTool ?? null;
    return agentActivity({ status, task, currentTool, issueNumber, prNumber, startedAt }, this.seenActivity.get(a.id) ?? null, chat);
  }

  private qaView(q: QaRecord): QaView {
    return {
      repoId: q.repoId,
      prNumber: q.prNumber,
      status: q.status,
      round: q.round,
      devAgentId: q.devAgentId,
      qaAgentId: q.qaAgentId,
      summary: q.summary,
      checks: q.checks,
      commentUrl: q.commentUrl,
      mergeNote: q.mergeNote,
      heldFor: q.heldFor ?? null,
      ceoLooking: q.status === 'needs-human' && !q.escalated,
      stuckPick: q.status === 'needs-human' ? stuckPickView(q.stuckWhy, q.parked) : null,
      updatedAt: q.updatedAt,
      shots: q.shots ?? [],
    };
  }

  snapshot(): WorldSnapshot {
    return {
      user: this.user,
      ghReady: !this.ghError,
      ghError: this.ghError,
      demo: this.backend.demo,
      machinesRoot: MACHINES_DIR,
      settings: this.state.settings,
      repos: this.state.repos.map((r) => this.repoView(r)),
      // no terminal lines: each tab asks for the ones it shows (shared/watch.ts)
      agents: this.state.agents.map((a) => this.agentView(a, false)),
      qa: this.state.qa.map((q) => this.qaView(q)),
      prPreviews: this.previews.prViews(),
      requests: this.state.requests,
      ceo: this.ceoInfo(),
      messages: this.state.messages.slice(-100),
      phoneReadAt: this.state.phoneReadAt,
      usage: this.usageNow(),
      ops: this.opsNow(),
      doctor: this.doctorView(),
      clis: this.clis,
      ...this.voice.keyView(),
      voiceCache: this.voice.cacheInfo(),
      weather: this.weather.current(),
      ticker: this.ticker.recent(),
      notifyChannels: this.notifier.channelsView(),
      emails: this.state.emails,
      emailSender: this.mailer.view(),
      kimai: this.kimai.view(),
      emailInbox: this.inbox.view(),
      teams: this.teams.view(),
      version: VERSION,
      officeCommit: this.officeHead?.slice(0, 7) ?? null,
      officeUpdate: this.officeHead ? this.officeUpdateView() : undefined,
      progress: this.progressView(),
      pong: this.state.pong,
      decisions: this.decisionViews(),
      boardLog: this.boardLogView(),
    };
  }

  /** The short commit the office runs, or null when it isn't a git checkout. */
  officeCommit(): string | null {
    return this.officeHead?.slice(0, 7) ?? null;
  }

  /** The agent's latest screenshot: null when it has none right now, undefined for an unknown agent. */
  screenshot(agentId: string) {
    const rt = this.agentRt.get(agentId);
    return rt ? rt.screenshot : undefined;
  }

  // ---------- clients ----------

  addClient(ws: WebSocket) {
    this.outbox.add(ws);
    ws.on('close', () => this.outbox.remove(ws));
    ws.on('message', (raw) => {
      // A tab back from the time-lapse asks for the live office again, and the terminal lines it shows with it;
      // otherwise it's saying what it shows (shared/watch.ts).
      if (isResync(raw)) {
        this.send(ws, { type: 'snapshot', data: this.snapshot() });
        this.outbox.resync(ws);
      } else this.outbox.receive(ws, String(raw));
    });
    this.send(ws, { type: 'snapshot', data: this.snapshot() });
  }

  /** The floor an agent's desk is on, for routing their terminal lines: 0 for the CEO in the lobby, null for none. */
  private floorOf(a: PersistedAgent): number | null {
    if (a.role === 'ceo') return 0;
    return this.state.repos.find((r) => r.id === a.repoId)?.floor ?? null;
  }

  private send(ws: WebSocket, ev: ServerEvent) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(ev));
  }

  private broadcast(ev: ServerEvent) {
    this.outbox.broadcast(ev);
    this.observe(ev);
  }

  /** What follows from an event besides the tabs hearing it: ticker lines and mission control's numbers. */
  private observe(ev: ServerEvent) {
    for (const item of this.ticker.observe(ev)) this.broadcast({ type: 'ticker', item });
    if (OPS_EVENTS.has(ev.type)) this.opsSoon();
    this.journal.record(ev);
  }

  /** Values the journal must never write: the ElevenLabs key and secret-looking environment variables. */
  private secrets(): string[] {
    return [...this.envSecrets, this.voice.secret(), this.kimai.secret()].filter((x): x is string => !!x);
  }

  /** POST /api/journal/sample (demo only): writes a made-up working day as yesterday's journal, to replay. */
  async journalSample(): Promise<{ day: string }> {
    if (!this.backend.demo) throw new HttpError(400, 'Sample days are only for the demo office');
    const today = new Date();
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime();
    const day = await this.journal.writeDay(sampleDay(journalFrame(this.snapshot(), this.secrets()), midnight, seeded(Number(dayKey(midnight).replace(/-/g, '')))));
    return { day };
  }

  private toast(level: 'info' | 'success' | 'error', text: string) {
    this.broadcast({ type: 'toast', level, text });
  }

  private emitRepo(r: PersistedRepo) {
    const repo = this.repoView(r);
    this.observe({ type: 'repo', repo });
    // to the tabs with the next batch: a big company syncs and merges many times a minute
    this.outbox.repo(repo);
  }

  private emitAgent(a: PersistedAgent) {
    // A session can finish after its agent was let go (their floor disconnected mid-task); they're gone, so say nothing.
    if (!this.agentRt.has(a.id)) return;
    const { log: _log, ...rest } = this.agentView(a, false);
    this.shownActivity.set(a.id, rest.activity ?? null);
    this.observe({ type: 'agent', agent: rest });
    // to the tabs with the next batch: a busy agent changes tools many times a minute
    this.outbox.agent(rest);
  }

  private setQa(rec: QaRecord, patch: Partial<QaRecord>) {
    const told = rec.status === 'needs-human' && rec.escalated;
    // A new signed-off head has its own fingerprint, taken at the merge gate's next look (an approval is kept: approval.ts).
    if (patch.passedSha !== undefined && patch.passedSha !== rec.passedSha && patch.passedPatch === undefined) patch.passedPatch = null;
    Object.assign(rec, patch, { updatedAt: Date.now() });
    if (rec.status !== 'passed') rec.heldFor = null; // a new pass weighs the hold again
    if (!this.state.qa.includes(rec)) return; // it left QA (its PR closed) while a session on it was still wrapping up
    if (rec.status !== 'needs-human') Object.assign(rec, { escalated: false, parkBy: null, parked: false });
    else this.ledger({ kind: 'needs-human', repoId: rec.repoId, pr: rec.prNumber });
    this.broadcast({ type: 'qa', qa: this.qaView(rec) });
    this.save();
    // Every way a PR reaches the manager (escalated by the CEO, or straight to them) passes here.
    if (!told && rec.status === 'needs-human' && rec.escalated) this.notifyNeedsHuman(rec);
  }

  private appendLog(a: PersistedAgent, entries: LogEntry[]) {
    const rt = this.agentRt.get(a.id);
    if (!rt) return;
    const t = Date.now();
    const lines: LogLine[] = [];
    for (const e of entries) {
      const line: LogLine = { id: this.logSeq++, t, kind: e.kind, text: e.text, tool: e.tool };
      rt.log.push(line);
      lines.push(line);
      const act = lineActivity(line);
      if (act) this.seenActivity.set(a.id, { ...act, at: t });
    }
    if (rt.log.length > LOG_BUFFER) rt.log.splice(0, rt.log.length - LOG_BUFFER);
    this.outbox.log(a.id, lines);
    this.save();
  }

  /** Before new lines go out: a new action changes the sign over their head (tool changes already sent most of them). */
  private updateSigns(agentIds: string[]) {
    for (const id of agentIds) {
      const a = this.state.agents.find((x) => x.id === id);
      if (a && !sameActivity(this.activityOf(a), this.shownActivity.get(id))) this.emitAgent(a);
    }
  }

  // ---------- persistence ----------

  private save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => void this.writeState().catch((err) => console.warn('could not save the state', err)), 1500);
  }

  /** Write the state file now, e.g. before the office stops or hands itself to the launcher. Waits for a write in progress. */
  private writeState(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const next = this.writing.then(() => this.writeStateFile());
    this.writing = next.catch(() => undefined);
    return next;
  }

  private async writeStateFile() {
    for (const a of this.state.agents) a.logTail = (this.agentRt.get(a.id)?.log ?? []).slice(-200);
    this.kimai.alive();
    await fs.mkdir(path.dirname(STATE_FILE), { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.state, null, 2));
    await fs.rename(tmp, STATE_FILE);
  }

  // ---------- lookups ----------

  private repo(id: string) {
    const r = this.state.repos.find((x) => x.id === id);
    if (!r) throw new HttpError(404, `Repo ${id} is not connected`);
    return r;
  }

  private agent(id: string) {
    const a = this.state.agents.find((x) => x.id === id);
    if (!a) throw new HttpError(404, `No agent ${id}`);
    return a;
  }

  private running() {
    return this.state.agents.filter((a) => BUSY.includes(a.status)).length;
  }

  /** True when the manager has set a session limit and every slot is taken. */
  private slotsFull() {
    const limit = this.state.settings.sessionLimit;
    return limit > 0 && this.running() >= limit;
  }

  private agentSlug(a: PersistedAgent) {
    return `${slugify(a.name)}-${a.id.slice(0, 4)}`;
  }

  /** Where an agent works: their machine's worktree, or (from before machines, until their next task) their floor desk. */
  private deskOf(a: PersistedAgent, repo: PersistedRepo) {
    return a.machine ? this.backend.machines.deskDir(a.machine, repo.fullName) : this.backend.deskDir(repo.fullName, this.agentSlug(a));
  }

  /** Stop what an agent left running at their desk: on their port, or started there. */
  private releaseDesk(a: PersistedAgent, repo: PersistedRepo) {
    return a.machine ? this.backend.machines.release(a.machine, repo.fullName, this.port(a)) : this.backend.releaseDesk(repo.fullName, this.agentSlug(a), this.port(a));
  }

  /**
   * An agent's machine; one from before machines moves to theirs now, at the start of a task. Their sessions were kept
   * by the old desk folder (Claude Code stores them by folder), so none is resumed from the machine: fixes start fresh.
   */
  private machineOf(a: PersistedAgent) {
    if (a.machine) return a.machine;
    a.machine = machineName(a.id);
    a.sessionId = null;
    a.sessionCli = null;
    for (const q of this.state.qa) if (q.devAgentId === a.id) q.devSessionId = null;
    this.appendLog(a, [{ kind: 'system', text: '🖥️ Moving to a machine of their own: their own clone of the repository, worktree and temp folder.' }]);
    this.save(); // a restart from here on must know the machine is theirs, or its sweep takes it
    return a.machine;
  }

  /** The environment of an agent's sessions on their machine; nothing extra for one not on a machine yet. */
  private machineEnv(a: PersistedAgent): Record<string, string> | undefined {
    try {
      return a.machine ? this.backend.machines.env(a.machine) : undefined;
    } catch (err) {
      console.warn(`could not set up ${a.name}'s machine environment: ${oneLine(err)}`);
      return undefined;
    }
  }

  /** Remove a machine, saying where its unpushed work went; one still in use is tried again by sweepMachines. */
  private async removeMachine(machine: string, name: string | null) {
    const r = await this.backend.machines.remove(machine).catch(() => ({ removed: false, patches: [] as string[] }));
    if (r.patches.length) this.postMessage('office', `🧳 ${name ?? 'A former agent'} left work that was on no GitHub branch: saved in ${path.dirname(r.patches[0])}.`);
  }

  /** Machines whose agents are gone: removed while still in use, or left by an office that stopped half-way. */
  private async sweepMachines() {
    const anyones = (m: string) => this.state.agents.some((a) => a.role !== 'ceo' && (a.machine ?? machineName(a.id)) === m);
    for (const m of await this.backend.machines.list().catch(() => [])) if (!anyones(m)) await this.removeMachine(m, null);
  }

  private clearTask(a: PersistedAgent) {
    Object.assign(a, { status: 'idle', task: null, issueNumber: null, issueTitle: null, branch: null, prNumber: null, prUrl: null, lastError: null });
    this.emitAgent(a);
  }

  // ---------- GitHub / repos ----------

  listGithubRepos(owner?: string) {
    return this.backend.listMyRepos(owner);
  }

  /**
   * Give a GitHub repo a floor. Its main checkout is one of your own folders: the one you picked, else the folder in
   * your projects folder that already has it as origin, else a fresh clone into your projects folder.
   */
  async connectRepo(fullName: string, opts: FloorOptions & { localPath?: string } = {}): Promise<RepoView> {
    const existing = this.state.repos.find((r) => r.id.toLowerCase() === fullName.toLowerCase());
    if (existing) throw new HttpError(409, `${fullName} is already floor ${existing.floor}`);
    const meta = await this.backend.repoMeta(fullName);
    const folder = opts.localPath ?? (await this.projectFolderFor(meta.nameWithOwner));
    const floor = this.state.repos.reduce((m, r) => Math.max(m, r.floor), 0) + 1;
    const repo: PersistedRepo = {
      id: meta.nameWithOwner,
      fullName: meta.nameWithOwner,
      description: meta.description,
      url: meta.url,
      defaultBranch: meta.defaultBranch,
      floor,
      color: FLOOR_COLORS[(floor - 1) % FLOOR_COLORS.length],
      autoAssign: !!opts.autoAssign,
      autoMerge: true,
      holdPaths: [],
      routineOnly: true,
      autoPlan: false,
      minReady: DEFAULT_MIN_READY,
      decisionTimeoutHours: DEFAULT_DECISION_TIMEOUT_HOURS,
      floorLead: true,
      browserTesting: true,
      links: [],
      localPath: folder,
      mission: (opts.mission ?? '').trim().slice(0, 4000),
      summary: '',
      qaBrief: '',
      preview: { ...DEFAULT_PREVIEW, env: {} },
      addedAt: Date.now(),
    };
    this.backend.setLocalPath(repo.fullName, folder);
    this.state.repos.push(repo);
    this.repoRt.set(repo.id, { issues: [], pulls: [], lastSync: null, syncing: false, cloneStatus: 'pending', lastMergedAt: null, folderSync: null, merging: false, closedIssues: new Map(), closedPulls: new Map(), openAt: new Map() });
    this.save();
    this.emitRepo(repo);
    this.toast('success', `${repo.fullName} moved into floor ${floor}`);
    this.ensureAgent(repo);
    this.ensureLeads();
    void this.cloneRepo(repo.id);
    void this.syncRepo(repo.id);
    // The CEO studies every new floor and sizes its team; a brief given here is the manager asking for a plan.
    this.enqueueCeo({ kind: 'onboard', repoId: repo.id, at: Date.now() });
    if (repo.mission) this.enqueueCeo({ kind: 'plan', repoId: repo.id, at: Date.now() });
    return this.repoView(repo);
  }

  /** Where a GitHub repo's checkout goes when you connect it without picking a folder. */
  private async projectFolderFor(fullName: string): Promise<string> {
    const root = this.state.settings.projectsDir;
    const folders = await this.backend.scanProjects(root).catch(() => []);
    const match = folders.find((f) => f.github?.toLowerCase() === fullName.toLowerCase());
    if (match) return match.path;
    const name = fullName.split('/')[1];
    const taken = folders.find((f) => f.name.toLowerCase() === name.toLowerCase());
    if (taken) throw new HttpError(409, `${taken.path} already exists and isn't a clone of ${fullName}. Connect that folder instead, or rename it first.`);
    return path.join(root, name); // cloned there when the floor opens
  }

  /** A brand-new project: a folder in your projects folder, pushed to a new GitHub repo. */
  async createRepo(name: string, opts: FloorOptions & { description?: string; visibility: 'private' | 'public'; owner?: string }) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new HttpError(400, 'Project names may only contain letters, numbers, ".", "-" and "_"');
    const created = await this.backend.createProject(this.state.settings.projectsDir, name, opts).catch((err: Error) => {
      throw new HttpError(400, err.message);
    });
    return this.connectRepo(created.fullName, { mission: opts.mission, autoAssign: opts.autoAssign, localPath: created.path });
  }

  /** The folders in your projects folder (or another folder you point at), and which are floors already. */
  async listProjectFolders(dir?: string): Promise<{ root: string; folders: ProjectFolderView[] }> {
    const root = dir?.trim() ? path.resolve(dir.trim()) : this.state.settings.projectsDir;
    const folders = await this.backend.scanProjects(root).catch((err: Error) => {
      throw new HttpError(400, err.message);
    });
    const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
    const floorOf = (f: { path: string; github: string | null }) =>
      this.state.repos.find((r) => (r.localPath && same(r.localPath, f.path)) || (f.github && r.id.toLowerCase() === f.github.toLowerCase()))?.floor ?? null;
    return { root, folders: folders.map((f) => ({ name: f.name, path: f.path, git: f.git, github: f.github, floor: floorOf(f) })) };
  }

  /** Give one of your folders a floor. It must already be on GitHub; otherwise publish it first. */
  async connectFolder(dir: string, opts: FloorOptions = {}) {
    const f = await this.backend.inspectFolder(dir).catch((err: Error) => {
      throw new HttpError(400, err.message);
    });
    if (!f.github) throw new HttpError(400, `${f.name} ${f.git ? "isn't on GitHub yet" : "isn't a git repository yet"}. Publish it to GitHub first.`);
    return this.connectRepo(f.github, { ...opts, localPath: f.path });
  }

  /** Put one of your folders on GitHub (only what's committed goes up), then give it a floor. */
  async publishFolder(dir: string, opts: FloorOptions & { name?: string; visibility: 'private' | 'public'; description?: string }) {
    const f = await this.backend.inspectFolder(dir).catch((err: Error) => {
      throw new HttpError(400, err.message);
    });
    const name = (opts.name?.trim() || f.name).replace(/[^A-Za-z0-9._-]+/g, '-');
    const fullName = await this.backend.publishFolder(f.path, { name, visibility: opts.visibility, description: opts.description }).catch((err: Error) => {
      throw new HttpError(400, err.message);
    });
    return this.connectRepo(fullName, { mission: opts.mission, autoAssign: opts.autoAssign, localPath: f.path });
  }

  disconnectRepo(id: string) {
    const repo = this.repo(id);
    this.state.ceo.queue = this.state.ceo.queue.filter((j) => j.repoId !== id);
    for (const r of this.state.requests.filter((x) => x.repoId === id && x.status === 'pending')) {
      this.decide(r, { status: 'rejected', note: 'The floor was disconnected.', decidedBy: null });
    }
    for (const a of this.state.agents.filter((x) => x.repoId === id)) {
      if (a.role === 'lead') this.removeLead(a);
      else this.fireAgent(a.id, true);
    }
    delete this.state.leads[id];
    void this.previews.remove({ ...repo });
    this.state.repos = this.state.repos.filter((r) => r.id !== id);
    for (const q of this.state.qa.filter((x) => x.repoId === id)) {
      this.broadcast({ type: 'qaRemoved', repoId: id, prNumber: q.prNumber });
      void removeQaShots(qaShotsDir(QA_SHOTS_DIR, id, q.prNumber)).catch(() => undefined);
    }
    this.state.qa = this.state.qa.filter((q) => q.repoId !== id);
    this.state.held = this.state.held.filter((h) => h.repoId !== id);
    delete this.state.pong[id];
    for (const r of this.state.repos) r.links = r.links.filter((l) => l !== id);
    this.repoRt.delete(id);
    // Keep floors contiguous.
    this.state.repos.sort((a, b) => a.floor - b.floor).forEach((r, i) => (r.floor = i + 1));
    this.backend.setLocalPath(repo.fullName, null);
    this.save();
    this.broadcast({ type: 'repoRemoved', repoId: id });
    for (const r of this.state.repos) this.emitRepo(r);
    this.toast('info', repo.localPath ? `${repo.fullName} left the building. Your folder ${repo.localPath} is untouched.` : `${repo.fullName} disconnected (its clone stays on disk)`);
  }

  updateRepo(
    id: string,
    patch: Partial<Pick<PersistedRepo, 'autoAssign' | 'autoMerge' | 'routineOnly' | 'autoPlan' | 'floorLead' | 'browserTesting' | 'color' | 'links' | 'mission' | 'summary' | 'qaBrief'>> & {
      previewCommand?: unknown;
      previewEnv?: unknown;
      holdPaths?: unknown;
      minReady?: unknown;
      decisionTimeoutHours?: unknown;
    },
  ) {
    const repo = this.repo(id);
    let holdPaths: string[] | undefined;
    let minReady: number | undefined;
    let timeout: number | undefined;
    try {
      if (patch.holdPaths !== undefined) holdPaths = parseHoldPaths(patch.holdPaths);
      if (patch.minReady !== undefined) minReady = parseMinReady(patch.minReady);
      if (patch.decisionTimeoutHours !== undefined) timeout = parseTimeoutHours(patch.decisionTimeoutHours);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    const preview = parsePreviewPatch(patch.previewCommand, patch.previewEnv);
    repo.preview = { ...repo.preview, ...preview };
    if (preview.command === null) void this.previews.refreshDefault(repo);
    if (patch.autoAssign !== undefined) repo.autoAssign = !!patch.autoAssign;
    if (patch.autoMerge !== undefined) {
      repo.autoMerge = !!patch.autoMerge;
      if (repo.autoMerge) void this.syncRepo(repo.id);
    }
    if (holdPaths) {
      repo.holdPaths = holdPaths;
      if (repo.autoMerge) void this.syncRepo(repo.id); // passed PRs are weighed against the new list
    }
    if (patch.routineOnly !== undefined) {
      repo.routineOnly = !!patch.routineOnly;
      if (repo.autoMerge) void this.syncRepo(repo.id);
    }
    if (patch.autoPlan !== undefined) repo.autoPlan = !!patch.autoPlan;
    if (patch.floorLead !== undefined && !!patch.floorLead !== repo.floorLead) {
      repo.floorLead = !!patch.floorLead;
      this.ensureLeads(); // stuck PRs it was queued for fall back on the office's rebuild (stuckTick)
    }
    if (minReady !== undefined) repo.minReady = minReady;
    if (timeout !== undefined) repo.decisionTimeoutHours = timeout;
    if (patch.browserTesting !== undefined) repo.browserTesting = !!patch.browserTesting;
    if (patch.color && /^#[0-9a-f]{6}$/i.test(patch.color)) repo.color = patch.color;
    if (Array.isArray(patch.links)) repo.links = patch.links.filter((l) => l !== id && this.state.repos.some((r) => r.id === l));
    if (typeof patch.mission === 'string') repo.mission = patch.mission.trim().slice(0, 4000);
    if (typeof patch.summary === 'string') repo.summary = patch.summary.trim().slice(0, 140);
    if (typeof patch.qaBrief === 'string') repo.qaBrief = patch.qaBrief.trim().slice(0, 2500);
    this.save();
    this.emitRepo(repo);
    setTimeout(() => this.schedule(), 200);
    return this.repoView(repo);
  }

  // ---------- the manager's PR decisions (approval.ts) ----------

  /** The manager's decision on a PR, if one is on record. */
  private prDecision(repoId: string, pr: number): PrDecision | undefined {
    return this.state.prDecisions.find((d) => d.repoId === repoId && d.pr === pr);
  }

  /** A standing approval: the PR goes through the merge gate whatever holds it, and never comes back to a card. */
  private approved(repoId: string, pr: number): PrDecision | undefined {
    const d = this.prDecision(repoId, pr);
    return d?.verdict === 'approve' ? d : undefined;
  }

  /** Whether a decision is on record for a PR's changes as they are: no card, no brief, no alert. */
  private decided(repoId: string, pr: number, fingerprint: string | null | undefined): boolean {
    return decisionStands(this.prDecision(repoId, pr), fingerprint ?? null);
  }

  /**
   * swarm:hold freezes a PR: no main merges, no QA rounds, no new cards or briefs, until the label goes or the manager
   * approves it. A "keep paused" answer keeps it frozen without a card.
   */
  private frozenPull(repo: PersistedRepo, pr: Pick<PullInfo, 'number' | 'labels'>): boolean {
    return !!pr.labels?.some((l) => l.toLowerCase() === HOLD_LABEL) && !this.approved(repo.id, pr.number);
  }

  /**
   * The fingerprint of a PR's own changes at `headSha`, asked once per head; null when GitHub can't say, or when the
   * PR moved on while it was read (so a newer push is never taken for the head the office signed off).
   */
  private async fingerprintOf(repo: PersistedRepo, number: number, headSha: string | null): Promise<string | null> {
    if (!headSha) return null;
    const key = `${repo.id}#${number}`;
    const seen = this.patchSeen.get(key);
    if (seen?.sha === headSha) return seen.fp;
    try {
      const files = await this.backend.prPatch(repo.fullName, number);
      if ((await this.backend.prDetails(repo.fullName, number)).headSha !== headSha) return null;
      const fp = patchFingerprint(files);
      this.patchSeen.set(key, { sha: headSha, fp });
      return fp;
    } catch (err) {
      console.warn(`could not read the changes of ${repo.fullName}#${number}: ${oneLine(err)}`);
      return null;
    }
  }

  /** Keep the manager's decision on a PR (a new one replaces the last), with who, how and when in the log. */
  private recordDecision(repo: PersistedRepo, pr: number, verdict: PrVerdict, fingerprint: string | null, headSha: string | null, via: DecisionVia): PrDecision {
    const d: PrDecision = { repoId: repo.id, pr, verdict, fingerprint, headSha, by: this.state.settings.managerName || 'the manager', via, at: Date.now() };
    this.state.prDecisions = [...this.state.prDecisions.filter((x) => x.repoId !== repo.id || x.pr !== pr), d];
    console.log(`🧭 ${decisionLine(d, repo.fullName)}`);
    this.save();
    return d;
  }

  /** The manager's decision no longer stands (they decided otherwise, QA found a business change, the label went, it closed). */
  private dropDecision(repoId: string, pr: number, why: string) {
    const d = this.prDecision(repoId, pr);
    if (!d) return;
    this.state.prDecisions = this.state.prDecisions.filter((x) => x !== d);
    console.log(`🧭 ${d.verdict === 'approve' ? 'approval' : 'hold'} of ${repoId}#${pr} dropped: ${why}`);
    this.save();
  }

  /**
   * Once at start: cards left from before decisions were kept by fingerprint. A PR with a decision on record loses its
   * waiting card, its clock and its brief; a decision whose PR left QA (merged or closed) goes. Merged PRs' own records
   * go at their floor's first sync, as always.
   */
  private clearStaleCards() {
    let cleared = 0;
    const open = new Set(this.state.qa.map((q) => prDecisionKey(q.repoId, q.prNumber)));
    this.state.prDecisions = this.state.prDecisions.filter((d) => open.has(prDecisionKey(d.repoId, d.pr)));
    for (const d of this.state.prDecisions) {
      const rec = this.state.qa.find((q) => q.repoId === d.repoId && q.prNumber === d.pr);
      if (d.verdict === 'approve' && rec?.heldFor) {
        rec.heldFor = null;
        cleared++;
      }
      const before = this.state.decisions.length;
      this.state.decisions = this.state.decisions.filter((r) => r.repoId !== d.repoId || r.kind !== 'pr' || r.number !== d.pr);
      cleared += before - this.state.decisions.length;
      delete this.state.decisionNotes[decisionKeyOf(d.repoId, d.pr)];
    }
    if (cleared) console.log(`🧭 cleared ${cleared} stale card${cleared === 1 ? '' : 's'} for PRs already decided`);
  }

  // ---------- auto-merge ----------

  /**
   * Auto-merge (floors with it on, and PRs the manager approved): a swarm PR merges itself once QA has signed off on its
   * latest changes and GitHub's checks are green. Failing checks and merge conflicts go back to a developer; new changes
   * after QA's sign-off send it back to QA (main merged in is not a change: approval.ts). Merging deletes the remote
   * branch, and the floor's folder then fast-forwards (syncRepo sees the merge).
   */
  private async advanceMerges(repo: PersistedRepo) {
    const rt = this.repoRt.get(repo.id);
    if (!rt || rt.merging) return;
    rt.merging = true;
    let merged = false;
    try {
      for (const rec of this.state.qa.filter((q) => q.repoId === repo.id && q.status === 'passed' && (repo.autoMerge || this.approved(repo.id, q.prNumber)))) {
        const pr = rt.pulls.find((p) => p.number === rec.prNumber && p.state === 'OPEN');
        if (!pr || !pr.headRefName.startsWith('swarm/')) continue; // people's own PRs are theirs to merge
        // Only act on PR data fetched after the record last changed (a fix may have just pushed).
        if ((rt.fetchedAt ?? 0) < rec.updatedAt) continue;
        try {
          // Taking the label off releases a "keep paused" answer.
          if (this.prDecision(repo.id, pr.number)?.verdict === 'hold' && !pr.labels?.some((l) => l.toLowerCase() === HOLD_LABEL)) this.dropDecision(repo.id, pr.number, `${HOLD_LABEL} was removed`);
          const held = await this.holdFor(repo, pr);
          if (held !== (rec.heldFor ?? null)) this.setHeld(repo, rec, pr, held);
          if (this.frozenPull(repo, pr)) {
            this.mergeNote(rec, `frozen by ${HOLD_LABEL}: nothing changes until you decide or remove the label`);
            continue;
          }
          if (await this.advanceMerge(repo, rec, pr, !!held)) merged = true;
        } catch (err) {
          console.warn(`auto-merge of ${repo.fullName}#${pr.number} failed`, err);
          this.mergeNote(rec, `auto-merge hit a problem: ${oneLine(err)}`);
        }
      }
    } finally {
      rt.merging = false;
    }
    if (merged) {
      await this.syncRepo(repo.id);
      setTimeout(() => this.schedule(), 200);
    }
  }

  /**
   * Why a passed PR waits for the manager (shared/holds.ts): its label, the manager's hold paths, then, on a routine-only
   * floor, work that isn't routine. null: it may merge itself. Its changed files are read once per head commit.
   */
  private async holdFor(repo: PersistedRepo, pr: PullInfo): Promise<string | null> {
    if (this.approved(repo.id, pr.number)) return null;
    if (!repo.holdPaths.length && !repo.routineOnly) return holdReason(pr.labels, null, []);
    const key = `${repo.id}#${pr.number}`;
    let seen = this.prFilesSeen.get(key);
    if (seen?.sha !== pr.headSha) {
      seen = { sha: pr.headSha, files: await this.backend.prFiles(repo.fullName, pr.number) };
      this.prFilesSeen.set(key, seen);
    }
    return holdReason(pr.labels, seen.files, repo.holdPaths) ?? (repo.routineOnly ? notRoutine(seen.files, pr.additions + pr.deletions) : null);
  }

  /** Mark a passed PR held (or no longer held); the manager hears once when it first waits for them, with its brief. */
  private setHeld(repo: PersistedRepo, rec: QaRecord, pr: PullInfo, held: string | null) {
    const first = !!held && !rec.heldFor;
    this.setQa(rec, { heldFor: held, mergeNote: null });
    if (!first || this.decided(repo.id, pr.number, rec.passedPatch)) return;
    this.postMessage('office', `✋ PR #${pr.number} on ${repo.fullName} passed QA and is held for you: ${pr.title} (${held}).`);
    this.decisionTickSoon(); // the phone hears from the decision clock, with the brief (decisionAlert)
  }

  /**
   * One step towards merging a passed PR. Returns true when it merged. A held one takes every step but the merge itself:
   * its conflicts go back to a developer and its branch is kept up to date, so it can be merged the moment the manager
   * approves it.
   */
  private async advanceMerge(repo: PersistedRepo, rec: QaRecord, pr: PullInfo, held = false): Promise<boolean> {
    let step = mergeStep(pr, rec, Date.now(), { base: repo.defaultBranch });
    if (step.do === 'details') {
      // GitHub works mergeability out lazily and lists often say UNKNOWN; asking about the PR itself gets an answer.
      pr = await this.mergeDetails(repo, pr.number, pr);
      if (this.approved(repo.id, rec.prNumber) && approvedMergeStep(pr).do === 'details') return this.mergeNote(rec, 'GitHub is checking it can merge');
      step = mergeStep(pr, rec, Date.now(), { base: repo.defaultBranch, detailed: true });
    }
    Object.assign(rec, step.set);
    // The signed-off changes' fingerprint, taken while the head is still the signed-off one.
    if (pr.headSha === rec.passedSha && !rec.passedPatch) rec.passedPatch = await this.fingerprintOf(repo, pr.number, pr.headSha);
    const approval = this.approved(repo.id, rec.prNumber);
    if (approval && approval.fingerprint === null && pr.headSha === rec.passedSha && rec.passedPatch) {
      approval.fingerprint = rec.passedPatch; // an approval from before fingerprints: these are the changes it is for
      this.save();
    }
    if (step.do === 'requeue') {
      // Commits since QA's sign-off. Main merged in (by the office or a developer) leaves the PR's own changes as they
      // were: the sign-off moves to the new head, with no QA round and nothing new for the manager.
      const now = rec.passedPatch ? await this.fingerprintOf(repo, pr.number, pr.headSha) : null;
      if (now && now === rec.passedPatch) {
        this.setQa(rec, { passedSha: pr.headSha, passedPatch: now, mergeNote: `${repo.defaultBranch} merged in; the changes are the same` });
        return this.advanceMerge(repo, rec, pr, held);
      }
      // The PR's own changes moved: QA tests them. An approval stays; the manager hears again only if QA reports a
      // business-level change (onQaFinished).
      this.setQa(rec, { status: 'queued', round: rec.round + 1, retests: rec.retests + 1, mergeNote: null, pendingSince: null });
      setTimeout(() => this.schedule(), 200);
      return false;
    }
    if (step.do === 'rerun') {
      // A red check may be a flake or an outage: re-run it once for this commit before a developer is sent to fix it.
      try {
        await this.backend.rerunFailedJobs(repo.fullName, step.runIds);
      } catch (err) {
        console.warn(`could not re-run the failed checks of ${repo.fullName}#${pr.number}`, err);
        return this.sendBack(repo, rec, step.reason, step.instructions, step.needsHuman);
      }
      this.setQa(rec, { rerunSha: pr.headSha, rerunAt: Date.now(), pendingSince: null, alerted: false, mergeNote: 're-running a failed check' });
      return false;
    }
    if (step.do === 'send-back') return this.sendBack(repo, rec, step.reason, step.instructions, step.needsHuman);
    if (step.do === 'wait') {
      if (step.alert) {
        this.postMessage('office', `⏳ PR #${pr.number} on ${repo.fullName} passed QA, but its checks (${pr.pendingChecks.join(', ')}) have been running for over ${CHECKS_ALERT_MS / 60_000} minutes. It merges as soon as they finish.`);
      }
      return step.note === undefined ? false : this.mergeNote(rec, step.note);
    }
    if (step.do === 'update-branch') {
      await this.updateMergeBranch(repo, rec, pr);
      return false;
    }
    if (step.do !== 'merge' || held) return false;
    this.mergeNote(rec, 'merging…');
    let error = '';
    for (const method of ['squash', 'merge', 'rebase'] as const) {
      try {
        await this.backend.mergePull(repo.fullName, pr.number, method, rec.passedSha ?? pr.headSha);
        error = '';
        break;
      } catch (err) {
        error = oneLine(err).replace(/^gh .*? failed: /, '');
        if (!/not allowed/i.test(error)) break; // only a merge method the repo turned off is worth another try
      }
    }
    if (error && /head (branch|commit)/i.test(error)) return this.mergeNote(rec, 'new commits arrived; QA checks them first'); // the next sync re-queues it
    if (error && NO_MERGE_RIGHTS.test(error)) return this.mergeDenied(repo, rec, pr, error);
    if (error) {
      rec.mergeRetryAt = Date.now() + MERGE_RETRY_MS;
      if (!rec.alerted) {
        rec.alerted = true;
        this.postMessage('office', `⚠️ PR #${pr.number} on ${repo.fullName} passed QA and its checks, but GitHub won't merge it: ${error}. The office retries every ${MERGE_RETRY_MS / 60_000} minutes; merge it yourself, or change the repo's merge rules, if it keeps failing.`);
      }
      return this.mergeNote(rec, `merge blocked: ${error}`);
    }
    if (this.state.mergeDenied.includes(repo.id)) this.state.mergeDenied = this.state.mergeDenied.filter((r) => r !== repo.id);
    this.toast('success', `🔀 Merged PR #${pr.number} into ${repo.defaultBranch}: ${pr.title}`);
    this.notifyMerge(repo, pr.number, pr.title);
    await this.closeResolvedIssues(repo, pr.number, pr);
    return true;
  }

  /**
   * GitHub refused the merge for lack of permission: the manager hears once per repo, plainly, instead of being asked
   * again. The office keeps the PR up to date and tries again now and then, so it merges once it may.
   */
  private mergeDenied(repo: PersistedRepo, rec: QaRecord, pr: PullInfo, error: string) {
    rec.mergeRetryAt = Date.now() + MERGE_RETRY_MS;
    if (!this.state.mergeDenied.includes(repo.id)) {
      this.state.mergeDenied.push(repo.id);
      this.save();
      const text = `🔒 The office may not merge on ${repo.fullName} (GitHub: ${error}). PR #${pr.number} (${pr.title}) is approved, up to date and green: merge it yourself, or give the office's GitHub account permission to merge. Your approvals there stand; you will not be asked about them again.`;
      this.postMessage('office', text);
      this.notifier.notify('needsHuman', `No merge permission on ${repo.fullName}`, text, `merge permission ${repo.fullName}`, pr.url);
    }
    return this.mergeNote(rec, 'approved and ready: the office has no permission to merge it');
  }

  /** Fresh check names come from details; keep run URLs from the listing only when it describes the same head. */
  private async mergeDetails(repo: PersistedRepo, number: number, listed?: PullInfo): Promise<PullInfo> {
    const details = await this.backend.prDetails(repo.fullName, number);
    return {
      isDraft: false, reviewDecision: null, createdAt: '', mergedAt: null, additions: 0, deletions: 0,
      ...listed, ...details,
      failedChecks: details.failedChecks.map((name) => ({ name, url: listed?.headSha === details.headSha ? listed.failedChecks.find((c) => c.name === name)?.url ?? null : null })),
    };
  }

  /**
   * Bring the base into a passed branch. Its sign-off moves to the new head when the PR's own changes are the same
   * (approval.ts); GitHub often finishes the update a little later, and the next look moves it then. CI still checks
   * the new head before the merge.
   */
  private async updateMergeBranch(repo: PersistedRepo, rec: QaRecord, pr: PullInfo) {
    this.mergeNote(rec, `updating the branch with ${repo.defaultBranch}`);
    const signed = rec.passedPatch ?? (await this.fingerprintOf(repo, pr.number, pr.headSha));
    if (signed && !rec.passedPatch && pr.headSha === rec.passedSha) rec.passedPatch = signed;
    await this.backend.updateBranch(repo.fullName, pr.number);
    const details = await this.backend.prDetails(repo.fullName, pr.number);
    if (details.headSha === rec.passedSha || !signed) return;
    if ((await this.fingerprintOf(repo, pr.number, details.headSha)) === signed) this.setQa(rec, { passedSha: details.headSha, passedPatch: signed });
  }

  /**
   * An explicit approval survives main moving, conflicts, running checks and a GitHub merge race. It is recorded by PR
   * number with the fingerprint of the PR's changes (approval.ts) before any work, so the normal merge gate can finish
   * later (even on a floor with automatic merging turned off). People's own branches keep the manager's existing
   * direct-merge action; the office never takes over their fixes.
   */
  private async approveMerge(repo: PersistedRepo, number: number, via: DecisionVia = 'room'): Promise<string | null> {
    const listed = this.repoRt.get(repo.id)?.pulls.find((p) => p.number === number);
    let pr = await this.mergeDetails(repo, number, listed);
    if (!pr.headRefName.startsWith('swarm/')) {
      await this.mergePull(repo.id, number);
      return null;
    }
    let step = approvedMergeStep(pr);
    if (step.do === 'details') {
      pr = await this.mergeDetails(repo, number, pr);
      step = approvedMergeStep(pr);
      if (step.do === 'details') step = { do: 'wait-checks' };
    }
    let rec = this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === number);
    if (!rec) {
      this.queueQa(repo, number, null, pr.closesIssues[0] ?? null);
      rec = this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === number)!;
    }
    const fingerprint = await this.fingerprintOf(repo, number, pr.headSha);
    this.recordDecision(repo, number, 'approve', fingerprint, pr.headSha, via);
    this.setQa(rec, { status: 'passed', heldFor: null, passedSha: pr.headSha, passedPatch: fingerprint, preQa: null, mergeRetryAt: null });
    try {
      if (step.do === 'merge') {
        await this.mergePull(repo.id, number);
        return null;
      }
      if (step.do === 'conflict') {
        this.sendBack(repo, rec, 'conflict', `It conflicts with ${repo.defaultBranch}.`, rec.mergeFixes >= MAX_MERGE_FIXES);
        return rec.status === 'needs-human'
          ? 'It still conflicts after the fix budget was used; your approval is saved while it waits for help.'
          : `It conflicts with ${repo.defaultBranch}, so a developer resolves that first; it merges by itself once the checks are green.`;
      }
      if (step.do === 'update-branch') {
        await this.updateMergeBranch(repo, rec, pr);
        return `Its branch is being brought up to date with ${repo.defaultBranch}; it merges by itself once the checks are green.`;
      }
      if (step.do === 'checks-failing') {
        await this.advanceMerge(repo, rec, pr);
        return 'Its checks are failing, so the office re-runs them or sends it to a developer; it merges by itself once they are green.';
      }
      this.mergeNote(rec, 'waiting for checks and mergeability');
      return 'It is waiting for checks and GitHub to confirm it can merge; it merges by itself once ready.';
    } catch (err) {
      const error = oneLine(err);
      if (NO_MERGE_RIGHTS.test(error)) {
        this.mergeDenied(repo, rec, pr, error);
        return 'The office has no permission to merge on this repo; your approval is saved, merge it yourself.';
      }
      this.setQa(rec, { mergeRetryAt: Date.now() + MERGE_RETRY_MS, mergeNote: `merge blocked: ${error}` });
      return 'GitHub could not finish the merge yet; your approval is saved and the office retries through the merge gate.';
    }
  }

  /**
   * After the office merges a PR: close the issues it resolves now rather than waiting for GitHub's "Closes #N" (which
   * lags, and never comes when the link wasn't recognised), so the scheduler doesn't hand them out again. Never throws.
   */
  private async closeResolvedIssues(repo: PersistedRepo, prNumber: number, pr: Pick<PullInfo, 'headRefName' | 'closesIssues'>) {
    const numbers = issuesResolvedBy(pr);
    const rt = this.repoRt.get(repo.id);
    if (rt && rt.issues.some((i) => numbers.includes(i.number))) {
      rt.issues = rt.issues.filter((i) => !numbers.includes(i.number));
      this.emitRepo(repo);
    }
    // A merge is the normal end: whoever only remembers the PR or its issues is cleared, and nobody's session stops.
    if (rt) {
      for (const n of numbers) rt.closedIssues.set(n, Date.now());
      this.learnPull(repo, { number: prNumber, headRefName: pr.headRefName, closesIssues: pr.closesIssues }, 'MERGED');
    }
    for (const n of numbers) {
      try {
        if ((await this.backend.issueState(repo.fullName, n)) !== 'OPEN') continue;
        await this.backend.closeIssue(repo.fullName, n, `Shipped in #${prNumber}`);
      } catch (err) {
        console.warn(`could not close ${repo.fullName}#${n} after merging #${prNumber}`, err);
      }
    }
  }

  /** Show where auto-merge stands on a PR's card. Doesn't count as a change to the record. */
  private mergeNote(rec: QaRecord, text: string | null) {
    if (rec.mergeNote !== text) {
      rec.mergeNote = text;
      this.broadcast({ type: 'qa', qa: this.qaView(rec) });
    }
    return false;
  }

  /** QA passed, but the PR can't merge as it is: a developer fixes it, and QA re-tests if the code changed. */
  private sendBack(repo: PersistedRepo, rec: QaRecord, reason: 'checks' | 'conflict', fixInstructions: string, needsHuman: boolean) {
    if (needsHuman && reason !== 'conflict') {
      this.stuck(rec, { mergeNote: null }, `it still fails its checks after ${MAX_MERGE_FIXES} fixes`);
      return false;
    }
    const lead = reason === 'conflict' && rec.mergeFixes >= MAX_MERGE_FIXES;
    const why = `it still conflicts with ${repo.defaultBranch} after ${MAX_MERGE_FIXES} fixes in a row`;
    this.setQa(rec, {
      status: 'failed', fixReason: reason, fixInstructions, mergeFixes: lead ? 0 : rec.mergeFixes + 1, mergeNote: null, pendingSince: null,
      ...(lead ? { stuckWhy: why, rebuildRetryAt: null } : {}),
    });
    if (lead && !this.leadJobFor(rec)) {
      this.postMessage('office', `PR #${rec.prNumber} still conflicts with ${repo.defaultBranch} after ${MAX_MERGE_FIXES} fixes in a row; the floor lead takes it over`);
      this.enqueueLead(repo, { kind: 'triage', prNumber: rec.prNumber, at: Date.now() });
    }
    setTimeout(() => this.schedule(), 200);
    return false;
  }

  /** Fast-forward the floor's main checkout (usually your own project folder) and report how it stands. */
  private async syncFolder(repo: PersistedRepo) {
    const rt = this.repoRt.get(repo.id);
    if (!rt || rt.cloneStatus !== 'ready') return rt?.folderSync ?? null;
    const own = this.backend.office.isOwnFolder(this.backend.mainDir(repo.fullName)); // updating the running office restarts it mid-work
    const sync = await this.backend.syncMain(repo.fullName, repo.defaultBranch, { touch: !own }).catch((err) => ({ status: `sync failed: ${oneLine(err)}`, behind: 0, updatable: false }));
    const status = sync?.status ?? null;
    if (own && sync) this.setOfficeBehind(sync.updatable ? sync.behind : 0);
    if (!this.repoRt.has(repo.id)) return null;
    const before = rt.folderSync;
    rt.folderSync = status;
    this.emitRepo(repo);
    if (status && status !== before) {
      const name = repo.localPath ? path.basename(repo.localPath) : repo.fullName;
      if (status.startsWith('updated')) this.toast('success', `📁 ${name}: ${status}`);
      else if (/behind|diverged|failed/.test(status)) this.toast('info', `📁 ${name} wasn't updated: ${status}`);
    }
    return status;
  }

  /** The manager's "Sync now". */
  async syncFolderNow(repoId: string) {
    return { folderSync: await this.syncFolder(this.repo(repoId)) };
  }

  /** Remove the floor's desks, desk folders and swarm/qa branches nobody uses any more; say so when something went. */
  private async sweepFloor(repoId: string) {
    const repo = this.state.repos.find((r) => r.id === repoId);
    const rt = this.repoRt.get(repoId);
    if (!repo || !rt || rt.cloneStatus !== 'ready') return;
    try {
      const pulls = rt.lastSync ? rt.pulls : await this.backend.listPulls(repo.fullName);
      const agents = this.state.agents.filter((a) => a.repoId === repo.id);
      const keep = {
        // Floor desks: the previews', and those of agents not on a machine yet. Old desks go once their agents moved.
        desks: [...agents.filter((a) => !a.machine).map((a) => this.agentSlug(a)), PREVIEW_SLUG, ...this.previews.prSlugs(repo)],
        branches: [...agents.flatMap((a) => (a.branch ? [a.branch] : [])), ...pulls.filter((p) => p.state === 'OPEN').map((p) => p.headRefName)],
      };
      const r = await this.backend.sweepDesks(repo.fullName, keep);
      for (const a of agents) if (a.machine) r.branches += await this.backend.machines.sweep(a.machine, repo.fullName, keep.branches).catch(() => 0);
      const desks = r.desks + r.folders;
      const saved = r.patches.length ? ` (${r.patches.length} patch${r.patches.length === 1 ? '' : 'es'} saved to ${path.dirname(r.patches[0])})` : '';
      console.log(`desk sweep ${repo.fullName}: ${desks} desks, ${r.branches} branches removed${saved}${r.skipped.length ? `, ${r.skipped.length} still in use` : ''}`);
      if (!desks && !r.branches) return;
      const removed = [desks && `${desks} old desk${desks === 1 ? '' : 's'}`, r.branches && `${r.branches} finished branch${r.branches === 1 ? '' : 'es'}`].filter(Boolean).join(' and ');
      const text = `🧹 ${repo.fullName.split('/')[1]}: removed ${removed}${saved}`;
      this.toast('info', text);
      this.postMessage('office', text);
    } catch (err) {
      console.warn(`desk sweep ${repo.fullName} failed: ${oneLine(err)}`);
    }
  }

  // ---------- the floor's app (preview monitor) ----------

  /** Run the floor's app from its preview worktree: the default branch, or an open PR. Replaces what it is running now. */
  async startPreview(id: string, pr?: number | null): Promise<PreviewView> {
    const repo = this.repo(id);
    return this.previews.start(repo, `${repo.fullName.split('/')[1]} app`, pr);
  }

  stopPreview(id: string): Promise<PreviewView> {
    return this.previews.stop(this.repo(id));
  }

  /** The PR theatre: run an open PR beside the floor's main preview (kept when it's already up, unless restart). */
  startPrPreview(id: string, pr: number, restart = false): Promise<PrPreviewView> {
    const repo = this.repo(id);
    return this.previews.startPr(repo, pr, `${repo.fullName.split('/')[1]} app`, restart);
  }

  stopPrPreview(id: string, pr: number): Promise<void> {
    return this.previews.stopPr(this.repo(id), pr);
  }

  /** An open app viewer's heartbeat: the PR preview it has on screen (null: none). */
  watchPreview(viewer: string, repoId: string | null, pr: number | null) {
    if (repoId) this.repo(repoId);
    this.previews.watch(viewer, repoId, pr);
  }

  /** The address of a sync proxy in front of the floor's app (pr null) or a PR preview, for compare mode's synced scrolling. */
  async previewSyncUrl(id: string, pr: number | null): Promise<{ url: string }> {
    return { url: await this.previews.syncUrl(this.repo(id), pr) };
  }

  /** One of QA's screenshots from a PR's latest round. */
  async qaShot(repoId: string, pr: number, index: number): Promise<{ data: Buffer; mime: string } | null> {
    const shot = this.state.qa.find((q) => q.repoId === repoId && q.prNumber === pr)?.shots?.[index];
    if (!shot) return null;
    const data = await readQaShot(qaShotsDir(QA_SHOTS_DIR, repoId, pr), index, shot.mime);
    return data && { data, mime: shot.mime };
  }

  /**
   * Server shutdown: stop every floor's app so nothing is left holding a preview port. Agents' CLIs keep working
   * through a restart (the terminal keeper holds them for the next start) and stop when the office quits.
   */
  async shutdown(restart = false): Promise<void> {
    this.kimai.stop();
    await this.writeState().catch((err) => console.warn('could not save the state', err));
    await this.journal.close().catch((err) => console.warn('could not write the journal', err));
    await this.backend.releaseClis(restart); // before the terminals are saved: whatever they print next waits in the keeper
    await this.saveTerminals(true);
    await this.previews.stopAll(this.state.repos);
  }

  private async cloneRepo(id: string) {
    const repo = this.state.repos.find((r) => r.id === id);
    const rt = this.repoRt.get(id);
    if (!repo || !rt || rt.cloneStatus === 'cloning') return;
    rt.cloneStatus = 'cloning';
    rt.cloneError = undefined;
    this.emitRepo(repo);
    try {
      await this.backend.ensureClone(repo.fullName);
      rt.cloneStatus = 'ready';
      void this.previews.refreshDefault(repo);
      void this.sweepFloor(id);
    } catch (err) {
      rt.cloneStatus = 'error';
      rt.cloneError = (err as Error).message;
      this.toast('error', `Could not clone ${repo.fullName}: ${rt.cloneError}`);
    }
    if (this.repoRt.has(id)) this.emitRepo(repo);
  }

  async syncRepo(id: string) {
    const repo = this.state.repos.find((r) => r.id === id);
    const rt = this.repoRt.get(id);
    if (!repo || !rt || rt.syncing) return;
    rt.syncing = true;
    try {
      const started = Date.now();
      const [issues, pulls] = await Promise.all([this.backend.listIssues(repo.fullName), this.backend.listPulls(repo.fullName)]);
      rt.issues = issues;
      rt.pulls = pulls;
      this.issueAges.learn(repo.id, issues);
      this.issueAges.stamp(repo.id, pulls);
      void this.lookUpIssueAges(repo);
      rt.lastSync = Date.now();
      rt.fetchedAt = started;
      rt.syncError = undefined;
      await this.askGitHub(repo, rt);
      if (!this.repoRt.has(id)) return; // disconnected meanwhile
      this.settleLearned(rt);
      this.ledgerPulls(repo, rt.pulls); // while the QA records still say who wrote what
      this.cleanUpClosed(repo);
      this.recordSync(repo, rt.pulls);
      this.reconcilePulls(repo, rt.pulls);
      // Something was merged since the last look (by the office or anyone else): bring the folder up to date.
      const newest = pulls.reduce<string | null>((m, p) => (p.mergedAt && (!m || p.mergedAt > m) ? p.mergedAt : m), null);
      if (newest !== rt.lastMergedAt) {
        rt.lastMergedAt = newest;
        void this.syncFolder(repo);
      }
      this.reconcileDecisionConflicts(repo);
      void this.advanceMerges(repo);
      this.emitDecisions();
      if (this.openDecisions().some((o) => !this.briefs.has(decisionKey(o)))) this.decisionTickSoon(); // a new card needs its brief
    } catch (err) {
      rt.syncError = (err as Error).message;
    } finally {
      rt.syncing = false;
    }
    if (this.repoRt.has(id)) this.emitRepo(repo);
  }

  /** When the issues behind the day's merges were filed, if the office never saw them open (e.g. after a restart). */
  private async lookUpIssueAges(repo: PersistedRepo) {
    const wanted = this.issueAges.wanted(repo.id, this.repoRt.get(repo.id)?.pulls ?? [], Date.now());
    if (!wanted.length) return;
    for (const n of wanted) this.issueAges.know(repo.id, n, (await this.backend.issueDetails(repo.fullName, n).catch(() => null))?.createdAt);
    const rt = this.repoRt.get(repo.id);
    if (!rt) return;
    this.issueAges.stamp(repo.id, rt.pulls);
    this.emitRepo(repo);
  }

  /** Tell the ledger what a sync saw: open PRs (and their checks), merges, and which PRs went away. */
  private ledgerPulls(repo: PersistedRepo, pulls: PullInfo[]) {
    const now = Date.now();
    for (const pr of pulls) {
      if (pr.state === 'OPEN') this.ledger({ kind: 'pr-open', repoId: repo.id, pr: pr.number, title: pr.title, author: this.prAuthor(repo, pr), checks: pr.checks, at: now });
      else if (pr.state === 'MERGED') {
        const at = pr.mergedAt ? Date.parse(pr.mergedAt) : now;
        this.ledger({ kind: 'merged', repoId: repo.id, repoName: repo.fullName, pr: pr.number, title: pr.title, author: this.prAuthor(repo, pr), at: Number.isFinite(at) ? Math.min(at, now) : now });
      }
    }
    this.ledger({ kind: 'listed', repoId: repo.id, numbers: pulls.map((p) => p.number), at: now });
  }

  /**
   * Every swarm PR goes through QA, including ones opened before QA existed or while the server was down. (Merged and
   * closed PRs leave QA, and agents who had them are cleared, in cleanUpClosed.)
   */
  private reconcilePulls(repo: PersistedRepo, pulls: PullInfo[]) {
    for (const pr of pulls) {
      if (pr.state !== 'OPEN' || pr.isDraft || !pr.headRefName.startsWith('swarm/')) continue;
      if (this.state.qa.some((q) => q.repoId === repo.id && q.prNumber === pr.number)) continue;
      const dev = this.state.agents.find((a) => a.repoId === repo.id && a.role !== 'ceo' && a.task !== 'qa' && (a.prNumber === pr.number || a.branch === pr.headRefName));
      this.queueQa(repo, pr.number, dev ?? null, pr.closesIssues[0] ?? null);
    }
    this.save();
  }

  async createIssue(repoId: string, title: string, body: string, assignTo?: string) {
    const repo = this.repo(repoId);
    if (!title.trim()) throw new HttpError(400, 'An issue needs a title');
    const number = await this.backend.createIssue(repo.fullName, title.trim(), body);
    await this.syncRepo(repo.id);
    this.toast('success', `Issue #${number} filed on ${repo.fullName}`);
    if (assignTo) await this.assign(assignTo, number);
    else setTimeout(() => this.schedule(), 200);
    return number;
  }

  async mergePull(repoId: string, number: number, method: 'squash' | 'merge' | 'rebase' = 'squash') {
    const repo = this.repo(repoId);
    const pr = this.repoRt.get(repo.id)?.pulls.find((p) => p.number === number) ?? (await this.backend.prDetails(repo.fullName, number));
    await this.backend.mergePull(repo.fullName, number, method);
    this.answered(repo.id, 'pr', number);
    this.toast('success', `Merged PR #${number} into ${repo.defaultBranch}`);
    this.notifyMerge(repo, number, pr.title);
    await this.closeResolvedIssues(repo, number, pr);
    await this.syncRepo(repo.id);
    setTimeout(() => this.schedule(), 200);
  }

  /** The manager's Close on a PR: closed on GitHub, and its QA, fix and anyone working on it stop now. */
  async closePull(repoId: string, number: number) {
    const repo = this.repo(repoId);
    const pr = this.repoRt.get(repo.id)?.pulls.find((p) => p.number === number) ?? (await this.backend.prDetails(repo.fullName, number).catch(() => null));
    await this.backend.closePull(repo.fullName, number);
    this.answered(repo.id, 'pr', number);
    this.learnPull(repo, { number, headRefName: pr?.headRefName ?? '', closesIssues: pr?.closesIssues ?? [] }, 'CLOSED');
    await this.syncRepo(repo.id);
  }

  /** The manager's Close on an issue: closed on GitHub as not planned, and whoever works on it stops now. */
  async closeIssueByManager(repoId: string, number: number, resolvedBy?: number) {
    const repo = this.repo(repoId);
    const rt = this.repoRt.get(repo.id);
    const state = rt?.issues.some((i) => i.number === number) ? 'OPEN' : await this.backend.issueState(repo.fullName, number).catch(() => null);
    checkCloseIssue({ floor: repo.floor, number, state, pulls: rt?.pulls ?? [] });
    const by = this.state.settings.managerName || 'the manager';
    // From the office doctor, for an issue a merged PR resolved: closed as completed, not as not planned.
    if (resolvedBy) await this.backend.closeIssue(repo.fullName, number, `Resolved by #${resolvedBy}; closed by ${by} from the cubefarm office.`, 'completed');
    else await this.backend.closeIssue(repo.fullName, number, `Closed as not planned by ${by} from the cubefarm office.`, 'not planned');
    this.toast('info', `Closed #${number} on ${repo.fullName}`);
    this.learnIssueClosed(repo, number);
    await this.syncRepo(repo.id);
  }

  // ---------- closed issues and PRs ----------

  /** The floor's issues and PRs as the office knows them now (closeCleanup.ts). */
  private floorState(rt: RepoRuntime): FloorState {
    return { fetchedAt: rt.fetchedAt ?? 0, openIssues: rt.issues.map((i) => i.number), pulls: rt.pulls, closedIssues: rt.closedIssues, closedPulls: rt.closedPulls };
  }

  /** The floor's agents whose work a closure can end. One whose stopped session is still ending is left to finish. */
  private holders(repo: PersistedRepo) {
    return this.state.agents.filter((a) => a.repoId === repo.id && !this.dropping.has(a.id));
  }

  /** Ask GitHub about the issues and PRs agents, QA records or holds hold that the last sync doesn't list. */
  private async askGitHub(repo: PersistedRepo, rt: RepoRuntime) {
    const held = this.state.held.filter((h) => h.repoId === repo.id).map((h) => h.issue);
    const ask = toAsk(this.holders(repo), this.state.qa.filter((q) => q.repoId === repo.id), held, this.floorState(rt), rt.openAt, Date.now());
    await Promise.all([
      ...ask.issues.map(async (n) => {
        const state = await this.backend.issueState(repo.fullName, n).catch(() => null);
        if (state === 'CLOSED') rt.closedIssues.set(n, Date.now());
        else if (state === 'OPEN') rt.openAt.set(`issue#${n}`, Date.now());
      }),
      ...ask.pulls.map(async (n) => {
        const pr = await this.backend.prDetails(repo.fullName, n).catch(() => null);
        if (pr?.state === 'OPEN') rt.openAt.set(`pr#${n}`, Date.now());
        else if (pr) {
          rt.closedPulls.set(n, { number: n, state: pr.state, headRefName: pr.headRefName, closesIssues: pr.closesIssues, at: Date.now() });
          this.holdIssues(repo, rt.closedPulls.get(n)!);
        }
      }),
    ]);
  }

  /** After a sync: forget closures it shows reopened, and keep what it lists in step with closures learned since it started. */
  private settleLearned(rt: RepoRuntime) {
    const gone = forgettable(this.floorState(rt), Date.now());
    for (const n of gone.issues) rt.closedIssues.delete(n);
    for (const n of gone.pulls) rt.closedPulls.delete(n);
    for (const [key, at] of rt.openAt) if (Date.now() - at > ASK_AGAIN_MS) rt.openAt.delete(key);
    const f = this.floorState(rt);
    rt.issues = rt.issues.filter((i) => issueOpen(i.number, f) !== false);
    rt.pulls = rt.pulls.map((p) => (p.state === 'OPEN' && pullNow(p.number, f)?.state === 'CLOSED' ? { ...p, state: 'CLOSED' as const } : p));
  }

  /** Stop and clear the work on the floor's closed issues and PRs (closeCleanup.ts). Returns the names of those it stopped. */
  private cleanUpClosed(repo: PersistedRepo): string[] {
    const rt = this.repoRt.get(repo.id);
    if (!rt) return [];
    const f = this.floorState(rt);
    const gone = this.state.held.filter((h) => h.repoId === repo.id && issueOpen(h.issue, f) === false);
    if (gone.length) {
      this.state.held = this.state.held.filter((h) => !gone.includes(h));
      this.emitRepo(repo);
    }
    const closures = closuresHeld(this.holders(repo), this.state.qa.filter((q) => q.repoId === repo.id), f);
    // PR previews of PRs that merged or closed stop too, held by anyone or not; what the office learned first counts.
    // Not before the first sync: an empty list would read as every PR gone.
    if (rt.lastSync) this.previews.pullsChanged(repo, [...rt.pulls.filter((p) => !rt.closedPulls.has(p.number)), ...rt.closedPulls.values()]);
    return closures.flatMap((c) => this.applyClosure(repo, c));
  }

  private applyClosure(repo: PersistedRepo, c: Closure): string[] {
    const plan = afterClose(c, this.holders(repo), this.state.qa.filter((q) => q.repoId === repo.id), BUSY);
    const agent = (id: string) => this.state.agents.find((a) => a.id === id)!;
    const why = closedWhy(c);
    const stopped = plan.stop.map(agent);
    for (const a of stopped) this.stopForClosure(a, why);
    for (const a of plan.clear.map(agent)) {
      const merged = c.kind === 'pr' && c.merged;
      if (a.task === 'qa') this.dropTask(a, null); // they only tested it
      else this.dropTask(a, merged ? `🎉 PR #${c.number} was merged. Ready for the next issue.` : `↺ ${why[0].toUpperCase()}${why.slice(1)}. Cleared desk.`, merged ? 'done' : 'system');
    }
    if (plan.dropQa) this.dropRecord(repo, c.number);
    if (stopped.length) this.postMessage('office', stoppedMessage(stopped.map((a) => a.name), c, repo.fullName));
    if (stopped.length || plan.clear.length || plan.dropQa) {
      this.save();
      setTimeout(() => this.schedule(), 200);
    }
    return stopped.map((a) => a.name);
  }

  /** End a session whose issue or PR closed, as ■ Stop does. Its desk is cleared once the session has ended. */
  private stopForClosure(a: PersistedAgent, why: string) {
    a.status = 'stopped';
    a.lastError = `Stopped: ${why}`;
    this.dropping.set(a.id, why);
    this.appendLog(a, [{ kind: 'system', text: `■ Stopped: ${why}.` }]);
    this.emitAgent(a);
    this.agentRt.get(a.id)?.session?.stop(); // no session yet (preparing): prepare() gives up and clears it
  }

  /** Clear the desk of an agent whose work closed, as ↺ Clear desk does. */
  private dropTask(a: PersistedAgent, text: string | null, kind: LogLine['kind'] = 'system') {
    this.dropping.delete(a.id);
    this.agentRt.get(a.id)?.terminal?.releaseIdle?.();
    this.clearTask(a);
    if (text) this.appendLog(a, [{ kind, text }]);
  }

  /** A task given up before its session started: one stopped because its issue or PR closed clears the desk now. */
  private abandoned(a: PersistedAgent): null {
    if (this.dropping.has(a.id)) this.dropTask(a, '↺ Cleared desk. Ready for new work.');
    return null;
  }

  /** A closed or merged PR leaves QA, so its QA or fix is never handed out again. */
  private dropRecord(repo: PersistedRepo, prNumber: number) {
    const rec = this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === prNumber);
    if (!rec) return;
    this.state.qa = this.state.qa.filter((q) => q !== rec);
    this.broadcast({ type: 'qaRemoved', repoId: repo.id, prNumber });
    void removeQaShots(qaShotsDir(QA_SHOTS_DIR, repo.id, prNumber)).catch(() => undefined);
    this.clearPrepStrikes(repo.id, prNumber);
    this.fixNudged.delete(`${repo.id}#${prNumber}`);
    this.prFilesSeen.delete(`${repo.id}#${prNumber}`);
    this.patchSeen.delete(`${repo.id}#${prNumber}`);
    this.dropDecision(repo.id, prNumber, 'it left QA (merged or closed)');
    this.save();
  }

  /** The office closed an issue, or found it closed: off the board, and its work cleaned up now. Returns who it stopped. */
  private learnIssueClosed(repo: PersistedRepo, n: number): string[] {
    const rt = this.repoRt.get(repo.id);
    if (!rt) return [];
    rt.closedIssues.set(n, Date.now());
    this.state.rebuilds = this.state.rebuilds.filter((r) => !(r.repoId === repo.id && r.issue === n));
    if (rt.issues.some((i) => i.number === n)) {
      rt.issues = rt.issues.filter((i) => i.number !== n);
      this.emitRepo(repo);
    }
    return this.cleanUpClosed(repo);
  }

  /**
   * The office closed or merged a PR, or found it so: its work is cleaned up now, not at the next sync. A closed PR's
   * issues wait for the manager, unless it was closed to be built again (rebuild). Returns who it stopped.
   */
  private learnPull(repo: PersistedRepo, pr: Omit<KnownPull, 'state'>, state: 'CLOSED' | 'MERGED', rebuild = false): string[] {
    const rt = this.repoRt.get(repo.id);
    if (!rt) return [];
    const known: LearnedPull = { number: pr.number, headRefName: pr.headRefName, closesIssues: pr.closesIssues, state, at: Date.now() };
    rt.closedPulls.set(pr.number, known);
    if (!rebuild) this.holdIssues(repo, known);
    if (state === 'CLOSED' && rt.pulls.some((p) => p.number === pr.number && p.state === 'OPEN')) {
      rt.pulls = rt.pulls.map((p) => (p.number === pr.number ? { ...p, state } : p));
      this.emitRepo(repo);
    }
    return this.cleanUpClosed(repo);
  }

  /** A closed PR's open issues wait for the manager instead of going back to auto-assign (toHold). */
  private holdIssues(repo: PersistedRepo, pr: KnownPull) {
    const rt = this.repoRt.get(repo.id);
    const add = rt ? toHold(pr, this.floorState(rt)).filter((n) => !this.isHeld(repo.id, n)) : [];
    if (!add.length) return;
    // A PR a decision brief parked (or the manager closed on a card with a brief) is the manager's call: it stays held.
    const parked = usableBrief(this.briefs.get(decisionKey({ repoId: repo.id, kind: 'pr', number: pr.number })) ?? null);
    this.state.held.push(...add.map((issue) => ({ repoId: repo.id, issue, pr: pr.number, since: Date.now(), parked })));
    if (!parked && this.leadOf(repo)) this.enqueueLead(repo, { kind: 'board', reasons: ['held'], at: Date.now() });
    this.emitRepo(repo);
    this.save();
  }

  private isHeld(repoId: string, n: number) {
    return this.state.held.some((h) => h.repoId === repoId && h.issue === n);
  }

  // ---------- agents ----------

  hireAgent(
    repoId: string,
    opts: {
      name?: string;
      model?: string;
      effort?: string;
      look?: string;
      cli?: string;
      appearance?: { color: string; hair: string; skin: string };
      /** Their id, when it's known before they're hired (a team change's): their look is seeded from it. */
      id?: string;
    },
  ) {
    const repo = this.repo(repoId);
    const here = this.state.agents.filter((a) => a.repoId === repo.id);
    const team = here.filter(isWorker); // the floor lead is extra to the team, but sits at a desk
    const max = this.state.settings.maxAgents;
    if (team.length >= max) throw new HttpError(409, `Floor ${repo.floor} already has ${team.length} agents, its most (${max}). Raise "Most agents per floor" in Settings to add more.`);
    const used = new Set(here.map((a) => a.desk));
    let desk = 0;
    while (used.has(desk)) desk++;
    // The team comes first: on a full floor the lead gives up its desk, and sits down again once one frees up.
    const lead = here.find((a) => a.role === 'lead');
    if (desk >= FLOOR_SEATS && lead && !BUSY.includes(lead.status)) {
      desk = lead.desk;
      this.removeLead(lead);
    }
    if (desk >= FLOOR_SEATS) throw new HttpError(409, `Floor ${repo.floor} has no free desk (${FLOOR_SEATS} desks)`);
    const name = opts.name?.trim().slice(0, 24) || this.freeName();
    const cli = isCli(opts.cli) ? opts.cli : '';
    if (cli && !this.cliReady(cli)) throw new HttpError(400, `${cliLabel(cli)} isn't installed on this computer.`);
    const id = opts.id && !this.state.agents.some((a) => a.id === opts.id) ? opts.id : crypto.randomUUID();
    const agent: PersistedAgent = {
      id,
      name,
      repoId: repo.id,
      role: 'agent',
      look: LOOKS.includes(opts.look as AgentLook) ? (opts.look as AgentLook) : lookFor(name),
      task: null,
      desk,
      color: opts.appearance?.color ?? pick(SHIRTS),
      hair: opts.appearance?.hair ?? pick(HAIR),
      skin: opts.appearance?.skin ?? pick(SKIN),
      style: null,
      model: opts.model ?? '',
      effort: EFFORTS.includes(opts.effort as EffortLevel) ? (opts.effort as EffortLevel) : '',
      cli,
      machine: machineName(id),
      status: 'idle',
      issueNumber: null,
      issueTitle: null,
      branch: null,
      prNumber: null,
      prUrl: null,
      startedAt: null,
      endedAt: null,
      costUsd: 0,
      turns: 0,
      sessionId: null,
      sessionCli: null,
      lastError: null,
      logTail: [],
    };
    this.state.agents.push(agent);
    applyLedger(this.state.progress, { kind: 'hired', agentId: agent.id, at: Date.now() });
    this.agentRt.set(agent.id, { log: [], session: null, currentTool: null, browserUrl: null, screenshot: null, shots: [], terminal: null });
    this.appendLog(agent, [{ kind: 'system', text: `👋 ${name} joined floor ${repo.floor} (${repo.fullName}).` }]);
    this.save();
    this.broadcast({ type: 'agent', agent: this.agentView(agent, false) });
    setTimeout(() => this.schedule(), 200);
    return this.agentView(agent, true);
  }

  /** Every floor has at least one agent. */
  private ensureAgent(repo: PersistedRepo) {
    if (this.state.agents.some((a) => a.repoId === repo.id && isWorker(a))) return;
    this.hireAgent(repo.id, {});
  }

  /** A name from the pool that no agent or waiting candidate has. */
  private freeName() {
    const taken = new Set([...this.state.agents.map((a) => a.name), ...this.state.requests.filter((r) => r.status === 'pending').map((r) => r.name)]);
    return NAMES.find((n) => !taken.has(n)) || `Agent ${this.state.agents.length + 1}`;
  }

  /** The coding agent is installed here (or the office hasn't looked yet: then the session says so if it isn't). */
  private cliReady(cli: AgentCli) {
    return !this.clis.length || this.clis.some((c) => c.id === cli && c.installed);
  }

  updateAgent(id: string, patch: { name?: string; model?: string; effort?: string; cli?: string; look?: string; color?: string; hair?: string; style?: unknown }) {
    const a = this.agent(id);
    if (patch.cli !== undefined && a.role !== 'ceo') {
      const cli = isCli(patch.cli) ? patch.cli : '';
      if (cli && !this.cliReady(cli)) throw new HttpError(400, `${cliLabel(cli)} isn't installed on this computer.`);
      a.cli = cli;
    }
    if (patch.name?.trim() && patch.name.trim() !== a.name) {
      a.name = patch.name.trim().slice(0, 24);
      a.look = lookFor(a.name);
    }
    if (LOOKS.includes(patch.look as AgentLook)) a.look = patch.look as AgentLook;
    if (patch.color && /^#[0-9a-f]{6}$/i.test(patch.color)) a.color = patch.color;
    if (patch.hair && /^#[0-9a-f]{6}$/i.test(patch.hair)) a.hair = patch.hair;
    if (patch.style !== undefined) a.style = cleanStyle(patch.style); // null: back to the seeded look
    if (patch.model !== undefined) a.model = String(patch.model).trim();
    if (patch.effort !== undefined) a.effort = EFFORTS.includes(patch.effort as EffortLevel) ? (patch.effort as EffortLevel) : '';
    this.save();
    this.emitAgent(a);
  }

  fireAgent(id: string, force = false) {
    const a = this.agent(id);
    if (a.role === 'ceo') throw new HttpError(409, `${a.name} runs the company and can't be let go.`);
    if (a.role === 'lead') throw new HttpError(409, `${a.name} is the floor lead: turn "Floor lead" off in the floor's settings instead.`);
    if (!force && this.state.agents.filter((x) => x.repoId === a.repoId && isWorker(x)).length <= 1) {
      throw new HttpError(409, `${a.name} is the only agent on this floor, and every floor keeps at least one.`);
    }
    for (const r of this.state.requests.filter((x) => x.kind === 'let-go' && x.agentId === id && x.status === 'pending')) {
      this.decide(r, { status: 'approved', note: 'They were let go directly.', decidedBy: 'manager' });
    }

    // A desk being set up for them notices and gives up (prepare() checks the status), rather than start a session.
    if (BUSY.includes(a.status)) a.status = 'stopped';
    this.agentRt.get(id)?.session?.stop();
    this.agentRt.get(id)?.terminal?.releaseIdle?.();
    this.agentRt.get(id)?.terminal?.dispose();
    void removeScreens(id);
    void fs.rm(terminalFile(id), { force: true }).catch(() => undefined);
    for (const q of this.state.qa) {
      if (q.qaAgentId === id && q.status === 'testing') this.setQa(q, { status: 'queued', qaAgentId: null });
      if (q.devAgentId === id) q.devAgentId = null;
      if (q.devAgentId === null && q.status === 'fixing') this.setQa(q, { status: 'failed' });
    }
    const repo = this.state.repos.find((r) => r.id === a.repoId);
    if (repo) {
      const slug = this.agentSlug(a);
      const main = this.backend.mainDir(repo.fullName); // now: a disconnect points the floor elsewhere before this runs
      void this.releaseDesk(a, repo)
        .then(() => (a.machine ? this.removeMachine(a.machine, a.name) : this.backend.removeDesk(repo.fullName, slug, main)))
        .catch(() => undefined)
        .then(() => this.sweepFloor(repo.id));
    }
    this.state.agents = this.state.agents.filter((x) => x.id !== id);
    applyLedger(this.state.progress, { kind: 'let-go', agentId: id });
    this.agentRt.delete(id);
    this.seenActivity.delete(id);
    this.shownActivity.delete(id);
    this.save();
    this.broadcast({ type: 'agentRemoved', agentId: id });
  }

  stopAgent(id: string) {
    const a = this.agent(id);
    if (!BUSY.includes(a.status)) return;
    a.status = 'stopped';
    a.lastError = 'Stopped by manager';
    this.appendLog(a, [{ kind: 'manager', text: '■ Manager stopped this session.' }]);
    this.agentRt.get(id)?.session?.stop();
    this.emitAgent(a);
    this.save();
  }

  /** An agent whose CLI kept working through the office's restart: the office follows its session again. */
  private reattachSession(a: PersistedAgent) {
    const repo = this.state.repos.find((r) => r.id === a.repoId);
    if (!repo) return;
    this.appendLog(a, [{ kind: 'system', text: '↻ The office restarted; their CLI kept working and the office is following it again.' }]);
    this.startAgentSession(a, repo, this.deskOf(a, repo), '', '', a.sessionId ?? undefined, undefined, 'reattach');
  }

  /** The manager pressed Esc in the agent's terminal and the CLI stopped its turn: a Stop that leaves the CLI to them. */
  private interrupted(a: PersistedAgent) {
    if (!BUSY.includes(a.status)) return;
    a.status = 'stopped';
    a.lastError = 'Interrupted in the terminal';
    this.appendLog(a, [{ kind: 'manager', text: '■ Interrupted in the terminal. Type there to carry on.' }]);
  }

  resetAgent(id: string) {
    const a = this.agent(id);
    if (BUSY.includes(a.status)) throw new HttpError(409, `${a.name} is busy; stop them first`);
    for (const q of this.state.qa) {
      if (q.qaAgentId === id && q.status === 'testing') this.setQa(q, { status: 'queued', qaAgentId: null });
      if (q.devAgentId === id && q.status === 'fixing') this.setQa(q, { status: 'failed' });
    }
    this.agentRt.get(id)?.terminal?.releaseIdle?.();
    this.clearTask(a);
    this.appendLog(a, [{ kind: 'system', text: '↺ Cleared desk. Ready for new work.' }]);
    this.save();
  }

  private issueTaken(repo: PersistedRepo, n: number) {
    return issueTaken(
      n,
      this.state.agents.filter((a) => a.repoId === repo.id),
      this.repoRt.get(repo.id)?.pulls ?? [],
      Date.now(),
    );
  }

  private ensureSlot() {
    if (this.slotsFull()) {
      throw new HttpError(429, `All ${this.state.settings.sessionLimit} session slots are busy. Raise or clear the session limit in the manager's console, or wait.`);
    }
  }

  /** `waitForDeps`: refuse an issue that still waits for open ones (a sticky carried to a desk; the console may override). */
  async assign(agentId: string, issueNumber: number, note?: string, waitForDeps = false) {
    const a = this.agent(agentId);
    const repo = this.repo(a.repoId);
    if (a.role === 'ceo') throw new HttpError(400, `${a.name} runs the company; give issues to the agents on the floors.`);
    if (a.role === 'lead') throw new HttpError(400, `${a.name} is the floor lead: they triage stuck PRs, so give issues to the team.`);
    if (BUSY.includes(a.status)) throw new HttpError(409, `${a.name} is busy: ${this.agentDoing(a)}`);
    this.ensureSlot();
    const issues = this.repoRt.get(repo.id)?.issues ?? [];
    const issue = issues.find((i) => i.number === issueNumber);
    if (!issue) throw new HttpError(404, `Issue #${issueNumber} is not open on ${repo.fullName}`);
    const waits = waitForDeps ? blockers(issue.body, new Set(issues.map((i) => i.number))) : [];
    if (waits.length) throw new HttpError(409, waitsMessage(issueNumber, waits));
    const holder = this.state.agents.find((x) => x.id !== a.id && x.repoId === repo.id && x.issueNumber === issueNumber && BUSY.includes(x.status));
    if (holder) throw new HttpError(409, `${holder.name} is already working on #${issueNumber}`);
    if (this.isHeld(repo.id, issueNumber)) {
      // Assigned by hand: its wait after its PR closed is over.
      this.state.held = this.state.held.filter((h) => !(h.repoId === repo.id && h.issue === issueNumber));
      this.emitRepo(repo);
    }
    void this.runTask(a, repo, issue, note);
    return this.agentView(a, false);
  }

  private port(a: PersistedAgent) {
    return 5200 + (parseInt(a.id.slice(0, 4), 16) % 700);
  }

  private linkedRepos(repo: PersistedRepo) {
    return repo.links.map((id) => this.state.repos.find((r) => r.id === id)).filter((r): r is PersistedRepo => !!r);
  }

  /**
   * How an agent's next session runs: the CLI in their terminal (the terminal runtime), or Claude Code through the
   * SDK. A session can only be resumed by the CLI that made it, so a follow-up stays with that CLI.
   */
  private sessionRuntime(a: PersistedAgent, resume?: string): { terminal?: AgentTerminal; cli?: AgentCli; label?: string; resumeSessionId?: string } {
    const inTerminal = this.state.settings.runtime === 'terminal' && this.backend.terminals;
    let cli: AgentCli = isWorker(a) ? a.cli || this.state.settings.defaultCli : 'claude';
    if (resume && a.sessionCli && a.sessionCli !== cli) {
      if (inTerminal) cli = a.sessionCli;
      else if (a.sessionCli !== 'claude') resume = undefined;
    }
    if (!inTerminal) return { resumeSessionId: resume };
    const what = !isWorker(a) ? a.issueTitle : a.task === 'qa' ? `QA · PR #${a.prNumber}` : a.task === 'fix' ? `fixing PR #${a.prNumber}` : a.issueNumber ? `#${a.issueNumber} ${a.issueTitle ?? ''}` : null;
    return { terminal: this.terminalFor(a), cli, label: `${a.name}${what ? ` · ${what}` : ''}`.slice(0, 80).trim(), resumeSessionId: resume };
  }

  /** The model to ask for (the Agent SDK runs Claude Code). '' lets another coding agent use its own default. */
  private modelFor(a: PersistedAgent, cli: AgentCli | undefined) {
    return effectiveModel(a.model, cli ?? 'claude', this.state.settings, DEFAULT_MODEL);
  }

  // ---------- terminals ----------

  private async loadTerminal(agentId: string): Promise<AgentTerminal | null> {
    if (!(await fs.stat(terminalFile(agentId)).catch(() => null))) return null;
    const t = this.newTerminal(agentId);
    await t.load(terminalFile(agentId));
    return t;
  }

  /** The agent's terminal, made the first time they run in the terminal runtime. */
  private terminalFor(a: PersistedAgent): AgentTerminal {
    const rt = this.agentRt.get(a.id)!;
    rt.terminal ??= this.newTerminal(a.id);
    return rt.terminal;
  }

  private newTerminal(agentId: string) {
    const t = new AgentTerminal();
    // Typed at a CLI waiting at its prompt after its task: a follow-up, which starts synchronously when it can.
    t.onIdlePrompt = (text) => {
      void this.message(agentId, text, true).catch(() => undefined);
      return !!this.agentRt.get(agentId)?.session;
    };
    return t;
  }

  private async saveTerminals(all = false) {
    for (const [id, rt] of this.agentRt) {
      if (rt.terminal && (all || rt.terminal.dirty)) await rt.terminal.save(terminalFile(id)).catch((err) => console.warn('could not save a terminal', err));
    }
  }

  /** A browser opened an agent's terminal (/ws/term?agent=<id>). */
  attachTerminal(agentId: string, ws: WebSocket) {
    const t = this.agentRt.get(agentId)?.terminal;
    if (!t) return ws.close(4404, 'That agent has no terminal');
    t.attach(ws);
  }

  private buildSystemAppend(a: PersistedAgent, repo: PersistedRepo, cwd: string, branch: string, fixing?: { pr: number; headRef: string }, deps?: DepsOutcome) {
    return devSystemPrompt({ agent: a, repo, port: this.port(a), cwd, branch, linked: this.linkedDirs(repo), fixing, depsLine: depsPromptLine(deps) });
  }

  private linkedDirs(repo: PersistedRepo) {
    return this.linkedRepos(repo).map((r) => ({ fullName: r.fullName, dir: this.backend.mainDir(r.fullName) }));
  }

  /** What an agent is told on a task, previewed with placeholders for the task's details. */
  agentPrompt(id: string): AgentPromptView {
    const a = this.agent(id);
    if (a.role === 'ceo') return ceoPromptPreview(ceoSystemPrompt(this.ceoPromptInput(a)));
    if (a.role === 'lead') {
      const repo = this.repo(a.repoId);
      const text = leadSystemPrompt({ name: a.name, floor: repo.floor, fullName: repo.fullName, company: this.state.settings.companyName, notesFile: path.join(LEADS_DIR, '<floor>', 'NOTES.md') });
      return { kind: 'lead' as const, parts: [{ label: 'Floor lead', text }] };
    }
    const repo = this.repo(a.repoId);
    return agentPromptPreview({ agent: a, repo, port: this.port(a), slug: slugify(a.name), linked: this.linkedDirs(repo) });
  }

  private beginTask(a: PersistedAgent, patch: Partial<PersistedAgent>, banner: string, preparing: string) {
    const rt = this.agentRt.get(a.id)!;
    this.dropping.delete(a.id);
    Object.assign(a, {
      status: 'preparing' as AgentStatus,
      startedAt: Date.now(),
      endedAt: null,
      costUsd: 0,
      turns: 0,
      lastError: null,
      ...patch,
    });
    rt.screenshot = null;
    rt.browserUrl = null;
    rt.shots = [];
    void removeScreens(a.id);
    this.appendLog(a, [
      { kind: 'system', text: '' },
      { kind: 'system', text: `━━━ ${banner} ━━━` },
      { kind: 'system', text: preparing },
    ]);
    this.emitAgent(a);
    this.save();
  }

  /** job: the PR fix or QA run this desk is for; if the desk can't be set up, the PR pays for it, not the agent. */
  private async prepare(a: PersistedAgent, repo: PersistedRepo, base: { pr?: number }, branch: string, job?: PrepJob): Promise<{ cwd: string; deps: DepsOutcome } | null> {
    try {
      if (this.repoRt.get(repo.id)?.cloneStatus !== 'ready') await this.cloneRepo(repo.id);
      const note = (text: string) => this.appendLog(a, [{ kind: 'system', text }]);
      const cwd = await setUpDesk(this.agentRt.get(a.id)?.terminal, {
        release: () => this.releaseDesk(a, repo),
        prepare: () => this.backend.machines.prepareDesk(this.machineOf(a), repo.fullName, { defaultBranch: repo.defaultBranch, pr: base.pr }, branch, note),
      });
      this.deskAlerts.delete(a.id);
      if (job) this.prepStrikes.delete(prepKey(repo.id, job.rec.prNumber, job.task));
      if (a.status !== 'preparing') return this.abandoned(a); // stopped or fired while preparing, or its issue or PR closed
      // Outside the repo's git lock, so other desks keep checking out meanwhile. A failed install never fails the task.
      const deps = await this.installDeps(a, cwd);
      return a.status === 'preparing' ? { cwd, deps } : this.abandoned(a);
    } catch (err) {
      if (a.status !== 'preparing') return this.abandoned(a);
      if (job) {
        this.jobDeskFailed(a, repo, job, (err as Error).message);
        return null;
      }
      a.status = 'error';
      a.endedAt = Date.now();
      a.lastError = (err as Error).message;
      this.appendLog(a, [{ kind: 'error', text: `✗ ${a.lastError}` }]);
      if (this.deskAlerts.get(a.id) !== a.lastError) {
        // Once per agent and error: retries that fail the same way don't ring the phone again.
        this.deskAlerts.set(a.id, a.lastError);
        this.postMessage('office', `⚠️ ${a.name}'s desk couldn't be set up: ${a.lastError.slice(0, 240)}`);
      }
      this.emitAgent(a);
      this.save();
      return null;
    }
  }

  /**
   * A desk couldn't be set up for a PR's fix or QA run (#199). Nothing ran, so the agent is free again at once. The PR
   * is handed out again; after repeated failures it sits out a while (one phone message), and in time needs the manager.
   */
  private jobDeskFailed(a: PersistedAgent, repo: PersistedRepo, job: PrepJob, error: string) {
    const { rec, task } = job;
    this.appendLog(a, [
      { kind: 'error', text: `✗ ${error}` },
      { kind: 'system', text: `Nothing ran, so ${a.name} is free for other work.` },
    ]);
    this.clearTask(a);
    this.save();
    if (!this.state.qa.includes(rec)) return;
    const key = prepKey(repo.id, rec.prNumber, task);
    const step = prepFailure(this.prepStrikes.get(key), rec.sessionFailures, task === 'fix' ? MAX_FIX_FAILURES : MAX_QA_FAILURES, Date.now());
    this.prepStrikes.set(key, step.strikes);
    const needsHuman = step.next === 'needs-human';
    const patch: Partial<QaRecord> = {
      ...(task === 'fix' ? { status: needsHuman ? 'needs-human' : 'failed', devAgentId: job.author } : { status: needsHuman ? 'needs-human' : 'queued', qaAgentId: null }),
      sessionFailures: step.sessionFailures,
    };
    // A desk that won't set up is technical: the floor lead triages it (often a retry clears it), then the office rebuilds.
    if (needsHuman) this.stuck(rec, { ...patch, mergeNote: "its desk couldn't be set up" }, "its desk couldn't be set up");
    else this.setQa(rec, patch);
    if (step.next === 'retry') return;
    const what = task === 'fix' ? 'fix' : 'QA run';
    const why = `desks couldn't be set up for its ${what} twice in a row: ${error.slice(0, 240)}`;
    this.postMessage(
      'office',
      needsHuman
        ? `⚠️ PR #${rec.prNumber} on ${repo.fullName} is stuck: ${why}. The office handles it: the CEO looks first, then it is rebuilt if need be.`
        : `⚠️ PR #${rec.prNumber} on ${repo.fullName} waits ${Math.round(PREP_HOLD_MS / 60_000)} minutes before anyone tries its ${what} again: ${why}`,
    );
  }

  private clearPrepStrikes(repoId: string, prNumber: number) {
    for (const task of ['fix', 'qa'] as const) this.prepStrikes.delete(prepKey(repoId, prNumber, task));
  }

  /** The desk's dependencies, shown on the agent's card ("Installing dependencies") while npm runs. */
  private async installDeps(a: PersistedAgent, cwd: string): Promise<DepsOutcome> {
    const rt = this.agentRt.get(a.id);
    try {
      return await this.backend.installDeps(cwd, {
        log: (lines) => this.appendLog(a, lines.map((text) => ({ kind: text.startsWith('⚠') ? 'error' : 'system', text }))),
        installing: () => {
          if (!rt) return;
          rt.currentTool = INSTALL_STEP;
          this.emitAgent(a);
        },
      });
    } finally {
      if (rt?.currentTool === INSTALL_STEP) {
        rt.currentTool = null;
        this.emitAgent(a);
      }
    }
  }

  private async runTask(a: PersistedAgent, repo: PersistedRepo, issue: IssueInfo, note?: string) {
    const rebuilt = this.state.rebuilds.find((r) => r.repoId === repo.id && r.issue === issue.number);
    const branch = devBranch(issue.number, rebuildSlug(slugify(a.name), rebuilt?.count ?? 0));
    this.beginTask(
      a,
      { task: 'issue', issueNumber: issue.number, issueTitle: issue.title, branch, prNumber: null, prUrl: null, sessionId: null },
      `Issue #${issue.number}: ${issue.title}`,
      `Preparing worktree on ${branch}…`,
    );
    // GitHub's word, not the last sync's: an issue closed since then isn't started.
    const live = await this.backend.issueState(repo.fullName, issue.number).catch(() => null);
    if (a.status !== 'preparing') return void this.abandoned(a);
    const rt = this.repoRt.get(repo.id);
    if (rt && !stillOpen({ kind: 'issue', number: issue.number }, this.floorState(rt), live)) {
      this.appendLog(a, [{ kind: 'system', text: `Issue #${issue.number} is closed; nothing to do.` }]);
      this.clearTask(a);
      this.learnIssueClosed(repo, issue.number);
      return;
    }
    const desk = await this.prepare(a, repo, {}, branch);
    if (!desk) return;
    const { cwd } = desk;

    const prompt = [
      `Please resolve GitHub issue #${issue.number}: ${issue.title}`,
      `URL: ${issue.url}`,
      issue.labels.length ? `Labels: ${issue.labels.join(', ')}` : '',
      '',
      issue.body?.trim() || '(The issue has no description.)',
      rebuilt ? `\n${rebuildNote({ pr: rebuilt.pr, branch: rebuilt.branch, base: repo.defaultBranch })}` : '',
      note ? `\nNote from the manager: ${note}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    this.startAgentSession(a, repo, cwd, prompt, this.buildSystemAppend(a, repo, cwd, branch, undefined, desk.deps));
  }

  private startAgentSession(
    a: PersistedAgent,
    repo: PersistedRepo,
    cwd: string,
    prompt: string,
    systemAppend: string,
    resumeSessionId?: string,
    outputSchema?: Record<string, unknown>,
    /** typed: the manager typed the prompt at the CLI; reattach: follow the CLI that kept working through a restart. */
    mode: 'typed' | 'reattach' | null = null,
  ) {
    const rt = this.agentRt.get(a.id);
    if (!rt || !this.state.agents.includes(a)) return; // let go meanwhile
    // A session started in a folder that's gone dies at once (Windows exit 267): set the desk up again first.
    if (sessionStart(this.backend.deskExists(cwd), mode) === 'prepare') {
      const machine = a.machine;
      // An agent who moved to their machine meanwhile can't resume a session from their old desk (machineOf).
      void this.restoreDesk(a, repo).then((dir) => dir && this.startAgentSession(a, repo, dir, prompt, systemAppend, a.machine === machine ? resumeSessionId : undefined, outputSchema, mode));
      return;
    }
    a.status = 'working';
    this.activity.set(a.id, Date.now());
    this.toolSeen.delete(a.id);
    const how = this.sessionRuntime(a, resumeSessionId);
    this.emitAgent(a);
    const active = (entries: LogEntry[]) => {
      if (entries.some((e) => e.kind !== 'manager')) this.activity.set(a.id, Date.now());
    };
    rt.sessionModel = this.modelFor(a, how.cli);
    rt.session = this.backend.startSession(
      {
        cwd,
        prompt,
        systemAppend,
        model: rt.sessionModel,
        effort: a.effort || this.state.settings.defaultEffort,
        browserTesting: repo.browserTesting,
        additionalDirectories: this.linkedRepos(repo).map((r) => this.backend.mainDir(r.fullName)),
        role: a.role,
        task: a.task,
        env: this.machineEnv(a),
        outputSchema,
        // An agent's CLI stays at its prompt after building or fixing, for the manager and for follow-ups; after QA it
        // closes, so the next QA run of that PR is a fresh session.
        keepAlive: a.task !== 'qa',
        typed: mode === 'typed',
        reattach: mode === 'reattach',
        agentId: a.id,
        ...how,
      },
      {
        log: (entries) => {
          active(entries);
          this.appendLog(a, entries);
        },
        tool: (name) => {
          this.activity.set(a.id, Date.now());
          if (name) this.toolSeen.add(a.id);
          if (rt.currentTool === name) return;
          rt.currentTool = name;
          this.emitAgent(a);
        },
        sessionId: (id) => {
          a.sessionId = id;
          a.sessionCli = id ? (how.cli ?? 'claude') : null;
        },
        browserUrl: (url) => {
          rt.browserUrl = url;
          this.emitAgent(a);
        },
        screenshot: (data, mime) => {
          const at = Date.now();
          rt.screenshot = { data, mime, at };
          rt.shots.push({ data, mime, url: rt.browserUrl, at });
          if (rt.shots.length > 12) rt.shots.shift();
          this.broadcast({ type: 'screen', agentId: a.id, url: rt.browserUrl, at });
          void removeScreens(a.id)
            .then(() => fs.mkdir(SCREENS_DIR, { recursive: true }))
            .then(() => fs.writeFile(screenFile(a.id, mime), data))
            .catch((err) => console.warn('could not save screenshot', err));
        },
        limited: (at) => this.limitedSession(a, at),
        usageWarning: (info) => this.paceForWarning(info),
        finished: (result) => void this.onFinished(a, repo, result),
      },
    );
  }

  private async onFinished(a: PersistedAgent, repo: PersistedRepo, result: SessionResult) {
    const rt = this.agentRt.get(a.id);
    if (!rt || !this.state.agents.includes(a)) return; // fired
    if (this.officeUpdate.handedOver) return; // stopped for the office's update: recovered like after a restart
    if (this.silenced.delete(a.id)) return; // the demo's pretend restart cut it off: reconciled like after a real one
    rt.session = null;
    rt.currentTool = null;
    a.endedAt = Date.now();
    a.costUsd += result.costUsd;
    a.turns += result.turns;
    recordCost(this.state.ops, repo.id, result.costUsd, a.endedAt);
    this.logWork(a, repo.id, a.task ?? 'issue', a.endedAt, result);
    this.ledger({ kind: 'session', agentId: a.id, key: `${a.id}:${a.startedAt}:${a.endedAt}`, costUsd: result.costUsd, turns: result.turns }, false); // emitted below
    // Dev servers the agent forgot to stop would otherwise keep its port and lock its desk folder.
    void this.releaseDesk(a, repo).catch(() => undefined);
    if (result.interrupted) this.interrupted(a);

    if (this.dropping.has(a.id)) this.dropTask(a, '↺ Cleared desk. Ready for new work.'); // stopped: its issue or PR closed
    else if (a.task === 'qa') await this.onQaFinished(a, repo, result);
    else if (a.task === 'fix') await this.onFixFinished(a, repo, result);
    else await this.onIssueFinished(a, repo, result);

    this.emitAgent(a);
    this.save();
    this.applyTeamChanges();
    void this.syncRepo(repo.id);
    setTimeout(() => this.schedule(), 500);
  }

  // ---------- time tracking ----------

  /**
   * The session that just ended (or was cut off at `end`), as time tracking records it. `result` gives its tokens and
   * cost, the same cost the ledger records; a cut-off session has no result, so it shows neither.
   */
  private workSession(a: PersistedAgent, repoId: string | null, work: WorkSession['work'], end: number, cutOff = false, result?: SessionResult): WorkSession | null {
    if (!a.startedAt) return null;
    const repo = repoId ? this.state.repos.find((r) => r.id === repoId) : undefined;
    return {
      key: `${a.id}:${a.startedAt}`,
      agentId: a.id,
      agentName: a.name,
      repoId: repo?.id ?? null,
      repo: repo?.fullName ?? '',
      work,
      issue: work === 'planning' ? null : a.issueNumber,
      pr: work === 'planning' ? null : a.prNumber,
      title: a.issueTitle,
      model: this.agentRt.get(a.id)?.sessionModel ?? a.model,
      cli: a.sessionCli ?? 'claude',
      begin: a.startedAt,
      end,
      ...(cutOff ? { cutOff } : {}),
      ...(result?.tokens ? { tokens: result.tokens } : {}),
      ...(result && result.costUsd > 0 ? { costUsd: result.costUsd } : {}),
    };
  }

  private logWork(a: PersistedAgent, repoId: string | null, work: WorkSession['work'], end: number, result?: SessionResult) {
    const s = this.workSession(a, repoId, work, end, false, result);
    if (!s) return;
    // Claude in the terminal reports no tokens: they're read from its transcript, briefly, before the entry is built.
    if (s.tokens || !result?.transcript || this.state.settings.kimai.mode === 'off') return this.kimai.record(s);
    const timeout = new Promise<undefined>((done) => setTimeout(done, TRANSCRIPT_READ_MS));
    void Promise.race([sessionTranscriptTokens(result.transcript, s.begin, s.end), timeout])
      .catch(() => undefined)
      .then((tokens) => this.kimai.record(tokens ? { ...s, tokens } : s));
  }

  /** A worker's session the restart cut off: logged up to the office's last state write, or shown as not logged. */
  private logCutOff(a: PersistedAgent, cutOffAt: number) {
    if (!isWorker(a) || !a.task) return;
    const s = this.workSession(a, a.repoId, a.task, cutOffAt, true);
    if (!s) return;
    if (cutOffAt > s.begin) this.kimai.record(s);
    else this.kimai.notLogged(s, 'Not logged: an office restart cut this session off and its end time is unknown.');
  }

  /** Claude turned this agent's session away for the usage limit: the office pauses, and the wait isn't working time. */
  private limitedSession(a: PersistedAgent, resetsAt: number | null) {
    this.pauseForLimit(resetsAt);
    this.kimai.limitWait(a.id, Date.now(), resetsAt ?? Date.now() + LIMIT_PAUSE_MS);
  }

  private minutes(a: PersistedAgent) {
    return a.startedAt && a.endedAt ? Math.max(1, Math.round((a.endedAt - a.startedAt) / 60000)) : 0;
  }

  private fail(a: PersistedAgent, result: SessionResult, what: string) {
    a.status = 'error';
    a.lastError = result.errors.join('; ') || 'Session failed';
    this.appendLog(a, [{ kind: 'error', text: `✗ ${a.lastError}` }]);
    this.toast('error', `${a.name} hit a problem on ${what}: ${a.lastError.slice(0, 120)}`);
  }

  private async onIssueFinished(a: PersistedAgent, repo: PersistedRepo, result: SessionResult) {
    const escaped = repo.fullName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = result.text.match(new RegExp(`https://github\\.com/${escaped}/pull/(\\d+)`, 'i'));
    if (m) {
      a.prNumber = Number(m[1]);
      a.prUrl = m[0];
    } else if (a.branch) {
      const pr = await this.backend.prForBranch(repo.fullName, a.branch).catch(() => null);
      if (pr) {
        a.prNumber = pr.number;
        a.prUrl = pr.url;
      }
    }

    if (a.status === 'stopped') return; // the manager already logged the stop
    if (!result.ok) {
      this.issueFailed(repo, a.issueNumber);
      return this.fail(a, result, `#${a.issueNumber}`);
    }
    this.issueFailures.delete(`${repo.id}#${a.issueNumber}`);
    a.status = 'done';
    if (a.prNumber) this.ledger({ kind: 'opened', repoId: repo.id, pr: a.prNumber, title: a.issueTitle ?? '', author: a.id, at: Date.now() }, false);
    this.appendLog(a, [{ kind: 'done', text: `✔ Finished in ${this.minutes(a)}m · ${a.turns} turns${a.prNumber ? ` · PR #${a.prNumber}` : ' · no PR found'}` }]);
    const failedEarly = a.prNumber ? this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === a.prNumber && q.status === 'failed') : undefined;
    if (failedEarly) {
      // QA failed the PR while this session was still going (#199): the fix was kept for them, and resumes this session.
      this.setQa(failedEarly, { devAgentId: a.id, devSessionId: a.sessionId ?? failedEarly.devSessionId });
      this.appendLog(a, [{ kind: 'system', text: `📨 QA already failed PR #${a.prNumber}; fixing it is next.` }]);
    } else if (a.prNumber) {
      this.queueQa(repo, a.prNumber, a, a.issueNumber);
      this.appendLog(a, [{ kind: 'system', text: `📨 Handed PR #${a.prNumber} to QA.` }]);
      this.toast('success', `${a.name} opened PR #${a.prNumber} for #${a.issueNumber}; it's off to QA`);
    } else {
      this.noPullRequest(a, repo);
    }
  }

  /**
   * An issue session ended without a PR, which would leave the issue "taken" with nobody on it. The same developer,
   * who has the context and the worktree, is asked once to finish; after that the issue goes back on the board.
   */
  private noPullRequest(a: PersistedAgent, repo: PersistedRepo) {
    const key = `${repo.id}#${a.issueNumber}`;
    if (this.nudged.has(key)) return this.releaseIssue(a, repo);
    this.nudged.add(key);
    // message() starts the session before its first await, so the scheduler can't hand this developer other work first.
    void this.message(
      a.id,
      `You finished without opening a pull request for #${a.issueNumber}. Finish the remaining steps now: commit, push your branch and open the PR with "Closes #${a.issueNumber}". If the issue can't be done, open a draft PR that explains why.`,
    ).catch(() => this.releaseIssue(a, repo));
  }

  private releaseIssue(a: PersistedAgent, repo: PersistedRepo) {
    const n = a.issueNumber;
    this.clearTask(a);
    this.postMessage('office', `⚠️ ${a.name} finished #${n} on ${repo.fullName} without opening a pull request, so it's back on the board for anyone.`);
  }

  // ---------- QA ----------

  private queueQa(repo: PersistedRepo, prNumber: number, dev: PersistedAgent | null, issueNumber: number | null) {
    const rt = this.repoRt.get(repo.id);
    if (rt && !stillOpen({ kind: 'pr', number: prNumber }, this.floorState(rt))) return; // it closed: QA has nothing to test
    let rec = this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === prNumber);
    if (rec) {
      if (rec.status === 'testing') return;
      this.setQa(rec, { status: 'queued', devAgentId: dev?.id ?? rec.devAgentId, devSessionId: dev?.sessionId ?? rec.devSessionId });
    } else {
      rec = {
        repoId: repo.id,
        prNumber,
        status: 'queued',
        round: 1,
        devAgentId: dev?.id ?? null,
        qaAgentId: null,
        summary: null,
        checks: [],
        commentUrl: null,
        updatedAt: Date.now(),
        issueNumber,
        devSessionId: dev && dev.prNumber === prNumber ? dev.sessionId : null,
        fixInstructions: null,
        sessionFailures: 0,
        mergeNote: null,
        testedSha: null,
        passedSha: null,
        fixReason: null,
        mergeFixes: 0,
        retests: 0,
        pendingSince: null,
        mergeRetryAt: null,
        alerted: false,
        preQa: null,
        noChangeSha: null,
        rerunSha: null,
        rerunAt: null,
        qaChecks: null,
        stuckWhy: null,
        triages: 0,
        rebuildRetryAt: null,
        escalated: false,
        parkBy: null,
        parked: false,
      };
      this.state.qa.push(rec);
      this.setQa(rec, {});
    }
    setTimeout(() => this.schedule(), 200);
  }

  /** An explicit manager retry grants a fresh merge-fix budget; automatic recovery keeps its existing count. */
  resetManagerFixBudget(repoId: string, prNumber: number) {
    const rec = this.state.qa.find((q) => q.repoId === repoId && q.prNumber === prNumber);
    if (rec) this.setQa(rec, { mergeFixes: 0 });
  }

  /** Manager's "send to QA" for any open PR (including ones opened by people); with `agentId`, that free agent tests it now. */
  async sendToQa(repoId: string, prNumber: number, agentId?: string, source: 'manager' | 'office' = 'manager') {
    const repo = this.repo(repoId);
    const pr = this.repoRt.get(repo.id)?.pulls.find((p) => p.number === prNumber && p.state === 'OPEN');
    if (!pr) throw new HttpError(404, `PR #${prNumber} is not open on ${repo.fullName}`);
    const rec = this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === prNumber);
    if (rec?.status === 'testing' || rec?.status === 'fixing') throw new HttpError(409, `PR #${prNumber} is already ${rec.status}`);
    if (rec && (rec.status === 'needs-human' || rec.status === 'passed' || rec.status === 'failed')) {
      // a fresh start: the manager decided it deserves another round
      rec.round += 1;
      rec.sessionFailures = 0;
      rec.mergeNote = null;
      if (rec.preQa) Object.assign(rec, { fixReason: rec.preQa.fixReason, preQa: null }); // QA gets the test it was queued for
    }
    const dev = this.state.agents.find((a) => a.repoId === repo.id && a.role !== 'ceo' && a.task !== 'qa' && (a.prNumber === prNumber || a.branch === pr.headRefName));
    const tester = agentId ? this.agent(agentId) : null;
    if (tester && (tester.repoId !== repo.id || !isWorker(tester))) throw new HttpError(400, `${tester.name} doesn't work on ${repo.fullName}`);
    if (tester && BUSY.includes(tester.status)) throw new HttpError(409, `${tester.name} is busy: ${this.agentDoing(tester)}`);
    if (tester) this.ensureSlot();
    if (source === 'manager') this.resetManagerFixBudget(repo.id, prNumber);
    this.clearPrepStrikes(repo.id, prNumber);
    this.queueQa(repo, prNumber, dev ?? null, pr.closesIssues[0] ?? null);
    const queued = this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === prNumber && q.status === 'queued');
    if (tester && queued) {
      void this.runQa(tester, repo, queued); // marks it testing at once, before the scheduler's next pass
      this.toast('info', `${tester.name} is testing PR #${prNumber}`);
    } else this.toast('info', `PR #${prNumber} is queued for QA`);
  }

  /** Manager's "send back to dev" for a PR that needs a human or failed QA: a developer fixes it, with the note. */
  async sendBackToDev(repoId: string, prNumber: number, note?: string, from?: string) {
    const repo = this.repo(repoId);
    const find = () => this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === prNumber);
    const listed = this.repoRt.get(repo.id)?.pulls.find((p) => p.number === prNumber);
    sendBackPatch(prNumber, listed, find(), repo.defaultBranch, note, from); // refuse before asking GitHub
    // The last sync's mergeability may be stale or UNKNOWN: ask about the PR itself whether it conflicts now.
    const details = await this.backend.prDetails(repo.fullName, prNumber).catch(() => null);
    const pr = details && listed ? { ...listed, state: details.state, mergeable: details.mergeable, mergeState: details.mergeState } : listed;
    const rec = find();
    const patch = sendBackPatch(prNumber, pr, rec, repo.defaultBranch, note, from);
    this.clearPrepStrikes(repo.id, prNumber);
    if (!from) {
      this.resetManagerFixBudget(repo.id, prNumber);
      this.answered(repo.id, 'pr', prNumber); // the manager's own send-back
    }
    this.setQa(rec!, { ...patch, preQa: null });
    setTimeout(() => this.schedule(), 200);
    this.toast('info', `PR #${prNumber} goes back to a developer${patch.fixReason === 'conflict' ? ' to resolve its conflicts' : ''}`);
  }

  private buildQaSystemAppend(a: PersistedAgent, repo: PersistedRepo, cwd: string, branch: string, pr: PrDetails, testStep: string, deps?: DepsOutcome) {
    return qaSystemPrompt({ agent: a, repo, port: this.port(a), cwd, branch, pr, testStep, depsLine: depsPromptLine(deps), approvedBefore: !!this.approved(repo.id, pr.number) });
  }

  private async runQa(a: PersistedAgent, repo: PersistedRepo, rec: QaRecord) {
    const branch = qaBranch(rec.prNumber, slugify(a.name));
    this.qaWaits.set(`${repo.id}#${rec.prNumber}`, Date.now() - rec.updatedAt); // queued since its last change
    this.setQa(rec, { status: 'testing', qaAgentId: a.id });
    this.beginTask(
      a,
      { task: 'qa', issueNumber: rec.issueNumber, issueTitle: `PR #${rec.prNumber}`, branch, prNumber: rec.prNumber, prUrl: null, sessionId: null },
      `QA · PR #${rec.prNumber} · round ${rec.round}`,
      `Checking out PR #${rec.prNumber}…`,
    );

    let pr: PrDetails;
    let issue: { title: string; body: string } | null = null;
    const lastTestedSha = rec.testedSha;
    // Stopped meanwhile, by the manager or because the PR closed (then its record has left QA already).
    const stopped = () => {
      if (this.state.qa.includes(rec) && rec.status === 'testing') this.setQa(rec, { status: 'queued', qaAgentId: null });
      return void this.abandoned(a);
    };
    try {
      pr = await this.backend.prDetails(repo.fullName, rec.prNumber);
      const issueNumber = rec.issueNumber ?? pr.closesIssues[0] ?? null;
      if (issueNumber) issue = await this.backend.issueDetails(repo.fullName, issueNumber).catch(() => null);
      Object.assign(a, { issueTitle: pr.title, prUrl: pr.url });
      this.emitAgent(a);
    } catch (err) {
      if (a.status !== 'preparing') return stopped();
      a.status = 'error';
      a.endedAt = Date.now();
      a.lastError = (err as Error).message;
      this.appendLog(a, [{ kind: 'error', text: `✗ ${a.lastError}` }]);
      this.setQa(rec, { status: 'queued', qaAgentId: null });
      this.emitAgent(a);
      return;
    }
    if (a.status !== 'preparing') return stopped();
    if (pr.state !== 'OPEN') {
      this.appendLog(a, [{ kind: 'system', text: `PR #${pr.number} is ${pr.state.toLowerCase()}; nothing to test.` }]);
      this.clearTask(a);
      this.dropRecord(repo, rec.prNumber);
      this.learnPull(repo, pr, pr.state);
      return;
    }
    // QA never spends a session on a stale branch: a conflict goes to the developer first, a branch behind is updated.
    const gate = qaGate(pr, rec, repo.autoMerge);
    if (gate.do === 'send-back') {
      this.appendLog(a, [{ kind: 'system', text: `PR #${pr.number} conflicts with ${repo.defaultBranch}; it goes back to its developer before QA.` }]);
      this.clearTask(a);
      // QA's last findings stay on the record for the test QA was queued for, which follows the merge.
      this.setQa(rec, { qaAgentId: null, preQa: { sha: pr.headSha, fixReason: rec.fixReason } });
      this.sendBack(repo, rec, 'conflict', rec.fixInstructions ?? '', false);
      return;
    }
    if (gate.do === 'update-branch') {
      this.appendLog(a, [{ kind: 'system', text: `Updating PR #${pr.number}'s branch with ${repo.defaultBranch} first…` }]);
      try {
        await this.backend.updateBranch(repo.fullName, pr.number);
        pr = await this.backend.prDetails(repo.fullName, pr.number);
      } catch (err) {
        this.appendLog(a, [{ kind: 'system', text: `  ⎿ GitHub couldn't update it (${oneLine(err)}); testing it as it is.` }]);
      }
    }
    rec.testedSha = pr.headSha;

    const desk = await this.prepare(a, repo, { pr: rec.prNumber }, branch, { rec, task: 'qa' });
    if (!desk) {
      if (this.state.qa.includes(rec) && rec.status === 'testing') this.setQa(rec, { status: 'queued', qaAgentId: null });
      return;
    }
    const { cwd } = desk;

    const dev = rec.devAgentId ? this.state.agents.find((x) => x.id === rec.devAgentId) : null;
    // A last-round fail sent back for a merge fix (QA never passed it): QA's findings first, then a full re-check.
    const failedConflict = rec.fixReason === 'conflict' && !rec.passedSha;
    const qa = qaInstructions({
      ...pr,
      round: rec.round,
      fixReason: failedConflict ? 'qa' : rec.fixReason,
      lastTestedSha: failedConflict ? null : lastTestedSha,
      summary: rec.summary,
      fixInstructions: rec.fixInstructions,
      defaultBranch: repo.defaultBranch,
    });
    const prompt = [
      `Please QA pull request #${pr.number}: ${pr.title}`,
      `URL: ${pr.url}`,
      `Author: ${dev ? (dev.id === a.id ? `you, in an earlier session` : dev.name) : 'a teammate'} · QA round ${rec.round}`,
      qa.checks,
      qa.retest,
      '',
      'PR description:',
      pr.body.trim() || '(empty)',
      issue ? `\nLinked issue: ${issue.title}\n${issue.body.trim() || '(no description)'}` : '',
    ]
      .filter((l) => l !== '')
      .join('\n');

    const systemAppend = this.buildQaSystemAppend(a, repo, cwd, branch, pr, qa.testStep, desk.deps);
    const rt = this.agentRt.get(a.id);
    if (!rt) return; // let go meanwhile
    rt.qaResume = { cwd, systemAppend };
    this.startAgentSession(a, repo, cwd, prompt, systemAppend, undefined, QA_SCHEMA);
  }

  private async onQaFinished(a: PersistedAgent, repo: PersistedRepo, result: SessionResult) {
    const rec = this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === a.prNumber);
    const rt = this.agentRt.get(a.id)!;
    const report = result.ok ? parseReport(result) : null;
    const resume = rt.qaResume;
    const next = qaRetry({ stopped: a.status === 'stopped', limited: this.limited(), ok: result.ok, report: !!report, canResume: !!resume && !!a.sessionId });
    if (next === 'resume' && resume && a.sessionId) {
      // Same session, context and screenshots: they likely ended a turn to wait on something that never woke them.
      rt.qaResume = null;
      a.endedAt = null;
      this.appendLog(a, [{ kind: 'system', text: '↻ The session ended without a QA report. Resuming it once to finish.' }]);
      this.startAgentSession(a, repo, resume.cwd, QA_RESUME_PROMPT, resume.systemAppend, a.sessionId, QA_SCHEMA);
      return;
    }

    if (next === 'give-up' || !report) {
      if (a.status !== 'stopped') this.fail(a, { ...result, errors: result.errors.length ? result.errors : ['QA finished without a usable report'] }, `QA of PR #${a.prNumber}`);
      if (rec) {
        const failures = rec.sessionFailures + (this.limited() ? 0 : 1); // the usage limit isn't the PR's fault
        const patch = { qaAgentId: null, sessionFailures: failures, summary: a.status === 'stopped' ? QA_STOPPED : rec.summary };
        if (a.status === 'stopped') this.setQa(rec, { ...patch, status: 'needs-human', escalated: true }); // the manager stopped it: theirs to decide
        else if (failures >= MAX_QA_FAILURES) this.stuck(rec, patch, `QA ended without a usable report ${failures} times in a row`);
        else this.setQa(rec, { ...patch, status: 'queued' });
      }
      return;
    }

    a.status = 'done';
    const pass = report.verdict === 'pass';
    if (rec) this.ledger({ kind: 'qa', repoId: repo.id, pr: rec.prNumber, round: rec.round, pass, tester: a.id, author: rec.devAgentId, at: Date.now() });
    this.appendLog(a, [{ kind: pass ? 'done' : 'error', text: `${pass ? '✅ QA passed' : '❌ QA failed'} PR #${a.prNumber} · ${report.checks.length} checks · ${rt.shots.length} screenshots` }]);

    // Evidence + comment on the PR
    let commentUrl: string | null = null;
    if (rec) {
      const shots = await saveQaShots(
        qaShotsDir(QA_SHOTS_DIR, repo.id, rec.prNumber),
        rt.shots.map((s, i) => ({ data: s.data, mime: s.mime, page: s.url, caption: report.screenshots[i] ?? `Screenshot ${i + 1}` })),
      ).catch((err) => {
        console.warn(`could not keep QA's screenshots of PR #${rec.prNumber}: ${oneLine(err)}`);
        return [];
      });
      const key = `${repo.id}#${rec.prNumber}`;
      recordQa(this.state.ops, repo.id, pass, this.qaWaits.get(key) ?? null, Date.now());
      this.qaWaits.delete(key);
      // On a fail: a conflict with the default branch is the merge gate's job, not the manager's (on QA's last round),
      // and the checks are recorded so a re-run of a red one can count as the fix.
      const pull = !pass ? await this.backend.prDetails(repo.fullName, rec.prNumber).catch(() => null) : null;
      const next = qaOutcome(pass, rec, pull);
      try {
        this.appendLog(a, [{ kind: 'system', text: '📎 Uploading evidence and posting the QA report on the PR…' }]);
        const body = await this.renderQaComment(a, repo, rec, report, rt.shots, next);
        commentUrl = (await this.backend.commentPull(repo.fullName, rec.prNumber, `${body}\n${OFFICE_MARK}`)) || null;
        this.appendLog(a, [{ kind: 'system', text: `  ⎿ ${commentUrl ?? 'comment posted'}` }]);
      } catch (err) {
        this.appendLog(a, [{ kind: 'error', text: `  ⎿ Could not post the QA report: ${(err as Error).message}` }]);
      }
      const qaRounds = rec.round - rec.retests; // rounds QA itself asked for
      const nextStatus = next === 'conflict' ? 'failed' : next;
      const fixInstructions = report.fixInstructions ?? report.checks.filter((c) => c.result === 'fail').map((c) => `${c.name}: ${c.details}`).join('\n');
      this.setQa(rec, {
        status: nextStatus,
        summary: report.summary,
        checks: report.checks,
        commentUrl: commentUrl ?? rec.commentUrl,
        fixInstructions,
        sessionFailures: 0,
        fixReason: pass ? null : 'qa',
        preQa: null,
        passedSha: pass ? rec.testedSha : null,
        mergeFixes: pass ? 0 : rec.mergeFixes,
        mergeNote: null,
        pendingSince: null,
        mergeRetryAt: null,
        alerted: false,
        qaChecks: pull?.checks ?? null,
        shots,
      });
      if (pass) await this.approvalAfterQa(repo, rec, report.businessChange);
      // QA's findings travel with the merge fix; the developer's push then gets one more QA round.
      if (next === 'conflict') this.sendBack(repo, rec, 'conflict', conflictFixInstructions(fixInstructions, repo.defaultBranch), false);
      const triaged = nextStatus === 'needs-human' && this.stuck(rec, {}, `it failed QA ${qaRounds} times, the most QA rounds a PR gets (${MAX_QA_ROUNDS})`);
      this.toast(
        pass ? 'success' : 'error',
        pass
          ? `✅ ${a.name} passed PR #${rec.prNumber}${repo.autoMerge ? "; it merges once GitHub's checks are green" : ': ready to merge'}`
          : nextStatus === 'needs-human'
            ? `❌ PR #${rec.prNumber} failed QA ${qaRounds} times${this.stuckBy(rec, triaged)}`
            : next === 'conflict'
              ? `❌ ${a.name} failed PR #${rec.prNumber}, and it conflicts with ${repo.defaultBranch}; sending it back to merge and fix`
              : `❌ ${a.name} failed PR #${rec.prNumber}; sending it back to the developer`,
      );
    }
  }

  /**
   * QA passed a PR the manager had approved before its changes moved: the approval carries to these changes, unless QA
   * reports a business-level change. Then it comes back to the manager as a new decision, once.
   */
  private async approvalAfterQa(repo: PersistedRepo, rec: QaRecord, businessChange: string | undefined) {
    const approval = this.approved(repo.id, rec.prNumber);
    if (!approval) return;
    if (businessChange) {
      this.dropDecision(repo.id, rec.prNumber, `QA reports a business-level change: ${businessChange}`);
      this.postMessage('office', `🧭 PR #${rec.prNumber} on ${repo.fullName} changed after your approval, and QA reports a business-level change: ${businessChange} It comes back to you for a new decision.`);
      return;
    }
    const fingerprint = await this.fingerprintOf(repo, rec.prNumber, rec.passedSha);
    if (fingerprint && !rec.passedPatch) rec.passedPatch = fingerprint;
    if (fingerprint && fingerprint !== approval.fingerprint) {
      Object.assign(approval, { fingerprint, headSha: rec.passedSha });
      console.log(`🧭 approval of ${repo.fullName}#${rec.prNumber} carried to its new changes: QA found no business-level change`);
      this.save();
    }
  }

  private async renderQaComment(a: PersistedAgent, repo: PersistedRepo, rec: QaRecord, report: QaReport, shots: Shot[], next: QaNext) {
    const pass = report.verdict === 'pass';
    const images: string[] = [];
    const evidence = shots.slice(-8);
    const offset = shots.length - evidence.length;
    const folder = `pr-${rec.prNumber}/round-${rec.round}-${Date.now().toString(36)}`;
    for (const [i, shot] of evidence.entries()) {
      const n = offset + i + 1;
      const ext = MIME_EXT[shot.mime] ?? 'png';
      const file = `${folder}/${String(n).padStart(2, '0')}.${ext}`;
      try {
        const url = await this.backend.uploadEvidence(repo.fullName, file, shot.data);
        const caption = report.screenshots[n - 1] ?? `Screenshot ${n}`;
        images.push(`**${n}. ${caption}**${shot.url ? ` · \`${shot.url}\`` : ''}\n\n<img src="${url}" alt="${caption.replace(/"/g, "'")}" width="760">`);
      } catch (err) {
        this.appendLog(a, [{ kind: 'error', text: `  ⎿ screenshot ${n} upload failed: ${(err as Error).message.slice(0, 120)}` }]);
      }
    }
    const dev = rec.devAgentId ? this.state.agents.find((x) => x.id === rec.devAgentId) : null;
    const lines = [
      `## 🔍 QA report: ${pass ? '✅ Passed' : '❌ Failed'}`,
      `**Tester:** ${a.name} (cubefarm agent, in a fresh session) · **Round:** ${rec.round}${dev ? ` · **Author:** ${dev.name}` : ''}`,
      '',
      report.summary,
      '',
      '| | Check | Details |',
      '|---|---|---|',
      ...report.checks.map((c) => `| ${ICON[c.result]} | ${cell(c.name)} | ${cell(c.details)} |`),
    ];
    if (report.commands.length) {
      lines.push('', '<details><summary>🧪 Commands run</summary>', '', '| Command | Result |', '|---|---|', ...report.commands.map((c) => `| \`${cell(c.command)}\` | ${cell(c.result)} |`), '', '</details>');
    }
    if (!pass && report.fixInstructions) lines.push('', '### 🔧 What needs fixing', '', report.fixInstructions);
    if (images.length) lines.push('', '### 📸 Evidence', '', ...images.flatMap((img) => [img, '']));
    else lines.push('', '_No browser screenshots were taken in this round._');
    const merge = repo.autoMerge ? "merges automatically once GitHub's checks pass" : 'ready for the manager to merge';
    lines.push('', `<sub>Posted by cubefarm · ${pass ? merge : next === 'needs-human' ? 'needs a human decision' : next === 'conflict' ? `sent back to the developer to merge ${repo.defaultBranch} and fix` : 'sent back to the developer for fixes'}</sub>`);
    return lines.join('\n');
  }

  /** Send a failed PR back to the agent who wrote it (or any free agent on the floor). */
  private async runFix(dev: PersistedAgent, repo: PersistedRepo, rec: QaRecord) {
    const original = rec.devAgentId === dev.id;
    const pull = this.repoRt.get(repo.id)?.pulls.find((p) => p.number === rec.prNumber);
    const headRef = pull?.headRefName ?? dev.branch ?? `pr-${rec.prNumber}`;
    const qaAgent = rec.qaAgentId ? this.state.agents.find((x) => x.id === rec.qaAgentId) : null;
    this.fixNudged.delete(`${repo.id}#${rec.prNumber}`);
    const author = rec.devAgentId;
    this.ledger({ kind: 'fix', repoId: repo.id, pr: rec.prNumber, key: `${rec.round}:${rec.mergeFixes}`, at: Date.now() });
    this.setQa(rec, { status: 'fixing', devAgentId: dev.id });
    this.beginTask(
      dev,
      // The session they held was another task's (QA, say); the author's own is resumed below, from rec.devSessionId.
      { task: 'fix', issueNumber: rec.issueNumber, issueTitle: pull?.title ?? `PR #${rec.prNumber}`, branch: headRef, prNumber: rec.prNumber, prUrl: pull?.url ?? null, sessionId: null },
      rec.fixReason === 'conflict' ? `Resolving conflicts on PR #${rec.prNumber}` : rec.fixReason === 'checks' ? `Fixing checks on PR #${rec.prNumber}` : `Fixing PR #${rec.prNumber} after QA round ${rec.round}`,
      `Checking out PR #${rec.prNumber}…`,
    );
    // GitHub's word, not the last sync's: a PR closed or merged since then gets no fix.
    const live = await this.backend.prDetails(repo.fullName, rec.prNumber).catch(() => null);
    if (dev.status !== 'preparing') {
      if (this.state.qa.includes(rec) && rec.status === 'fixing') this.setQa(rec, { status: 'failed' });
      return void this.abandoned(dev);
    }
    if (live && live.state !== 'OPEN') {
      this.appendLog(dev, [{ kind: 'system', text: `PR #${rec.prNumber} is ${live.state.toLowerCase()}; nothing to fix.` }]);
      this.clearTask(dev);
      this.dropRecord(repo, rec.prNumber);
      this.learnPull(repo, live, live.state);
      return;
    }
    const desk = await this.prepare(dev, repo, { pr: rec.prNumber }, headRef, { rec, task: 'fix', author });
    if (!desk) {
      if (this.state.qa.includes(rec) && rec.status === 'fixing') this.setQa(rec, { status: 'failed' });
      return;
    }
    const { cwd } = desk;
    const failed = rec.checks.filter((c) => c.result === 'fail');
    const takeover = original ? '' : ' A teammate wrote it, so read the PR and the linked issue first.';
    const push = `push to the same branch: git push origin HEAD:${headRef}`;
    const runId = rec.fixReason === 'checks' ? failedRunId(rec.fixInstructions) : null;
    const runLog = runId ? logTail(await this.backend.failedRunLog(repo.fullName, runId).catch(() => '')) : '';
    // A conflict QA never passed (it failed the last round) goes out as a QA fix: its instructions add the merge.
    const mergeFix =
      rec.fixReason === 'conflict' && (rec.preQa || rec.passedSha)
        ? [
            rec.preQa
              ? `Pull request #${rec.prNumber} (${pull?.url ?? ''}) conflicts with ${repo.defaultBranch} because other work was merged first, so it comes back to you before QA tests it.${takeover}`
              : `QA passed pull request #${rec.prNumber} (${pull?.url ?? ''}), but it now conflicts with ${repo.defaultBranch} because other work was merged first.${takeover}`,
            // A conflict found before QA keeps QA's last findings for the re-test, not for this fix.
            !rec.preQa && rec.fixInstructions ? `\nWhat needs fixing:\n${rec.fixInstructions}` : '',
            '',
            `Bring it up to date: git fetch origin && git merge origin/${repo.defaultBranch}. Resolve the conflicts so both this change and the newly merged work keep working, run the project's checks, and ${push}`,
          ]
        : rec.fixReason === 'checks'
          ? [
              `QA passed pull request #${rec.prNumber} (${pull?.url ?? ''}), but GitHub checks failed on it.${takeover}`,
              '',
              `Failed checks:\n${rec.fixInstructions ?? ''}`,
              ...(runId ? failedLogLines(runId, runLog) : []),
              '',
              `Read the logs with gh pr checks ${rec.prNumber} -R ${repo.fullName} (for GitHub Actions: gh run view <run id> -R ${repo.fullName} --log-failed). Fix the cause, run the same checks locally where you can, and ${push}`,
              `If a failure clearly has nothing to do with this change (a flaky test or a service outage), re-run it instead with gh run rerun <run id> -R ${repo.fullName} --failed, and say so.`,
            ]
          : null;
    const qaFix = [
      original
        ? `${qaAgent && qaAgent.id !== dev.id ? qaAgent.name : 'QA'} tested your pull request #${rec.prNumber} and it FAILED (round ${rec.round}).`
        : `You are taking over pull request #${rec.prNumber} (${pull?.url ?? ''}), written by a teammate, because QA failed it (round ${rec.round}). Read the PR and the linked issue first.`,
      '',
      `QA summary: ${rec.summary ?? ''}`,
      failed.length ? `Failed checks:\n${failed.map((c) => `- ${c.name}: ${c.details}`).join('\n')}` : '',
      rec.fixInstructions ? `\nWhat needs fixing:\n${rec.fixInstructions}` : '',
      rec.commentUrl ? `\nFull report with screenshots: ${rec.commentUrl}` : '',
      '',
      `Fix these problems, re-run the relevant checks, and push to the same branch: git push origin HEAD:${headRef}`,
      ownPrLine(repo.defaultBranch),
      'Then reply with a short summary of what you changed. Do not open a new pull request; QA will re-test automatically.',
    ];
    const mergeEnd = 'Then reply with a short summary of what you did. Do not open a new pull request; the office merges it once the checks pass, after another QA round if the code changed.';
    const prompt = (mergeFix ? [...mergeFix, ownPrLine(repo.defaultBranch), mergeEnd] : qaFix).filter((l) => l !== '').join('\n');
    const resume = original && rec.devSessionId ? rec.devSessionId : undefined;
    this.startAgentSession(dev, repo, cwd, prompt, this.buildSystemAppend(dev, repo, cwd, headRef, { pr: rec.prNumber, headRef }, desk.deps), resume);
  }

  private async onFixFinished(a: PersistedAgent, repo: PersistedRepo, result: SessionResult) {
    const rec = this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === a.prNumber);
    // Did it push anything? A checks fix may only re-run a flaky check, so only QA and conflict fixes are asked.
    const current = rec && result.ok && a.status !== 'stopped' && rec.fixReason !== 'checks' ? await this.prHead(a, repo, rec.prNumber) : null;
    if (a.status === 'stopped') {
      if (rec?.status === 'fixing') this.setQa(rec, { status: 'failed' });
      return;
    }
    if (!result.ok) {
      this.fail(a, result, `the fix for PR #${a.prNumber}`);
      // Someone else gets a go before it lands on the manager.
      const failures = rec ? rec.sessionFailures + (this.limited() ? 0 : 1) : 0;
      if (rec && failures >= MAX_FIX_FAILURES) this.stuck(rec, { sessionFailures: failures }, `${failures} fix sessions in a row failed`);
      else if (rec) this.setQa(rec, { status: 'failed', sessionFailures: failures });
      return;
    }
    if (!rec || !this.state.qa.includes(rec)) {
      a.status = 'done';
      this.appendLog(a, [{ kind: 'done', text: `✔ Fix pushed for PR #${a.prNumber} in ${this.minutes(a)}m. Back to QA.` }]);
      return;
    }
    const head = current?.headSha ?? null;
    const step = fixOutcome(rec, head, this.minutes(a), !this.limited(), current?.checks ?? null);
    if (!step.pushed && head) {
      // Asked once to push or say why nothing needs to change, before it counts as a strike.
      const key = `${repo.id}#${rec.prNumber}`;
      const noChange = noChangeReason(result.text);
      const next = unpushedFix(rec, head, { nudged: this.fixNudged.has(key), noChange, counts: !this.limited() });
      if (next.do === 'retest') {
        this.fixNudged.delete(key);
        a.status = 'done';
        this.appendLog(a, [{ kind: 'done', text: `✔ No change needed for PR #${rec.prNumber}: ${noChange?.replace(/[.!\s]+$/, '')}. Back to QA for a re-test.` }]);
        this.setQa(rec, { ...next.set, devSessionId: a.sessionId ?? rec.devSessionId });
        this.toast('info', `${a.name} says PR #${rec.prNumber} needs no change; QA re-tests it`);
        return;
      }
      if (next.do === 'nudge') {
        this.fixNudged.add(key);
        a.status = 'done';
        this.appendLog(a, [{ kind: 'system', text: `No new commits were pushed for PR #${rec.prNumber}; asking ${a.name} once more.` }]);
        // message() starts the session before its first await, so the scheduler can't hand this developer other work first.
        void this.message(a.id, noPushNudge(rec.prNumber, repo.defaultBranch)).catch(() => {
          if (rec.status !== 'fixing') return;
          this.unpushed(a, repo, rec, step);
          this.emitAgent(a);
          setTimeout(() => this.schedule(), 500);
        });
        return;
      }
    }
    if (!step.pushed) return this.unpushed(a, repo, rec, step);
    a.status = 'done';
    this.appendLog(a, [step.log]);
    this.setQa(rec, { ...step.set, devSessionId: a.sessionId ?? rec.devSessionId });
    this.toast(
      'info',
      step.set.status === 'passed'
        ? `${a.name} fixed PR #${rec.prNumber}; it merges once it passes again`
        : 'preQa' in step.set
          ? `${a.name} brought PR #${rec.prNumber} up to date; QA tests it`
          : step.set.retests
            ? `${a.name} re-ran the failed checks on PR #${rec.prNumber}; QA re-tests it`
            : `${a.name} pushed fixes for PR #${rec.prNumber}; QA round ${rec.round} is queued`,
    );
  }

  /** A fix that pushed nothing counts as a failed session (fixOutcome's step). */
  private unpushed(a: PersistedAgent, repo: PersistedRepo, rec: QaRecord, step: ReturnType<typeof fixOutcome>) {
    // Like a failed session: someone gets another go, with the same instructions, before it lands on the CEO.
    this.fixNudged.delete(`${repo.id}#${rec.prNumber}`);
    const needsHuman = step.set.status === 'needs-human';
    a.status = 'error';
    a.lastError = `No new commits were pushed for PR #${rec.prNumber}`;
    this.appendLog(a, [step.log]);
    const triaged = needsHuman ? this.stuck(rec, step.set, `it went back for fixes, but ${step.set.sessionFailures} fix sessions in a row ended without pushing a commit`) : (this.setQa(rec, step.set), false);
    const next = !needsHuman ? '; it goes back for another try' : this.stuckBy(rec, triaged);
    this.toast('error', `${a.name} ended the fix for PR #${rec.prNumber} without pushing a commit${next}`);
  }

  /** The PR's head commit and checks now; null (with a warning in the agent's log) when GitHub can't be asked. */
  private async prHead(a: PersistedAgent, repo: PersistedRepo, prNumber: number): Promise<Pick<PrDetails, 'headSha' | 'checks'> | null> {
    try {
      return await this.backend.prDetails(repo.fullName, prNumber);
    } catch (err) {
      console.warn(`could not read the head of ${repo.fullName}#${prNumber}`, err);
      this.appendLog(a, [{ kind: 'system', text: `⚠ Could not check PR #${prNumber} for new commits (${oneLine(err)}); taking the fix at its word.` }]);
      return null;
    }
  }

  /** A message for an agent: sent into their running session, or a follow-up that resumes it. typed: the manager typed it at their CLI's prompt, where it's already running. */
  async message(id: string, text: string, typed = false) {
    const a = this.agent(id);
    if (a.role === 'ceo') return this.messageCeo(text);
    if (a.role === 'lead') throw new HttpError(400, `${a.name} is the floor lead and works from the floor's events. Message the CEO, or answer in the Decision room.`);
    const repo = this.repo(a.repoId);
    if (!text.trim()) throw new HttpError(400, 'Empty message');
    const rt = this.agentRt.get(id)!;
    if (rt.session) {
      this.appendLog(a, [{ kind: 'manager', text: `▶ Manager: ${text}` }]);
      if (!typed) rt.session.send(text);
      return;
    }
    if (a.status === 'preparing') throw new HttpError(409, `${a.name} is still setting up; try again in a moment`);
    if (!a.sessionId || !a.branch || a.task === 'qa') throw new HttpError(409, `${a.name} has no session to continue. Give them an issue or a PR to test instead.`);
    this.ensureSlot();
    this.appendLog(a, [{ kind: 'manager', text: `▶ Manager: ${text}` }]);
    const cwd = this.deskOf(a, repo);
    a.lastError = null;
    a.startedAt = Date.now();
    if (a.task === null) a.task = 'issue';
    const fixing = a.task === 'fix' && a.prNumber ? { pr: a.prNumber, headRef: a.branch } : undefined;
    this.startAgentSession(a, repo, cwd, text, this.buildSystemAppend(a, repo, cwd, a.branch, fixing), a.sessionId, undefined, typed ? 'typed' : null);
  }

  updateSettings(patch: Partial<SwarmSettings>) {
    const s = this.state.settings;
    if (patch.sessionLimit !== undefined) s.sessionLimit = Math.max(0, Math.round(Number(patch.sessionLimit)) || 0);
    // The default model belongs to the default coding agent: a new agent starts on its own default.
    if (isCli(patch.defaultCli) && patch.defaultCli !== s.defaultCli) {
      s.defaultCli = patch.defaultCli;
      if (patch.defaultModel === undefined) s.defaultModel = s.defaultCli === 'claude' ? DEFAULT_MODEL : '';
    }
    if (patch.defaultModel !== undefined) s.defaultModel = String(patch.defaultModel).trim() || (s.defaultCli === 'claude' ? DEFAULT_MODEL : '');
    if (patch.defaultEffort !== undefined && EFFORTS.includes(patch.defaultEffort)) s.defaultEffort = patch.defaultEffort;
    if (patch.runtime === 'terminal' || patch.runtime === 'sdk') s.runtime = patch.runtime;
    if (patch.scaling === 'approve' || patch.scaling === 'auto') s.scaling = patch.scaling;
    if (patch.maxAgents !== undefined) s.maxAgents = clampMaxAgents(patch.maxAgents);
    if (patch.lead !== undefined) s.lead = leadSettings(s.lead, { ...s.lead, ...(patch.lead && typeof patch.lead === 'object' ? patch.lead : {}) });
    if (patch.ceoHeartbeatMin !== undefined) s.ceoHeartbeatMin = Math.max(0, Math.min(1440, Math.round(Number(patch.ceoHeartbeatMin)) || 0));
    if (typeof patch.managerName === 'string') s.managerName = patch.managerName.trim().slice(0, 40);
    if (typeof patch.companyName === 'string') s.companyName = patch.companyName.trim().slice(0, 60);
    if (typeof patch.dogName === 'string') s.dogName = patch.dogName.trim().slice(0, 24) || DEFAULT_DOG_NAME;
    if (typeof patch.projectsDir === 'string' && patch.projectsDir.trim()) s.projectsDir = path.resolve(patch.projectsDir.trim());
    if (typeof patch.setupDone === 'boolean') s.setupDone = patch.setupDone;
    if (patch.tutorialStep !== undefined) s.tutorialStep = Math.max(-1, Math.round(Number(patch.tutorialStep)) || 0);
    if (typeof patch.autoUpdate === 'boolean') s.autoUpdate = patch.autoUpdate;
    if (patch.pacingSessions !== undefined) s.pacingSessions = clampPacingSessions(patch.pacingSessions);
    if (patch.trimIdleDesksMin !== undefined) {
      s.trimIdleDesksMin = clampTrimIdleMin(patch.trimIdleDesksMin);
      setTimeout(() => void this.trimIdleDesks(), 1000);
    }
    if (patch.stuckMinutes !== undefined) {
      const n = Number(patch.stuckMinutes);
      if (!Number.isFinite(n) || n < 0 || n > MAX_STUCK_MIN) throw new HttpError(400, `The frozen-terminal restart must be 0 (never) to ${MAX_STUCK_MIN} minutes.`);
      s.stuckMinutes = clampStuckMinutes(n);
    }
    if (patch.voice !== undefined) {
      const keepDays = s.voice.keepDays;
      s.voice = voiceSettings(s.voice, patch.voice);
      if (s.voice.keepDays !== keepDays) setTimeout(() => void this.voice.prune(), 500);
    }
    if (patch.themes !== undefined) {
      s.themes = themeSettings(s.themes, patch.themes);
      setTimeout(() => this.greet(), 1000);
    }
    if (patch.weather !== undefined) {
      s.weather = weatherSettings(s.weather, patch.weather);
      this.weather.settingsChanged();
    }
    if (patch.worldEvents !== undefined) s.worldEvents = worldEventSettings(s.worldEvents, patch.worldEvents);
    if (patch.listen !== undefined) s.listen = listenSettings(s.listen, patch.listen);
    if (patch.notify !== undefined) {
      const url = (patch.notify as { officeUrl?: unknown } | null)?.officeUrl;
      if (url !== undefined && officeUrl(url) === null) throw new HttpError(400, 'The office URL must be an http(s) address, e.g. https://office.your-tailnet.ts.net');
      s.notify = notifySettings(s.notify, patch.notify);
    }
    if (patch.email !== undefined) {
      const problem = emailProblem(patch.email, s.email);
      if (problem) throw new HttpError(400, problem);
      const wasReading = s.email.inbox;
      s.email = emailSettings(s.email, patch.email);
      if (s.email.inbox && !wasReading) this.inbox.switchedOn();
    }
    if (patch.teams !== undefined) {
      const problem = teamsProblem(patch.teams, s.teams);
      if (problem) throw new HttpError(400, problem);
      const was = s.teams;
      s.teams = teamsSettings(s.teams, patch.teams);
      // Switched on, or pointed at another channel: what was written there before is never replayed.
      if (s.teams.enabled && (!was.enabled || was.teamId !== s.teams.teamId || was.channelId !== s.teams.channelId)) this.teams.switchedOn();
      // Direct chat switched on: each manager's chat counts from now (a manager added later, from their first check).
      if (s.teams.direct && !was.direct) this.teams.directSwitchedOn();
    }
    if (patch.kimai !== undefined) {
      const problem = kimaiProblem(patch.kimai);
      if (problem) throw new HttpError(400, problem);
      const next = kimaiSettings(s.kimai, patch.kimai);
      if (next.mode === 'live' && !next.url) throw new HttpError(400, 'Set the Kimai URL before you switch to live.');
      s.kimai = next;
      setTimeout(() => void this.kimai.flush(), 200);
    }
    this.save();
    this.broadcast({ type: 'settings', settings: s });
    this.emitCeo();
    setTimeout(() => this.schedule(), 200);
    return s;
  }

  /** The setup wizard: who you are, the company, and your CEO. */
  // ---------- the company logo (logo.ts) ----------

  private get logoBase() {
    return this.backend.demo ? 'demo-logo' : 'logo';
  }

  /** GET /api/logo: the saved file, or null. */
  logoFile() {
    return findLogo(HOME_DIR, this.logoBase);
  }

  /** PUT /api/logo: the image itself as the body. */
  async setLogo(body: unknown) {
    const problem = logoProblem(body);
    if (problem) throw new HttpError(400, problem);
    await saveLogo(HOME_DIR, this.logoBase, body as Buffer);
    return this.logoChanged(Date.now());
  }

  async removeLogo() {
    await removeLogo(HOME_DIR, this.logoBase);
    return this.logoChanged(null);
  }

  private logoChanged(at: number | null) {
    const s = this.state.settings;
    s.logoAt = at;
    this.save();
    this.broadcast({ type: 'settings', settings: s });
    return { logoAt: at };
  }

  setup(x: { managerName?: string; companyName?: string; scaling?: string; ceoName?: string; ceoLook?: string; ceoColor?: string }) {
    this.updateSettings({
      managerName: x.managerName,
      companyName: x.companyName,
      ...(x.scaling === 'auto' || x.scaling === 'approve' ? { scaling: x.scaling } : {}),
    });
    const ceo = this.ceo();
    this.updateAgent(ceo.id, { name: x.ceoName, color: x.ceoColor });
    if (LOOKS.includes(x.ceoLook as AgentLook)) this.updateAgent(ceo.id, { look: x.ceoLook });
    return this.state.settings;
  }

  // ---------- scheduling ----------

  /**
   * Can this agent take work now? One whose last session failed sits out a short cooldown, then gets work like everyone
   * else instead of waiting for the manager to reset them.
   */
  private isFree(a: PersistedAgent) {
    return FREE.includes(a.status) || (a.status === 'error' && Date.now() - (a.endedAt ?? 0) >= ERROR_COOLDOWN_MS);
  }

  /** A floor's agents who can take work now, by desk. */
  private available(repo: PersistedRepo) {
    return this.state.agents.filter((a) => a.repoId === repo.id && isWorker(a) && this.isFree(a)).sort((x, y) => x.desk - y.desk);
  }

  private scheduleOffset = 0;
  private issueFailures = new Map<string, { count: number; at: number }>(); // `${repoId}#${issue}` → failed sessions on it, and the last one
  private nudged = new Set<string>(); // `${repoId}#${issue}`: its agent was asked once to finish the missing PR
  private prFilesSeen = new Map<string, { sha: string; files: string[] }>(); // `${repoId}#${pr}`: its changed files at that head, for merge holds
  private patchSeen = new Map<string, { sha: string; fp: string }>(); // `${repoId}#${pr}`: the fingerprint of its changes at that head (approval.ts)
  private fixNudged = new Set<string>(); // `${repoId}#${pr}`: its fix session was asked once to push or say why not
  private pausedUntil = 0; // Claude's usage limit was hit: nothing new starts before this
  private pacingUntil = 0; // Claude warned about usage: new issues are paced until this
  private pacingLimit: string | null = null; // which of Claude's limits the pacing is for
  private lastWarning: UsageWarningView | null = null; // the latest usage warning, for the usage meter
  private waiver: Waiver | null = null; // pacing the manager cleared with "Resume full speed"
  private lastUsage = '';

  /** Backlog issues that can start now, most urgent first: the ones holding up the longest chain of other issues, then the oldest. */
  private readyIssues(repo: PersistedRepo) {
    const issues = this.repoRt.get(repo.id)!.issues;
    const open = new Set(issues.map((i) => i.number));
    const weight = holdUps(issues);
    const order = this.state.order[repo.id] ?? [];
    return issues
      .filter(
        (i) =>
          !i.labels.some((l) => /^(swarm:skip|wontfix|question|needs-input)$/i.test(l)) &&
          !this.issueTaken(repo, i.number) &&
          !this.isHeld(repo.id, i.number) &&
          blockers(i.body, open).length === 0 &&
          (this.issueFailures.get(`${repo.id}#${i.number}`)?.count ?? 0) < MAX_ISSUE_FAILURES,
      )
      .map((issue) => ({ issue, ...weight.get(issue.number)! }))
      // The floor lead's order first (reorder_backlog), then the ones holding up the most.
      .sort((x, y) => orderRank(order, x.issue.number) - orderRank(order, y.issue.number) || y.chain - x.chain || y.waiting - x.waiting || x.issue.number - y.issue.number);
  }

  /**
   * Finish work in flight: test queued PRs (oldest first) and get failed ones fixed. Returns true if work started.
   * Any free agent but the PR's author tests it (handOut.ts pickTester); its author goes on with other work meanwhile. A failed PR goes back to its author when they're free; while the
   * author is still in a session on it, it waits for them; otherwise any free agent takes it. A PR whose desks keep
   * failing to set up sits out.
   */
  private startPipelineWork(repo: PersistedRepo): boolean {
    const free = this.available(repo);
    if (!free.length) return false;
    const now = Date.now();
    const floor = this.floorState(this.repoRt.get(repo.id)!);
    const waiting = (status: QaRecord['status'], task: PrepJob['task']) =>
      this.state.qa
        .filter(
          (q) =>
            q.repoId === repo.id &&
            q.status === status &&
            stillOpen({ kind: 'pr', number: q.prNumber }, floor) &&
            !prepHeld(this.prepStrikes.get(prepKey(repo.id, q.prNumber, task)), now),
        )
        .sort((x, y) => x.updatedAt - y.updatedAt);
    const fixes = waiting('failed', 'fix');
    const owed = new Set(fixes.map((q) => q.devAgentId).filter((id): id is string => !!id));
    const rt = this.repoRt.get(repo.id)!;
    const needsInput = new Set(rt.issues.filter((i) => i.labels.some((l) => /^needs-input$/i.test(l))).map((i) => i.number));
    const placeholder = (q: QaRecord) => {
      const pr = rt.pulls.find((p) => p.number === q.prNumber);
      return !!pr && waitsOnDecision(pr, needsInput);
    };
    for (const rec of waiting('queued', 'qa')) {
      if (placeholder(rec)) continue; // a draft that waits on the manager's decision: nothing to test yet
      const othersCan = this.state.agents.some((a) => a.repoId === repo.id && isWorker(a) && a.id !== rec.devAgentId && a.status !== 'stopped');
      const tester = pickTester(free, rec.devAgentId, owed, othersCan, now - rec.updatedAt);
      if (!tester) continue;
      void this.runQa(tester, repo, rec);
      return true;
    }
    for (const rec of fixes) {
      const author = this.state.agents.find((a) => a.id === rec.devAgentId && a.repoId === repo.id && a.role !== 'ceo') ?? null;
      const headRef = this.repoRt.get(repo.id)!.pulls.find((p) => p.number === rec.prNumber)?.headRefName ?? null;
      const to = fixGoesTo(author, !!author && free.includes(author), rec.prNumber, headRef);
      if (to === 'wait') continue; // the author gets it when their session ends
      void this.runFix(to === 'author' ? author! : (free.find((a) => !owed.has(a.id)) ?? free[0]), repo, rec);
      return true;
    }
    return false;
  }

  /**
   * Give a free agent the next backlog issue (auto-assign floors only). Returns true if work started. Issues that say
   * "Depends on #N" wait until #N is closed; the rest go in readyIssues() order.
   */
  private startIssueWork(repo: PersistedRepo): boolean {
    if (!repo.autoAssign || !this.mayStart('issue')) return false;
    const agent = this.available(repo)[0];
    const next = agent ? this.readyIssues(repo)[0] : undefined;
    if (!agent || !next) return false;
    // assign() flips the agent to 'preparing' synchronously, so the next pass sees it as busy.
    void this.assign(agent.id, next.issue.number).catch((err) => console.warn('auto-assign failed', err));
    return agent.status === 'preparing';
  }

  private limited() {
    return Date.now() < this.pausedUntil;
  }

  /** Claude turned a session away for the usage limit: start nothing new until it resets, rather than failing agent after agent. */
  private pauseForLimit(resetsAt: number | null) {
    const until = (resetsAt ?? Date.now() + LIMIT_PAUSE_MS) + 30_000;
    if (until <= this.pausedUntil) return;
    const fresh = Date.now() >= this.pausedUntil;
    this.pausedUntil = until;
    if (fresh) this.postMessage('office', `⏸ Claude's usage limit was reached. The office starts no new work until ${new Date(until).toLocaleTimeString()}; sessions already running carry on.`);
    this.emitUsage();
  }

  /** Claude warned that usage is getting high: pace new issues until the window resets, rather than run into the limit. */
  private paceForWarning(info: UsageWarning) {
    const now = Date.now();
    this.lastWarning = warningView(info, now);
    const until = info.resetsAt && info.resetsAt > now ? info.resetsAt : now + PACING_MS;
    // The manager already resumed full speed for this window: they topped up, or their usage was reset.
    if (until <= this.pacingUntil || waived(info, this.waiver, now)) return this.emitUsage();
    const fresh = now >= this.pacingUntil;
    this.pacingUntil = until;
    this.pacingLimit = info.rateLimitType;
    if (fresh) this.postMessage('office', pacingMessage(info, until, this.state.settings.pacingSessions, now));
    this.emitUsage();
  }

  /** The manager's "Resume full speed" (they topped up, or their usage was reset): pacing ends now. A hard pause never does. */
  resumeFullSpeed(): UsageView {
    const now = Date.now();
    const refused = resumeRefusal({ now, pausedUntil: this.pausedUntil, pacingUntil: this.pacingUntil });
    if (refused) throw new HttpError(409, refused);
    this.waiver = { until: this.pacingUntil, limit: this.pacingLimit };
    this.pacingUntil = 0;
    this.postMessage('office', '⏩ You resumed full speed: new issues start as usual again. If Claude turns a session away at the limit, the office still pauses until it resets.');
    this.emitUsage();
    setTimeout(() => this.schedule(), 200);
    return this.usageNow();
  }

  /** The demo's stand-in for Claude's usage warning or limit (POST /api/usage/simulate), so pacing and the pause can be tried. */
  simulateUsage(kind: unknown): UsageView {
    const fake = this.backend.simulateUsage;
    if (!fake) throw new HttpError(404, 'Usage can only be simulated in the demo office.');
    if (kind !== 'warning' && kind !== 'limit') throw new HttpError(400, 'kind must be "warning" or "limit"');
    const usage = fake(kind, Date.now());
    if ('limitResetsAt' in usage) this.pauseForLimit(usage.limitResetsAt);
    else {
      this.waiver = null; // a simulated warning always paces, even after Resume full speed
      this.paceForWarning(usage);
    }
    return this.usageNow();
  }

  /** May work of this kind start now, as far as Claude's usage goes? */
  private mayStart(kind: WorkKind) {
    return mayStart(kind, { now: Date.now(), pausedUntil: this.pausedUntil, pacingUntil: this.pacingUntil, running: this.running(), pacingSessions: this.state.settings.pacingSessions });
  }

  private usageNow() {
    return usageView({ now: Date.now(), pausedUntil: this.pausedUntil, pacingUntil: this.pacingUntil }, this.lastWarning);
  }

  private emitUsage() {
    const usage = this.usageNow();
    const key = JSON.stringify(usage);
    if (key === this.lastUsage) return;
    const was = this.lastUsage ? (JSON.parse(this.lastUsage) as typeof usage).state : 'normal';
    this.lastUsage = key;
    this.broadcast({ type: 'usage', usage });
    if (usage.state !== was && usage.state !== 'normal') {
      const until = usage.until ? new Date(usage.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'it resets';
      if (usage.state === 'paused') this.notifier.notify('usage', "Claude's usage limit was reached", `The office starts no new work until ${until}; running sessions carry on.`);
      else this.notifier.notify('usage', 'Pacing new work', `Claude warned that usage is high, so new issues start slowly until ${until}.`);
    }
  }

  /** Pacing and pauses run out on their own: say so when pacing ends. */
  private tickUsage() {
    if (this.pacingUntil && Date.now() >= this.pacingUntil) {
      this.pacingUntil = 0;
      this.postMessage('office', "✅ Claude's usage is back to normal. The office starts new work at full speed again.");
    }
    this.emitUsage();
  }

  // ---------- mission control ----------

  private opsTimer: NodeJS.Timeout | null = null;
  private lastOps = '';
  private qaWaits = new Map<string, number>(); // `${repoId}#${pr}` -> how long its QA run in progress waited for a tester

  /** A sync's merges (stamped with their issues' ages) and finished check runs go into mission control's history. */
  private recordSync(repo: PersistedRepo, pulls: PullInfo[]) {
    const now = Date.now();
    if (recordMerges(this.state.ops, repo.id, pulls, now) + recordChecks(this.state.ops, repo.id, pulls, now) > 0) this.save();
  }

  /** Every floor as mission control sees it now. */
  private opsNow(): OpsView {
    const floors: OpsFloorState[] = this.state.repos.map((r) => {
      const rt = this.repoRt.get(r.id);
      return {
        repoId: r.id,
        floor: r.floor,
        ready: rt?.lastSync ? this.readyIssues(r).length : 0,
        agents: this.state.agents.filter((a) => a.repoId === r.id),
        prs: (rt?.pulls ?? [])
          .filter((p) => p.state === 'OPEN')
          .map((p) => {
            const q = this.state.qa.find((x) => x.repoId === r.id && x.prNumber === p.number);
            return { number: p.number, qa: q ? this.qaView(q) : null, why: q?.stuckWhy ?? q?.mergeNote ?? null };
          }),
      };
    });
    return opsView(floors, this.state.ops, Date.now());
  }

  /** Recompute mission control shortly: changes usually come several at a time. */
  private opsSoon() {
    this.opsTimer ??= setTimeout(() => this.emitOps(), 400);
  }

  /** Broadcast mission control's numbers, but only when they changed: the wall repaints only then. */
  private emitOps() {
    if (this.opsTimer) clearTimeout(this.opsTimer);
    this.opsTimer = null;
    const ops = this.opsNow();
    const key = JSON.stringify(ops);
    if (key === this.lastOps) return;
    this.lastOps = key;
    this.broadcast({ type: 'ops', ops });
  }

  /**
   * A failed session releases its issue for someone else. One that keeps failing is skipped until the floor lead looks at
   * it (split, a note for the next developer, or close), or FAILING_RETRY_MS pass: never until the manager steps in.
   */
  private issueFailed(repo: PersistedRepo, n: number | null) {
    if (n == null || this.limited()) return; // the usage limit isn't the issue's fault
    const key = `${repo.id}#${n}`;
    const failures = (this.issueFailures.get(key)?.count ?? 0) + 1;
    this.issueFailures.set(key, { count: failures, at: Date.now() });
    if (failures === MAX_ISSUE_FAILURES) this.issueSkipped(repo, n, `failed ${failures} sessions in a row`);
  }

  /** An issue auto-assign now skips: the floor lead looks at it, else the office tries it again later (waits.ts). */
  private issueSkipped(repo: PersistedRepo, n: number, why: string) {
    const lead = this.leadOf(repo);
    if (lead) this.enqueueLead(repo, { kind: 'board', reasons: ['failing'], at: Date.now() });
    this.postMessage('office', `⚠️ Issue #${n} on ${repo.fullName} ${why}, so auto-assign skips it for now. ${lead ? `${lead.name}, the floor lead, looks at it` : 'The office tries it again in a few hours'}.`);
  }

  /**
   * Hand out work for free session slots. Finishing beats starting: QA and QA fixes on every floor go before any new issue.
   * Within each phase floors take turns (one job per floor per pass), and the starting floor rotates between calls,
   * so no repo can hog the slots.
   */
  private schedule() {
    this.tickUsage();
    this.progressTick();
    if (this.officeUpdateTick()) return; // draining for the office's own update
    this.applyTeamChanges(); // before handing out work, so agents on their way out get none
    if (this.limited()) return;
    // Management first: the CEO's jobs are short and shape everyone else's work.
    this.maybeHeartbeat();
    this.startCeoWork();
    this.stuckTick();
    this.waitsTick();
    this.startLeadWork();
    const repos = this.state.repos.filter((r) => {
      const rt = this.repoRt.get(r.id);
      return rt && rt.lastSync != null && rt.cloneStatus !== 'error';
    });
    if (repos.length === 0) return;
    this.scheduleOffset = (this.scheduleOffset + 1) % repos.length;
    const order = [...repos.slice(this.scheduleOffset), ...repos.slice(0, this.scheduleOffset)];
    for (const start of [(r: PersistedRepo) => this.startPipelineWork(r), (r: PersistedRepo) => this.startIssueWork(r)]) {
      let progress = true;
      while (progress) {
        progress = false;
        for (const repo of order) {
          if (this.slotsFull()) return;
          if (start(repo)) progress = true;
        }
      }
    }
  }

  // ---------- the office's own update ----------

  private drainInput(): DrainInput {
    const u = this.officeUpdate;
    return {
      now: Date.now(),
      behind: this.officeHead ? u.behind : 0,
      launcher: this.backend.office.launcher,
      autoUpdate: this.state.settings.autoUpdate !== false,
      requested: u.requested,
      postponedUntil: u.postponedUntil,
      postponedBehind: u.postponedBehind,
      failed: u.failed,
      failedBehind: u.failedBehind,
      drainingSince: u.drainingSince,
      sent: u.sent,
      running: this.running(),
    };
  }

  private officeUpdateView(): OfficeUpdateView {
    const u = this.officeUpdate;
    const input = this.drainInput();
    const d = drainDecision(input);
    const until = u.postponedUntil ? new Date(u.postponedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const detail = d.state === 'failed' ? u.failed : d.state === 'waiting' ? `Postponed until ${until}, or until a newer commit lands.` : null;
    return { state: d.state, behind: input.behind, launcher: input.launcher, drainingSince: u.drainingSince ?? d.drainingSince, running: input.running, detail };
  }

  private emitOfficeUpdate() {
    if (!this.officeHead) return;
    const view = this.officeUpdateView();
    const key = JSON.stringify(view);
    if (key === this.lastOfficeView) return;
    this.lastOfficeView = key;
    this.broadcast({ type: 'officeUpdate', officeUpdate: view });
  }

  /** The own-folder check found the office this many commits behind GitHub. */
  private setOfficeBehind(behind: number) {
    const u = this.officeUpdate;
    if (u.failed && u.failedBehind === null) u.failedBehind = behind; // only a newer commit retries a failed update by itself
    u.behind = behind;
    if (behind === 0) Object.assign(u, { requested: false, failed: null, failedBehind: null });
    this.officeUpdateTick();
  }

  /**
   * Take the office's own update one step (see drainDecision): drain, and once nothing is running, or the drain timed
   * out, hand it to the launcher. True while nothing new may start.
   */
  private officeUpdateTick(): boolean {
    if (!this.officeHead) return false;
    const u = this.officeUpdate;
    const d = drainDecision(this.drainInput());
    if (d.state === 'draining' && u.drainingSince === null) {
      const running = this.running();
      this.postMessage(
        'office',
        `⬆️ Updating the office (${u.behind} new commit${u.behind === 1 ? '' : 's'}). Nothing new starts${running ? ` while ${running} running session${running === 1 ? '' : 's'} finish` : ''}; then it installs and restarts.`,
      );
    }
    u.drainingSince = d.drainingSince;
    if (d.send) void this.handOver(d.timedOut);
    this.emitOfficeUpdate();
    return d.state === 'draining' || d.state === 'updating';
  }

  /** Drained: hand the update to the launcher. Sessions still running after the timeout stop the way a restart stops them. */
  private async handOver(timedOut: boolean) {
    const u = this.officeUpdate;
    const from = this.officeHead!;
    u.sent = true;
    const busy = this.state.agents.filter((a) => BUSY.includes(a.status));
    if (timedOut) this.postMessage('office', `⏱ ${busy.length} session${busy.length === 1 ? ' was' : 's were'} still running after 20 minutes. Stopped; the work goes back to the queue after the update.`);
    this.emitOfficeUpdate();
    u.handedOver = true;
    await this.writeState().catch((err) => console.warn('could not save the state', err)); // still "working": the restarted office recovers them
    for (const a of busy) this.agentRt.get(a.id)?.session?.stop();
    try {
      const result = await this.backend.office.update(from);
      if (result) await this.afterUpdate(result); // the demo: nothing restarts
    } catch (err) {
      await this.afterUpdate({ from, to: from, ok: false, error: `the launcher didn't take the update: ${oneLine(err)}`, installed: false, built: false, at: Date.now() });
    }
  }

  /** An update that didn't restart the office (the demo, or a failed hand-over): recover like a restart would, then report it. */
  private async afterUpdate(result: LastUpdate) {
    const u = this.officeUpdate;
    Object.assign(u, { sent: false, handedOver: false, requested: false, drainingSince: null });
    const interrupted = this.state.agents.filter((a) => BUSY.includes(a.status));
    const preparing = new Set(interrupted.filter((a) => a.status === 'preparing'));
    for (const a of interrupted) {
      Object.assign(a, { status: 'stopped', lastError: 'The office updated itself while this agent was working.' });
      const rt = this.agentRt.get(a.id);
      if (rt) Object.assign(rt, { session: null, currentTool: null });
    }
    this.ensureCeo(interrupted);
    this.ensureLeads(interrupted);
    this.recover(interrupted, preparing);
    interrupted.forEach((a) => this.emitAgent(a));
    await this.reportUpdate(result);
    if (!result.ok) u.failedBehind = u.behind;
    const own = this.state.repos.find((r) => this.backend.office.isOwnFolder(this.backend.mainDir(r.fullName)));
    if (own) await this.syncFolder(own);
    this.emitCeo();
    this.save();
    setTimeout(() => this.schedule(), 300);
  }

  /** One phone message about the last update (the launcher's last-update.json, or the demo's fake). */
  private async reportUpdate(result: LastUpdate) {
    const commits = result.ok && result.to ? await this.backend.office.commitsBetween(result.from, result.to) : null;
    this.postMessage('office', lastUpdateMessage(result, commits));
    Object.assign(this.officeUpdate, { failed: result.ok ? null : result.error || 'unknown error', failedBehind: null });
  }

  /** The manager's Update now (drain now, even with automatic updates off) or Later (not for 2 hours, or until a newer commit). */
  updateOffice(action: unknown): OfficeUpdateView {
    if (action !== 'now' && action !== 'later') throw new HttpError(400, 'action must be "now" or "later"');
    const u = this.officeUpdate;
    if (!this.officeHead || !this.backend.office.launcher) throw new HttpError(409, 'The office can only update itself when its launcher started it (npm run dev or npm start).');
    if (u.sent) throw new HttpError(409, 'The update is already under way.');
    if (u.behind <= 0) throw new HttpError(409, 'The office is up to date: there is nothing to update.');
    if (action === 'now') Object.assign(u, { requested: true, postponedUntil: null });
    else Object.assign(u, { requested: false, postponedUntil: Date.now() + POSTPONE_MS, postponedBehind: u.behind });
    this.officeUpdateTick();
    setTimeout(() => this.schedule(), 200);
    return this.officeUpdateView();
  }

  // ---------- the CEO ----------

  private ceo() {
    return this.state.agents.find((a) => a.id === CEO_ID)!;
  }

  /** The company always has a CEO. One cut off by a server restart picks its job back up. */
  private ensureCeo(interrupted: PersistedAgent[]) {
    let a = this.state.agents.find((x) => x.id === CEO_ID);
    if (!a) {
      a = {
        id: CEO_ID,
        name: CEO_NAME,
        repoId: '',
        role: 'ceo',
        look: lookFor(CEO_NAME),
        task: null,
        desk: 0,
        color: '#4d7399',
        hair: '#2b2118',
        skin: pick(SKIN),
        style: null,
        model: CEO_MODEL,
        effort: CEO_EFFORT,
        cli: 'claude',
        machine: null,
        status: 'idle',
        issueNumber: null,
        issueTitle: null,
        branch: null,
        prNumber: null,
        prUrl: null,
        startedAt: null,
        endedAt: null,
        costUsd: 0,
        turns: 0,
        sessionId: null,
        sessionCli: null,
        lastError: null,
        logTail: [],
      };
      this.state.agents.push(a);
      this.agentRt.set(a.id, { log: [], session: null, currentTool: null, browserUrl: null, screenshot: null, shots: [], terminal: null });
      this.appendLog(a, [{ kind: 'system', text: `🏛️ ${a.name} moved into the corner office. The CEO studies every floor, sizes its team and plans its work.` }]);
    }
    const i = interrupted.indexOf(a);
    if (i >= 0) {
      interrupted.splice(i, 1);
      a.status = 'idle';
      a.lastError = null;
      this.appendLog(a, [{ kind: 'system', text: '↺ The office server restarted. Picking the job back up.' }]);
    }
    if (this.state.ceo.job) {
      this.state.ceo.queue.unshift(this.state.ceo.job);
      this.state.ceo.job = null;
    }
    this.state.ceo.lastReviewAt ??= Date.now(); // the first review comes one heartbeat after the office opens
  }

  private ceoFloor(repoId?: string) {
    const repo = repoId ? this.state.repos.find((r) => r.id === repoId) : undefined;
    if (!repo) return null;
    return { floor: repo.floor, fullName: repo.fullName, clone: this.backend.mainDir(repo.fullName), mission: repo.mission, backlog: this.repoRt.get(repo.id)?.issues.length ?? 0 };
  }

  private ceoInfo(): CeoInfo {
    const c = this.state.ceo;
    const view = (j: CeoJob) => ({ kind: j.kind, label: jobLabel(j, this.ceoFloor(j.repoId)) });
    const min = this.state.settings.ceoHeartbeatMin;
    return {
      queue: c.queue.map(view),
      job: c.job ? view(c.job) : null,
      lastReviewAt: c.lastReviewAt,
      nextReviewAt: min > 0 && c.lastReviewAt ? c.lastReviewAt + min * 60_000 : null,
    };
  }

  private emitCeo() {
    this.broadcast({ type: 'ceo', ceo: this.ceoInfo() });
  }

  /** Queue a job for the CEO: one onboarding and one plan per floor, one review, and chat messages merge into one reply. */
  private enqueueCeo(job: CeoJob) {
    const q = this.state.ceo.queue;
    const same = q.findIndex((j) => j.kind === job.kind && (job.kind === 'review' || job.kind === 'chat' || job.kind === 'colleague' || (j.repoId === job.repoId && j.prNumber === job.prNumber)));
    if (same >= 0)
      q[same] =
        job.kind === 'chat' || job.kind === 'decision' || job.kind === 'colleague' ? { ...q[same], text: `${q[same].text}\n${job.text}`, ...(q[same].teams || job.teams ? { teams: true } : {}) } : job;
    else q.push(job);
    this.emitCeo();
    this.save();
    setTimeout(() => this.schedule(), 150);
  }

  /** Start the CEO's next job when they're free and a session slot is open. Replies to the manager go first. */
  private startCeoWork(): void {
    const a = this.state.agents.find((x) => x.id === CEO_ID);
    const c = this.state.ceo;
    // Triage moved to the floor leads: a CEO triage job saved before that has nothing left to do (stuckTick reroutes its PR).
    const stale = c.queue.filter((j) => j.kind === 'triage');
    if (stale.length) {
      c.queue = c.queue.filter((j) => !stale.includes(j));
      this.emitCeo();
      this.save();
    }
    if (!a || BUSY.includes(a.status) || c.job || c.queue.length === 0) return;
    if (this.slotsFull()) return;
    const rank: Record<CeoJob['kind'], number> = { chat: 0, decision: 0, triage: 0, colleague: 1, onboard: 1, plan: 1, review: 2 };
    // A floor's jobs wait for its clone and first sync, so the CEO has something to read.
    const ready = (j: CeoJob) => {
      const rt = j.repoId ? this.repoRt.get(j.repoId) : undefined;
      return !rt || rt.cloneStatus === 'error' || (rt.cloneStatus === 'ready' && rt.lastSync != null);
    };
    const job = [...c.queue].sort((x, y) => rank[x.kind] - rank[y.kind]).find(ready);
    if (!job) return;
    c.queue.splice(c.queue.indexOf(job), 1);
    const rt = job.repoId ? this.repoRt.get(job.repoId) : undefined;
    if (job.repoId && (!rt || rt.cloneStatus === 'error')) {
      const repo = this.state.repos.find((r) => r.id === job.repoId);
      if (repo) this.postMessage('office', `⚠️ ${a.name} couldn't study floor ${repo.floor}: the repository clone failed (${rt?.cloneError ?? 'unknown error'}).`);
      this.emitCeo();
      this.save();
      return this.startCeoWork();
    }
    void this.runCeoJob(a, job);
  }

  private ceoPromptInput(a: PersistedAgent): Parameters<typeof ceoSystemPrompt>[0] {
    const s = this.state.settings;
    return {
      name: a.name,
      company: s.companyName,
      manager: s.managerName,
      notesFile: path.join(CEO_DIR, 'NOTES.md'),
      sessionLimit: s.sessionLimit,
      maxAgents: s.maxAgents,
      scaling: s.scaling,
      email: s.email.enabled,
      teams: teamsOn(s.teams),
      autoPlan: this.state.repos.some((r) => r.autoPlan),
    };
  }

  private async runCeoJob(a: PersistedAgent, job: CeoJob) {
    const rt = this.agentRt.get(a.id)!;
    const floor = this.ceoFloor(job.repoId);
    const label = jobLabel(job, floor);
    this.state.ceo.job = job;
    Object.assign(a, { status: 'working' as AgentStatus, task: null, issueNumber: null, issueTitle: label, startedAt: Date.now(), endedAt: null, costUsd: 0, turns: 0, lastError: null });
    this.appendLog(a, [
      { kind: 'system', text: '' },
      { kind: 'system', text: `━━━ ${label} ━━━` },
    ]);
    if (job.kind === 'chat' || job.kind === 'decision') this.appendLog(a, [{ kind: 'manager', text: `▶ Manager: ${job.text}` }]);
    if (job.kind === 'colleague') this.appendLog(a, [{ kind: 'system', text: `✉️ ${job.text}` }]);
    if (job.kind === 'review') {
      this.state.ceo.lastReviewAt = Date.now();
      this.state.ceo.lastFingerprint = this.fingerprint();
      this.reviewPlanning = planReviewDue(this.planFloors(), new Set());
    } else this.reviewPlanning = [];
    this.ceoIssues = new IssueCap(MAX_ISSUES_PER_JOB);
    this.ceoAsked = askedFor(job);
    this.ceoTeams = !!job.teams;
    this.emitAgent(a);
    this.emitCeo();
    this.save();
    await fs.mkdir(CEO_DIR, { recursive: true }).catch(() => undefined);
    if (a.status !== 'working') {
      // stopped before the session started
      this.state.ceo.job = null;
      this.emitCeo();
      return;
    }
    // A chat carries on from the CEO's last session, so "why did you propose that?" has an answer.
    const how = this.sessionRuntime(a, job.kind === 'chat' ? (a.sessionId ?? undefined) : undefined);
    rt.session = this.backend.startSession(
      {
        cwd: CEO_DIR,
        prompt: ceoJobPrompt(job, floor, job.kind === 'review' ? this.reviewInput() : null, job.kind === 'decision' ? this.decisionContext(job) : null),
        systemAppend: ceoSystemPrompt(this.ceoPromptInput(a)),
        model: (rt.sessionModel = a.model || CEO_MODEL),
        effort: a.effort || CEO_EFFORT,
        browserTesting: false,
        additionalDirectories: this.state.repos.filter((r) => this.repoRt.get(r.id)?.cloneStatus === 'ready').map((r) => this.backend.mainDir(r.fullName)),
        role: 'ceo',
        office: this.officeTools(),
        ...how,
      },
      {
        log: (entries) => this.appendLog(a, entries),
        tool: (name) => {
          if (rt.currentTool === name) return;
          rt.currentTool = name;
          this.emitAgent(a);
        },
        sessionId: (id) => {
          a.sessionId = id;
          a.sessionCli = id ? 'claude' : null;
        },
        browserUrl: () => undefined,
        screenshot: () => undefined,
        turn: (text) => {
          if (job.kind === 'decision') return; // the answer goes on the card when the job ends (onCeoFinished)
          const reply = ceoReply(text);
          if (reply) this.postMessage('ceo', reply);
        },
        limited: (at) => this.limitedSession(a, at),
        usageWarning: (info) => this.paceForWarning(info),
        finished: (result) => this.onCeoFinished(a, result),
      },
    );
  }

  private onCeoFinished(a: PersistedAgent, result: SessionResult) {
    const rt = this.agentRt.get(a.id);
    if (!rt || this.officeUpdate.handedOver) return;
    rt.session = null;
    rt.currentTool = null;
    a.endedAt = Date.now();
    a.costUsd += result.costUsd;
    a.turns += result.turns;
    recordCost(this.state.ops, '', result.costUsd, a.endedAt);
    const job = this.state.ceo.job;
    if (this.state.settings.kimai.planning) this.logWork(a, job?.repoId ?? null, 'planning', a.endedAt, result);
    this.state.ceo.job = null;
    if (job?.kind === 'decision') void this.decisionAnswered(job, result.ok && !result.interrupted ? result.text : null);
    if (result.interrupted) this.interrupted(a);
    if (a.status === 'stopped') {
      // the manager already logged the stop
    } else if (!result.ok) {
      a.status = 'error';
      a.lastError = result.errors.join('; ') || 'Session failed';
      this.appendLog(a, [{ kind: 'error', text: `✗ ${a.lastError}` }]);
      const what = job ? jobLabel(job, this.ceoFloor(job.repoId)).toLowerCase() : 'working';
      this.postMessage('office', `⚠️ ${a.name} hit a problem while ${what}: ${a.lastError.slice(0, 240)}`);
    } else {
      a.status = 'done';
      const filed = this.ceoIssues.total ? ` · ${this.ceoIssues.total} issue${this.ceoIssues.total === 1 ? '' : 's'} filed` : '';
      this.appendLog(a, [{ kind: 'done', text: `✔ Done in ${this.minutes(a)}m · ${a.turns} turns${filed}` }]);
    }
    for (const id of this.ceoIssues.repos) void this.syncRepo(id);
    // A floor that plans itself and got nothing from this review (its roadmap may be done) waits for a change first.
    for (const id of this.reviewPlanning) if (!this.ceoIssues.repos.has(id)) this.planIdle.add(id);
    this.reviewPlanning = [];
    this.emitAgent(a);
    this.emitCeo();
    this.save();
    setTimeout(() => this.schedule(), 300);
  }

  /**
   * The manager's phone (or an email or Teams message of theirs) → the CEO. Injected into a running session, otherwise
   * the CEO picks it up next. `framed`: what the CEO gets instead of the phone's text (a Teams message's thread and rules).
   */
  async messageCeo(text: string, via?: PhoneMessage['via'], framed?: string) {
    const teams = via === 'teams' || via === 'teams-dm';
    const t = text.trim().slice(0, 4000);
    if (!t) throw new HttpError(400, 'Empty message');
    const forCeo = (framed ?? t).trim().slice(0, 4000);
    const a = this.ceo();
    this.postMessage('manager', t, undefined, undefined, via);
    const rt = this.agentRt.get(a.id)!;
    if (rt.session) {
      this.appendLog(a, [{ kind: 'manager', text: `▶ Manager: ${forCeo}` }]);
      this.ceoIssues.managerMessage(); // a new request: the issue cap counts from here
      this.ceoAsked = true;
      if (teams) this.ceoTeams = true; // from here on, this job closes no decision
      rt.session.send(`Message from the manager (they read your reply on their phone, so keep it short):\n${forCeo}`);
      return;
    }
    this.enqueueCeo({ kind: 'chat', text: forCeo, at: Date.now(), ...(teams ? { teams: true } : {}) });
  }

  /**
   * A colleague's email (mailInbox.ts, already framed as theirs) → the CEO, as a job of its own. Never injected into a
   * running session, never posted as the manager's and never counted as the manager asking: a colleague can't file
   * work through the CEO, answer a decision or approve anything (askedFor, colleagueOnly).
   */
  colleagueEmail(text: string) {
    const t = text.trim().slice(0, 4000);
    if (t) this.enqueueCeo({ kind: 'colleague', text: t, at: Date.now() });
  }

  /** A colleague bot's Teams message (teamsChannel.ts, framed as theirs) → the CEO: a colleague job, like their email. */
  colleagueTeams(text: string) {
    const t = text.trim().slice(0, 4000);
    if (t) this.enqueueCeo({ kind: 'colleague', text: t, at: Date.now(), teams: true });
  }

  requestReview() {
    if (this.state.repos.length === 0) throw new HttpError(400, 'Connect a repo first: the CEO needs a floor to review.');
    this.enqueueCeo({ kind: 'review', at: Date.now() });
  }

  onboardFloor(repoId: string) {
    const repo = this.repo(repoId);
    this.enqueueCeo({ kind: 'onboard', repoId: repo.id, at: Date.now() });
  }

  /** The manager hands the CEO a brief for a floor; the CEO turns it into issues and a team. */
  planFloor(repoId: string, mission?: string) {
    const repo = this.repo(repoId);
    if (typeof mission === 'string') {
      repo.mission = mission.trim().slice(0, 4000);
      this.emitRepo(repo);
    }
    if (!repo.mission) throw new HttpError(400, 'Write a brief first: what should this floor build?');
    this.enqueueCeo({ kind: 'plan', repoId: repo.id, at: Date.now() });
  }

  /** Everything the heartbeat cares about. When it hasn't changed since the last review, the review is skipped. */
  private fingerprint() {
    const data = {
      repos: this.state.repos.map((r) => {
        const rt = this.repoRt.get(r.id);
        return [r.id, r.mission, r.summary, rt?.issues.map((i) => i.number), rt?.pulls.filter((p) => p.state === 'OPEN').map((p) => p.number)];
      }),
      agents: this.state.agents.filter(isWorker).map((a) => [a.id, FREE.includes(a.status) ? 'free' : a.status]),
      qa: this.state.qa.map((q) => [q.repoId, q.prNumber, q.status]),
      requests: this.state.requests.filter((r) => r.status === 'pending').map((r) => r.id),
      autoPlan: this.state.repos.map((r) => [r.autoPlan, r.minReady]),
      missingBriefs: this.missingBriefs().map((m) => `${m.floor}#${m.kind}#${m.number}`),
    };
    return crypto.createHash('sha1').update(JSON.stringify(data)).digest('hex');
  }

  private maybeHeartbeat() {
    const min = this.state.settings.ceoHeartbeatMin;
    const c = this.state.ceo;
    if (!min || this.state.repos.length === 0 || c.job?.kind === 'review' || c.queue.some((j) => j.kind === 'review')) return;
    if (Date.now() < (c.lastReviewAt ?? 0) + min * 60_000) return;
    if (this.fingerprint() === c.lastFingerprint) {
      // Nothing changed since the last review, unless a floor that plans itself runs low on ready work.
      if (!planReviewDue(this.planFloors(), this.planIdle).length) {
        c.lastReviewAt = Date.now();
        this.emitCeo();
        this.save();
        return;
      }
    } else this.planIdle.clear();
    this.enqueueCeo({ kind: 'review', at: Date.now() });
  }

  // ---------- triage ----------

  /**
   * A PR the office can't move on its own (needs-human): the floor lead triages it first, at most MAX_TRIAGES times
   * (lead.ts stuckStep); with no lead, or its tries spent, the office gives up on it at once (giveUp: rebuilt, or the
   * manager for a business hold). True: it went to the floor lead.
   */
  private stuck(rec: QaRecord, patch: Partial<QaRecord>, why: string): boolean {
    if (!this.state.qa.includes(rec)) return false; // its PR closed: nothing is stuck
    this.setQa(rec, { ...patch, status: 'needs-human', stuckWhy: why, rebuildRetryAt: null });
    return this.routeStuck(rec);
  }

  /** Send a stuck, unescalated PR to its floor lead, or give up on it. True: it went to the floor lead. */
  private routeStuck(rec: QaRecord): boolean {
    const repo = this.state.repos.find((r) => r.id === rec.repoId);
    const lead = repo && this.leadOf(repo);
    if (!repo || stuckStep({ lead: !!lead, triages: rec.triages }) === 'give-up') {
      const note = rec.triages ? triageStep({ kind: 'stuck', triages: rec.triages }) : null;
      void this.giveUp(rec, note?.do === 'escalate' ? note.note : null);
      return false;
    }
    rec.triages += 1;
    this.enqueueLead(repo, { kind: 'triage', prNumber: rec.prNumber, at: Date.now() });
    this.setQa(rec, {}); // the card shows the lead looking
    return true;
  }

  /**
   * Every scheduler pass: stuck PRs nobody is handling (after a restart, a lead turned off, or a rebuild GitHub refused
   * whose retry is due) are routed again, so none waits for the manager by accident.
   */
  private stuckTick(now = Date.now()) {
    for (const rec of this.state.qa) {
      if (rec.status !== 'needs-human' || rec.escalated || this.givingUp.has(`${rec.repoId}#${rec.prNumber}`) || this.leadJobFor(rec)) continue;
      if (rec.rebuildRetryAt !== null) {
        if (now >= rec.rebuildRetryAt) void this.giveUp(rec, null);
        continue;
      }
      this.routeStuck(rec);
    }
  }

  /** Tell the manager a stuck PR needs them, once each time it gets stuck. note: what the lead adds. */
  private escalate(rec: QaRecord, note: string | null) {
    if (rec.status !== 'needs-human' || rec.escalated) return;
    this.setQa(rec, { escalated: true });
    const repo = this.state.repos.find((r) => r.id === rec.repoId);
    if (repo) this.postMessage('office', `⚠️ PR #${rec.prNumber} on ${repo.fullName} needs you: ${rec.stuckWhy ?? 'it is stuck'}.${note ? ` ${note}` : ''}`);
  }

  /** Who looks at a PR that just got stuck, for the phone: the floor lead, or the office. */
  private stuckBy(rec: QaRecord, triaged: boolean) {
    const repo = this.state.repos.find((r) => r.id === rec.repoId);
    const lead = triaged && repo ? this.leadOf(repo) : undefined;
    return lead ? `; ${lead.name}, the floor lead, takes a look` : '; the office rebuilds it, or asks you if it is held for a business reason';
  }

  // ---------- rebuilds ----------

  private givingUp = new Set<string>(); // repoId#pr: a giveUp in flight

  /** How often a PR's issues were rebuilt already (the most of them), and those issues. */
  private rebuildsOf(repoId: string, pull: Pick<PullInfo, 'headRefName' | 'closesIssues'> | undefined) {
    const issues = pull ? issuesResolvedBy(pull) : [];
    const count = Math.max(0, ...issues.map((n) => this.state.rebuilds.find((r) => r.repoId === repoId && r.issue === n)?.count ?? 0));
    return { issues, count };
  }

  /**
   * The office can't move a stuck PR any further (the CEO's triage budget is spent, or a triage changed nothing). A
   * technical one is closed and built again from main (rebuild.ts); a rebuild that gets stuck again, or a PR held for a
   * business reason, goes to the manager, the former with a brief whose default is to park it. note: for the manager.
   */
  private async giveUp(rec: QaRecord, note: string | null) {
    const key = `${rec.repoId}#${rec.prNumber}`;
    const repo = this.state.repos.find((r) => r.id === rec.repoId);
    if (!repo || rec.status !== 'needs-human' || rec.escalated || this.givingUp.has(key)) return;
    this.givingUp.add(key);
    try {
      const pull = this.repoRt.get(repo.id)?.pulls.find((p) => p.number === rec.prNumber);
      const [hold, talk] = pull ? await Promise.all([this.holdFor(repo, pull).catch(() => null), this.backend.discussion(repo.fullName, rec.prNumber).catch(() => null)]) : [null, null];
      const business = businessHold({ labels: pull?.labels, heldFor: rec.heldFor ?? null, hold, brief: !!talk && !!findBrief(talk.body, talk.comments) });
      const { issues, count } = this.rebuildsOf(repo.id, pull);
      const step = giveUpStep({ why: rec.stuckWhy, business, rebuilds: count });
      if (!pull || rec.status !== 'needs-human' || rec.escalated || !this.state.qa.includes(rec)) return; // moved on meanwhile
      if (step.do === 'rebuild') return void (await this.rebuildPull(repo, rec, pull, rec.triages ? 'the floor lead could not move it' : 'the office rebuilds what it can'));
      if (step.brief) {
        const hours = repo.decisionTimeoutHours;
        const deadline = deadlineOf({ firstSeen: Date.now() }, hours);
        const brief = parkBrief({ pr: rec.prNumber, title: pull.title, issues, why: rec.stuckWhy, hours });
        await this.backend.commentIssue(repo.fullName, rec.prNumber, `${renderBrief(brief, deadline ? whenLabel(deadline) : null)}\n\n<sub>Written by cubefarm: this change was already rebuilt once.</sub>\n${OFFICE_MARK}`);
        this.briefs.set(decisionKey({ repoId: repo.id, kind: 'pr', number: rec.prNumber }), brief);
        Object.assign(rec, { parkBy: deadline, parked: true });
      }
      this.escalate(rec, step.brief ? 'It was already rebuilt once: see the decision brief.' : note);
      if (step.brief) this.emitDecisions();
    } catch (err) {
      // GitHub refused the rebuild (a close or a comment): the office tries again later (stuckTick), not the manager.
      if (this.state.qa.includes(rec) && rec.status === 'needs-human' && !rec.escalated) {
        const first = rec.rebuildRetryAt === null;
        rec.rebuildRetryAt = Date.now() + REBUILD_RETRY_MS;
        if (first) this.postMessage('office', `♻️ The office couldn't rebuild PR #${rec.prNumber} on ${repo.fullName} yet (${oneLine(err)}); it tries again every ${REBUILD_RETRY_MS / 60_000} minutes.`);
        this.save();
      }
    } finally {
      this.givingUp.delete(key);
    }
  }

  /**
   * Close a stuck PR and build its change again: a plain-words comment on the PR (the branch stays), a note for the
   * next developer on its issues (or a new issue when it linked none), and the issues back in auto-assign's line.
   */
  private async rebuildPull(repo: PersistedRepo, rec: QaRecord, pull: PullInfo, by: string) {
    const base = repo.defaultBranch;
    const pr = { number: pull.number, title: pull.title, branch: pull.headRefName };
    const rt = this.repoRt.get(repo.id);
    const open = issuesResolvedBy(pull).filter((n) => !rt || issueOpen(n, this.floorState(rt)) !== false);
    let issues = open;
    let filed: number | null = null;
    if (!issues.length) {
      const details = await this.backend.prDetails(repo.fullName, pull.number).catch(() => null);
      const draft = rebuildIssue(pr, details?.body ?? '', rec.stuckWhy, base);
      filed = await this.backend.createIssue(repo.fullName, draft.title, draft.body);
      issues = [filed];
    }
    await this.backend.commentPull(repo.fullName, pull.number, closeComment(pr, rec.stuckWhy, base, open, filed));
    await this.backend.closePull(repo.fullName, pull.number);
    for (const n of open) await this.backend.commentIssue(repo.fullName, n, issueComment(pr, rec.stuckWhy, base)).catch((err) => console.warn(`rebuild: could not comment on #${n}`, err));
    const now = Date.now();
    for (const n of issues) {
      const r = this.state.rebuilds.find((x) => x.repoId === repo.id && x.issue === n);
      if (r) Object.assign(r, { count: r.count + 1, pr: pull.number, branch: pull.headRefName, at: now });
      else this.state.rebuilds.push({ repoId: repo.id, issue: n, count: 1, pr: pull.number, branch: pull.headRefName, at: now });
    }
    // Back in auto-assign's line: not held for the manager, and the closed PR no longer claims them.
    this.state.held = this.state.held.filter((h) => !(h.repoId === repo.id && issues.includes(h.issue)));
    this.dropRecord(repo, pull.number);
    this.learnPull(repo, { number: pull.number, headRefName: pull.headRefName, closesIssues: pull.closesIssues }, 'CLOSED', true);
    this.postMessage('office', `♻️ PR #${pull.number} on floor ${repo.floor} kept getting stuck (${rec.stuckWhy ?? 'no reason given'}), and ${by}. The office closed it and builds ${issues.map((n) => `#${n}`).join(', ')} again from ${base}; the old branch is kept.`);
    this.save();
    await this.syncRepo(repo.id);
    setTimeout(() => this.schedule(), 200);
  }

  /** The decision clock's part for park briefs: nobody answered in time, so the PR closes and its issues wait. */
  private async parkDueTick(now: number) {
    for (const rec of this.state.qa.filter((q) => q.parked && q.status === 'needs-human' && q.escalated)) {
      const repo = this.state.repos.find((r) => r.id === rec.repoId);
      const pull = repo && this.repoRt.get(repo.id)?.pulls.find((p) => p.number === rec.prNumber && p.state === 'OPEN');
      if (!repo || !pull || rec.parkBy === null || now < rec.parkBy) continue;
      const talk = await this.backend.discussion(repo.fullName, rec.prNumber).catch(() => null);
      if (!talk) continue;
      const since = rec.parkBy - repo.decisionTimeoutHours * 3_600_000;
      if (!parkDue({ deadline: rec.parkBy, now, replied: managerReply(talk.comments, since) !== null })) {
        rec.parkBy = null; // the manager answered: theirs now
        continue;
      }
      try {
        const issues = issuesResolvedBy(pull);
        await this.backend.commentPull(repo.fullName, pull.number, parkedComment(repo.decisionTimeoutHours, issues));
        await this.backend.closePull(repo.fullName, pull.number);
        this.dropRecord(repo, pull.number);
        this.learnPull(repo, { number: pull.number, headRefName: pull.headRefName, closesIssues: pull.closesIssues }, 'CLOSED'); // its issues wait for the manager
        this.postMessage('office', `⏱️ No reply on PR #${pull.number} on ${repo.fullName} within ${repo.decisionTimeoutHours} h, so the office closed it and parked ${issues.length ? issues.map((n) => `#${n}`).join(', ') : 'its work'} for later, as its brief recommends.`);
      } catch (err) {
        rec.parkBy = null; // once only: it stays with the manager
        this.postMessage('office', `⚠️ No reply on PR #${pull.number} on ${repo.fullName}, but the office couldn't close it: ${oneLine(err)}. It waits for you.`);
      }
    }
  }

  /** The floor lead's triage job for this PR, queued or running. */
  private leadJobFor(q: Pick<QaRecord, 'repoId' | 'prNumber'>) {
    const l = this.state.leads[q.repoId];
    if (!l) return null;
    return [l.job, ...l.queue].find((j) => j?.kind === 'triage' && j.prNumber === q.prNumber) ?? null;
  }


  /** A triage job stays live for a stuck PR or a conflict fix the lead is overseeing. */
  private stuckRecord(repoId: string, job: LeadJob) {
    if (job.kind !== 'triage') return undefined;
    return this.state.qa.find((q) => q.repoId === repoId && q.prNumber === job.prNumber && !q.escalated &&
      (q.status === 'needs-human' || (q.fixReason === 'conflict' && (q.status === 'failed' || q.status === 'fixing'))));
  }

  /** What a triage job's prompt says about its PR: the QA record and GitHub's view of it now. null: no longer stuck. */
  private async triagePr(repo: PersistedRepo, job: LeadJob): Promise<TriagePr | null> {
    const rec = this.stuckRecord(repo.id, job);
    if (!rec) return null;
    const listed = this.repoRt.get(repo.id)?.pulls.find((p) => p.number === rec.prNumber);
    const pr = await this.backend.prDetails(repo.fullName, rec.prNumber).catch(() => null);
    if ((pr ?? listed)?.state !== 'OPEN') return null;
    return {
      number: rec.prNumber,
      title: pr?.title ?? listed?.title ?? '',
      url: pr?.url ?? listed?.url ?? '',
      round: rec.round,
      why: rec.stuckWhy,
      summary: rec.summary,
      fixInstructions: rec.fixInstructions,
      mergeNote: rec.mergeNote,
      checks: pr?.checks ?? listed?.checks ?? 'none',
      failedChecks: pr?.failedChecks ?? listed?.failedChecks.map((c) => c.name) ?? [],
      pendingChecks: pr?.pendingChecks ?? listed?.pendingChecks ?? [],
      mergeable: pr?.mergeable ?? listed?.mergeable ?? 'UNKNOWN',
      mergeState: pr?.mergeState ?? listed?.mergeState ?? 'UNKNOWN',
      triage: rec.triages,
    };
  }

  /** A triage job ended (done, failed or stopped): a PR still waiting on a decision is given up on (rebuilt, as a rule). */
  private endTriage(repoId: string, job: LeadJob) {
    const rec = this.stuckRecord(repoId, job);
    const pull = rec && this.repoRt.get(rec.repoId)?.pulls.find((p) => p.number === rec.prNumber);
    const step = triageStep({ kind: 'ended', acted: !rec || (pull != null && pull.state !== 'OPEN') }); // a closed PR leaves QA on the next sync
    if (rec?.status === 'needs-human' && step.do === 'escalate') void this.giveUp(rec, step.note);
  }

  /** The stuck PR a lead's triage tool names; refused unless it is that lead's current triage (see checkTriageTarget). */
  private async triageTarget(x: { floor: number; pr: number; repoId: string }) {
    const repo = this.state.repos.find((r) => r.id === x.repoId);
    const job = this.state.leads[x.repoId]?.job;
    const pr = Number(x.pr);
    const jobFloor = repo && job?.kind === 'triage' && job.prNumber === pr ? repo.floor : null;
    const listed = repo ? this.repoRt.get(repo.id)?.pulls.find((p) => p.number === pr) : undefined;
    // The last sync may be a minute old and doesn't list closed PRs: ask GitHub about this one.
    const pull = repo && x.floor === jobFloor ? await this.backend.prDetails(repo.fullName, pr).catch(() => listed) : listed;
    const rec = repo ? this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === pr) : undefined;
    checkTriageTarget({ jobFloor, floor: x.floor, pr, pull, status: rec?.status, fixReason: rec?.fixReason });
    return { repo: repo!, rec: rec!, listed, lead: this.leadOf(repo!)?.name ?? 'The floor lead' };
  }

  /** A PR's business hold, if any (rebuild.ts businessHold): the lead may not close or rebuild it. */
  private async businessHoldOf(repo: PersistedRepo, rec: QaRecord, pull: PullInfo | undefined) {
    if (!pull) return null;
    const [hold, talk] = await Promise.all([this.holdFor(repo, pull).catch(() => null), this.backend.discussion(repo.fullName, rec.prNumber).catch(() => null)]);
    return businessHold({ labels: pull.labels, heldFor: rec.heldFor ?? null, hold, brief: !!talk && !!findBrief(talk.body, talk.comments) });
  }

  private async triageRetryQa(x: { floor: number; pr: number; repoId: string }) {
    const { repo, rec } = await this.triageTarget(x);
    await this.sendToQa(repo.id, rec.prNumber, undefined, 'office');
    return `PR #${rec.prNumber} is queued for QA round ${rec.round}.`;
  }

  private async triageSendBack(x: { floor: number; pr: number; note: string; repoId: string }) {
    const { repo, rec, lead } = await this.triageTarget(x);
    const note = String(x.note ?? '').trim();
    if (!note) throw new HttpError(400, 'Say what the developer should do: the note goes with the fix.');
    await this.sendBackToDev(repo.id, rec.prNumber, note, `${lead}, the floor lead`);
    return `PR #${rec.prNumber} goes back to a developer with QA's findings and your note.`;
  }

  private async triageRerunChecks(x: { floor: number; pr: number; repoId: string }) {
    const { repo, rec, listed } = await this.triageTarget(x);
    const runIds = failedRunIds(listed?.failedChecks ?? []);
    if (!listed || !runIds.length) {
      const failed = listed?.failedChecks.map((c) => c.name) ?? [];
      throw new HttpError(409, `PR #${rec.prNumber} has no failed GitHub Actions runs to re-run${failed.length ? ` (${failed.join(', ')} can't be re-run from here)` : ''}.`);
    }
    await this.backend.rerunFailedJobs(repo.fullName, runIds);
    const runs = `${runIds.length} failed run${runIds.length === 1 ? '' : 's'}`;
    if (rec.passedSha && rec.passedSha === listed.headSha) {
      // QA signed off on this commit: the merge gate waits for the re-run and merges if it goes green.
      this.setQa(rec, { status: 'passed', rerunSha: listed.headSha, rerunAt: Date.now(), pendingSince: null, mergeNote: 're-running a failed check' });
      return `Re-running ${runs} on PR #${rec.prNumber}. QA passed this commit, so it merges if they go green.`;
    }
    await this.sendToQa(repo.id, rec.prNumber, undefined, 'office');
    return `Re-running ${runs} on PR #${rec.prNumber}, and it is queued for QA round ${rec.round}.`;
  }

  private async triageClosePull(x: { floor: number; pr: number; comment: string; repoId: string }) {
    const { repo, rec, listed, lead } = await this.triageTarget(x);
    const comment = String(x.comment ?? '').trim();
    if (!comment) throw new HttpError(400, 'Say why the pull request is closing: the comment is posted on it.');
    const business = await this.businessHoldOf(repo, rec, listed);
    if (business) throw new HttpError(409, `PR #${rec.prNumber} waits for the manager for a business reason (${business}), so you can't close it. Escalate it with a brief if it needs them.`);
    const issues = listed ? issuesResolvedBy(listed) : [];
    await this.backend.commentPull(repo.fullName, rec.prNumber, `${comment}\n\n<sub>Closed by ${lead}, the cubefarm floor lead, after triage.${issues.length ? ' Its issue stays open, so it is built again.' : ''}</sub>\n${OFFICE_MARK}`);
    // Closing deletes no branch and leaves the issue open, so the scheduler hands it out again.
    await this.backend.closePull(repo.fullName, rec.prNumber);
    this.postMessage('office', `🗂️ ${lead} closed PR #${rec.prNumber} on floor ${repo.floor}: ${comment.split('\n')[0].slice(0, 200)}`);
    this.dropRecord(repo, rec.prNumber);
    this.learnPull(repo, { number: rec.prNumber, headRefName: listed?.headRefName ?? '', closesIssues: listed?.closesIssues ?? [] }, 'CLOSED', true); // built again
    void this.syncRepo(repo.id);
    return `Closed PR #${rec.prNumber}.${issues.length ? ` ${issues.map((n) => `#${n}`).join(', ')} stay${issues.length === 1 ? 's' : ''} open, so a developer builds it again.` : ''}`;
  }

  private async triageRebuild(x: { floor: number; pr: number; repoId: string }) {
    const { repo, rec, listed, lead } = await this.triageTarget(x);
    if (!listed) throw new HttpError(409, `PR #${rec.prNumber} isn't in the floor's last sync yet; try again in a minute.`);
    const business = await this.businessHoldOf(repo, rec, listed);
    if (business) throw new HttpError(409, `PR #${rec.prNumber} waits for the manager for a business reason (${business}), so it isn't rebuilt. Escalate it with a brief if it needs them.`);
    const { count } = this.rebuildsOf(repo.id, listed);
    if (count >= MAX_REBUILDS) throw new HttpError(409, `PR #${rec.prNumber} is already a rebuild. End the triage without acting: the office brings the manager a brief to park it.`);
    await this.rebuildPull(repo, rec, listed, `${lead}, the floor lead, chose to rebuild it`);
    return `Closed PR #${rec.prNumber}; its issue is built again from ${repo.defaultBranch}, and the old branch is kept.`;
  }

  /** Escalate is for business decisions only: it carries a complete decision brief (lead.ts escalationBrief), posted on the PR. */
  private async triageEscalate(x: { floor: number; pr: number; brief: string; repoId: string }) {
    const { repo, rec, lead } = await this.triageTarget(x);
    let brief: Brief;
    try {
      brief = escalationBrief(x.brief);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    await this.backend.commentPull(repo.fullName, rec.prNumber, `${renderBrief(brief)}\n\n<sub>Written by ${lead}, the cubefarm floor lead.</sub>\n${OFFICE_MARK}`);
    this.briefs.set(decisionKey({ repoId: repo.id, kind: 'pr', number: rec.prNumber }), brief);
    this.escalate(rec, `${lead}: ${brief.decision.split('\n')[0].slice(0, 300)}`);
    this.emitDecisions();
    return `The manager has PR #${rec.prNumber} now, with your brief in the Decision room.`;
  }

  // ---------- floor leads ----------

  /** A floor's lead, when it has one and the floor wants one. */
  private leadOf(repo: PersistedRepo) {
    return repo.floorLead ? this.state.agents.find((a) => a.role === 'lead' && a.repoId === repo.id) : undefined;
  }

  /**
   * Every floor that wants a lead has one, at the highest free desk (the team takes desks from the lowest up); a floor
   * that turned it off loses it. A lead cut off by a restart picks its job back up (loadLeads requeued it).
   */
  private ensureLeads(interrupted: PersistedAgent[] = []) {
    for (const repo of this.state.repos) {
      const a = this.state.agents.find((x) => x.role === 'lead' && x.repoId === repo.id);
      if (!repo.floorLead) {
        if (a) this.removeLead(a);
        continue;
      }
      this.state.leads[repo.id] ??= newLeadState();
      if (a) {
        const i = interrupted.indexOf(a);
        if (i >= 0) {
          interrupted.splice(i, 1);
          const l = this.state.leads[repo.id];
          if (l.job) l.queue = enqueueLead(l.queue, l.job, true);
          l.job = null;
          Object.assign(a, { status: 'idle', lastError: null });
          this.appendLog(a, [{ kind: 'system', text: '↺ The office server restarted. Picking the job back up.' }]);
        }
        continue;
      }
      const used = new Set(this.state.agents.filter((x) => x.repoId === repo.id).map((x) => x.desk));
      let desk = FLOOR_SEATS - 1;
      while (desk >= 0 && used.has(desk)) desk--;
      if (desk < 0) continue; // a full floor: the office's rebuild covers its stuck PRs until a desk frees up
      const taken = new Set(this.state.agents.map((x) => x.name));
      const name = LEAD_NAMES.find((n) => !taken.has(n)) ?? `Lead ${repo.floor}`;
      const lead: PersistedAgent = {
        id: crypto.randomUUID(),
        name,
        repoId: repo.id,
        role: 'lead',
        look: lookFor(name),
        task: null,
        desk,
        color: '#2f6f5e',
        hair: pick(HAIR),
        skin: pick(SKIN),
        style: null,
        model: '',
        effort: '',
        cli: 'claude',
        machine: null,
        status: 'idle',
        issueNumber: null,
        issueTitle: null,
        branch: null,
        prNumber: null,
        prUrl: null,
        startedAt: null,
        endedAt: null,
        costUsd: 0,
        turns: 0,
        sessionId: null,
        sessionCli: null,
        lastError: null,
        logTail: [],
      };
      this.state.agents.push(lead);
      this.agentRt.set(lead.id, { log: [], session: null, currentTool: null, browserUrl: null, screenshot: null, shots: [], terminal: null });
      this.appendLog(lead, [{ kind: 'system', text: `🧭 ${name} is floor ${repo.floor}'s lead: they triage its stuck pull requests and keep its board in order, so technical problems never wait for you.` }]);
      this.broadcast({ type: 'agent', agent: this.agentView(lead, false) });
    }
  }

  /** The floor turned its lead off (or left the building): its session stops and its queue goes; stuck PRs fall back on the rebuild. */
  private removeLead(a: PersistedAgent) {
    if (BUSY.includes(a.status)) a.status = 'stopped';
    this.agentRt.get(a.id)?.session?.stop();
    this.agentRt.get(a.id)?.terminal?.dispose();
    void fs.rm(terminalFile(a.id), { force: true }).catch(() => undefined);
    delete this.state.leads[a.repoId];
    this.state.agents = this.state.agents.filter((x) => x.id !== a.id);
    this.agentRt.delete(a.id);
    this.broadcast({ type: 'agentRemoved', agentId: a.id });
  }

  private enqueueLead(repo: PersistedRepo, job: LeadJob) {
    const l = (this.state.leads[repo.id] ??= newLeadState());
    l.queue = enqueueLead(l.queue, job);
    this.save();
    setTimeout(() => this.schedule(), 150);
  }

  /** Start each free lead's next job, when a session slot is open. Triage jobs whose PR moved on are dropped. */
  private startLeadWork() {
    this.ensureLeads(); // a lead that gave up its desk to the team sits down again once one is free
    for (const repo of this.state.repos) {
      const a = this.leadOf(repo);
      const l = this.state.leads[repo.id];
      if (!a || !l) continue;
      const stale = l.queue.filter((j) => j.kind === 'triage' && !this.stuckRecord(repo.id, j));
      if (stale.length) l.queue = l.queue.filter((j) => !stale.includes(j));
      this.boardWakeTick(repo, l);
      if (BUSY.includes(a.status) || l.job || !l.queue.length || this.slotsFull()) continue;
      const rt = this.repoRt.get(repo.id);
      if (!rt || rt.cloneStatus !== 'ready' || rt.lastSync == null) continue; // something to read first
      const job = nextLeadJob(l.queue)!;
      l.queue = l.queue.filter((j) => j !== job);
      void this.runLeadJob(a, repo, job);
    }
  }

  private async runLeadJob(a: PersistedAgent, repo: PersistedRepo, job: LeadJob) {
    const rt = this.agentRt.get(a.id)!;
    const l = this.state.leads[repo.id];
    const label = leadJobLabel(job);
    l.job = job;
    Object.assign(a, { status: 'working' as AgentStatus, task: null, issueNumber: null, issueTitle: label, startedAt: Date.now(), endedAt: null, costUsd: 0, turns: 0, lastError: null });
    this.appendLog(a, [
      { kind: 'system', text: '' },
      { kind: 'system', text: `━━━ ${label} ━━━` },
    ]);
    this.emitAgent(a);
    this.save();
    const dir = path.join(LEADS_DIR, repo.id.replace(/[^\w.-]+/g, '__'));
    await fs.mkdir(dir, { recursive: true }).catch(() => undefined);
    const pr = job.kind === 'triage' ? await this.triagePr(repo, job) : null;
    if (a.status !== 'working' || !this.state.agents.includes(a)) {
      l.job = null; // stopped before the session started
      this.endTriage(repo.id, job);
      return;
    }
    if (job.kind === 'board' && job.reasons.includes('cleanup')) Object.assign(l, { lastCleanupAt: Date.now(), fingerprint: this.boardFingerprint(repo) });
    const clone = this.backend.mainDir(repo.fullName);
    const { model, effort } = leadModel(job.kind, a, this.state.settings.lead);
    rt.sessionModel = model;
    rt.session = this.backend.startSession(
      {
        cwd: dir,
        prompt: leadJobPrompt(job, { floor: repo.floor, fullName: repo.fullName, clone }, pr, job.kind === 'board' ? this.boardFacts(repo) : null),
        systemAppend: leadSystemPrompt({ name: a.name, floor: repo.floor, fullName: repo.fullName, company: this.state.settings.companyName, notesFile: path.join(dir, 'NOTES.md') }),
        model,
        effort,
        browserTesting: false,
        additionalDirectories: [clone],
        role: 'lead',
        office: this.leadTools(repo),
        ...this.sessionRuntime(a),
      },
      {
        log: (entries) => this.appendLog(a, entries),
        tool: (name) => {
          if (rt.currentTool === name) return;
          rt.currentTool = name;
          this.emitAgent(a);
        },
        sessionId: (id) => {
          a.sessionId = id;
          a.sessionCli = id ? 'claude' : null;
        },
        browserUrl: () => undefined,
        screenshot: () => undefined,
        turn: () => undefined, // a lead never messages the manager: only an escalation's brief reaches them
        limited: (at) => this.limitedSession(a, at),
        usageWarning: (info) => this.paceForWarning(info),
        finished: (result) => this.onLeadFinished(a, repo.id, result),
      },
    );
  }

  private onLeadFinished(a: PersistedAgent, repoId: string, result: SessionResult) {
    const rt = this.agentRt.get(a.id);
    if (!rt || this.officeUpdate.handedOver) return;
    rt.session = null;
    rt.currentTool = null;
    a.endedAt = Date.now();
    a.costUsd += result.costUsd;
    a.turns += result.turns;
    recordCost(this.state.ops, repoId, result.costUsd, a.endedAt);
    if (this.state.settings.kimai.planning) this.logWork(a, repoId, 'planning', a.endedAt, result);
    const l = this.state.leads[repoId];
    const job = l?.job ?? null;
    if (l) l.job = null;
    if (job) this.endTriage(repoId, job);
    if (result.interrupted) this.interrupted(a);
    if (a.status === 'stopped') {
      // the manager already logged the stop
    } else if (!result.ok) {
      // The office's rebuild covers the PR (endTriage), and the lead takes the next job: nothing waits on the manager.
      a.status = 'done';
      a.lastError = result.errors.join('; ') || 'Session failed';
      this.appendLog(a, [{ kind: 'error', text: `✗ ${a.lastError}: the office rebuilds the PR if it is still stuck` }]);
    } else {
      a.status = 'done';
      this.appendLog(a, [{ kind: 'done', text: `✔ Done in ${this.minutes(a)}m · ${a.turns} turns` }]);
    }
    this.emitAgent(a);
    this.save();
    setTimeout(() => this.schedule(), 300);
  }

  /** floor_status: the floor as its lead sees it, compact. */
  private floorStatus(repo: PersistedRepo): string {
    const rt = this.repoRt.get(repo.id);
    const issues = rt?.issues ?? [];
    const open = new Set(issues.map((i) => i.number));
    const qa = new Map(this.state.qa.filter((q) => q.repoId === repo.id).map((q) => [q.prNumber, q]));
    return JSON.stringify({
      floor: repo.floor,
      repo: repo.fullName,
      clone: this.backend.mainDir(repo.fullName),
      defaultBranch: repo.defaultBranch,
      brief: repo.mission || null,
      settings: { autoMerge: repo.autoMerge, routineOnly: repo.routineOnly, holdPaths: repo.holdPaths, autoPlan: repo.autoPlan, minReady: repo.minReady },
      team: this.state.agents.filter((a) => a.repoId === repo.id && isWorker(a)).map((a) => ({ name: a.name, status: a.status, task: a.task, issue: a.issueNumber, pr: a.prNumber })),
      readyToStart: this.readyIssues(repo).map((r) => r.issue.number),
      issues: issues.map((i) => ({
        number: i.number,
        title: i.title,
        labels: i.labels,
        waitsFor: blockers(i.body, open),
        inProgress: this.issueTaken(repo, i.number),
        heldForManager: this.isHeld(repo.id, i.number),
      })),
      pullRequests: (rt?.pulls ?? [])
        .filter((p) => p.state === 'OPEN')
        .map((p) => {
          const q = qa.get(p.number);
          return { number: p.number, title: p.title, labels: p.labels ?? [], qa: q?.status ?? null, round: q?.round ?? null, stuckWhy: q?.status === 'needs-human' ? q.stuckWhy : null, escalated: q?.escalated ?? false, mergeable: p.mergeable, checks: p.checks };
        }),
    });
  }

  // ---------- the floor lead's board ----------

  /** What a clean-up looks at: unchanged since the last one means it is skipped (lead.ts boardWake). */
  private boardFingerprint(repo: PersistedRepo) {
    const rt = this.repoRt.get(repo.id);
    const data = [
      rt?.issues.map((i) => [i.number, i.labels.join(','), i.body.length]),
      rt?.pulls.filter((p) => p.state === 'OPEN').map((p) => p.number),
      this.state.held.filter((h) => h.repoId === repo.id).map((h) => h.issue),
      this.state.order[repo.id] ?? [],
    ];
    return crypto.createHash('sha1').update(JSON.stringify(data)).digest('hex');
  }

  /** The timer and backlog wake rules for a floor's lead, once its floor has synced. */
  private boardWakeTick(repo: PersistedRepo, l: LeadState) {
    const rt = this.repoRt.get(repo.id);
    if (!rt?.lastSync || rt.cloneStatus !== 'ready') return;
    const now = Date.now();
    const w = boardWake({ now, state: l, ready: this.readyIssues(repo).length, minReady: repo.minReady, fingerprint: this.boardFingerprint(repo) });
    l.low = w.low;
    if (w.skipCleanup) l.lastCleanupAt = now; // nothing changed: the next clean-up is in 4 hours
    if (w.reasons.length) this.enqueueLead(repo, { kind: 'board', reasons: w.reasons, at: now });
  }

  /** What a board job's prompt lists: the ready stock, held issues and issues skipped after failed sessions. */
  private boardFacts(repo: PersistedRepo): BoardFacts {
    const issues = this.repoRt.get(repo.id)?.issues ?? [];
    const title = (n: number) => issues.find((i) => i.number === n)?.title ?? '';
    return {
      ready: this.readyIssues(repo).length,
      minReady: repo.minReady,
      held: this.state.held.filter((h) => h.repoId === repo.id && !h.parked && issues.some((i) => i.number === h.issue)).map((h) => ({ issue: h.issue, title: title(h.issue), pr: h.pr })),
      failing: issues
        .map((i) => ({ issue: i.number, title: i.title, failures: this.issueFailures.get(`${repo.id}#${i.number}`)?.count ?? 0 }))
        .filter((f) => f.failures >= MAX_ISSUE_FAILURES),
    };
  }

  /**
   * The office's own fallbacks for the non-business waits (waits.ts), every scheduler pass: a held issue goes back in
   * line after a day (unless a brief parked it), an issue skipped after failed sessions is tried again after a few
   * hours, and an agent left in an error gets its desk cleared before the alarm would call the manager.
   */
  private waitsTick(now = Date.now()) {
    const due = this.state.held.filter((h) => heldReleaseDue({ since: h.since ?? this.bootAt, parked: !!h.parked }, now));
    if (due.length) {
      this.state.held = this.state.held.filter((h) => !due.includes(h));
      for (const id of new Set(due.map((h) => h.repoId))) {
        const repo = this.state.repos.find((r) => r.id === id);
        if (repo) this.emitRepo(repo);
      }
      this.postMessage('office', `↩️ ${due.map((h) => `#${h.issue}`).join(', ')} went back in line: ${due.length === 1 ? 'its PR was' : 'their PRs were'} closed a day ago and nobody closed ${due.length === 1 ? 'it' : 'them'}.`);
      this.save();
    }
    for (const [key, f] of this.issueFailures) if (failingRetryDue(f, MAX_ISSUE_FAILURES, now)) this.issueFailures.delete(key);
    for (const a of errorDesksToClear(this.state.agents, now)) {
      try {
        this.resetAgent(a.id);
        this.appendLog(a, [{ kind: 'system', text: '🩺 The office cleared the desk after the error, so the next task can start.' }]);
      } catch {
        // busy again meanwhile: nothing to clear
      }
    }
  }

  /** A brief on an issue (body or a comment), for the business-hold check. */
  private async issueHasBrief(repo: PersistedRepo, n: number) {
    const talk = await this.backend.discussion(repo.fullName, n).catch(() => null);
    return !!talk && !!findBrief(talk.body, talk.comments);
  }

  /** An open issue the lead may change: open on its floor, and (unless `inProgressOk`) nobody building it. */
  private boardIssue(repo: PersistedRepo, n: number, what: string, inProgressOk = false) {
    const issue = this.repoRt.get(repo.id)?.issues.find((i) => i.number === Number(n));
    if (!issue) throw new HttpError(404, `#${n} isn't an open issue on floor ${repo.floor}.`);
    if (!inProgressOk && this.issueTaken(repo, issue.number)) throw new HttpError(409, `#${issue.number} is in progress, so you can't ${what} it now.`);
    return issue;
  }

  /** Refused for an issue held for a business reason: the manager's call (lead.ts issueBusinessHold). */
  private async noBusinessHold(repo: PersistedRepo, issue: IssueInfo, what: string) {
    const hold = issueBusinessHold({ labels: issue.labels, brief: !!parseBrief(issue.body) || (await this.issueHasBrief(repo, issue.number)) });
    if (hold) throw new HttpError(409, `#${issue.number} is held for a business reason (${hold}), so you can't ${what} it. It waits for the manager.`);
  }

  /** Record a board change with its undo, and tell the tabs. */
  private logBoard(repo: PersistedRepo, change: BoardChange) {
    const by = this.leadOf(repo)?.name ?? 'The floor lead';
    const e: BoardEntry = { id: crypto.randomUUID().slice(0, 12), repoId: repo.id, at: Date.now(), by, change, undoneAt: null, undoError: null };
    this.state.boardLog = [...pruneBoardLog(this.state.boardLog, e.at), e];
    this.emitBoardLog();
    this.save();
    return e;
  }

  private boardLogView() {
    const floor = (id: string) => this.state.repos.find((r) => r.id === id)?.floor ?? 0;
    return lastWeek(this.state.boardLog, Date.now()).map((e) => boardView(e, floor(e.repoId)));
  }

  private emitBoardLog() {
    this.broadcast({ type: 'boardLog', boardLog: this.boardLogView() });
  }

  private async boardCloseIssue(repo: PersistedRepo, x: { number: number; note: string }) {
    const issue = this.boardIssue(repo, x.number, 'close');
    const note = String(x.note ?? '').trim().slice(0, 1000);
    if (!note) throw new HttpError(400, 'Say why it is closing: the note is posted on it.');
    await this.noBusinessHold(repo, issue, 'close');
    checkCloseIssue({ floor: repo.floor, number: issue.number, state: 'OPEN', pulls: this.repoRt.get(repo.id)?.pulls ?? [] });
    const by = this.leadOf(repo)?.name ?? 'The floor lead';
    await this.backend.closeIssue(repo.fullName, issue.number, `${note}\n\n<sub>Closed by ${by}, the cubefarm floor lead. The manager can reopen it from the office's board log.</sub>\n${OFFICE_MARK}`, 'not planned');
    this.logBoard(repo, { kind: 'close', issue: issue.number, title: issue.title, note });
    this.learnIssueClosed(repo, issue.number);
    void this.syncRepo(repo.id);
    return `Closed #${issue.number} as not planned. It is in the board log, so the manager can reopen it.`;
  }

  private async boardMerge(repo: PersistedRepo, x: { keep: number; duplicate: number; note: string }) {
    if (Number(x.keep) === Number(x.duplicate)) throw new HttpError(400, 'Name two different issues.');
    const keep = this.boardIssue(repo, x.keep, 'merge into', true);
    const dup = this.boardIssue(repo, x.duplicate, 'merge away');
    await this.noBusinessHold(repo, dup, 'merge away');
    checkCloseIssue({ floor: repo.floor, number: dup.number, state: 'OPEN', pulls: this.repoRt.get(repo.id)?.pulls ?? [] });
    const note = String(x.note ?? '').trim().slice(0, 600) || 'Nothing beyond it.';
    const by = this.leadOf(repo)?.name ?? 'The floor lead';
    await this.backend.editIssue(repo.fullName, keep.number, { body: withMergeNote(keep.body, dup, note) });
    await this.backend.closeIssue(repo.fullName, dup.number, `Duplicate of #${keep.number}: ${note}\n\n<sub>Merged by ${by}, the cubefarm floor lead. The manager can undo it from the office's board log.</sub>\n${OFFICE_MARK}`, 'not planned');
    this.logBoard(repo, { kind: 'merge', keep: keep.number, duplicate: dup.number, title: dup.title, note });
    this.learnIssueClosed(repo, dup.number);
    void this.syncRepo(repo.id);
    return `Merged #${dup.number} into #${keep.number}: #${dup.number} is closed and #${keep.number} carries the note.`;
  }

  private async boardRelabel(repo: PersistedRepo, x: { number: number; add?: string[]; remove?: string[] }) {
    const issue = this.boardIssue(repo, x.number, 'relabel', true);
    const add = [...new Set((x.add ?? []).map((l) => String(l).trim()).filter((l) => l && !issue.labels.includes(l)))];
    const remove = [...new Set((x.remove ?? []).map((l) => String(l).trim()).filter((l) => issue.labels.includes(l)))];
    try {
      checkRelabel(x.add ?? [], x.remove ?? []);
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
    if (!add.length && !remove.length) return `#${issue.number} already has those labels.`;
    await this.backend.editIssue(repo.fullName, issue.number, { addLabels: add, removeLabels: remove });
    this.logBoard(repo, { kind: 'relabel', issue: issue.number, added: add, removed: remove });
    void this.syncRepo(repo.id);
    return `Relabelled #${issue.number}.`;
  }

  private async boardReorder(repo: PersistedRepo, x: { order: number[] }) {
    const open = new Set((this.repoRt.get(repo.id)?.issues ?? []).map((i) => i.number));
    const before = (this.state.order[repo.id] ?? []).filter((n) => open.has(n));
    let after: number[];
    try {
      after = newOrder(before, (x.order ?? []).map(Number), open);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    this.state.order[repo.id] = after;
    this.logBoard(repo, { kind: 'reorder', before, after });
    setTimeout(() => this.schedule(), 200);
    return `The backlog starts with ${after.slice(0, 5).map((n) => `#${n}`).join(', ')}${after.length > 5 ? ', …' : ''}.`;
  }

  private async boardSplit(repo: PersistedRepo, x: { number: number; parts: { title: string; body: string }[]; note: string }) {
    const issue = this.boardIssue(repo, x.number, 'split');
    await this.noBusinessHold(repo, issue, 'split');
    checkCloseIssue({ floor: repo.floor, number: issue.number, state: 'OPEN', pulls: this.repoRt.get(repo.id)?.pulls ?? [] });
    const parts = (x.parts ?? []).map((p) => ({ title: String(p.title ?? '').trim().slice(0, 120), body: String(p.body ?? '').trim().slice(0, 4000) })).filter((p) => p.title && p.body);
    if (parts.length < 2 || parts.length > 5) throw new HttpError(400, 'Split it into 2 to 5 parts, each with a title and a body.');
    const note = String(x.note ?? '').trim().slice(0, 600);
    const by = this.leadOf(repo)?.name ?? 'The floor lead';
    // Only a split files issues: each part is the original's own scope, and says where it came from.
    const filed: number[] = [];
    for (const p of parts) filed.push(await this.backend.createIssue(repo.fullName, p.title, `${p.body}\n\n---\n_Split from #${issue.number} by ${by}, the cubefarm floor lead._`, issue.labels.filter((l) => !/^(swarm:hold|swarm:skip|needs-input|decided:.*)$/i.test(l))));
    await this.backend.closeIssue(repo.fullName, issue.number, `Split into ${filed.map((n) => `#${n}`).join(', ')}: ${note || 'too big for one pull request.'}\n\n<sub>Split by ${by}, the cubefarm floor lead. The manager can undo it from the office's board log.</sub>\n${OFFICE_MARK}`, 'not planned');
    this.logBoard(repo, { kind: 'split', issue: issue.number, title: issue.title, parts: filed });
    this.issueFailures.delete(`${repo.id}#${issue.number}`);
    this.learnIssueClosed(repo, issue.number);
    await this.syncRepo(repo.id);
    return `Split #${issue.number} into ${filed.map((n) => `#${n}`).join(', ')}, and closed it.`;
  }

  private async boardDepends(repo: PersistedRepo, x: { number: number; depends_on: number[] }) {
    const issue = this.boardIssue(repo, x.number, 'change the dependencies of');
    const issues = this.repoRt.get(repo.id)?.issues ?? [];
    const before = blockers(issue.body, new Set(issues.map((i) => i.number)));
    const summary = await this.setDependencies({ floor: repo.floor, number: issue.number, depends_on: x.depends_on ?? [] });
    const after = [...new Set((x.depends_on ?? []).map(Number))];
    if (before.join() !== after.join()) this.logBoard(repo, { kind: 'depends', issue: issue.number, before, after });
    return summary;
  }

  private async boardRelease(repo: PersistedRepo, x: { number: number; note?: string }) {
    const issue = this.boardIssue(repo, x.number, 'release');
    const held = this.state.held.find((h) => h.repoId === repo.id && h.issue === issue.number);
    const key = `${repo.id}#${issue.number}`;
    const failing = (this.issueFailures.get(key)?.count ?? 0) >= MAX_ISSUE_FAILURES;
    if (held?.parked) throw new HttpError(409, `#${issue.number} was parked by a decision brief: the manager hands it out again.`);
    if (!held && !failing) throw new HttpError(409, `#${issue.number} isn't waiting: it is already in line.`);
    await this.noBusinessHold(repo, issue, 'release');
    const note = String(x.note ?? '').trim().slice(0, 1000);
    if (note) await this.backend.commentIssue(repo.fullName, issue.number, `${note}\n\n<sub>From ${this.leadOf(repo)?.name ?? 'the floor lead'}, the cubefarm floor lead, for the next developer.</sub>\n${OFFICE_MARK}`);
    if (held) this.state.held = this.state.held.filter((h) => h !== held);
    this.issueFailures.delete(key);
    this.logBoard(repo, { kind: 'release', issue: issue.number, was: held ? 'held' : 'failing', pr: held?.pr ?? null });
    this.emitRepo(repo);
    setTimeout(() => this.schedule(), 200);
    return `#${issue.number} is back in line for the next free agent.`;
  }

  /** The manager undoes a board change from the Decision room (POST /api/board/:id/undo). No approval needed. */
  async undoBoardChange(id: string) {
    const e = this.state.boardLog.find((x) => x.id === id);
    if (!e) throw new HttpError(404, 'That change is no longer in the board log.');
    if (e.undoneAt !== null) throw new HttpError(409, 'That change was already undone.');
    const repo = this.state.repos.find((r) => r.id === e.repoId);
    if (!repo) throw new HttpError(404, 'That floor has left the building.');
    try {
      for (const step of undoSteps(e.change)) {
        switch (step.do) {
          case 'reopen':
            if ((await this.backend.issueState(repo.fullName, step.issue).catch(() => null)) === 'CLOSED') await this.backend.reopenIssue(repo.fullName, step.issue, step.comment);
            this.repoRt.get(repo.id)?.closedIssues.delete(step.issue);
            break;
          case 'close':
            if ((await this.backend.issueState(repo.fullName, step.issue).catch(() => null)) === 'OPEN') {
              await this.backend.closeIssue(repo.fullName, step.issue, step.comment, 'not planned');
              this.learnIssueClosed(repo, step.issue);
            }
            break;
          case 'drop-merge-note': {
            const d = await this.backend.issueDetails(repo.fullName, step.issue);
            const body = withoutMergeNote(d.body, step.duplicate);
            if (body !== d.body) await this.backend.editIssue(repo.fullName, step.issue, { body });
            break;
          }
          case 'labels':
            await this.backend.editIssue(repo.fullName, step.issue, { addLabels: step.add, removeLabels: step.remove });
            break;
          case 'order':
            this.state.order[repo.id] = step.order;
            break;
          case 'depends': {
            const d = await this.backend.issueDetails(repo.fullName, step.issue);
            const body = setDependsOn(d.body, step.deps);
            if (body !== d.body) await this.backend.editIssue(repo.fullName, step.issue, { body });
            break;
          }
          case 'hold':
            if (step.was === 'held' && !this.isHeld(repo.id, step.issue)) this.state.held.push({ repoId: repo.id, issue: step.issue, pr: step.pr ?? 0, since: Date.now(), parked: true });
            if (step.was === 'failing') this.issueFailures.set(`${repo.id}#${step.issue}`, { count: MAX_ISSUE_FAILURES, at: Date.now() });
            break;
        }
      }
      Object.assign(e, { undoneAt: Date.now(), undoError: null });
    } catch (err) {
      e.undoError = oneLine(err).slice(0, 300);
      this.emitBoardLog();
      this.save();
      throw new HttpError(502, `GitHub refused part of the undo: ${e.undoError}. Try again.`);
    } finally {
      void this.syncRepo(repo.id);
    }
    this.emitBoardLog();
    this.emitRepo(repo);
    this.save();
    this.toast('success', `Undone: ${boardView(e, repo.floor).summary.slice(0, 120)}`);
    return boardView(e, repo.floor);
  }

  // ---------- idle desks ----------

  private bootAt = Date.now();
  private deskWatch = new Map<string, { busyAt: number | null; trimmedAt: number | null }>(); // desk → what the sweeps saw
  private trimming = false;

  /** An agent's desk is in use: a task (preparing, working, testing or fixing) or a live CLI in their terminal. Hands off a fired agent's. */
  private deskBusy(a: PersistedAgent) {
    const rt = this.agentRt.get(a.id);
    return !rt || !this.state.agents.includes(a) || BUSY.includes(a.status) || !!rt.session || !!rt.terminal?.live;
  }

  /**
   * Free disk space on desks idle longer than settings.trimIdleDesksMin: every agent's desk, and each floor's preview
   * worktree while no preview runs. One desk at a time, once per idle stretch; one phone message per sweep that freed anything.
   */
  private async trimIdleDesks() {
    const min = this.state.settings.trimIdleDesksMin;
    if (!min || this.trimming) return;
    this.trimming = true;
    try {
      const now = Date.now();
      type Desk = { key: string; name: string; endedAt: number | null; busy: () => boolean; trim: (stillIdle: () => boolean) => Promise<DeskTrim | null> };
      const desks: Desk[] = [];
      for (const a of this.state.agents) {
        const repo = this.state.repos.find((r) => r.id === a.repoId);
        if (!repo) continue;
        const name = `${a.name}'s desk on ${repo.fullName}`;
        const trim = a.machine ? (idle: () => boolean) => this.backend.machines.trimDesk(a.machine!, repo.fullName, idle) : (idle: () => boolean) => this.backend.trimDesk(repo.fullName, this.agentSlug(a), idle);
        desks.push({ key: a.id, name, endedAt: a.endedAt, busy: () => this.deskBusy(a), trim });
      }
      for (const repo of this.state.repos) {
        const busy = () => !this.state.repos.includes(repo) || this.previews.active(repo);
        desks.push({ key: `preview:${repo.id}`, name: `the preview desk of ${repo.fullName}`, endedAt: null, busy, trim: (idle) => this.backend.trimDesk(repo.fullName, PREVIEW_SLUG, idle) });
      }
      for (const key of this.deskWatch.keys()) if (!desks.some((d) => d.key === key)) this.deskWatch.delete(key);
      const seen = desks.map((d) => {
        const w = this.deskWatch.get(d.key) ?? { busyAt: null, trimmedAt: null };
        this.deskWatch.set(d.key, w);
        const busy = d.busy();
        if (busy) w.busyAt = now;
        return { key: d.key, busy, idleSince: idleSince(d.endedAt, w.busyAt, this.bootAt), trimmedAt: w.trimmedAt };
      });
      const due = new Set(desksToTrim(seen, min, now));
      let freed = 0;
      let count = 0;
      for (const d of desks.filter((x) => due.has(x.key))) {
        // Asked again inside the repo lock: a task that started since is never pulled out from under its agent.
        const result = await d.trim(() => !d.busy()).catch((err) => {
          console.warn(`could not trim ${d.name}:`, oneLine(err));
          return undefined;
        });
        if (result === undefined) continue;
        // Folders Windows still had locked are tried again at the next sweep.
        if (!result?.skipped.length) this.deskWatch.get(d.key)!.trimmedAt = Date.now();
        if (!result?.freed) continue;
        freed += result.freed;
        count++;
        const locked = result.skipped.length ? `; still locked: ${result.skipped.join(', ')}` : '';
        console.log(`trimmed ${d.name}: freed ${formatBytes(result.freed)} (${result.removed.join(', ')})${locked}`);
      }
      if (count) this.postMessage('office', freedMessage(freed, count));
    } finally {
      this.trimming = false;
    }
  }

  // ---------- the watchdog and the office doctor (#262) ----------

  private activity = new Map<string, number>(); // agent id -> their session's latest output or tool activity
  private watch: WatchMemory = { remedied: new Map(), nudged: new Map() };
  private doctor: DoctorFinding[] = [];
  private ignored = new Set<string>(); // findings the manager ignored, until they go away
  private lastDoctor = '';
  private silenced = new Set<string>(); // sessions the demo's pretend restart cut off: their end is ignored
  private stalled = new Set<string>(); // the demo's stuck sessions

  /**
   * A session about to start in a desk folder that's gone: the desk is set up again first, on the same branch (at the
   * PR's head when there is one). Null when it couldn't be (prepare() said why) or the agent was stopped meanwhile.
   */
  private async restoreDesk(a: PersistedAgent, repo: PersistedRepo): Promise<string | null> {
    a.status = 'preparing';
    this.appendLog(a, [{ kind: 'system', text: 'Their desk folder is gone, so it is set up again first.' }]);
    this.emitAgent(a);
    const desk = await this.prepare(a, repo, { pr: a.prNumber ?? undefined }, a.branch ?? `swarm/desk-${this.agentSlug(a)}`);
    return desk?.cwd ?? null;
  }

  /** When an agent's session last showed signs of life. Claude Code reports every step; other CLIs may only report a turn's end, so their terminal output counts too. */
  private activeAt(a: PersistedAgent) {
    const term = this.agentRt.get(a.id)?.terminal;
    const cli = a.sessionCli ?? (a.cli || this.state.settings.defaultCli);
    return Math.max(this.activity.get(a.id) ?? a.startedAt ?? Date.now(), cli !== 'claude' && term ? term.outputAt : 0);
  }

  /** The agent's task as the office knows it now (closeCleanup.ts). */
  private workOf(a: PersistedAgent): WorkState {
    const rt = this.repoRt.get(a.repoId);
    if (!rt || !a.task) return 'unknown';
    const f = this.floorState(rt);
    const issue = a.task === 'issue' && a.issueNumber != null ? issueOpen(a.issueNumber, f) : null;
    return workState(issue === null ? null : issue ? 'OPEN' : 'CLOSED', a.prNumber != null ? (pullNow(a.prNumber, f)?.state ?? null) : null);
  }

  /** Every minute: find what's stuck (watchdog.ts), heal what can safely be healed, and list the rest for the doctor. heal false: only list. */
  private watchdogTick(heal = true) {
    const now = Date.now();
    forget(this.watch, now);
    const agents: WatchAgent[] = this.state.agents.map((a) => ({
      id: a.id,
      name: a.name,
      repoId: a.repoId,
      role: a.role,
      status: a.status,
      task: a.task,
      issueNumber: a.issueNumber,
      prNumber: a.prNumber,
      startedAt: a.startedAt,
      activeAt: this.activeAt(a),
      work: this.workOf(a),
    }));
    const unclosed = this.state.repos.flatMap((r) => {
      const rt = this.repoRt.get(r.id);
      return rt?.lastSync ? unclosedIssues(r.id, rt.issues.map((i) => i.number), rt.pulls) : [];
    });
    const { auto, doctor } = triage(diagnose(agents, this.state.qa, unclosed, now), this.watch, now);
    if (heal) {
      const done = auto.map(({ problem, remedy }) => this.remedy(problem, remedy, now)).filter((t): t is string => !!t);
      if (done.length) {
        this.postMessage('office', `🩺 The watchdog ${nameList(done)}.`);
        setTimeout(() => this.schedule(), 200);
      }
    }
    const agent = (id: string | null) => this.state.agents.find((x) => x.id === id);
    this.doctor = doctor.map((p) => finding(p, (id) => agent(id)?.name ?? null, agent(p.agentId) ? this.workOf(agent(p.agentId)!) : null, now));
    for (const id of this.ignored) if (!this.doctor.some((f) => f.id === id)) this.ignored.delete(id);
    this.emitDoctor();
  }

  /** Apply an automatic remedy. Returns what to tell the manager, or null. */
  private remedy(p: Problem, remedy: Remedy, now: number): string | null {
    const a = p.agentId ? this.state.agents.find((x) => x.id === p.agentId) : undefined;
    const rec = p.prNumber != null ? this.state.qa.find((q) => q.repoId === p.repoId && q.prNumber === p.prNumber) : undefined;
    const what = p.prNumber != null ? `PR #${p.prNumber}` : `#${p.issueNumber}`;
    const mins = Math.round((now - p.since) / 60_000);
    if (remedy === 'nudge') {
      const session = a && this.agentRt.get(a.id)?.session;
      if (!a || !session) return null;
      this.watch.nudged.set(p.key, now);
      this.appendLog(a, [{ kind: 'system', text: `🩺 No sign of life for ${mins} minutes: the office nudged them.` }]);
      session.send(nudgeText(now - p.since));
      return null;
    }
    this.watch.remedied.set(p.key, now);
    if (remedy === 'requeue' && a) {
      this.requeue(a, `the watchdog put ${what} back in line after ${mins} ${p.kind === 'quiet' ? 'quiet minutes and a nudge' : 'minutes setting up a desk'}`);
      return `put ${a.name}'s ${what} back in line (${p.kind === 'quiet' ? `quiet for ${mins} minutes, even after a nudge` : `stuck setting up a desk for ${mins} minutes`})`;
    }
    if (remedy === 'clear' && a) {
      this.requeue(a, `${what} is already ${this.workOf(a) === 'merged' ? 'merged' : 'closed'}`);
      return `cleared ${a.name}'s desk (${what} was finished)`;
    }
    if (remedy === 'retry-qa' && rec) {
      this.setQa(rec, { status: 'queued', qaAgentId: null });
      return `sent PR #${rec.prNumber} back to QA (nobody was testing it)`;
    }
    if (remedy === 'refix' && rec) {
      this.setQa(rec, { status: 'failed' });
      return `put PR #${rec.prNumber}'s fix back in line (nobody was on it)`;
    }
    return null;
  }

  /** Stop the agent if they're busy and put their work back in line, without a strike: an issue back on the board, a QA run or fix back in its PR's queue. */
  private requeue(a: PersistedAgent, why: string) {
    for (const q of this.state.qa) {
      if (q.qaAgentId === a.id && q.status === 'testing') this.setQa(q, { status: 'queued', qaAgentId: null });
      if (q.devAgentId === a.id && q.status === 'fixing') this.setQa(q, { status: 'failed' });
    }
    if (BUSY.includes(a.status)) {
      // A desk stuck setting up: whatever hangs in it (an install, a checkout) is stopped, so prepare() gives up.
      const repo = this.state.repos.find((r) => r.id === a.repoId);
      if (repo && a.status === 'preparing') void this.releaseDesk(a, repo).catch(() => undefined);
      this.stopForClosure(a, why);
    } else this.dropTask(a, `↺ ${why[0].toUpperCase()}${why.slice(1)}. Cleared desk.`);
    this.save();
  }

  // ---------- the stuck-screen watchdog (stuckScreen.ts) ----------

  private screens = new Map<string, { startedAt: number | null; hash: string; changedAt: number }>(); // agent id -> their screen
  private stuckStrikes = new Map<string, number>(); // task key -> restarts it had for a stuck screen
  private toolSeen = new Set<string>(); // agents whose current session has used a tool
  private mcpAnswered = new WeakSet<SessionHandle>(); // sessions whose project-MCP dialog the office answered
  private mcpNoted = new Set<string>(); // floors whose project-MCP dialog the phone heard about

  /** Every few seconds: busy agents' terminals. The project-MCP dialog is answered at once; a screen frozen for stuckMinutes is stuck. */
  private screenTick() {
    if (this.state.settings.runtime !== 'terminal' || !this.backend.terminals) return this.screens.clear();
    const now = Date.now();
    for (const a of this.state.agents) {
      const rt = this.agentRt.get(a.id);
      if (!rt || !BUSY.includes(a.status)) {
        this.screens.delete(a.id);
        continue;
      }
      const screen = rt.terminal?.screen() ?? '';
      // Before the session's first tool call only: later, the same words could be a file the agent is reading.
      if (rt.session && rt.terminal && !this.toolSeen.has(a.id) && !this.mcpAnswered.has(rt.session) && isMcpDialog(screen)) {
        this.mcpAnswered.add(rt.session);
        rt.terminal.press('\x1b'); // Esc: reject them all (not a viewer's key, so it doesn't count as interrupting the turn)
        this.appendLog(a, [{ kind: 'system', text: '🔌 Rejected the repo\'s project MCP servers (.mcp.json) so the session could start.' }]);
        if (!this.mcpNoted.has(a.repoId)) {
          this.mcpNoted.add(a.repoId); // once per floor: every session there would ask the same
          this.postMessage('office', `🔌 ${a.name}'s Claude Code asked about ${a.repoId}'s .mcp.json servers; the office rejected them so ${a.name} could start.`);
        }
      }
      const hash = screenHash(screen);
      let seen = this.screens.get(a.id);
      if (!seen || seen.startedAt !== a.startedAt) this.screens.set(a.id, (seen = { startedAt: a.startedAt, hash, changedAt: now }));
      else if (seen.hash !== hash) Object.assign(seen, { hash, changedAt: now });
      if (a.role === 'ceo' || !a.task) continue;
      const key = this.stuckKey(a);
      const action = stuckDecision({ status: a.status, lastChange: seen.changedAt, now, strikes: this.stuckStrikes.get(key) ?? 0, stuckMinutes: this.state.settings.stuckMinutes });
      if (action !== 'none') this.onStuck(a, action, key, now - seen.changedAt, screen);
    }
  }

  /** The task, whoever holds it: an issue, or a PR's QA run or fix. */
  private stuckKey(a: PersistedAgent) {
    return a.task === 'issue' ? `${a.repoId}#i${a.issueNumber}` : `${a.repoId}#${a.task}${a.prNumber}`;
  }

  /** A stuck agent: restarted the first time (their work back in line, no strike), and the task left to the manager the second. */
  private onStuck(a: PersistedAgent, action: Exclude<StuckAction, 'none'>, key: string, frozenMs: number, screen: string) {
    const mins = Math.max(1, Math.round(frozenMs / 60_000));
    const what = a.task === 'issue' ? `#${a.issueNumber}` : `PR #${a.prNumber}${a.task === 'qa' ? "'s QA" : "'s fix"}`;
    const repo = this.state.repos.find((r) => r.id === a.repoId);
    const rec = a.prNumber != null ? this.state.qa.find((q) => q.repoId === a.repoId && q.prNumber === a.prNumber) : undefined;
    this.screens.delete(a.id);
    if (action === 'restart') {
      this.stuckStrikes.set(key, 1);
      this.requeue(a, `the screen hadn't changed for ${mins} minutes, so the office restarted ${what}`);
    } else {
      this.stuckStrikes.delete(key); // given up: a hand assignment starts with a clean slate
      // Auto-assign skips an issue that failed this often; a PR's QA or fix goes to "needs you" the way stuck PRs do.
      const issue = a.task === 'issue' ? a.issueNumber : null;
      if (issue != null) this.issueFailures.set(`${a.repoId}#${issue}`, { count: MAX_ISSUE_FAILURES, at: Date.now() });
      this.requeue(a, `the screen hadn't changed for ${mins} minutes a second time, so ${what} ${issue != null ? 'is skipped for now' : 'goes to the floor lead'}`);
      if (issue != null && repo) this.issueSkipped(repo, issue, `froze ${a.name}'s terminal twice`);
      if (rec) this.stuck(rec, {}, `${a.name}'s session got stuck on it twice`);
    }
    this.postMessage('office', stuckMessage(a.name, mins, `${what}${repo && this.state.repos.length > 1 ? ` on ${repo.fullName}` : ''}`, action, lastScreenLine(screen)));
    setTimeout(() => this.schedule(), 200);
  }

  private doctorView(): DoctorFinding[] {
    return this.doctor.filter((f) => !this.ignored.has(f.id));
  }

  private emitDoctor() {
    const doctor = this.doctorView();
    const key = JSON.stringify(doctor);
    if (key === this.lastDoctor) return;
    this.lastDoctor = key;
    this.broadcast({ type: 'doctor', doctor });
  }

  /** The doctor's one-click fix (POST /api/doctor/fix): the console's own actions, for the finding they were offered on. */
  async doctorFix(id: unknown, fix: unknown) {
    const f = this.doctor.find((x) => x.id === id);
    if (!f) throw new HttpError(404, 'That finding is gone: the office may have sorted it out already.');
    if (!f.fixes.includes(fix as DoctorFix)) throw new HttpError(400, `"${String(fix)}" doesn't fix this one. Try ${f.fixes.join(' or ')}.`);
    const a = f.agentId ? this.state.agents.find((x) => x.id === f.agentId) : undefined;
    const rec = f.prNumber != null ? this.state.qa.find((q) => q.repoId === f.repoId && q.prNumber === f.prNumber) : undefined;
    const need = <T>(x: T | undefined, what: string): T => {
      if (!x) throw new HttpError(404, `${what} is gone: the office may have sorted it out already.`);
      return x;
    };
    if (fix === 'stop') this.stopAgent(need(a, 'That agent').id);
    else if (fix === 'clear') this.resetAgent(need(a, 'That agent').id);
    else if (fix === 'requeue') this.requeue(need(a, 'That agent'), 'the manager put the work back in line from the office doctor');
    else if (fix === 'retry-qa') {
      const r = need(rec, `PR #${f.prNumber}'s QA record`);
      this.resetManagerFixBudget(f.repoId, f.prNumber!);
      this.clearPrepStrikes(f.repoId, f.prNumber!);
      this.setQa(r, { status: 'queued', qaAgentId: null });
    } else if (fix === 'send-back') {
      const r = need(rec, `PR #${f.prNumber}'s QA record`);
      // A PR left "testing" or "fixing" with nobody on it goes back to a developer as it is; otherwise it's the console's Send back.
      if (r.status === 'testing' || r.status === 'fixing') {
        this.resetManagerFixBudget(f.repoId, f.prNumber!);
        this.setQa(r, { status: 'failed', qaAgentId: null });
      } else await this.sendBackToDev(f.repoId, f.prNumber!);
    } else if (fix === 'close-issue') await this.closeIssueByManager(f.repoId, f.issueNumber!, f.prNumber ?? undefined);
    this.watchdogTick(false);
    setTimeout(() => this.schedule(), 200);
    return this.doctorView();
  }

  /** "Ignore" on a finding: hidden until it goes away (and shows again if it comes back). */
  doctorIgnore(id: unknown) {
    if (!this.doctor.some((f) => f.id === id)) throw new HttpError(404, 'That finding is gone already.');
    this.ignored.add(String(id));
    this.emitDoctor();
    return this.doctorView();
  }

  /**
   * The demo's scenarios (POST /api/doctor/demo). restart: an office restart that finds finished work and desks gone ·
   * stuck: a session goes quiet for 20 minutes · later: 10 more minutes pass for the stuck ones · unclosed: an issue
   * a merged PR resolved stays open · check: the watchdog looks now.
   */
  async demoDoctor(action: unknown): Promise<{ text: string; doctor: DoctorFinding[] }> {
    const dd = this.backend.demoDoctor;
    if (!dd) throw new HttpError(404, 'The office doctor can only be tried out in the demo office.');
    let text = 'The watchdog looked.';
    if (action === 'restart') text = await this.demoRestart(dd);
    else if (action === 'stuck') {
      const a = this.state.agents.find((x) => isWorker(x) && x.status === 'working' && !this.stalled.has(x.id) && this.agentRt.get(x.id)?.session && dd.stall(x.id));
      if (!a) throw new HttpError(409, 'Nobody is working right now. Wait for someone to start an issue, then try again.');
      this.stalled.add(a.id);
      this.activity.set(a.id, Date.now() - QUIET_MS - 60_000);
      this.watchdogTick();
      text = `${a.name} went quiet 21 minutes ago (pretend), and the watchdog nudged them.`;
    } else if (action === 'later') {
      const skip = NUDGE_WAIT_MS + 60_000;
      for (const id of this.stalled) {
        if (!this.state.agents.some((a) => a.id === id && a.status === 'working')) this.stalled.delete(id);
        else this.activity.set(id, (this.activity.get(id) ?? Date.now()) - skip);
      }
      for (const [key, at] of this.watch.nudged) if ([...this.stalled].some((id) => key.includes(`:${id}:`))) this.watch.nudged.set(key, at - skip);
      this.watchdogTick();
      text = 'Eleven more minutes passed for the stuck sessions.';
    } else if (action === 'unclosed') {
      const repo = this.state.repos[0];
      const made = repo && dd.unclosedMerge(repo.fullName, 15 * 60_000);
      if (!made) throw new HttpError(409, 'The first floor has no open issue to leave open.');
      await this.syncRepo(repo.id);
      this.watchdogTick();
      text = `PR #${made.pr} merged 15 minutes ago (pretend), but issue #${made.issue} is still open.`;
    } else if (action === 'check') this.watchdogTick();
    else throw new HttpError(400, 'action must be "restart", "stuck", "later", "unclosed" or "check"');
    return { text, doctor: this.doctorView() };
  }

  /**
   * The demo's restart, in place: of the people working, one's CLI keeps going (followed again), the others' sessions
   * end as if the office stopped and their desks are gone, and half of those finished their work on GitHub meanwhile.
   * Then the office reconciles as it does after a real restart.
   */
  private async demoRestart(dd: NonNullable<Backend['demoDoctor']>): Promise<string> {
    if (this.state.agents.some((a) => a.status === 'preparing')) throw new HttpError(409, 'Someone is still setting up a desk. Try again in a moment.');
    const busy = this.state.agents.filter((a) => a.role !== 'ceo' && a.status === 'working' && a.task && this.agentRt.get(a.id)?.session);
    if (busy.length < 2) throw new HttpError(409, 'Wait until at least two people are working, then try again.');
    const [keep, ...rest] = busy;
    rest.forEach((a, i) => {
      const repo = this.repo(a.repoId);
      dd.dropDesk(this.deskOf(a, repo));
      if (i % 2 === 0) {
        if (a.task === 'issue' && !a.prNumber && a.issueNumber) dd.finishQuietly(repo.fullName, 'issue', a.issueNumber);
        else if (a.prNumber) dd.finishQuietly(repo.fullName, 'pr', a.prNumber);
      }
      const rt = this.agentRt.get(a.id)!;
      const session = rt.session;
      rt.session = null;
      rt.currentTool = null;
      this.silenced.add(a.id);
      session?.stop();
      this.silenced.delete(a.id);
    });
    const restart = await this.reconcileRestart((a) => a === keep); // keep's session never stopped: nothing to reattach
    for (const a of restart.interrupted) if (!restart.preparing.has(a)) this.logCutOff(a, Date.now());
    this.finishRestart(restart);
    setTimeout(() => this.schedule(), 500);
    return restartMessage(restart.counts) ?? 'Restarted: nothing to do.';
  }

  // ---------- progress: coins, decorations, achievements and careers (#210, #226) ----------

  /** Tell the ledger something happened; send on whatever it changed. emitAgents false: the caller emits them. */
  private ledger(ev: LedgerEvent, emitAgents = true) {
    this.fanout(applyLedger(this.state.progress, ev), emitAgents);
  }

  private fanout(fx: Effects, emitAgents = true) {
    if (!fx.changed) return;
    if (fx.reward) this.broadcast({ type: 'reward', reward: fx.reward });
    if (emitAgents) {
      for (const id of fx.careers) {
        const a = this.state.agents.find((x) => x.id === id);
        if (a) this.emitAgent(a);
      }
    }
    for (const u of fx.unlocked) {
      const def = achievementDef(u.id);
      if (!def) continue;
      this.postMessage('office', `🏆 Achievement unlocked: ${def.icon} ${def.name}. ${def.blurb} (${u.detail}). Its trophy is on the lobby's shelf.`);
      this.toast('success', `🏆 Achievement unlocked: ${def.icon} ${def.name}`);
    }
    if (fx.progress) this.broadcast({ type: 'progress', progress: this.progressView() });
    this.save();
  }

  private progressView(): ProgressView {
    return progressView(this.state.progress, this.state.repos.map((r) => r.id));
  }

  /** Who wrote a PR, as far as the office knows: its QA record's author, the one holding it, or the one its branch is named after. */
  private prAuthor(repo: PersistedRepo, pr: PullInfo): string | null {
    const devs = this.state.agents.filter((a) => a.repoId === repo.id && isWorker(a));
    const rec = this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === pr.number);
    if (rec?.devAgentId && devs.some((a) => a.id === rec.devAgentId)) return rec.devAgentId;
    const holder = devs.find((a) => a.task !== 'qa' && (a.prNumber === pr.number || a.branch === pr.headRefName));
    if (holder) return holder.id;
    const m = /^swarm\/issue-\d+-(.+)$/i.exec(pr.headRefName);
    return m ? (devs.find((a) => slugify(a.name) === m[1].toLowerCase())?.id ?? null) : null;
  }

  /** The scheduler's beat: a new day for the ledger, and a full house when everyone on a floor is busy at once. */
  private progressTick() {
    const now = Date.now();
    this.ledger({ kind: 'tick', at: now });
    for (const r of this.state.repos) {
      const team = this.state.agents.filter((a) => a.repoId === r.id && isWorker(a));
      if (team.length >= FULL_HOUSE && team.every((a) => BUSY.includes(a.status))) this.ledger({ kind: 'full-house', repoName: r.fullName, people: team.length, at: now });
    }
  }

  private command(r: CommandResult): ProgressView {
    if ('error' in r) throw new HttpError(409, r.error);
    this.fanout(r.effects);
    return this.progressView();
  }

  /** The lobby kiosk's Buy: a decoration for a floor, paid with its coins. It waits in the floor's decor box. */
  buyDecoration(repoId: string, item: unknown): ProgressView {
    return this.command(buyDecor(this.state.progress, this.repo(repoId).id, item));
  }

  /** Put a decoration in one of a floor's slots, move it to another, or (slot null) back in the floor's decor box. */
  placeDecoration(repoId: string, body: { item?: unknown; slot?: unknown; from?: unknown }): ProgressView {
    const repo = this.repo(repoId);
    const spot = (v: unknown) => (v === null || v === undefined ? null : typeof v === 'string' ? v : undefined);
    const slot = spot(body.slot);
    const from = spot(body.from);
    if (slot === undefined || from === undefined) throw new HttpError(400, 'slot and from are decoration spots (or null)');
    return this.command(placeDecor(this.state.progress, repo.id, repo.fullName, { item: body.item, slot, from }, Date.now()));
  }

  /** The player finished a coffee; `id` is the browser's own for it, so a retried report counts once. */
  drankCoffee(id: unknown) {
    if (typeof id !== 'string' || !/^[\w-]{4,80}$/.test(id)) throw new HttpError(400, 'A coffee needs an id');
    this.ledger({ kind: 'coffee', id, at: Date.now() });
    return { coffees: this.state.progress.coffees };
  }

  /** Demo only, for QA: coins for a floor (`coins`), or more time on the team (`tenure`, everyone without an agent id). */
  demoProgress(body: { action?: unknown; repoId?: unknown; coins?: unknown; agentId?: unknown; days?: unknown }): ProgressView {
    if (!this.backend.demo) throw new HttpError(403, 'Only the demo office hands out coins and tenure');
    if (body.action === 'coins') return this.command(grantCoins(this.state.progress, this.repo(String(body.repoId ?? '')).id, Number(body.coins)));
    if (body.action === 'tenure') {
      const agentId = typeof body.agentId === 'string' && body.agentId ? this.agent(body.agentId).id : undefined;
      return this.command(addTenure(this.state.progress, Number(body.days), agentId));
    }
    throw new HttpError(400, 'action is "coins" or "tenure"');
  }

  // ---------- the phone ----------

  private postMessage(from: PhoneMessage['from'], text: string, requestId?: string, emailId?: string, via?: PhoneMessage['via']) {
    const m: PhoneMessage = { id: this.messageSeq++, from, text: text.trim().slice(0, 6000), at: Date.now(), ...(requestId ? { requestId } : {}), ...(emailId ? { emailId } : {}), ...(via ? { via } : {}) };
    const v = this.state.settings.voice;
    if (v.provider !== 'off' && speaks(m, v)) m.voice = v.provider; // what the phone's ▶ replays it with
    this.state.messages.push(m);
    if (this.state.messages.length > KEEP_MESSAGES) this.state.messages.splice(0, this.state.messages.length - KEEP_MESSAGES);
    this.broadcast({ type: 'message', message: m });
    this.save();
    // Proposals and emails are notified as such (proposeHire, proposeLetGo, ceoEmail).
    if (from === 'ceo' && !requestId && !emailId) this.notifier.notify('ceoMessage', this.ceo().name, plainText(m.text), `${this.ceo().name}: ${plainText(m.text, 100)}`);
    return m;
  }

  /** The team's holiday greeting (shared/themes.ts) from the CEO, once a day while a theme is on. */
  private greet() {
    const text = dueGreeting(new Date(), this.state.settings.themes, this.state.settings.managerName || this.user || '', this.state.messages);
    if (text) this.postMessage('ceo', text);
  }

  // ---------- notifications ----------

  private notifyNeedsHuman(rec: QaRecord) {
    const repo = this.state.repos.find((r) => r.id === rec.repoId);
    const pull = this.repoRt.get(rec.repoId)?.pulls.find((p) => p.number === rec.prNumber);
    const name = repo?.fullName.split('/')[1] ?? rec.repoId;
    const url = pull?.url ?? (repo ? `${repo.url}/pull/${rec.prNumber}` : '');
    const title = pull?.title ?? `PR #${rec.prNumber}`;
    if (rec.parked && repo) {
      // A rebuild stuck again: the phone gets its brief, like the decision clock's alerts.
      const brief = parkBrief({ pr: rec.prNumber, title, issues: pull ? issuesResolvedBy(pull) : [], why: rec.stuckWhy, hours: repo.decisionTimeoutHours });
      const n = briefAlert({ kind: 'pr', number: rec.prNumber, title, floor: name }, brief, rec.parkBy ? whenLabel(rec.parkBy) : null, DECISION_MAX);
      const office = this.state.settings.notify.officeUrl;
      return this.notifier.notify('needsHuman', n.title, n.body, n.title, office ? decisionLink(office, repo.id, rec.prNumber) : url || undefined);
    }
    const d = decisionNote(stuckPrDecision(name, { number: rec.prNumber, title, url }, rec.stuckWhy));
    this.notifier.notify('needsHuman', d.title, d.body, d.line, url || undefined);
  }

  private notifyMerge(repo: PersistedRepo, n: number, title: string) {
    const name = repo.fullName.split('/')[1];
    this.notifier.notify('merge', `Merged PR #${n}`, `${name}${title ? `: ${title}` : ''}`, `${name} #${n}${title ? ` ${title}` : ''}`);
  }

  /** Agents stuck in an error for STUCK_ERROR_MS: the manager hears once per error (checked every minute). */
  private notifyStuck() {
    const now = Date.now();
    for (const { agent: a, key } of stuckAgents(this.state.agents, now, this.toldStuck)) {
      this.toldStuck.add(key);
      const repo = this.state.repos.find((r) => r.id === a.repoId);
      const mins = Math.round((now - (a.endedAt ?? now)) / 60_000);
      this.notifier.notify('agentError', `${a.name} needs help`, `In an error for ${mins} minutes${repo ? ` on floor ${repo.floor}` : ''}: ${clip(a.lastError ?? 'their session failed', 200)}`, `${a.name}${repo ? ` (floor ${repo.floor})` : ''}`);
    }
    for (const key of this.toldStuck) if (!this.state.agents.some((a) => key === `${a.id}:${a.endedAt ?? 0}` && a.status === 'error')) this.toldStuck.delete(key);
  }

  markPhoneRead(at: number) {
    const t = Math.min(Number(at) || Date.now(), Date.now());
    if (t <= this.state.phoneReadAt) return;
    this.state.phoneReadAt = t;
    this.broadcast({ type: 'phoneRead', at: t });
    this.save();
  }

  // ---------- ping-pong ----------

  /**
   * A ping-pong game finished on `repoId`'s floor (the client plays it): onto that floor's leaderboard it goes.
   * `players` are 'player' (the manager) or agents on the floor, `score` their points in the same order.
   */
  recordPong(repoId: string, body: unknown) {
    this.repo(repoId);
    const game = parsePongResult(body);
    if ('error' in game) throw new HttpError(400, game.error);
    const [a, b] = game.players.map((id) => {
      if (id === PONG_PLAYER) return { id, name: this.state.settings.managerName.trim() || 'Manager' };
      const agent = this.state.agents.find((x) => x.id === id && x.repoId === repoId);
      if (!agent) throw new HttpError(400, `${id} doesn't work on this floor`);
      return { id, name: agent.name };
    });
    const board = recordGame(this.state.pong[repoId] ?? [], { players: [a, b], score: game.score, at: Date.now() });
    this.state.pong[repoId] = board;
    this.broadcast({ type: 'pong', repoId, board });
    this.save();
    return board;
  }

  // ---------- email ----------

  private emitEmail(e: EmailView) {
    this.broadcast({ type: 'email', email: e });
    this.save();
  }

  private addEmail(e: EmailView) {
    this.state.emails.push(e);
    // Never drop one that still counts toward the daily cap, or a high cap could be overrun.
    const now = Date.now();
    const decided = this.state.emails.filter((x) => x.status !== 'pending' && !countsToday(x, now));
    if (decided.length > KEEP_DECIDED_EMAILS) {
      const drop = new Set(decided.slice(0, decided.length - KEEP_DECIDED_EMAILS));
      this.state.emails = this.state.emails.filter((x) => !drop.has(x));
    }
    this.emitEmail(e);
  }

  /** Why an email to `to` can't go out now (off, no sender, not on the list), worded for the CEO; null when it can. */
  private emailRefusal(to: string): string | null {
    const s = this.state.settings.email;
    if (!s.enabled) return 'Email is off. The manager turns it on in Settings → Email.';
    if (!s.from || !this.mailer.ready) return 'No sender is set up for email yet. Ask the manager to finish Settings → Email.';
    if (!findRecipient(s, to)) return `${to} is not on the manager's approved list; ask the manager to add them in Settings → Email.`;
    return null;
  }

  /** Sends it now (the allowlist checked again), and records sent or failed with why. `html`: an HTML body to send instead. */
  private async deliverEmail(e: EmailView, html?: string): Promise<EmailView> {
    const s = this.state.settings.email;
    const company = this.state.settings.companyName;
    const refused = this.emailRefusal(e.to);
    try {
      if (refused) throw new Error(refused);
      await this.mailer.send({
        from: s.from,
        to: e.to,
        toName: e.toName,
        subject: e.subject,
        text: emailText(e.body, company, replyNote(s, e.to)),
        ...(html ? { html: emailHtml(html, company, replyNote(s, e.to)) } : {}),
        bcc: s.copyTo || undefined,
      });
      Object.assign(e, { status: 'sent', decidedAt: Date.now() });
      delete e.error;
    } catch (err) {
      Object.assign(e, { status: 'failed', error: oneLine(err).slice(0, 300), decidedAt: Date.now() });
    }
    this.emitEmail(e);
    return e;
  }

  /** The CEO's send_email: only to people on the list; some wait for the manager's OK. */
  private async ceoEmail(x: { to: string; subject: string; body: string }): Promise<string> {
    const to = String(x.to ?? '').trim().toLowerCase();
    const refused = this.emailRefusal(to);
    if (refused) throw new Error(refused);
    const now = Date.now();
    const capped = capRefusal(this.state.settings.email, this.state.emails, now);
    if (capped) throw new Error(`${capped} Put it in your message to the manager instead, or try later.`);
    const who = findRecipient(this.state.settings.email, to)!;
    const e: EmailView = { id: `mail-${now.toString(36)}-${(this.emailSeq++).toString(36)}`, to: who.email, toName: who.name, subject: x.subject.trim().slice(0, 150), body: x.body.slice(0, 20_000), status: 'pending', createdAt: now, decidedAt: null };
    this.addEmail(e);
    if (who.approve) {
      this.postMessage('ceo', `📧 I'd like to email ${who.name}: “${e.subject}”. It waits for your OK in Approvals.`, undefined, e.id);
      this.notifier.notify('email', `Email to ${who.name}?`, `${this.ceo().name} wrote “${e.subject}”. ${plainText(e.body, 200)}`, `email to ${who.name}`);
      return `Waiting for the manager's OK: the email to ${who.name} goes out once they approve it.`;
    }
    await this.deliverEmail(e);
    if (e.status === 'sent') {
      this.postMessage('office', `📧 Emailed ${who.name}: ${e.subject}`);
      return `Sent to ${who.name} <${who.email}>.`;
    }
    this.postMessage('office', `📧 The email to ${who.name} didn't go out: ${e.error}`);
    throw new Error(`The email to ${who.name} failed: ${e.error}`);
  }

  private pendingEmail(id: string) {
    const e = this.state.emails.find((x) => x.id === id);
    if (!e) throw new HttpError(404, 'That email no longer exists');
    if (e.status !== 'pending') throw new HttpError(409, `That email was already ${e.status}`);
    // A double tap while it's on its way doesn't send it twice.
    if (this.sendingEmails.has(id)) throw new HttpError(409, 'That email is being sent');
    return e;
  }

  /** The manager's OK: it goes out now, if its recipient is still on the list. */
  async approveEmail(id: string): Promise<EmailView> {
    const e = this.pendingEmail(id);
    const refused = this.emailRefusal(e.to);
    if (refused) {
      Object.assign(e, { status: 'failed', error: refused, decidedAt: Date.now() });
      this.emitEmail(e);
      this.postMessage('office', `📧 The email to ${e.toName} wasn't sent: ${refused}`);
      throw new HttpError(409, refused);
    }
    this.sendingEmails.add(id);
    await this.deliverEmail(e).finally(() => this.sendingEmails.delete(id));
    this.postMessage('office', e.status === 'sent' ? `✅ You approved the email to ${e.toName}: ${e.subject}` : `📧 The email to ${e.toName} didn't go out: ${e.error}`);
    if (e.status === 'failed') throw new HttpError(502, `It didn't go out: ${e.error}`);
    return e;
  }

  declineEmail(id: string, note = ''): EmailView {
    const e = this.pendingEmail(id);
    const n = note.trim().slice(0, 400);
    Object.assign(e, { status: 'declined', decidedAt: Date.now(), ...(n ? { note: n } : {}) });
    this.emitEmail(e);
    this.postMessage('office', `✋ You declined the email to ${e.toName}${n ? `: "${n}"` : '.'}`);
    return e;
  }

  /** POST /api/email/test: one short email to the copy-to address, whatever the CEO's daily count says. */
  async testEmail(): Promise<{ ok: true; to: string }> {
    const s = this.state.settings.email;
    if (!s.copyTo) throw new HttpError(400, 'Pick a copy-to address on the list first: the test email goes there.');
    if (!s.from) throw new HttpError(400, 'Set the From address first.');
    if (!this.mailer.ready) throw new HttpError(400, 'No sender is set up yet: save the app registration with PUT /api/email/sender (docs/email.md).');
    try {
      await this.mailer.send({ from: s.from, to: s.copyTo, toName: '', subject: 'Test from cubefarm', text: emailText('Email from the office works.', this.state.settings.companyName, replyNote(s, s.copyTo)) });
    } catch (err) {
      throw new HttpError(502, `The test email didn't go out: ${oneLine(err)}`);
    }
    return { ok: true, to: s.copyTo };
  }

  // ---------- decisions (decisionClock.ts) ----------

  /** Floors as autoPlan sees them: how many issues are ready to start against the stock the floor keeps. */
  private planFloors() {
    return this.state.repos
      .filter((r) => r.autoPlan && this.repoRt.get(r.id)?.lastSync)
      .map((r) => ({ id: r.id, autoPlan: r.autoPlan, ready: this.readyIssues(r).length, minReady: r.minReady }));
  }

  /** What a review job is told beyond company_status: floors to stock, and decisions that need a brief. */
  private reviewInput(): ReviewInput {
    return {
      autoPlan: this.state.repos
        .filter((r) => r.autoPlan && this.repoRt.get(r.id)?.lastSync)
        .sort((x, y) => x.floor - y.floor)
        .map((r) => ({ floor: r.floor, fullName: r.fullName, clone: this.backend.mainDir(r.fullName), ready: this.readyIssues(r).length, minReady: r.minReady })),
      missingBriefs: this.missingBriefs(),
    };
  }

  /** Decisions that wait for the manager right now: needs-input issues and PRs held for them, on synced floors. */
  private waitingDecisions() {
    const out: { repoId: string; kind: 'issue' | 'pr'; number: number; title: string; url: string }[] = [];
    for (const repo of this.state.repos) {
      const rt = this.repoRt.get(repo.id);
      if (!rt?.lastSync) continue;
      for (const i of rt.issues) if (i.labels.some((l) => l.toLowerCase() === NEEDS_INPUT)) out.push({ repoId: repo.id, kind: 'issue', number: i.number, title: i.title, url: i.url });
      for (const q of this.state.qa) {
        if (q.repoId !== repo.id || q.status !== 'passed' || !q.heldFor) continue;
        if (this.decided(repo.id, q.prNumber, q.passedPatch)) continue; // decided for these changes: no card, no brief
        const pr = rt.pulls.find((p) => p.number === q.prNumber && p.state === 'OPEN');
        // A frozen PR's conflict waits for the manager too: nothing resolves it while swarm:hold is on.
        if (pr && (!this.pullConflicts(pr) || this.frozenPull(repo, pr))) out.push({ repoId: repo.id, kind: 'pr', number: pr.number, title: pr.title, url: pr.url });
      }
    }
    return out;
  }

  /** Whether a decision's issue or PR is still open, as far as the office knows (an unsynced floor counts as open). */
  private decisionOpen(r: Pick<DecisionRecord, 'repoId' | 'kind' | 'number'>) {
    const rt = this.repoRt.get(r.repoId);
    if (!rt) return false;
    if (!rt.lastSync) return true;
    return r.kind === 'issue' ? rt.issues.some((i) => i.number === r.number) : rt.pulls.some((p) => p.number === r.number && p.state === 'OPEN');
  }

  /** Waiting decisions whose brief the office looked for and didn't find: the CEO writes them (write_brief). */
  private missingBriefs() {
    const waiting = new Map(this.waitingDecisions().map((w) => [decisionKey(w), w]));
    return this.state.decisions
      .filter((d) => d.appliedAt === null && waiting.has(decisionKey(d)) && this.briefs.has(decisionKey(d)) && !usableBrief(this.briefs.get(decisionKey(d)) ?? null))
      .map((d) => ({ floor: this.state.repos.find((r) => r.id === d.repoId)?.floor ?? 0, kind: d.kind, number: d.number, title: waiting.get(decisionKey(d))!.title }));
  }

  /** The deadline of a decision in words, or null when the floor never decides by default. */
  private decisionDeadline(d: DecisionRecord): number | null {
    const repo = this.state.repos.find((r) => r.id === d.repoId);
    return repo ? deadlineOf(d, repo.decisionTimeoutHours) : null;
  }

  /** The manager answered a decision through the office (Approvals, a close): its clock stops. */
  private answered(repoId: string, kind: 'issue' | 'pr', number: number, answer?: string) {
    const d = this.state.decisions.find((r) => r.repoId === repoId && r.kind === kind && r.number === number);
    if (d && d.appliedAt === null && d.answeredAt === null) d.answeredAt = Date.now();
    const notes = this.state.decisionNotes[decisionKeyOf(repoId, number)];
    if (notes && answer) Object.assign(notes, { answer, answeredAt: Date.now() });
    else if (answer) this.state.decisionNotes[decisionKeyOf(repoId, number)] = { thread: [], answer, answeredAt: Date.now() };
    this.save();
    this.emitDecisions();
  }

  /** Run the decision clock soon (a PR was just held), not on every call. */
  private decisionTickSoon() {
    if (this.decisionTimer) return;
    this.decisionTimer = setTimeout(() => {
      this.decisionTimer = null;
      void this.decisionTick();
    }, 5_000);
    this.decisionTimer.unref?.();
  }

  /**
   * The decision clock: start the clock on new decisions, read their briefs and the manager's replies, tell the phone
   * (with the brief), and once a deadline passes with no reply apply the brief's recommendation.
   */
  async decisionTick(now = Date.now()) {
    if (this.deciding) return;
    this.deciding = true;
    try {
      for (const repo of this.state.repos) this.reconcileDecisionConflicts(repo);
      const waiting = this.waitingDecisions();
      const titles = new Map(waiting.map((w) => [decisionKey(w), w]));
      this.state.decisions = trackDecisions(this.state.decisions, waiting, (r) => this.decisionOpen(r), now);
      const keep = new Set(this.state.decisions.map(decisionKey));
      for (const k of [...this.briefs.keys()]) if (!keep.has(k)) this.briefs.delete(k);
      for (const d of this.state.decisions) {
        const repo = this.state.repos.find((r) => r.id === d.repoId);
        const item = titles.get(decisionKey(d));
        if (!repo || !item || d.appliedAt !== null) continue;
        let talk: Awaited<ReturnType<Backend['discussion']>>;
        try {
          talk = await this.backend.discussion(repo.fullName, d.number);
        } catch (err) {
          console.warn(`decision clock: could not read ${repo.fullName}#${d.number}: ${oneLine(err)}`);
          continue;
        }
        const brief = findBrief(talk.body, talk.comments, d.kind === 'pr' ? d.firstSeen : null);
        this.briefs.set(decisionKey(d), brief);
        if (usableBrief(brief) && (d.briefAt ?? null) === null) d.briefAt = now;
        if (d.answeredAt === null) d.answeredAt = managerReply(talk.comments, d.firstSeen);
        const alert = alertStep(d, usableBrief(brief), now);
        if (alert) {
          d.alerted = alert;
          this.decisionAlert(repo, d, item, brief);
        }
        await this.applyDefault(repo, d, item, brief, now);
      }
      await this.parkDueTick(now);
      // Stuck PRs the CEO handed on aren't on the clock, but their cards show a brief too.
      for (const item of this.openDecisions().filter((o) => o.reason === 'stuck')) {
        const repo = this.state.repos.find((r) => r.id === item.repoId);
        if (!repo) continue;
        const talk = await this.backend.discussion(repo.fullName, item.number).catch(() => null);
        if (talk) this.briefs.set(decisionKey(item), findBrief(talk.body, talk.comments));
      }
      const open = new Set(this.openDecisions().map((o) => decisionKeyOf(o.repoId, o.number)));
      for (const k of Object.keys(this.state.decisionNotes)) if (!open.has(k)) delete this.state.decisionNotes[k];
    } finally {
      this.deciding = false;
      this.save();
      this.emitDecisions();
    }
  }

  /** The phone hears about a decision: its brief in plain text, or that the CEO is writing one. */
  private decisionAlert(repo: PersistedRepo, d: DecisionRecord, item: { title: string; url: string }, brief: Brief | null) {
    const deadline = this.decisionDeadline(d);
    const floor = repo.fullName.split('/')[1] ?? repo.fullName;
    const n = briefAlert({ kind: d.kind, number: d.number, title: item.title, floor }, usableBrief(brief) ? brief : null, deadline ? whenLabel(deadline) : null, DECISION_MAX);
    const office = this.state.settings.notify.officeUrl;
    this.notifier.notify('needsHuman', n.title, n.body, n.title, office ? decisionLink(office, repo.id, d.number) : item.url);
  }

  /** Past the deadline with no reply: the office applies the brief's recommendation (clockStep says how). */
  private async applyDefault(repo: PersistedRepo, d: DecisionRecord, item: { title: string }, brief: Brief | null, now: number) {
    const rt = this.repoRt.get(repo.id);
    const pull = d.kind === 'pr' ? rt?.pulls.find((p) => p.number === d.number) : undefined;
    const rec = d.kind === 'pr' ? this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === d.number) : undefined;
    if (d.kind === 'pr' && !repo.autoMerge) return; // the manager merges everything on this floor
    const step = clockStep({
      record: d,
      hours: repo.decisionTimeoutHours,
      brief,
      now,
      pr: pull ? { qaPassed: rec?.status === 'passed', checks: pull.checks, mergeable: pull.mergeable } : null,
    });
    if (step.do === 'wait') return;
    const hours = repo.decisionTimeoutHours;
    d.appliedAt = now;
    const where = `${d.kind === 'pr' ? 'PR ' : ''}#${d.number} on ${repo.fullName}`;
    try {
      if (step.do === 'proceed-issue') {
        await this.backend.commentIssue(repo.fullName, d.number, defaultComment(hours, step.recommendation, 'proceeds'));
        await this.backend.editIssue(repo.fullName, d.number, { removeLabels: [NEEDS_INPUT], addLabels: [DECIDED_DEFAULT] });
        const issue = rt?.issues.find((i) => i.number === d.number);
        if (issue) issue.labels = [...issue.labels.filter((l) => l.toLowerCase() !== NEEDS_INPUT && l !== DECIDED_DEFAULT), DECIDED_DEFAULT];
        this.postMessage('office', `⏱️ No reply on ${where} (${item.title}) within ${hours} h, so the office goes with the recommendation: ${step.recommendation.slice(0, 200)}`);
        this.emitRepo(repo);
        setTimeout(() => this.schedule(), 200);
      } else if (step.do === 'merge') {
        await this.mergePull(repo.id, d.number);
        await this.backend.commentIssue(repo.fullName, d.number, defaultComment(hours, step.recommendation, 'merges'));
        this.postMessage('office', `⏱️ No reply on ${where} (${item.title}) within ${hours} h, so the office merged it, as its brief recommends.`);
      } else {
        if (!rec || rec.status !== 'passed') throw new Error('it is no longer waiting as passed');
        this.returnHeldPr(rec, `Nobody answered the decision brief within ${hours} h, so the office goes with its recommendation: ${step.note}`);
        await this.backend.commentIssue(repo.fullName, d.number, defaultComment(hours, step.note, 'sends it back'));
        this.postMessage('office', `⏱️ No reply on ${where} (${item.title}) within ${hours} h, so it went back to a developer with the brief's recommendation.`);
      }
    } catch (err) {
      // Applied once only: a failed merge or send-back stays with the manager rather than retrying every tick.
      this.postMessage('office', `⚠️ No reply on ${where} within ${hours} h, but the office couldn't apply the recommendation: ${oneLine(err)}. It waits for you.`);
    }
  }

  /** The CEO's write_brief: a brief comment on a waiting decision, with the office's deadline in it. */
  private async writeBrief(x: { floor: number; number: number; background: string; decision: string; options: string[]; recommendation: string; risk: string; if_no_reply?: string }, author = `${this.ceo().name}, the cubefarm CEO`) {
    const repo = this.floorRepo(x.floor);
    const n = Number(x.number);
    const item = this.openDecisions().find((w) => w.repoId === repo.id && w.number === n);
    if (!item) throw new Error(`#${n} on floor ${repo.floor} isn't waiting for the manager: only needs-input issues, held PRs and escalated PRs get a brief.`);
    const d = this.state.decisions.find((r) => decisionKey(r) === decisionKey(item));
    if (d && (d.briefAt ?? null) === null) d.briefAt = Date.now(); // the manager gets a day with it (deadlineOf)
    const deadline = d ? this.decisionDeadline(d) : deadlineOf({ firstSeen: Date.now() }, repo.decisionTimeoutHours);
    const brief: Brief = {
      background: String(x.background ?? '').trim(),
      decision: String(x.decision ?? '').trim(),
      options: (x.options ?? []).map((o) => String(o).trim()).filter(Boolean),
      recommendation: String(x.recommendation ?? '').trim(),
      risk: String(x.risk ?? '').trim(),
      ifNoReply: String(x.if_no_reply ?? '').trim() || 'The office applies the recommendation.',
    };
    if (!usableBrief(brief)) throw new Error('A brief needs the decision and your recommendation.');
    const by = deadline ? whenLabel(deadline) : null;
    await this.backend.commentIssue(repo.fullName, n, `${renderBrief(brief, by)}\n\n<sub>Written by ${author}.</sub>\n${OFFICE_MARK}`);
    this.briefs.set(decisionKey(item), brief);
    this.decisionTickSoon();
    this.emitDecisions();
    return `Posted the brief on ${item.kind === 'pr' ? 'PR ' : ''}#${n} on floor ${repo.floor}.${by ? ` If the manager doesn't reply by ${by}, the office applies your recommendation.` : ''}`;
  }

  // ---------- the Decision room ----------

  /** UNKNOWN is GitHub's lazy answer, not evidence that a card can't merge. */
  private pullConflicts(pr: PullInfo) {
    return pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY';
  }

  /**
   * A stuck swarm PR that conflicts goes back to a developer before asking the manager. Remember the head on its
   * QA record so a failed attempt (or an office restart) cannot send it back twice; the ordinary merge-fix budget
   * still applies. Passed holds already take this path through advanceMerge and must not be handed out here too.
   * Drop only unanswered clocks when conflict hides a card, including between clock ticks: when it returns it gets
   * a fresh deadline. Applied records stay put, preserving the clock's rule that it never defaults the same PR twice.
   */
  private reconcileDecisionConflicts(repo: PersistedRepo) {
    const pulls = this.repoRt.get(repo.id)?.pulls ?? [];
    const hidden = new Set(pulls.filter((p) => p.state === 'OPEN' && this.pullConflicts(p) && !this.frozenPull(repo, p)).map((p) => p.number));
    const before = this.state.decisions.length;
    this.state.decisions = this.state.decisions.filter((d) => d.repoId !== repo.id || d.kind !== 'pr' || !hidden.has(d.number) || d.appliedAt !== null);
    let changed = before !== this.state.decisions.length;
    for (const number of hidden) {
      const key = decisionKeyOf(repo.id, number);
      if (this.state.decisionNotes[key]) {
        delete this.state.decisionNotes[key];
        changed = true;
      }
    }
    if (changed) this.save();
    for (const rec of this.state.qa) {
      if (rec.repoId !== repo.id || rec.status !== 'needs-human' || !rec.escalated) continue;
      const pr = pulls.find((p) => p.number === rec.prNumber && hidden.has(p.number));
      if (!pr || !pr.headRefName.startsWith('swarm/') || rec.conflictFixSha === pr.headSha) continue;
      rec.conflictFixSha = pr.headSha; // sendBack saves it with the status change, without broadcasting the old card again
      this.sendBack(repo, rec, 'conflict', `It conflicts with ${repo.defaultBranch}.`, false);
    }
  }

  /** Every open decision: the decision clock's (needs-input issues, held PRs) and stuck PRs the CEO handed on. */
  private openDecisions(): { repoId: string; kind: 'issue' | 'pr'; number: number; title: string; url: string; reason: DecisionReason }[] {
    const out = this.waitingDecisions().map((w) => ({ ...w, reason: (w.kind === 'issue' ? 'needs-input' : 'held') as DecisionReason }));
    for (const q of this.state.qa) {
      if (q.status !== 'needs-human' || !q.escalated) continue;
      const pr = this.repoRt.get(q.repoId)?.pulls.find((p) => p.number === q.prNumber && p.state === 'OPEN');
      const repo = this.state.repos.find((r) => r.id === q.repoId);
      if (pr && repo && (!this.pullConflicts(pr) || this.frozenPull(repo, pr)) && !out.some((o) => o.repoId === q.repoId && o.number === pr.number)) out.push({ repoId: q.repoId, kind: 'pr', number: pr.number, title: pr.title, url: pr.url, reason: 'stuck' });
    }
    return out;
  }

  /** The Decision room's cards, oldest decision first. */
  private decisionViews(): DecisionView[] {
    return this.openDecisions()
      .map((o): DecisionView => {
        const repo = this.state.repos.find((r) => r.id === o.repoId);
        const rec = this.state.decisions.find((d) => decisionKey(d) === decisionKey(o));
        const notes = this.state.decisionNotes[decisionKeyOf(o.repoId, o.number)];
        const brief = this.briefs.get(decisionKey(o));
        const job = this.state.ceo.job;
        const asking = [job, ...this.state.ceo.queue].some((j) => j?.kind === 'decision' && j.repoId === o.repoId && j.prNumber === o.number);
        return {
          key: decisionKeyOf(o.repoId, o.number),
          repoId: o.repoId,
          floor: repo?.floor ?? 0,
          kind: o.kind,
          reason: o.reason,
          number: o.number,
          title: o.title,
          url: o.url,
          brief: brief ?? null,
          briefRead: brief !== undefined,
          deadline: rec && rec.appliedAt === null ? this.decisionDeadline(rec) : null,
          answeredAt: notes?.answeredAt ?? rec?.answeredAt ?? null,
          answer: notes?.answer ?? null,
          thread: notes?.thread ?? [],
          asking,
        };
      })
      .sort((a, b) => a.floor - b.floor || a.number - b.number);
  }

  private lastDecisions = '';

  /** Send the Decision room's cards to the tabs, when they changed. */
  private emitDecisions() {
    const decisions = this.decisionViews();
    const json = JSON.stringify(decisions);
    if (json === this.lastDecisions) return;
    this.lastDecisions = json;
    this.broadcast({ type: 'decisions', decisions });
  }

  /** One open decision, or a 404 the card can show. */
  private openDecision(repoId: string, number: number) {
    const repo = this.repo(repoId);
    const item = this.openDecisions().find((o) => o.repoId === repo.id && o.number === number);
    if (!item) throw new HttpError(404, `#${number} on ${repo.fullName} no longer waits for a decision.`);
    return { repo, item };
  }

  /**
   * The manager's decision commands from Teams or email (teamsDecision.ts), applied as card commands are. An approve,
   * merge or keep-paused answer also counts for an open swarm PR with no card right now (it is being tested or brought
   * up to date): it is recorded by PR number, so it is not asked again. Only the manager's own messages reach here.
   */
  private async chatDecisions(commands: TeamsDecisionCommand[], who: { via: 'teams' | 'email'; managerName: string }): Promise<string[]> {
    const results: string[] = [];
    const where = who.via === 'teams' ? 'Teams' : 'Email';
    for (const cmd of commands) {
      try {
        if (cmd.kind === 'no-number') throw new HttpError(400, 'Which PR? Include its number, for example "approve #114", "#114 merge" or "#127 keep paused".');
        if (cmd.kind === 'close') throw new HttpError(400, `Close #${cmd.number} only in the Decision room.`);
        const fits = (repoId: string) => !cmd.repo || this.repo(repoId).fullName.toLowerCase().includes(cmd.repo.toLowerCase());
        const matches = this.openDecisions().filter((d) => d.number === cmd.number && fits(d.repoId));
        if (matches.length > 1) {
          const examples = matches.map((d) => `approve ${this.repo(d.repoId).fullName.split('/').at(-1)} #${cmd.number}`);
          throw new HttpError(409, `#${cmd.number} is open on more than one floor: write ${examples.join(' or ')}.`);
        }
        const card = matches[0] ?? this.uncardedPull(cmd.number, fits, cmd.kind);
        let answer: string;
        if (cmd.kind === 'retry-qa') {
          if (card.kind !== 'pr') throw new HttpError(400, `#${cmd.number} is not a PR card; retry QA needs a PR.`);
          const rec = this.state.qa.find((q) => q.repoId === card.repoId && q.prNumber === card.number);
          if (!rec) throw new HttpError(404, `PR #${cmd.number}'s QA record is gone.`);
          this.clearPrepStrikes(card.repoId, card.number);
          this.setQa(rec, { status: 'queued', qaAgentId: null });
          answer = 'queued for QA';
          this.answered(card.repoId, card.kind, card.number, answer);
          this.emitDecisions();
          setTimeout(() => this.schedule(), 200);
        } else if (cmd.kind === 'merge' || cmd.kind === 'hold' || (cmd.kind === 'approve' && !matches.length)) {
          if (card.kind !== 'pr') throw new HttpError(400, `#${cmd.number} is an issue, not a PR: answer it with approve or an option.`);
          answer = cmd.kind === 'hold' ? await this.holdPr(this.repo(card.repoId), card.number, who.via) : await this.mergeByManager(this.repo(card.repoId), card.number, who.via, !matches.length);
        } else {
          const body = cmd.kind === 'option' ? { choice: 'option', option: cmd.option } : cmd.kind === 'send-back' ? { choice: 'send-back', note: cmd.note } : { choice: 'approve' };
          answer = (await this.answerDecision(card.repoId, card.number, body, who.via)).answer;
        }
        this.postMessage('office', `${where}: ${who.managerName} ${answer} — #${card.number} (${this.repo(card.repoId).fullName})`);
        results.push(`Done: #${card.number} ${answer.replace(/[.!\s]+$/, '')}.`);
      } catch (err) {
        results.push(`Not done: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return results;
  }

  /** An open swarm PR with no card, for an approve, merge or keep-paused answer by number; throws when there is none or several. */
  private uncardedPull(number: number, fits: (repoId: string) => boolean, kind: TeamsDecisionCommand['kind']) {
    if (kind !== 'approve' && kind !== 'merge' && kind !== 'hold') throw new HttpError(404, `No open card #${number}.`);
    const found = this.state.qa
      .filter((q) => q.prNumber === number && fits(q.repoId))
      .map((q) => ({ q, pr: this.repoRt.get(q.repoId)?.pulls.find((p) => p.number === number && p.state === 'OPEN') }))
      .filter((x): x is { q: QaRecord; pr: PullInfo } => !!x.pr && x.pr.headRefName.startsWith('swarm/'));
    if (!found.length) throw new HttpError(404, `No open card or office PR #${number}.`);
    if (found.length > 1) throw new HttpError(409, `PR #${number} is open on more than one floor: name the repo, for example approve ${this.repo(found[0].q.repoId).fullName.split('/').at(-1)} #${number}.`);
    const { q, pr } = found[0];
    return { repoId: q.repoId, kind: 'pr' as const, number, title: pr.title, url: pr.url, reason: 'held' as DecisionReason };
  }

  /**
   * The manager's "merge" (or an approve with no card): recorded and merged through the gate. A PR QA is still testing
   * or a developer is still fixing keeps that work: the approval is recorded and it merges once QA passes and checks
   * are green, without coming back to the manager.
   */
  private async mergeByManager(repo: PersistedRepo, number: number, via: DecisionVia, uncarded: boolean): Promise<string> {
    const sign = `\n\n_Answered by ${this.state.settings.managerName || 'the manager'} ${via === 'email' ? 'by email' : via === 'teams' ? 'in Teams' : 'in the Decision room'} (cubefarm)._\n${OFFICE_MARK}`;
    const rec = this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === number);
    if (uncarded && rec && rec.status !== 'passed' && rec.status !== 'needs-human') {
      const listed = this.repoRt.get(repo.id)?.pulls.find((p) => p.number === number);
      this.recordDecision(repo, number, 'approve', await this.fingerprintOf(repo, number, listed?.headSha ?? null), listed?.headSha ?? null, via);
      await this.backend.commentIssue(repo.fullName, number, `Decision: Merge. It merges once QA passes and the checks are green.${sign}`);
      this.answered(repo.id, 'pr', number, 'approved the merge');
      return 'approved the merge; it merges once QA passes and the checks are green';
    }
    await this.backend.commentIssue(repo.fullName, number, `Decision: Merge.${sign}`);
    this.answered(repo.id, 'pr', number, 'approved the merge');
    const next = await this.approveMerge(repo, number, via);
    this.emitDecisions();
    return `approved the merge${next ? `. ${next}` : ''}`;
  }

  /** The manager's "keep paused": swarm:hold on the PR and the answer on record, so it is frozen and not asked again. */
  private async holdPr(repo: PersistedRepo, number: number, via: DecisionVia): Promise<string> {
    const pr = this.repoRt.get(repo.id)?.pulls.find((p) => p.number === number && p.state === 'OPEN');
    if (!pr) throw new HttpError(404, `PR #${number} is not open on ${repo.fullName}.`);
    if (!pr.labels?.some((l) => l.toLowerCase() === HOLD_LABEL)) {
      await this.backend.editIssue(repo.fullName, number, { addLabels: [HOLD_LABEL] });
      pr.labels = [...(pr.labels ?? []), HOLD_LABEL];
    }
    this.recordDecision(repo, number, 'hold', await this.fingerprintOf(repo, number, pr.headSha), pr.headSha, via);
    const sign = `\n\n_Answered by ${this.state.settings.managerName || 'the manager'} ${via === 'email' ? 'by email' : via === 'teams' ? 'in Teams' : 'in the Decision room'} (cubefarm)._\n${OFFICE_MARK}`;
    await this.backend.commentIssue(repo.fullName, number, `Decision: Keep paused. It stays as it is (${HOLD_LABEL}) until the label is removed or the manager decides again.${sign}`);
    this.answered(repo.id, 'pr', number, 'kept it paused');
    this.emitRepo(repo);
    this.emitDecisions();
    return 'kept it paused';
  }

  /**
   * The manager's answer from a card (decisionAnswer.ts answerPlan): an explicit "Decision:" comment on GitHub, then the
   * issue's labels (or its close), or the PR's merge, send-back or close through the office's own actions. The 48-hour
   * clock stops.
   */
  async answerDecision(repoId: string, number: number, body: unknown, via: 'room' | 'teams' | 'email' = 'room') {
    const { repo, item } = this.openDecision(repoId, number);
    let choice;
    try {
      choice = parseDecisionChoice(body);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    const brief = this.briefs.get(decisionKey(item)) ?? null;
    let plan;
    try {
      plan = answerPlan({ kind: item.kind, reason: item.reason, brief: usableBrief(brief) ? brief : null, by: this.state.settings.managerName || 'the manager', via }, choice);
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
    await this.backend.commentIssue(repo.fullName, number, plan.comment);
    this.answered(repo.id, item.kind, number, plan.summary);
    const rt = this.repoRt.get(repo.id);
    if (plan.issue && 'close' in plan.issue) await this.closeIssueByManager(repo.id, number);
    else if (plan.issue) {
      const { add, remove } = plan.issue.labels;
      await this.backend.editIssue(repo.fullName, number, { addLabels: add, removeLabels: remove });
      const issue = rt?.issues.find((i) => i.number === number);
      if (issue) issue.labels = [...issue.labels.filter((l) => !remove.includes(l.toLowerCase()) && !add.includes(l)), ...add];
      this.emitRepo(repo);
      setTimeout(() => this.schedule(), 200);
    } else if (plan.pr?.do === 'merge') {
      const next = await this.approveMerge(repo, number, via);
      if (next) {
        plan.summary = `${plan.summary.replace(/[.!\s]+$/, '')}. ${next}`;
        this.answered(repo.id, item.kind, number, plan.summary);
      }
    } else if (plan.pr?.do === 'close') await this.closePull(repo.id, number);
    else if (plan.pr?.do === 'send-back') {
      this.dropDecision(repo.id, number, 'the manager sent it back');
      const rec = this.state.qa.find((q) => q.repoId === repo.id && q.prNumber === number);
      if (rec?.status === 'passed') {
        this.resetManagerFixBudget(repo.id, number);
        this.returnHeldPr(rec, `From the manager: ${plan.pr.note}`);
      } else await this.sendBackToDev(repo.id, number, plan.pr.note);
    }
    this.postMessage('office', `🧭 Decision on ${item.kind === 'pr' ? 'PR ' : ''}#${number} on ${repo.fullName}: you ${plan.summary}`);
    this.emitDecisions();
    return { ok: true, answer: plan.summary };
  }

  /** A held (passed) PR goes back to a developer with these instructions, as a send-back from Approvals would. */
  private returnHeldPr(rec: QaRecord, instructions: string) {
    this.setQa(rec, { status: 'failed', fixReason: 'qa', fixInstructions: instructions, heldFor: null, sessionFailures: 0, retests: rec.retests + 1, mergeNote: null, pendingSince: null });
    setTimeout(() => this.schedule(), 200);
  }

  /** The manager's question on a card goes to the CEO as a job; the answer comes back on the card's thread. */
  askDecision(repoId: string, number: number, body: unknown) {
    const { repo, item } = this.openDecision(repoId, number);
    const question = typeof (body as { question?: unknown })?.question === 'string' ? (body as { question: string }).question.trim() : '';
    if (!question) throw new HttpError(400, 'Write the question for the CEO.');
    if (question.length > MAX_DECISION_TEXT) throw new HttpError(400, `The question is too long (at most ${MAX_DECISION_TEXT} characters).`);
    const key = decisionKeyOf(repo.id, number);
    const notes = (this.state.decisionNotes[key] ??= { thread: [], answer: null, answeredAt: null });
    notes.thread.push({ from: 'manager', text: question, at: Date.now() });
    this.enqueueCeo({ kind: 'decision', repoId: repo.id, prNumber: item.number, text: question, at: Date.now() });
    this.emitDecisions();
    return { ok: true };
  }

  /** What a decision job's prompt says about its card. null: it is no longer open. */
  private decisionContext(job: CeoJob): DecisionContext | null {
    const item = this.openDecisions().find((o) => o.repoId === job.repoId && o.number === job.prNumber);
    if (!item) return null;
    const brief = this.briefs.get(decisionKey(item));
    const reason = item.reason === 'needs-input' ? 'the issue is labelled needs-input' : item.reason === 'held' ? 'QA passed and the office holds the PR for the manager' : 'the PR got stuck and the CEO escalated it';
    return { kind: item.kind, number: item.number, title: item.title, url: item.url, reason, brief: usableBrief(brief ?? null) ? renderBrief(brief!) : null };
  }

  /** A decision job ended: the CEO's answer goes on the card's thread and on GitHub. text null: it failed. */
  private async decisionAnswered(job: CeoJob, text: string | null) {
    const repo = this.state.repos.find((r) => r.id === job.repoId);
    if (!repo || job.prNumber === undefined) return;
    const key = decisionKeyOf(repo.id, job.prNumber);
    const notes = (this.state.decisionNotes[key] ??= { thread: [], answer: null, answeredAt: null });
    const reply = text ? ceoReply(text) : null;
    const ceo = this.ceo().name;
    if (!reply) {
      notes.thread.push({ from: 'office', text: `${ceo} couldn't answer this time. Ask again, or answer on GitHub.`, at: Date.now() });
    } else {
      notes.thread.push({ from: 'ceo', text: reply, at: Date.now() });
      const question = (job.text ?? '').split('\n').map((l) => `> ${l}`).join('\n');
      await this.backend.commentIssue(repo.fullName, job.prNumber, `**${ceo} (CEO), answering the manager in the Decision room:**\n\n${question}\n\n${reply}\n${OFFICE_MARK}`).catch((err) => console.warn(`could not post the CEO's answer on ${repo.fullName}#${job.prNumber}: ${oneLine(err)}`));
    }
    this.save();
    this.emitDecisions();
    this.decisionTickSoon(); // the CEO may have rewritten the brief
  }

  // ---------- the daily digest ----------

  /** Once a day at the manager's hour: the digest, unless it went out (or was refused) today already. */
  private async digestTick(now = new Date()) {
    const d = this.state.settings.email.digest;
    if (!d.enabled || this.digesting || now.getTime() < this.digestRetryAt || !digestDue(now, d.hour, this.state.digestSentDay)) return;
    try {
      await this.sendDigest(false, now);
    } catch (err) {
      console.warn('daily digest:', oneLine(err));
    }
  }

  private digesting = false;
  private digestRetryAt = 0; // GitHub couldn't be read: try again after this

  /**
   * Builds the digest from the floors and sends it through the CEO's email path: the allowlist and the daily cap apply.
   * `manual`: POST /api/email/digest, which says why it didn't go out instead of waiting for tomorrow.
   */
  async sendDigest(manual = true, now = new Date()): Promise<{ sent: boolean; to?: string; subject?: string; reason?: string }> {
    const refuse = (reason: string, status = 400) => {
      if (manual) throw new HttpError(status, reason);
      this.state.digestSentDay = digestDay(now);
      this.save();
      this.postMessage('office', `📧 The daily digest didn't go out: ${reason}`);
      return { sent: false, reason };
    };
    if (this.digesting) throw new HttpError(409, 'The digest is being sent');
    const s = this.state.settings.email;
    const who = findRecipient(s, s.digest.to);
    if (!who) return refuse('Pick who gets the digest in Settings → Email first.');
    if (who.approve) return refuse(`The digest only goes to someone without “Ask me”; ${who.email} needs your OK for each email.`);
    const refused = this.emailRefusal(who.email);
    if (refused) return refuse(refused);
    const capped = capRefusal(s, this.state.emails, now.getTime());
    if (capped) return refuse(capped, 429);
    this.digesting = true;
    try {
      let floors: DigestFloor[];
      try {
        await this.decisionTick(now.getTime()); // fresh briefs and deadlines
        floors = await this.digestFloors(now.getTime());
      } catch (err) {
        this.digestRetryAt = now.getTime() + 10 * 60_000;
        if (manual) throw new HttpError(502, `GitHub couldn't be read for the digest: ${oneLine(err)}`);
        throw err;
      }
      const digest = buildDigest(floors, { officeUrl: this.state.settings.notify.officeUrl || undefined, now: now.getTime() });
      if (!manual) {
        this.state.digestSentDay = digestDay(now);
        this.save();
      }
      const at = now.getTime();
      const e: EmailView = { id: `mail-${at.toString(36)}-${(this.emailSeq++).toString(36)}`, to: who.email, toName: who.name, subject: digest.subject, body: digest.text, status: 'pending', createdAt: at, decidedAt: null };
      this.addEmail(e);
      await this.deliverEmail(e, digest.html);
      if (e.status !== 'sent') {
        this.postMessage('office', `📧 The daily digest to ${who.name} didn't go out: ${e.error}`);
        if (manual) throw new HttpError(502, `It didn't go out: ${e.error}`);
        return { sent: false, reason: e.error };
      }
      this.postMessage('office', `📧 Sent the daily digest to ${who.name}: ${e.subject}`);
      return { sent: true, to: who.email, subject: e.subject };
    } finally {
      this.digesting = false;
    }
  }

  /** A decision's brief, deadline and reply for the digest; nothing when it isn't on the decision clock. */
  private decisionInfo(repoId: string, kind: 'issue' | 'pr', number: number): DecisionInfo {
    const d = this.state.decisions.find((r) => r.repoId === repoId && r.kind === kind && r.number === number && r.appliedAt === null);
    if (!d) return {};
    const brief = this.briefs.get(decisionKey(d));
    return { brief: brief === undefined ? null : usableBrief(brief) ? brief : null, deadline: this.decisionDeadline(d), answered: d.answeredAt !== null };
  }

  /** What each floor has for the digest: PRs waiting for the manager, needs-input issues, the last 24 hours' merges. */
  private async digestFloors(now: number): Promise<DigestFloor[]> {
    const since = new Date(now - MERGED_WINDOW_MS).toISOString();
    return Promise.all(
      this.state.repos.map(async (repo): Promise<DigestFloor> => {
        const rt = this.repoRt.get(repo.id);
        const asks = needsInputIssues(rt?.issues ?? []);
        const [merged, comments, milestones] = await Promise.all([
          this.backend.mergedPullsSince(repo.fullName, since),
          Promise.all(asks.map((i) => this.backend.latestIssueComment(repo.fullName, i.number))),
          this.backend.milestones(repo.fullName).catch(() => []),
        ]);
        // A PR the manager already decided (for its changes now) isn't asked about again.
        const waiting = waitingPulls(rt?.pulls ?? [], this.state.qa.filter((q) => q.repoId === repo.id && !(q.status === 'passed' && this.decided(repo.id, q.prNumber, q.passedPatch))), repo.autoMerge, repo.fullName.split('/')[1] ?? repo.fullName);
        return {
          name: repo.fullName,
          waiting: waiting.map((p) => ({ ...p, ...this.decisionInfo(repo.id, 'pr', p.number) })),
          needsInput: asks.map((i, k) => ({ number: i.number, title: i.title, url: i.url, excerpt: excerpt(comments[k] ?? i.body), ...this.decisionInfo(repo.id, 'issue', i.number) })),
          merged: mergedSince(merged, now).map((p) => ({ number: p.number, title: p.title, url: p.url })),
          inProgress: (rt?.issues ?? []).filter((i) => this.issueTaken(repo, i.number)).map((i) => i.title),
          milestone: milestones[0] ? { title: milestones[0].title, open: milestones[0].open, closed: milestones[0].closed } : null,
          // The Monday digest: last week's board changes by the floor lead, each with its undo in the office.
          ...(isDigestMonday(new Date(now))
            ? {
                boardChanges: lastWeek(
                  this.state.boardLog.filter((e) => e.repoId === repo.id),
                  now,
                ).map((e) => {
                  const v = boardView(e, repo.floor);
                  const url = this.state.settings.notify.officeUrl;
                  return { at: e.at, by: e.by, summary: v.summary, undo: v.undo, undone: e.undoneAt !== null, link: url ? undoLink(url, e.id) : null };
                }),
              }
            : {}),
        };
      }),
    );
  }

  // ---------- team changes ----------

  private addRequest(req: HireRequestView) {
    this.state.requests.push(req);
    const decided = this.state.requests.filter((r) => r.status !== 'pending');
    if (decided.length > KEEP_DECIDED_REQUESTS) {
      const drop = new Set(decided.slice(0, decided.length - KEEP_DECIDED_REQUESTS));
      this.state.requests = this.state.requests.filter((r) => !drop.has(r));
    }
    this.broadcast({ type: 'request', request: req });
    this.save();
  }

  private decide(req: HireRequestView, patch: Pick<HireRequestView, 'status' | 'note' | 'decidedBy'>) {
    Object.assign(req, patch, { decidedAt: Date.now() });
    this.broadcast({ type: 'request', request: req });
    this.save();
  }

  /** "Codex · gpt-6 · high": what an agent runs, where it isn't the office default ('' when it all is). */
  private setupLabel(x: { cli: AgentCli | ''; model: string; effort: EffortLevel | '' }) {
    return [x.cli ? cliLabel(x.cli) : '', x.model, x.effort ? `${x.effort} effort` : ''].filter(Boolean).join(' · ');
  }

  /** A team change goes through: the new agent joins as set up here (the manager's changes win), or an agent leaves. */
  approveRequest(id: string, overrides: { name?: string; cli?: string; model?: string; effort?: string; note?: string } = {}, by: 'manager' | 'auto' = 'manager') {
    const req = this.state.requests.find((r) => r.id === id);
    if (!req) throw new HttpError(404, 'That team change no longer exists');
    if (req.status !== 'pending') throw new HttpError(409, `That team change was already ${req.status}`);
    const repo = this.repo(req.repoId);
    // The manager's note (from the lobby card) reaches the CEO as managerNote, as a decline's does.
    const note = (overrides.note ?? '').trim().slice(0, 400);
    const quoted = note ? ` Your note: "${note}"` : '';
    if (req.kind === 'hire') {
      const name = overrides.name?.trim() || req.name;
      const agent = this.hireAgent(repo.id, {
        name,
        cli: overrides.cli ?? req.cli,
        model: overrides.model ?? req.model,
        effort: overrides.effort ?? req.effort,
        look: name === req.name ? req.look : undefined,
        appearance: { color: req.color, hair: req.hair, skin: req.skin },
        // the request's id: the candidate waiting in the lobby was drawn from it, so they look the same at their desk
        id: req.id,
      });
      Object.assign(req, { agentId: agent.id, name: agent.name, cli: agent.cli, model: agent.model, effort: agent.effort });
      this.decide(req, { status: 'approved', note, decidedBy: by });
      const setup = this.setupLabel(req);
      this.postMessage('office', by === 'auto' ? `🤖 ${agent.name} joined floor ${repo.floor}${setup ? ` (${setup})` : ''}.` : `✅ You hired ${agent.name} for floor ${repo.floor}${setup ? ` (${setup})` : ''}.${quoted}`, req.id);
      this.toast('success', `${agent.name} joined floor ${repo.floor}`);
      return;
    }
    const a = req.agentId ? this.state.agents.find((x) => x.id === req.agentId) : undefined;
    this.decide(req, { status: 'approved', note: a ? note : 'They had already left.', decidedBy: by });
    if (a) {
      try {
        this.fireAgent(a.id);
      } catch (err) {
        this.decide(req, { status: 'pending', note: '', decidedBy: null });
        throw err;
      }
    }
    this.postMessage('office', `👋 ${req.name} left floor ${repo.floor}${by === 'auto' ? '' : ' (you agreed)'}.${a ? quoted : ''}`, req.id);
  }

  rejectRequest(id: string, note = '') {
    const req = this.state.requests.find((r) => r.id === id);
    if (!req) throw new HttpError(404, 'That team change no longer exists');
    if (req.status !== 'pending') throw new HttpError(409, `That team change was already ${req.status}`);
    this.decide(req, { status: 'rejected', note: note.trim().slice(0, 400), decidedBy: 'manager' });
    const floor = this.state.repos.find((r) => r.id === req.repoId)?.floor;
    const what = req.kind === 'hire' ? `adding ${req.name} to floor ${floor ?? '?'}` : `letting ${req.name} go`;
    this.postMessage('office', `✋ You declined ${what}${req.note ? `: "${req.note}"` : '.'}`, req.id);
  }

  /**
   * With team changes applied straight away: new agents waiting in the lobby join (a floor that's full keeps them
   * waiting), and agents let go leave as soon as they aren't preparing or working. A floor's last agent never leaves.
   */
  private applyTeamChanges() {
    if (this.state.settings.scaling !== 'auto') return;
    for (const req of this.state.requests.filter((r) => r.status === 'pending')) {
      const a = req.agentId ? this.state.agents.find((x) => x.id === req.agentId) : undefined;
      if (req.kind === 'let-go' && a && BUSY.includes(a.status)) continue;
      if (req.kind === 'let-go' && a && this.state.agents.filter((x) => x.repoId === a.repoId && isWorker(x)).length <= 1) {
        this.decide(req, { status: 'rejected', note: `${a.name} is the floor's last agent.`, decidedBy: 'auto' });
        continue;
      }
      try {
        this.approveRequest(req.id, {}, 'auto');
      } catch (err) {
        console.warn(`team change for ${req.name} waits: ${oneLine(err)}`);
      }
    }
  }

  /** A floor's team as scale_team sees it: who's there, and the team changes waiting for the manager. */
  private teamNow(repo: PersistedRepo): TeamNow {
    const pending = this.state.requests.filter((q) => q.repoId === repo.id && q.status === 'pending');
    return {
      agents: this.state.agents.filter((a) => a.repoId === repo.id && isWorker(a)).map((a) => ({ id: a.id, desk: a.desk, free: this.isFree(a) })),
      pendingHires: pending.filter((q) => q.kind === 'hire').sort((x, y) => x.createdAt - y.createdAt).map((q) => q.id),
      pendingLetGos: pending.filter((q) => q.kind === 'let-go' && q.agentId).map((q) => ({ id: q.id, agentId: q.agentId! })),
    };
  }

  private newHire(repo: PersistedRepo, reason: string, setup: Pick<HireRequestView, 'cli' | 'model' | 'effort'>): HireRequestView {
    const name = this.freeName();
    const req: HireRequestView = {
      id: crypto.randomUUID(),
      kind: 'hire',
      repoId: repo.id,
      agentId: null,
      name,
      reason,
      ...setup,
      look: lookFor(name),
      color: pick(SHIRTS),
      hair: pick(HAIR),
      skin: pick(SKIN),
      status: 'pending',
      note: '',
      createdAt: Date.now(),
      decidedAt: null,
      decidedBy: null,
    };
    this.addRequest(req);
    return req;
  }

  private newLetGo(a: PersistedAgent, reason: string): HireRequestView {
    const req: HireRequestView = {
      id: crypto.randomUUID(),
      kind: 'let-go',
      repoId: a.repoId,
      agentId: a.id,
      name: a.name,
      reason,
      cli: a.cli,
      model: a.model,
      effort: a.effort,
      look: a.look,
      color: a.color,
      hair: a.hair,
      skin: a.skin,
      status: 'pending',
      note: '',
      createdAt: Date.now(),
      decidedAt: null,
      decidedBy: null,
    };
    this.addRequest(req);
    return req;
  }

  /**
   * The CEO's scale_team (scalePlan does the arithmetic). With scaling on approve, new agents wait in the lobby and
   * let-gos are envelopes on desks until the manager decides; on auto, they go through at once, bar busy agents, who
   * leave when their task is over (leaveIfDue).
   */
  private scaleTeam(x: { floor: number; size: number; reason: string; cli?: string; model?: string; effort?: string }) {
    const repo = this.floorRepo(x.floor);
    const reason = String(x.reason ?? '').trim().slice(0, 600);
    if (!reason) throw new Error('Say why: the manager reads the reason.');
    const cli: AgentCli | '' = isCli(x.cli) ? x.cli : '';
    if (cli && !this.cliReady(cli)) throw new Error(`${cliLabel(cli)} isn't installed here. Installed: ${this.clis.filter((c) => c.installed).map((c) => c.id).join(', ') || 'none'}.`);
    const max = this.state.settings.maxAgents;
    const team = this.teamNow(repo);
    const before = plannedSize(team);
    const plan = scalePlan(team, Number(x.size), max);
    const counting = team.pendingHires.length + team.pendingLetGos.length ? ', counting the team changes waiting for the manager' : '';
    if (plan.size === before) return `Floor ${repo.floor} already has ${before} agent${before === 1 ? '' : 's'}${counting}${Number(x.size) > max ? ` (its most: ${max})` : ''}. Nothing changed.`;
    for (const id of [...plan.cancelHires, ...plan.cancelLetGos]) {
      const req = this.state.requests.find((r) => r.id === id);
      if (req) this.decide(req, { status: 'rejected', note: `${this.ceo().name} changed the plan.`, decidedBy: 'auto' });
    }
    const setup = { cli, model: String(x.model ?? '').trim(), effort: EFFORTS.includes(x.effort as EffortLevel) ? (x.effort as EffortLevel) : ('' as const) };
    const made = [...Array.from({ length: plan.hire }, () => this.newHire(repo, reason, setup)), ...plan.letGo.map((id) => this.newLetGo(this.agent(id), reason))];
    const capped = Number(x.size) > max ? ` (you asked for ${x.size}; its most is ${max})` : '';
    const names = (reqs: HireRequestView[]) => nameList(reqs.map((r) => r.name));
    if (this.state.settings.scaling === 'auto') {
      const now = made.filter((r) => r.kind === 'hire' || !BUSY.includes(this.agent(r.agentId!).status));
      this.applyTeamChanges();
      const joined = now.filter((r) => r.kind === 'hire');
      const left = now.filter((r) => r.kind === 'let-go');
      const later = made.filter((r) => !now.includes(r));
      const parts = [joined.length ? `${names(joined)} joined` : '', left.length ? `${names(left)} left` : '', later.length ? `${names(later)} will leave after their current task` : ''].filter(Boolean);
      return `Floor ${repo.floor} goes from ${before} to ${plan.size} agents${capped}: ${parts.join('; ') || 'withdrew the waiting changes'}.`;
    }
    const hires = made.filter((r) => r.kind === 'hire');
    const leaves = made.filter((r) => r.kind === 'let-go');
    const asks = [hires.length ? `add ${names(hires)}` : '', leaves.length ? `let ${names(leaves)} go` : ''].filter(Boolean).join(' and ');
    if (made.length) {
      const text = `📈 Floor ${repo.floor}: from ${before} to ${plan.size} agents? I'd ${asks}. ${reason}`;
      this.postMessage('ceo', hires.length ? `${text} ${hires.length === 1 ? `${hires[0].name} waits` : 'They wait'} in the lobby, where you can set them up before hiring.` : text, made.length === 1 ? made[0].id : undefined);
      this.notifier.notify('hire', `Floor ${repo.floor}: ${before} → ${plan.size} agents?`, `${this.ceo().name} would ${asks}. ${plainText(reason)}`, `floor ${repo.floor} team change`);
    }
    return `Floor ${repo.floor} goes from ${before} to ${plan.size} agents${capped} once the manager agrees: ${asks || 'withdrew the waiting changes'}.`;
  }

  /**
   * Demo only: the CEO grows or shrinks a floor by one right now (the demo office's Team tab on the phone and
   * __swarmHiring). It goes through scale_team: same checks, phone message and auto mode.
   */
  demoPropose(kind: unknown, floor?: unknown) {
    if (!this.backend.demo) throw new HttpError(404, 'Only the demo office makes up team changes');
    if (kind !== 'hire' && kind !== 'let-go') throw new HttpError(400, 'kind must be "hire" or "let-go"');
    const floors = [...this.state.repos].sort((x, y) => x.floor - y.floor).filter((r) => floor === undefined || floor === null || r.floor === Number(floor));
    if (!floors.length) throw new HttpError(404, floor === undefined || floor === null ? 'There are no floors yet' : `There is no floor ${floor}`);
    for (const r of floors) {
      const size = plannedSize(this.teamNow(r));
      const ready = this.repoRt.get(r.id)?.lastSync ? this.readyIssues(r).length : 0;
      if (kind === 'hire' ? size >= this.state.settings.maxAgents : size <= 1 || !this.available(r).length) continue;
      const reason =
        kind === 'hire'
          ? `${ready} issue${ready === 1 ? '' : 's'} could start, and ${this.available(r).length} of ${size} agents are free.`
          : `${this.available(r).length} of ${size} agents have nothing to do, and ${ready} issue${ready === 1 ? '' : 's'} could start.`;
      try {
        return { text: this.scaleTeam({ floor: r.floor, size: kind === 'hire' ? size + 1 : size - 1, reason }) };
      } catch (err) {
        throw new HttpError(409, (err as Error).message);
      }
    }
    throw new HttpError(409, kind === 'hire' ? 'Every floor already has its most agents' : 'No floor has an idle agent to let go');
  }

  // ---------- the CEO's office tools ----------

  private floorRepo(floor: number) {
    const r = this.state.repos.find((x) => x.floor === Number(floor));
    if (!r) throw new Error(`There is no floor ${floor}. Floors: ${this.state.repos.map((x) => `${x.floor} (${x.fullName})`).join(', ') || 'none'}.`);
    return r;
  }

  private agentByRef(ref: string) {
    const r = String(ref ?? '').trim().toLowerCase();
    const a = this.state.agents.find((x) => x.id === ref || x.name.toLowerCase() === r);
    if (!a) throw new Error(`No agent "${ref}". Use the ids from company_status.`);
    return a;
  }

  private agentDoing(a: PersistedAgent) {
    return !BUSY.includes(a.status) ? null : a.task === 'qa' ? `testing PR #${a.prNumber}` : a.task === 'fix' ? `fixing PR #${a.prNumber}` : `issue #${a.issueNumber}`;
  }

  /** What an agent runs, defaults resolved, for the CEO. */
  private agentSetup(a: PersistedAgent) {
    const ceo = a.role === 'ceo';
    const cli = ceo ? 'claude' : a.cli || this.state.settings.defaultCli;
    return {
      codingAgent: cli,
      model: ceo ? a.model || CEO_MODEL : this.modelFor(a, cli) || 'the coding agent default',
      effort: a.effort || (ceo ? CEO_EFFORT : this.state.settings.defaultEffort),
    };
  }

  private companyStatus() {
    const s = this.state.settings;
    const ops = this.opsNow();
    const pending = this.state.requests.filter((r) => r.status === 'pending');
    const floors = [...this.state.repos]
      .sort((x, y) => x.floor - y.floor)
      .map((r) => {
        const rt = this.repoRt.get(r.id)!;
        const open = new Set(rt.issues.map((i) => i.number));
        const team = this.teamNow(r);
        const nums = ops.floors.find((f) => f.repoId === r.id);
        return {
          floor: r.floor,
          repo: r.fullName,
          description: r.description,
          clone: rt.cloneStatus === 'ready' ? this.backend.mainDir(r.fullName) : `(not available: clone ${rt.cloneStatus})`,
          brief: r.mission || null,
          profile: r.summary || null,
          qaBrief: r.qaBrief || null,
          preview: { command: r.preview.command, env: r.preview.env, status: this.previews.view(r).status },
          autoAssign: r.autoAssign,
          autoMerge: r.autoMerge,
          autoPlan: r.autoPlan,
          ...(r.autoPlan ? { minReady: r.minReady } : {}),
          decisionTimeoutHours: r.decisionTimeoutHours,
          decisionsForManager: this.state.decisions
            .filter((d) => d.repoId === r.id && d.appliedAt === null)
            .map((d) => {
              const brief = this.briefs.get(decisionKey(d));
              const deadline = this.decisionDeadline(d);
              return {
                kind: d.kind,
                number: d.number,
                brief: brief === undefined ? 'not read yet' : usableBrief(brief) ? 'written' : 'missing: write_brief',
                ...(d.answeredAt !== null ? { managerReplied: true } : deadline ? { defaultAppliesAt: new Date(deadline).toISOString() } : {}),
              };
            }),
          folderSync: rt.folderSync,
          team: { size: team.agents.length, max: s.maxAgents, free: this.available(r).length, pendingHires: team.pendingHires.length, pendingLetGos: team.pendingLetGos.length },
          throughput: {
            mergedLastHour: nums?.mergedHour ?? 0,
            mergedToday: nums?.mergedToday ?? 0,
            medianLeadMinutes: nums?.leadMs != null ? Math.round(nums.leadMs / 60_000) : null,
            qaPassRate: nums?.qaPass ?? null,
          },
          capacity: {
            issuesReadyToStart: this.readyIssues(r).length,
            ...floorCapacity({
              issues: rt.issues,
              inProgress: (n) => this.issueTaken(r, n),
              openPrs: rt.pulls.filter((p) => p.state === 'OPEN').map((p) => p.number),
              qa: this.state.qa.filter((q) => q.repoId === r.id),
            }),
          },
          agents: this.state.agents
            .filter((a) => a.repoId === r.id && isWorker(a))
            .map((a) => ({ id: a.id, name: a.name, status: a.status, doing: this.agentDoing(a), ...this.agentSetup(a) })),
          floorLead: this.leadOf(r)?.name ?? null,
          backlog: rt.issues.map((i) => ({
            number: i.number,
            title: i.title,
            waitsFor: blockers(i.body, open),
            inProgress: this.issueTaken(r, i.number),
            ...(this.isHeld(r.id, i.number) ? { waitsAfterClose: "its PR was closed; the floor lead decides whether it goes back in line" } : {}),
          })),
          pullRequests: rt.pulls
            .filter((p) => p.state === 'OPEN')
            .map((p) => {
              const q = this.state.qa.find((x) => x.repoId === r.id && x.prNumber === p.number);
              return { number: p.number, title: p.title, qa: q ? `${q.status}${q.round > 1 ? ` (round ${q.round})` : ''}` : 'not tested', merge: q?.mergeNote ?? null, checks: p.checks };
            }),
          mergedRecently: rt.pulls.filter((p) => p.state === 'MERGED').map((p) => `#${p.number} ${p.title}`),
        };
      });
    const req = (r: HireRequestView) => ({
      id: r.id,
      kind: r.kind,
      floor: this.state.repos.find((x) => x.id === r.repoId)?.floor ?? null,
      name: r.name,
      reason: r.reason,
      status: r.status,
      managerNote: r.note || null,
    });
    return JSON.stringify(
      {
        company: {
          ceo: this.ceo().name,
          scaling: s.scaling === 'auto' ? 'team changes apply straight away' : 'the manager approves every team change',
          maxAgentsPerFloor: s.maxAgents,
          sessionLimit: s.sessionLimit || 'none',
          sessionsRunning: this.running(),
          usage: usageLabel(this.usageNow(), Date.now()),
        },
        floors,
        pendingChanges: pending.map(req),
        recentDecisions: this.state.requests.filter((r) => r.status !== 'pending').slice(-10).map(req),
        ...(s.email.enabled && {
          email: {
            canEmail: s.email.recipients.map((r) => ({ email: r.email, name: r.name, needsManagerOk: r.approve })),
            usedToday: `${emailsToday(this.state.emails, Date.now())} of ${dailyCap(s.email)} in the last 24 hours`,
            recent: this.state.emails.slice(-5).map((e) => ({ to: e.to, subject: e.subject, status: e.status, ...(e.note ? { managerNote: e.note } : {}) })),
          },
        }),
        ...(teamsOn(s.teams) && { teams: { postsToday: `${postsToday(this.state.teams.posts, Date.now())} of ${s.teams.postsPerDay}` } }),
      },
      null,
      1,
    );
  }

  private agentDetail(x: { agent_id: string }) {
    const a = this.agentByRef(x.agent_id);
    const repo = this.state.repos.find((r) => r.id === a.repoId);
    return JSON.stringify(
      {
        id: a.id,
        name: a.name,
        floor: repo?.floor ?? null,
        ...(a.role === 'ceo' ? { role: 'CEO' } : a.role === 'lead' ? { role: 'floor lead (extra to the team: triages stuck PRs)' } : {}),
        status: a.status,
        doing: this.agentDoing(a),
        issue: a.issueNumber ? { number: a.issueNumber, title: a.issueTitle } : null,
        pullRequest: a.prNumber ? { number: a.prNumber, url: a.prUrl } : null,
        ...this.agentSetup(a),
      },
      null,
      1,
    );
  }

  private setFloorProfile(x: { floor: number; summary?: string; qa_brief?: string; preview_command?: string; preview_env?: Record<string, string> }) {
    const r = this.floorRepo(x.floor);
    const preview = parsePreviewPatch(x.preview_command, x.preview_env);
    if (x.summary !== undefined) r.summary = String(x.summary).trim().slice(0, 140);
    if (x.qa_brief !== undefined) r.qaBrief = String(x.qa_brief).trim().slice(0, 2500);
    r.preview = { ...r.preview, ...preview };
    if (preview.command === null) void this.previews.refreshDefault(r);
    this.emitRepo(r);
    this.save();
    return `Saved floor ${r.floor}'s profile.`;
  }

  /** configure_agent: an agent's coding agent, model or effort, from their next task. */
  private configureAgent(x: { agent_id: string; cli?: string; model?: string; effort?: string }) {
    const a = this.agentByRef(x.agent_id);
    if (a.role === 'ceo') throw new Error("That's you: the manager sets the CEO up.");
    if (x.cli === undefined && x.model === undefined && x.effort === undefined) throw new Error('Nothing to change: pass cli, model, effort or a mix.');
    this.updateAgent(a.id, { cli: x.cli, model: x.model, effort: x.effort });
    const setup = this.setupLabel(a) || 'the office defaults';
    this.appendLog(a, [{ kind: 'system', text: `⚙️ ${this.ceo().name} set ${a.name} up with ${setup}.` }]);
    return `${a.name} runs ${setup} from their next task.`;
  }

  private async fileIssue(x: { floor: number; title: string; body: string }) {
    const repo = this.floorRepo(x.floor);
    if (!this.ceoAsked && !mayFileIssue(this.state.ceo.job, repo)) throw new Error(NOT_ASKED);
    this.ceoIssues.check();
    const title = String(x.title ?? '').trim().slice(0, 120);
    if (!title) throw new Error('An issue needs a title.');
    const body = `${String(x.body ?? '').trim()}\n\n---\n_Filed by ${this.ceo().name}, the cubefarm CEO._`;
    const n = await this.backend.createIssue(repo.fullName, title, body);
    this.ceoIssues.record(repo.id);
    return `Filed #${n} on floor ${repo.floor}: ${title}.`;
  }

  /** Rewrite an open issue's "Depends on #N" line (see planDependencies for what is refused). */
  private async setDependencies(x: { floor: number; number: number; depends_on: number[] }) {
    const repo = this.floorRepo(x.floor);
    const issues = this.repoRt.get(repo.id)?.issues ?? [];
    const deps = (x.depends_on ?? []).map(Number);
    const asked = [Number(x.number), ...deps].filter((n) => !issues.some((i) => i.number === n));
    const states = new Map(await Promise.all([...new Set(asked)].map(async (n) => [n, await this.backend.issueState(repo.fullName, n).catch(() => null)] as const)));
    const plan = planDependencies({
      floor: repo.floor,
      number: Number(x.number),
      dependsOn: deps,
      issues,
      closed: (n) => states.get(n) === 'CLOSED',
      inProgress: this.issueTaken(repo, Number(x.number)),
    });
    if (plan.body !== null) {
      await this.backend.editIssue(repo.fullName, Number(x.number), { body: plan.body });
      await this.syncRepo(repo.id); // the scheduler sees the new order right away
    }
    return plan.summary;
  }

  /** Close an open issue as not planned, with the CEO's reason as its comment (see checkCloseIssue for what is refused). */
  private async closeIssue(x: { floor: number; number: number; reason: string }) {
    const repo = this.floorRepo(x.floor);
    const n = Number(x.number);
    const rt = this.repoRt.get(repo.id);
    const reason = String(x.reason ?? '').trim().slice(0, 1000);
    if (!reason) throw new HttpError(400, 'Say why the issue is closing: the reason is posted on it as a comment.');
    const state = rt?.issues.some((i) => i.number === n) ? 'OPEN' : await this.backend.issueState(repo.fullName, n).catch(() => null);
    checkCloseIssue({ floor: repo.floor, number: n, state, pulls: rt?.pulls ?? [] });
    const decision = this.openDecisions().some((d) => d.repoId === repo.id && d.number === n);
    if (decision && colleagueOnly(this.state.ceo.job, this.ceoAsked)) throw new Error(COLLEAGUE_NO_DECISION);
    // Teams card answers are applied before the CEO reads them. Closing a card stays in the Decision room.
    if (decision && (this.ceoTeams || this.state.ceo.job?.teams)) throw new Error(TEAMS_NO_DECISION);
    await this.backend.closeIssue(repo.fullName, n, reason, 'not planned');
    this.postMessage('office', `🗂️ ${this.ceo().name} closed #${n} on floor ${repo.floor}: ${reason.split('\n')[0].slice(0, 200)}`);
    const stopped = this.learnIssueClosed(repo, n); // off the Kanban, out of the scheduler's queue, and whoever was on it stops
    await this.syncRepo(repo.id);
    return `Closed #${n} on floor ${repo.floor} as not planned.${stopped.length ? ` ${nameList(stopped)} stopped working on it.` : ''}`;
  }
}

// Whole-line decision answers from the manager in Teams or by email ("approve #114", "#114 merge", "#127 keep paused").
// Identity and open-card checks belong to the office, not this parser.
import { MAX_DECISION_TEXT } from '../shared/decisions.ts';

type Card = { number: number; repo?: string };
export type TeamsDecisionCommand =
  | (Card & { kind: 'approve' | 'merge' | 'hold' | 'retry-qa' | 'close' })
  | (Card & { kind: 'option'; option: number })
  | (Card & { kind: 'send-back'; note: string })
  | { kind: 'no-number' };

/** "#114 merge", "#127 keep paused": the number first, then the verb. */
const NUMBER_FIRST = /^#([1-9]\d*)\s*[:,-]?\s*(merge(?:\s+it)?|approved?|hold|pause|keep\s+(?:it\s+)?(?:paused|held|on\s+hold))$/i;

/** Commands occupy a whole line; mentions and a final period are optional. */
export function parseTeamsDecisions(text: string): TeamsDecisionCommand[] {
  const commands: TeamsDecisionCommand[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^@[^#:\n]+?\s+(?=(?:approve|yes|merge|hold|pause|option|retry|send|close)\b|#\d)/i, '').replace(/[.!]$/, '').trim();
    const first = NUMBER_FIRST.exec(line);
    if (first) {
      const number = Number(first[1]);
      const verb = first[2].toLowerCase();
      if (Number.isSafeInteger(number)) commands.push({ number, kind: verb.startsWith('merge') ? 'merge' : verb.startsWith('approve') ? 'approve' : 'hold' });
      continue;
    }
    const m = /^(approve|yes\s+on|merge|hold|pause|option\s+([1-9])(?:\s+on)?|retry\s+qa(?:\s+on)?|send\s+back|close)\s+(?:([\w./-]+)\s+)?#([1-9]\d*)(?:\s*:\s*(.+))?$/i.exec(line);
    if (m) {
      const number = Number(m[4]);
      if (!Number.isSafeInteger(number)) continue;
      const card = { number, ...(m[3] ? { repo: m[3] } : {}) };
      const verb = m[1].toLowerCase();
      if (verb.startsWith('send')) {
        const note = m[5]?.trim();
        if (note && note.length <= MAX_DECISION_TEXT) commands.push({ ...card, kind: 'send-back', note });
      } else if (!m[5]) {
        if (m[2]) commands.push({ ...card, kind: 'option', option: Number(m[2]) });
        else commands.push({ ...card, kind: verb.startsWith('retry') ? 'retry-qa' : verb === 'close' ? 'close' : verb === 'merge' ? 'merge' : verb === 'hold' || verb === 'pause' ? 'hold' : 'approve' });
      }
    } else if (/^(?:approve|merge(?:\s+it)?|keep\s+(?:it\s+)?paused|yes\s+on\s+(?:the\s+)?(?:merge|card|recommendation)|option\s+[1-9](?:\s+on\s+(?:the\s+)?card)?|retry\s+qa|send\s+back|close)(?:\s+(?:the\s+)?card)?$/i.test(line)) {
      commands.push({ kind: 'no-number' });
    }
  }
  return commands;
}

const DECISION_LIKE = [
  /^\s*decision\s*[:-]/im,
  /\b(approve[ds]?|decline[ds]?|reject(?:ed)?|merge|ship)\b[^.\n]{0,40}#\d+/i,
  /#\d+[^.\n]{0,40}\b(approved?|declined?|rejected|go ahead|ship it|merge it|option [a-c1-3])\b/i,
  /\b(go with|pick|choose|i choose|we choose) option\b/i,
];

/** Whether prose reads like an answer to a decision and needs a command hint. */
export const looksLikeDecision = (text: string) => DECISION_LIKE.some((re) => re.test(text));

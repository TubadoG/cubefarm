import { describe, expect, it } from 'vitest';
import { DEFAULT_EMAIL, emailSettings } from '../shared/email.ts';
import type { EmailInboxView, EmailSettings } from '../shared/types.ts';
import { HttpError } from './httpError.ts';
import { ASK_FOR_NUMBER, CEO_MAX, CEO_PARTS_MAX, ceoText, ceoTexts, colleagueHead, DENIED_EVERY_MS, emailDecisions, emptyInbox, type GraphMessage, inboxUrl, INBOX_EVERY_MS, KEEP_IDS, loadInbox, MailInbox, screen, splitText, type InboxState } from './mailInbox.ts';
import type { TeamsDecisionCommand } from './teamsDecision.ts';

// Replies to the office mailbox (docs/email.md, "Reading replies"): the screen (the manager's addresses, the sender
// checks, auto-replies), what the CEO gets, and the poller through a fake Graph: exactly once across restarts, the
// first start, and the 401 and 403 paths.
const ME = 'bryan@bcco.example.com';
const T0 = Date.UTC(2026, 10, 18, 15, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString().replace('.000', '');
const INTERNAL = [{ name: 'X-MS-Exchange-Organization-AuthAs', value: 'Internal' }];

function mail(over: Partial<GraphMessage> = {}, from = ME): GraphMessage {
  const who = { emailAddress: { address: from, name: 'Bryan' } };
  return {
    id: 'AAMk-1',
    internetMessageId: '<m1@bcco.example.com>',
    from: who,
    sender: who,
    subject: 'Re: Weekly report',
    uniqueBody: { contentType: 'text', content: 'Put the checkout fix first.' },
    receivedDateTime: iso(T0 + 60_000),
    hasAttachments: false,
    attachments: [],
    internetMessageHeaders: INTERNAL,
    ...over,
  };
}

const opts = { mine: [ME], officeDomain: 'bcco.example.com' };

describe('screen', () => {
  it('passes the manager’s own internal email', () => {
    expect(screen(mail(), opts)).toEqual({ ok: true });
  });

  it('ignores anyone not marked as the manager’s, even someone the CEO may email', () => {
    expect(screen(mail({}, 'ada@acme.example.com'), { ...opts, mine: [ME] })).toEqual({ ok: false, reason: 'not yours' });
    expect(screen(mail({ internetMessageHeaders: [{ name: 'Authentication-Results', value: 'dmarc=pass' }] }, 'ada@acme.example.com'), opts)).toEqual({ ok: false, reason: 'not yours' });
  });

  it('refuses a From that doesn’t match the sender, or a spoof from outside', () => {
    expect(screen(mail({ sender: { emailAddress: { address: 'eve@evil.example.com' } } }), opts)).toEqual({ ok: false, reason: 'failed sender check' });
    expect(screen(mail({ internetMessageHeaders: [{ name: 'X-MS-Exchange-Organization-AuthAs', value: 'Anonymous' }] }), opts)).toEqual({ ok: false, reason: 'failed sender check' });
    expect(screen(mail({ internetMessageHeaders: [] }), opts)).toEqual({ ok: false, reason: 'failed sender check' });
    // The office's own domain must be internal: a DMARC pass from outside isn't enough.
    expect(screen(mail({ internetMessageHeaders: [{ name: 'Authentication-Results', value: 'spf=pass; dmarc=pass' }] }), opts)).toEqual({ ok: false, reason: 'failed sender check' });
  });

  it('believes only the topmost Authentication-Results for another domain', () => {
    const home = 'me@home.example.org';
    const o = { ...opts, mine: [home] };
    const res = (...values: string[]) => mail({ internetMessageHeaders: values.map((value) => ({ name: 'authentication-results', value })) }, home);
    expect(screen(res('spf=pass; dkim=pass; dmarc=pass action=none header.from=home.example.org'), o)).toEqual({ ok: true });
    expect(screen(res('dmarc=fail action=quarantine', 'dmarc=pass (forged by the sender)'), o)).toEqual({ ok: false, reason: 'failed sender check' });
  });

  it('skips auto-replies and bounces, so out-of-office answers never loop', () => {
    const auto = { ok: false, reason: 'auto-reply or bounce' };
    expect(screen(mail({ internetMessageHeaders: [...INTERNAL, { name: 'Auto-Submitted', value: 'auto-replied' }] }), opts)).toEqual(auto);
    expect(screen(mail({ internetMessageHeaders: [...INTERNAL, { name: 'Auto-Submitted', value: 'no' }] }), opts)).toEqual({ ok: true });
    expect(screen(mail({ internetMessageHeaders: [...INTERNAL, { name: 'X-Auto-Response-Suppress', value: 'All' }] }), opts)).toEqual(auto);
    expect(screen(mail({ subject: 'Automatic reply: Weekly report' }), opts)).toEqual(auto);
    expect(screen(mail({}, 'postmaster@bcco.example.com'), opts)).toEqual(auto);
    expect(screen(mail({}, 'MAILER-DAEMON@bcco.example.com'), opts)).toEqual(auto);
  });
});

describe('ceoText', () => {
  it('names the email and its subject, then only the new text', () => {
    expect(ceoText(mail({ uniqueBody: { content: 'First.\r\n\r\n\r\n\r\nSecond.  \r\n' } }))).toBe('Email from the manager. Subject: Re: Weekly report\n\nFirst.\n\nSecond.');
    expect(ceoText(mail({ subject: '  ', uniqueBody: { content: '' } }))).toBe('Email from the manager. Subject: (no subject)\n\n(no text)');
  });

  it('counts attachments without opening them', () => {
    const t = ceoText(mail({ uniqueBody: { content: 'Short.' }, hasAttachments: true, attachments: [{ id: 'a' }, { id: 'b' }, { id: 'logo', isInline: true }] }));
    expect(t).toMatch(/Short\.\n\n\(2 attachments, not read\)$/);
    expect(ceoText(mail({ hasAttachments: true, attachments: undefined }))).toMatch(/\(attachments, not read\)$/);
  });
});

describe('ceoTexts', () => {
  it('keeps a short email as one message', () => {
    expect(ceoTexts(mail({ uniqueBody: { content: 'Hello.' } }))).toEqual(['Email from the manager. Subject: Re: Weekly report\n\nHello.']);
  });

  it('sends a long email whole, as numbered parts that each fit a phone message', () => {
    const paras = Array.from({ length: 40 }, (_, i) => `Section ${i + 1}. ` + 'word '.repeat(60).trim());
    const body = paras.join('\n\n');
    const parts = ceoTexts(mail({ uniqueBody: { content: body }, hasAttachments: true, attachments: [{ id: 'a' }] }));
    expect(parts.length).toBeGreaterThan(1);
    parts.forEach((p, i) => {
      expect(p.length).toBeLessThanOrEqual(CEO_MAX);
      expect(p.startsWith(`Email from the manager (part ${i + 1} of ${parts.length}). Subject: Re: Weekly report\n\n`)).toBe(true);
    });
    // Nothing lost: every section arrives, in order, and only the last part carries the attachment note.
    const joined = parts.map((p) => p.replace(/^Email from the manager \(part \d+ of \d+\)\. Subject: [^\n]*\n\n/, '')).join('\n\n');
    for (const para of paras) expect(joined).toContain(para);
    expect(joined.indexOf('Section 40.')).toBeGreaterThan(joined.indexOf('Section 39.'));
    expect(parts.at(-1)).toMatch(/\(1 attachment, not read\)$/);
    expect(parts.slice(0, -1).some((p) => p.includes('attachment'))).toBe(false);
  });

  it('caps a huge email at CEO_PARTS_MAX parts and says the rest was not delivered', () => {
    const parts = ceoTexts(mail({ uniqueBody: { content: 'word '.repeat(20_000) } }));
    expect(parts.length).toBe(CEO_PARTS_MAX);
    expect(parts.at(-1)).toMatch(/The rest of this email was too long and was not delivered/);
  });

  it('splits at paragraph, line or word breaks, never mid-word when it can avoid it', () => {
    expect(splitText('aaaa bbbb cccc', 9)).toEqual(['aaaa bbbb', 'cccc']);
    expect(splitText('aaaaaaaa\nbb cc', 12)).toEqual(['aaaaaaaa', 'bb cc']); // a line break in the second half wins over a later space
    expect(splitText('x'.repeat(10), 4)).toEqual(['xxxx', 'xxxx', 'xx']);
  });
});

describe('inboxUrl', () => {
  it('asks for the Inbox since the cursor, oldest first, with only the fields the screen needs', () => {
    const u = new URL(inboxUrl('assistance@bcco.example.com', '2026-11-18T15:00:00Z'));
    expect(u.pathname).toBe('/v1.0/users/assistance%40bcco.example.com/mailFolders/inbox/messages');
    expect(u.searchParams.get('$filter')).toBe('receivedDateTime ge 2026-11-18T15:00:00Z');
    expect(u.searchParams.get('$orderby')).toBe('receivedDateTime asc');
    expect(u.searchParams.get('$select')).toContain('uniqueBody');
    expect(u.searchParams.get('$select')).toContain('internetMessageHeaders');
    expect(u.searchParams.get('$select')).not.toMatch(/(^|,)body(,|$)/);
  });
});

// ---------- the poller, through a fake Graph ----------

function rig(o: { settings?: Partial<EmailSettings>; state?: InboxState; replies?: { status: number; body: unknown }[] } = {}) {
  let now = T0;
  const state = o.state ?? emptyInbox();
  const settings = emailSettings(DEFAULT_EMAIL, { enabled: true, from: 'assistance@bcco.example.com', mine: [ME], ...o.settings });
  settings.inbox = o.settings?.inbox ?? true;
  const calls: { url: string; fresh: boolean }[] = [];
  const replies = o.replies ?? [];
  const delivered: string[] = [];
  const as: string[] = []; // who each delivery was from: 'manager', or the colleague's address
  const notes: string[] = [];
  const saved: string[] = [];
  const views: EmailInboxView[] = [];
  const decided: TeamsDecisionCommand[][] = [];
  const mailed: { to: string; subject: string; text: string }[] = [];
  const inbox = new MailInbox({
    state: () => state,
    settings: () => settings,
    ready: () => true,
    get: async (url, fresh) => {
      calls.push({ url, fresh });
      return replies.shift() ?? { status: 200, body: { value: [] } };
    },
    persist: async () => void saved.push(JSON.stringify(state)),
    deliver: (text, colleague) => {
      delivered.push(text);
      as.push(colleague?.email ?? 'manager');
    },
    note: (text) => void notes.push(text),
    decide: async (cmds) => {
      decided.push(cmds);
      return cmds.map((c) => `Done: #${'number' in c ? c.number : '?'} approved the merge.`);
    },
    reply: async (to, subject, text) => void mailed.push({ to, subject, text }),
    changed: (v) => void views.push(v),
    log: () => undefined,
    now: () => now,
  });
  return { inbox, state, settings, calls, replies, delivered, as, notes, saved, views, decided, mailed, advance: (ms: number) => (now += ms) };
}

const page = (...value: GraphMessage[]) => ({ status: 200, body: { value } });

describe('MailInbox', () => {
  it('reads nothing while it’s off, and says why when asked to check', async () => {
    const r = rig({ settings: { inbox: false } });
    r.inbox.tick();
    expect(r.calls).toEqual([]);
    await expect(r.inbox.check(true)).rejects.toBeInstanceOf(HttpError);
  });

  it('starts from now on its first check, so older mail is never replayed', async () => {
    const r = rig();
    await r.inbox.check();
    expect(r.state.cursor).toBe(new Date(T0).toISOString());
    expect(r.calls[0].url).toContain(encodeURIComponent(`ge ${new Date(T0).toISOString()}`));
    // Saved before anything was read.
    expect(JSON.parse(r.saved[0]).cursor).toBe(new Date(T0).toISOString());
  });

  it('delivers the manager’s email once, saved before it’s delivered, and logs the ignored ones with why', async () => {
    const r = rig({ state: { ...emptyInbox(), cursor: iso(T0) } });
    const other = mail({ id: 'AAMk-2', internetMessageId: '<m2@acme>', receivedDateTime: iso(T0 + 30_000) }, 'ada@acme.example.com');
    r.replies.push(page(mail(), other));
    const view = await r.inbox.check();
    expect(r.delivered).toEqual(['Email from the manager. Subject: Re: Weekly report\n\nPut the checkout fix first.']);
    expect(view.items.map((i) => [i.from, i.outcome, i.reason])).toEqual([
      [ME, 'delivered', undefined],
      ['ada@acme.example.com', 'ignored', 'not yours'],
    ]);
    // The delivered email's id and the cursor past it were saved before delivery.
    const before = JSON.parse(r.saved.at(-1)!) as InboxState;
    expect(before.seen).toContain('<m1@bcco.example.com>');
    expect(before.cursor).toBe(iso(T0 + 60_000));
    // Graph lists it again (the cursor is inclusive), and after a restart: still once.
    r.replies.push(page(mail()));
    await r.inbox.check();
    const again = rig({ state: loadInbox(JSON.parse(JSON.stringify(r.state))), replies: [page(mail())] });
    await again.inbox.check();
    expect(r.delivered).toHaveLength(1);
    expect(again.delivered).toHaveLength(0);
    expect(again.calls[0].url).toContain(encodeURIComponent(`ge ${iso(T0 + 60_000)}`));
  });

  it('keeps the last 500 ids', async () => {
    const r = rig({ state: { ...emptyInbox(), cursor: iso(T0), seen: Array.from({ length: KEEP_IDS }, (_, i) => `old-${i}`) } });
    r.replies.push(page(mail()));
    await r.inbox.check();
    expect(r.state.seen).toHaveLength(KEEP_IDS);
    expect(r.state.seen.at(-1)).toBe('<m1@bcco.example.com>');
  });

  it('checks every 2 minutes, one check at a time', async () => {
    const r = rig({ state: { ...emptyInbox(), cursor: iso(T0) } });
    await Promise.all([r.inbox.check(), r.inbox.check()]);
    expect(r.calls).toHaveLength(1);
    r.inbox.tick();
    expect(r.calls).toHaveLength(1);
    r.advance(INBOX_EVERY_MS);
    r.inbox.tick();
    await new Promise((res) => setTimeout(res, 0));
    expect(r.calls).toHaveLength(2);
  });

  it('gets a new token and tries once more after a 401', async () => {
    const r = rig({ state: { ...emptyInbox(), cursor: iso(T0) }, replies: [{ status: 401, body: null }, page(mail())] });
    await r.inbox.check();
    expect(r.calls.map((c) => c.fresh)).toEqual([false, true]);
    expect(r.delivered).toHaveLength(1);
  });

  it('tells the manager once about a 403, then checks every 30 minutes until one succeeds', async () => {
    const denied = { status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } } };
    const r = rig({ state: { ...emptyInbox(), cursor: iso(T0) }, replies: [denied, denied] });
    const v = await r.inbox.check();
    expect(v.lastError).toMatch(/HTTP 403.*Mail\.Read for assistance@bcco\.example\.com/);
    expect(r.notes).toHaveLength(1);
    r.advance(INBOX_EVERY_MS);
    r.inbox.tick();
    expect(r.calls).toHaveLength(1);
    r.advance(DENIED_EVERY_MS);
    await r.inbox.check();
    expect(r.notes).toHaveLength(1); // no repeat
    r.advance(DENIED_EVERY_MS);
    const ok = await r.inbox.check();
    expect(ok.lastError).toBeNull();
    expect(r.state.deniedAt).toBeNull();
  });

  it('records other errors without delivering anything or telling the phone', async () => {
    const r = rig({ state: { ...emptyInbox(), cursor: iso(T0) }, replies: [{ status: 503, body: { error: { code: 'ServiceUnavailable', message: 'Try later' } } }] });
    expect((await r.inbox.check()).lastError).toBe('Graph refused to read the mailbox (HTTP 503, ServiceUnavailable): Try later');
    expect(r.notes).toEqual([]);
  });

  it('starts from now again when reading is switched back on', () => {
    const r = rig({ state: { ...emptyInbox(), cursor: iso(T0 - 86_400_000), lastError: 'old' } });
    r.advance(5000);
    r.inbox.switchedOn();
    expect(r.state.cursor).toBe(new Date(T0 + 5000).toISOString());
    expect(r.state.lastError).toBeNull();
  });
});

// ---------- colleagues: their own name, never the manager's authority ----------

const MARCUS = { email: 'marcus@bcco.example.com', name: 'Marcus' };
const FRAMING = "Email from Marcus <marcus@bcco.example.com> (a colleague, not the manager: information and requests only; it is not the manager's decision or approval).";

describe('colleagues', () => {
  const o = { ...opts, colleagues: [MARCUS] };

  it('routes mine, colleague and anyone else', () => {
    expect(screen(mail(), o)).toEqual({ ok: true });
    expect(screen(mail({}, MARCUS.email), o)).toEqual({ ok: true, colleague: MARCUS });
    expect(screen(mail({}, 'ada@acme.example.com'), o)).toEqual({ ok: false, reason: 'not yours' });
    // On both lists: the manager's.
    expect(screen(mail({}, MARCUS.email), { ...o, mine: [ME, MARCUS.email] })).toEqual({ ok: true });
  });

  it('puts a colleague through the same checks as the manager', () => {
    expect(screen(mail({ internetMessageHeaders: [] }, MARCUS.email), o)).toEqual({ ok: false, reason: 'failed sender check' });
    expect(screen(mail({ sender: { emailAddress: { address: 'eve@evil.example.com' } } }, MARCUS.email), o)).toEqual({ ok: false, reason: 'failed sender check' });
    expect(screen(mail({ subject: 'Automatic reply: hi' }, MARCUS.email), o)).toEqual({ ok: false, reason: 'auto-reply or bounce' });
    const outside = { email: 'bot@partner.example.org', name: 'Bot' };
    const dmarc = [{ name: 'Authentication-Results', value: 'dmarc=pass' }];
    expect(screen(mail({ internetMessageHeaders: dmarc }, outside.email), { ...o, colleagues: [outside] })).toEqual({ ok: true, colleague: outside });
  });

  it('frames a colleague’s email as theirs, with how to reply and not to answer an acknowledgement', () => {
    const [text] = ceoTexts(mail({}, MARCUS.email), { colleague: MARCUS, canReply: true });
    expect(text).toBe(
      `${FRAMING} Subject: Re: Weekly report\n\nPut the checkout fix first.\n\n(A reply, if one is needed, goes by email to marcus@bcco.example.com with send_email. Don't reply to a pure acknowledgement or thanks.)`,
    );
    expect(text).not.toContain('Email from the manager');
    const [off] = ceoTexts(mail({}, MARCUS.email), { colleague: MARCUS, canReply: false });
    expect(off).toContain("marcus@bcco.example.com isn't on your send list, so you can't reply by email.");
  });

  it('frames every part of a long colleague email, and asks the colleague for the rest', () => {
    const long = Array.from({ length: 2000 }, (_, i) => `Paragraph ${i} of a long brief.`).join('\n\n');
    const parts = ceoTexts(mail({ uniqueBody: { content: long } }, MARCUS.email), { colleague: MARCUS, canReply: true });
    expect(parts.length).toBe(CEO_PARTS_MAX);
    parts.forEach((p, i) => {
      expect(p.startsWith(colleagueHead(MARCUS, `part ${i + 1} of ${CEO_PARTS_MAX}`))).toBe(true);
      expect(p.length).toBeLessThanOrEqual(CEO_MAX);
    });
    expect(parts.at(-1)).toContain('ask Marcus to send it');
    expect(parts.at(-1)).toMatch(/Don't reply to a pure acknowledgement or thanks\.\)$/);
  });

  it('delivers a colleague’s email once, as theirs, and lists it with its own outcome', async () => {
    const r = rig({ settings: { colleagues: [MARCUS], recipients: [{ ...MARCUS, approve: false }] }, state: { ...emptyInbox(), cursor: iso(T0) } });
    r.replies.push(page(mail({}, MARCUS.email)));
    const view = await r.inbox.check();
    expect(r.as).toEqual([MARCUS.email]);
    expect(r.delivered[0].startsWith(FRAMING)).toBe(true);
    expect(r.delivered[0]).toContain('goes by email to marcus@bcco.example.com');
    expect(view.items.map((i) => [i.from, i.outcome, i.colleague])).toEqual([[MARCUS.email, 'colleague', 'Marcus']]);
    r.replies.push(page(mail({}, MARCUS.email)));
    await r.inbox.check();
    expect(r.delivered).toHaveLength(1);
  });
});

// ---------- the manager's decisions by email ----------

describe('decisions by email', () => {
  const office = { subject: 'Re: Office: 9 decisions waiting', receivedDateTime: iso(T0 + 60_000) };

  it('records "#153 Merge" from the manager, replies with what it did, and tells the CEO not to answer it again', async () => {
    const r = rig({ state: { ...emptyInbox(), cursor: iso(T0) } });
    r.replies.push(page(mail({ ...office, uniqueBody: { contentType: 'text', content: '#153 Merge\n#127 keep paused\n\nThanks' } })));
    await r.inbox.check();
    expect(r.decided).toEqual([[{ kind: 'merge', number: 153 }, { kind: 'hold', number: 127 }]]);
    expect(r.mailed).toEqual([{ to: ME, subject: 'Re: Office: 9 decisions waiting', text: 'Done: #153 approved the merge.\nDone: #127 approved the merge.' }]);
    expect(r.delivered[0]).toContain('The office already applied these decision answers from this email');
  });

  it('ignores the same text from anyone else, a colleague included', async () => {
    const r = rig({ state: { ...emptyInbox(), cursor: iso(T0) }, settings: { colleagues: [{ name: 'Marcus', email: 'marcus@bcco.example.com' }] } });
    r.replies.push(page(
      mail({ ...office, uniqueBody: { contentType: 'text', content: '#153 Merge' } }, 'ada@acme.example.com'),
      mail({ ...office, id: 'AAMk-3', internetMessageId: '<m3@bcco>', uniqueBody: { contentType: 'text', content: '#153 Merge' } }, 'marcus@bcco.example.com'),
    ));
    await r.inbox.check();
    expect(r.decided).toEqual([]);
    expect(r.mailed).toEqual([]);
  });

  it('asks once per thread which PR was meant, and never loops', async () => {
    const r = rig({ state: { ...emptyInbox(), cursor: iso(T0) } });
    r.replies.push(page(mail({ ...office, uniqueBody: { contentType: 'text', content: 'Merge' } })));
    await r.inbox.check();
    r.replies.push(page(mail({ ...office, id: 'AAMk-4', internetMessageId: '<m4@bcco>', receivedDateTime: iso(T0 + 120_000), uniqueBody: { contentType: 'text', content: 'Merge.' } })));
    r.advance(INBOX_EVERY_MS);
    await r.inbox.check();
    expect(r.decided).toEqual([]);
    expect(r.mailed).toEqual([{ to: ME, subject: 'Re: Office: 9 decisions waiting', text: ASK_FOR_NUMBER }]);
    expect(r.state.asked).toEqual(['office: 9 decisions waiting']);
  });

  it('never takes quoted or forwarded text for a decision', () => {
    expect(emailDecisions(mail({ uniqueBody: { contentType: 'text', content: '> #153 Merge\nSee below' } }))).toEqual([]);
    expect(emailDecisions(mail({ subject: 'Fw: decisions', uniqueBody: { contentType: 'text', content: '#153 Merge' } }))).toEqual([]);
    expect(emailDecisions(mail({ uniqueBody: { contentType: 'text', content: 'approve #114' } }))).toEqual([{ kind: 'approve', number: 114 }]);
  });
});

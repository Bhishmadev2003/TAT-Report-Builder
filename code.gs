/**************************************************
 * TAT REPORT BUILDER - Code.gs
 *
 * One web app for the whole TAT process:
 *   Step 1  Fetch   : read Inbox mails of the CRM mailbox (read-only), apply the same filters as the
 *                     old Python script, pair every customer mail with the first employee reply,
 *                     write a short "sub line" with OpenAI, save everything into the TAT_Staging sheet.
 *   Step 2  Review  : edit / remove / restore rows, pick CRM name, preview the mail in the app.
 *   Step 3  Push    : append the approved rows to TAT_Report.
 *   Step 4  Print   : Amritaya and Avassa print pages (Avassa = rows whose CRM name is "Avassa").
 *   Store           : "Store data & clear" moves the current rows to TAT_Store. Print reads TAT_Report + TAT_Store.
 *
 * SETUP TAB: on first start the app creates the tab "Setup" (and every other tab it needs) in the backend
 * sheet. Settings, the project -> CRM list and the CRM names live there, so no code change is needed later.
 *
 * FIRST-TIME SETUP
 *   1. Create the script project, paste Code.gs, Index.html and appsscript.json.
 *   2. Set SPREADSHEET_ID below (the account that deploys needs EDIT access to that sheet).
 *   3. Project Settings > Script properties > add OPENAI_API_KEY.
 *      Optional: SERVICE_ACCOUNT_JSON when the web app is deployed from an account other than the mailbox
 *      (service account with domain-wide delegation, scope gmail.readonly).
 *   4. Deploy > New deployment > Web app > Execute as: Me | Who has access: Anyone within oswalgroup.net.
 **************************************************/

/* Defaults. After the first start the values on the Setup tab win over these. */
const TAT_CFG = {
  SPREADSHEET_ID: '19XnlnXq-9JQ_nfj7fSHLpt07D_fmqEx_VReT6nd7OT8',   // backend sheet

  SHEET_SETUP: 'Setup',
  SHEET_REPORT: 'TAT_Report',
  SHEET_STAGING: 'TAT_Staging',
  SHEET_STORE: 'TAT_Store',
  SHEET_CRM_MAP: 'CRM_Map',
  SHEET_CUST: 'Cust. Data',                  // tab name inside the old (lookup) sheet

  EXPECTED_MAILBOX: 'sbose.crm@oswalgroup.net',
  ALLOWED_USERS: [],                         // empty = anyone who can open the web app
  EMPLOYEE_DOMAIN: '@oswalgroup.net',
  INBOX_QUERY: 'in:inbox',
  MAX_PEOPLE: 10,                            // more unique people in a thread than this = group mail, skipped
  GROUP_FLAG_EXTERNAL: 2,                    // more outside people than this = row is flagged "Group" in Review
  SKIP_SENDERS: ['statement.mail'],
  IGNORE_SENDERS: ['HR Portal', 'Mail Delivery Subsystem'],
  GREETING_MAX_BODY_CHARS: 600,

  LOOKUP_SPREADSHEET_ID: '1AYC3fjio4QE8F2oJzHXJBzG2THcGM6K3WyJkTKeyI0Y',   // old sheet, READ-ONLY lookups; blank = off

  OPENAI_MODEL: 'gpt-4o-mini',
  BATCH_SIZE: 25,

  AVASSA_CRM: 'Avassa',                      // rows with this CRM name go to the Avassa print page, all others to Amritaya
  COMPANY_NAME: 'SYSTEM TEAM',

  CRM_BY_PROJECT: { anupa: 'Leeza', urvi: 'Sudeshna', prayag: 'Sayantani', veni: 'Sayantani' },
  CRM_NAMES: ['Sayantani', 'Sudeshna', 'Leeza', 'Mampi', 'Avassa']
};

/* What each row of the Setup tab means: key -> [type, note] */
const TAT_SETTING_DEFS = [
  ['EXPECTED_MAILBOX', 'text', 'Mailbox that is read. The app warns when it is connected to a different one.'],
  ['EMPLOYEE_DOMAIN', 'text', 'Mails from this domain are employees (replies). Everything else is a customer.'],
  ['INBOX_QUERY', 'text', 'Gmail search used to find threads. Dates are added automatically.'],
  ['MAX_PEOPLE', 'number', 'Threads with more unique people (From + To + Cc) than this are skipped as group mails.'],
  ['GROUP_FLAG_EXTERNAL', 'number', 'Rows with more outside (non-employee) people than this get a Group badge in Review.'],
  ['SKIP_SENDERS', 'list', 'Comma separated. A thread with a mail from any of these senders is skipped.'],
  ['IGNORE_SENDERS', 'list', 'Comma separated. Mails from these senders are ignored. Other mails of the same thread are still processed.'],
  ['ALLOWED_USERS', 'list', 'Comma separated e-mails that may use the app. Empty = everyone who can open it.'],
  ['LOOKUP_SPREADSHEET_ID', 'text', 'Old sheet used read-only for the project list, the old CRM history and the duplicate check. Empty = off.'],
  ['OPENAI_MODEL', 'text', 'Model that writes the sub line.'],
  ['BATCH_SIZE', 'number', 'Threads read per server call during Fetch.'],
  ['AVASSA_CRM', 'text', 'CRM name that sends a row to the Avassa print page. All other rows go to Amritaya.'],
  ['COMPANY_NAME', 'text', 'Company name on the print header.']
];

const TAT_STATEMENT_PATTERNS = [
  /\bbank statement\b/i, /\baccount statement\b/i, /\bstatement of account\b/i, /\be-?statement\b/i,
  /\bmonthly statement\b/i, /\bcredit card statement\b/i, /\baccount summary\b/i, /\bpassbook\b/i
];
const TAT_GREETING_PATTERNS = [
  /\bgood (morning|afternoon|evening|night)\b/i,
  /\bhappy (diwali|new year|holi|eid|christmas|birthday|anniversary|durga puja|dussehra|navratri|ganesh|raksha|independence day|republic day|pongal|onam)\b/i,
  /\bseason'?s greetings\b/i,
  /\bmany happy returns\b/i,
  /\bsubho (bijoya|nababarsha|noboborsho|durga puja)\b/i,
  /\bshubho (bijoya|nababarsha|noboborsho|durga puja)\b/i
];

const TAT_STAGING_HEADERS = [
  'Row_ID', 'Status', 'Customer_Name', 'Customer_Email', 'Customer_Sent', 'Reply_Sent', 'Subline',
  'CRM_Manual', 'Replied_By', 'Mail_Subject', 'Thread_ID', 'Reply_Msg_ID', 'Fetched_On', 'Pushed_On', 'Outside_People'
];
const TAT_COL = { ID: 1, STATUS: 2, NAME: 3, EMAIL: 4, SENT: 5, REPLY: 6, SUBLINE: 7, CRM: 8, BY: 9, SUBJECT: 10, THREAD: 11, REPLYID: 12, FETCHED: 13, PUSHED: 14, EXT: 15 };

/* TAT_Report layout. Same order as the Final Amritaya / Final Avassa sheets, so print and sheet agree. */
const TAT_REPORT_HEADERS = ['Customer Name', 'Customer Email', 'Customer Message Sent time', 'Employee Response Sent time',
  'TAT (Duration)', 'Delay/Quick Response', 'Sub line', 'Remarks of Arindam da', 'Name of CRM'];
/* TAT_Store: same A to I as TAT_Report, plus the time the row was stored. */
const TAT_STORE_HEADERS = TAT_REPORT_HEADERS.concat(['Stored_On']);
/* The layout the first version of this app created. Detected once and converted in place. */
const TAT_LEGACY_REPORT_HEADERS = ['customer name', 'customer email', 'customer message sent time', 'employee response sent time',
  'sub line', 'tat (duration)', 'delay/quick response', '', 'name of crm'];

const TAT_OFFSET_MS_ = 330 * 60000;          // IST has no daylight saving, so a fixed offset is safe
let TAT_ACTIVE_ = null;                      // effective settings (defaults + Setup tab) for this execution

function TAT_cfg_() { return TAT_ACTIVE_ || TAT_CFG; }

/**************************************************
 * WEB APP ENTRY + ACCESS
 **************************************************/
function doGet() {
  let user;
  try { user = TAT_begin_(true); }
  catch (e) { return HtmlService.createHtmlOutput('<p style="font-family:Arial;padding:24px">Start-up failed: ' + TAT_esc_(e.message || e) + '</p>'); }
  if (user === null) {
    return HtmlService.createHtmlOutput('<p style="font-family:Arial;padding:24px">Access denied for ' +
      TAT_esc_(Session.getActiveUser().getEmail() || 'this account') + '.</p>');
  }
  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('TAT Report Builder - System Team')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** Every public function starts here: make sure the tabs exist, load the Setup tab, check the user. */
function TAT_begin_(soft) {
  TAT_loadConfig_(false);
  return TAT_assertAccess_(soft);
}

function TAT_assertAccess_(soft) {
  const user = (Session.getActiveUser().getEmail() || '').toLowerCase();
  const allowed = TAT_cfg_().ALLOWED_USERS.map(function (s) { return String(s).toLowerCase(); });
  if (allowed.length && allowed.indexOf(user) < 0) {
    if (soft) return null;
    throw new Error('Access denied for ' + (user || 'unknown user'));
  }
  return user;
}

function TAT_esc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**************************************************
 * SMALL PURE HELPERS (time, addresses, text)
 **************************************************/
function TAT_pad_(n) { return (n < 10 ? '0' : '') + n; }

/** epoch ms -> 'yyyy-MM-dd HH:mm' in IST */
function TAT_fmtWall_(ms) {
  const d = new Date(ms + TAT_OFFSET_MS_);
  return d.getUTCFullYear() + '-' + TAT_pad_(d.getUTCMonth() + 1) + '-' + TAT_pad_(d.getUTCDate()) + ' ' +
    TAT_pad_(d.getUTCHours()) + ':' + TAT_pad_(d.getUTCMinutes());
}

/** 'yyyy-MM-dd HH:mm' (or with a T) in IST -> epoch ms, NaN when invalid */
function TAT_parseWall_(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return NaN;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - TAT_OFFSET_MS_;
  return TAT_fmtWall_(ms) === m[1] + '-' + m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5] ? ms : NaN;
}

/** Same fetch window as the old Python script: previous Friday 15:01 -> last Friday 15:59 (IST) */
function TAT_defaultRange_(nowMs) {
  const w = new Date(nowMs + TAT_OFFSET_MS_);
  const pyWeekday = (w.getUTCDay() + 6) % 7;            // Monday = 0
  const since = (pyWeekday - 4 + 7) % 7;
  const y = w.getUTCFullYear(), m = w.getUTCMonth(), d = w.getUTCDate();
  const end = Date.UTC(y, m, d - since, 15, 59) - TAT_OFFSET_MS_;
  const start = Date.UTC(y, m, d - since - 7, 15, 1) - TAT_OFFSET_MS_;
  return { start: TAT_fmtWall_(start), end: TAT_fmtWall_(end) };
}

/** Print week: the latest Saturday-to-Friday week that has ended (today counts when it is a Friday) */
function TAT_defaultWeek_(nowMs) {
  const w = new Date(nowMs + TAT_OFFSET_MS_);
  const since = ((w.getUTCDay() + 6) % 7 - 4 + 7) % 7;
  const y = w.getUTCFullYear(), m = w.getUTCMonth(), d = w.getUTCDate();
  function day(offset) { const x = new Date(Date.UTC(y, m, d - since + offset)); return x.getUTCFullYear() + '-' + TAT_pad_(x.getUTCMonth() + 1) + '-' + TAT_pad_(x.getUTCDate()); }
  return { from: day(-6), to: day(0) };
}

function TAT_addrs_(s) {
  const m = String(s || '').match(/[A-Za-z0-9._%+\-']+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g) || [];
  return m.map(function (x) { return x.toLowerCase(); });
}

function TAT_displayName_(raw) {
  raw = String(raw || '');
  const i = raw.indexOf('<');
  if (i < 0) return '';
  return raw.substring(0, i).replace(/^[\s"']+|[\s"']+$/g, '').trim();
}

function TAT_stripHtml_(s) {
  s = String(s || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'");
  return s.replace(/[ \t\r\f\v]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

/** Removes the quoted older mails so the summary is about the newest message only */
function TAT_cleanBody_(t) {
  t = String(t || '').replace(/\r/g, '');
  const cuts = [
    /\n\s*On [^\n]{5,200}\n?[^\n]{0,120}wrote:/i,
    /\n\s*-{2,}\s*Original Message/i,
    /\n\s*-{2,}\s*Forwarded message/i,
    /\n\s*From:\s[^\n]+\n\s*(Sent|Date):/i
  ];
  let end = t.length;
  cuts.forEach(function (re) {
    const m = re.exec(t);
    if (m && m.index < end) end = m.index;
  });
  return t.substring(0, end).split('\n').filter(function (l) { return !/^\s*>/.test(l); }).join('\n').trim();
}

function TAT_matchesAny_(patterns, text) {
  for (let i = 0; i < patterns.length; i++) if (patterns[i].test(text)) return true;
  return false;
}

function TAT_cleanSubject_(s) {
  return String(s || '').replace(/^\s*((re|fwd?|fw)\s*:\s*)+/i, '').trim() || '(no subject)';
}

function TAT_isEmployee_(addr) {
  const dom = String(TAT_cfg_().EMPLOYEE_DOMAIN).toLowerCase();
  return !!addr && addr.toLowerCase().slice(-dom.length) === dom;
}

/**************************************************
 * GMAIL (REST over UrlFetchApp, gmail.readonly scope only)
 **************************************************/
/**
 * Token used for Gmail. Two modes:
 *  - SERVICE_ACCOUNT_JSON set in Script properties: the service account impersonates EXPECTED_MAILBOX
 *    (domain-wide delegation, gmail.readonly only). The web app can then be deployed from any admin account.
 *  - not set: the account that deployed the web app is the mailbox that gets read.
 */
function TAT_mailboxToken_() {
  const raw = PropertiesService.getScriptProperties().getProperty('SERVICE_ACCOUNT_JSON');
  if (!raw) return ScriptApp.getOAuthToken();

  const cache = CacheService.getScriptCache();
  const cached = cache.get('tat_sa_token');
  if (cached) return cached;

  const key = JSON.parse(raw);
  const now = Math.floor(Date.now() / 1000);
  const enc = function (o) { return Utilities.base64EncodeWebSafe(JSON.stringify(o)).replace(/=+$/, ''); };
  const unsigned = enc({ alg: 'RS256', typ: 'JWT' }) + '.' + enc({
    iss: key.client_email,
    sub: TAT_cfg_().EXPECTED_MAILBOX,
    scope: 'https://www.googleapis.com/auth/gmail.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  });
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(unsigned, key.private_key)).replace(/=+$/, '');
  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post',
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + sig },
    muteHttpExceptions: true
  });
  const body = JSON.parse(res.getContentText());
  if (res.getResponseCode() !== 200 || !body.access_token) {
    throw new Error('Service account token failed: ' + (body.error_description || body.error || res.getResponseCode()));
  }
  cache.put('tat_sa_token', body.access_token, Math.max(60, Math.min(3000, (body.expires_in || 3600) - 300)));
  return body.access_token;
}

function TAT_authHeaders_() { return { Authorization: 'Bearer ' + TAT_mailboxToken_() }; }

function TAT_gmailGet_(path) {
  const res = UrlFetchApp.fetch('https://gmail.googleapis.com/gmail/v1/users/me/' + path,
    { headers: TAT_authHeaders_(), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error(TAT_gmailReason_(res.getResponseCode(), res.getContentText()));
  return JSON.parse(res.getContentText());
}

function TAT_listThreadIds_(startMs, endMs) {
  const q = TAT_cfg_().INBOX_QUERY + ' after:' + Math.floor((startMs - 86400000) / 1000) +
    ' before:' + Math.floor((endMs + 86400000) / 1000);
  const ids = [], seen = {};
  let token = '';
  do {
    const data = TAT_gmailGet_('threads?maxResults=500&q=' + encodeURIComponent(q) + (token ? '&pageToken=' + encodeURIComponent(token) : ''));
    (data.threads || []).forEach(function (t) { if (!seen[t.id]) { seen[t.id] = 1; ids.push(t.id); } });
    token = data.nextPageToken || '';
  } while (token);
  return ids;
}

/** Short readable reason from a Gmail error response: "403 rateLimitExceeded: User-rate limit exceeded" */
function TAT_gmailReason_(code, text) {
  let reason = '', msg = '';
  try {
    const e = JSON.parse(text).error || {};
    msg = e.message || '';
    reason = (e.errors && e.errors[0] && e.errors[0].reason) || e.status || '';
  } catch (x) { msg = String(text || '').substring(0, 160); }
  return 'Gmail ' + code + (reason ? ' ' + reason : '') + (msg ? ': ' + msg : '');
}

/** Rate-limit style failures are worth retrying (Gmail answers them with 403 or 429) */
function TAT_retryable_(code, text) {
  if (code === 429 || code >= 500) return true;
  return code === 403 && /rate|quota|limit/i.test(String(text || ''));
}

/** Reads many threads. Small parallel chunks and retries keep Gmail rate limits away. Returns [{id, thread, error}] */
function TAT_fetchThreads_(ids) {
  const headers = TAT_authHeaders_();
  const out = {};
  let pending = ids.slice();
  const CHUNK = 8;
  for (let attempt = 0; attempt < 5 && pending.length; attempt++) {
    if (attempt > 0) Utilities.sleep(1500 * attempt);
    const retry = [];
    for (let c = 0; c < pending.length; c += CHUNK) {
      const part = pending.slice(c, c + CHUNK);
      const responses = UrlFetchApp.fetchAll(part.map(function (id) {
        return { url: 'https://gmail.googleapis.com/gmail/v1/users/me/threads/' + id + '?format=full', headers: headers, muteHttpExceptions: true };
      }));
      responses.forEach(function (r, i) {
        const code = r.getResponseCode();
        const text = r.getContentText();
        if (code === 200) out[part[i]] = { id: part[i], thread: JSON.parse(text) };
        else if (TAT_retryable_(code, text) && attempt < 4) retry.push(part[i]);
        else out[part[i]] = { id: part[i], error: TAT_gmailReason_(code, text) };
      });
      if (c + CHUNK < pending.length) Utilities.sleep(250);
    }
    pending = retry;
  }
  return ids.map(function (id) { return out[id] || { id: id, error: 'No response from Gmail' }; });
}

function TAT_hdr_(headers, name) {
  name = name.toLowerCase();
  for (let i = 0; i < (headers || []).length; i++) if (String(headers[i].name).toLowerCase() === name) return headers[i].value;
  return '';
}

function TAT_walk_(payload, acc) {
  acc = acc || [];
  acc.push(payload);
  (payload.parts || []).forEach(function (p) { TAT_walk_(p, acc); });
  return acc;
}

function TAT_decodePart_(part) {
  const data = part.body && part.body.data;
  if (!data) return '';
  const bytes = Utilities.base64DecodeWebSafe(data);
  const m = /charset="?([\w\-]+)"?/i.exec(TAT_hdr_(part.headers, 'content-type'));
  try { return Utilities.newBlob(bytes).getDataAsString(m ? m[1] : 'UTF-8'); }
  catch (e) { return Utilities.newBlob(bytes).getDataAsString('UTF-8'); }
}

/** One Gmail API message -> plain object */
function TAT_parseMsg_(m) {
  const payload = m.payload || {};
  const h = payload.headers || [];
  const internalMs = Number(m.internalDate || 0);
  let dateMs = NaN;
  const dh = TAT_hdr_(h, 'date');
  if (dh) dateMs = new Date(dh.replace(/\s*\([^)]*\)\s*$/, '')).getTime();   // header date, like the Gmail print view
  if (isNaN(dateMs)) dateMs = internalMs;

  let text = '', html = '', hasAtt = false;
  TAT_walk_(payload).forEach(function (p) {
    if (p.filename) { hasAtt = true; return; }
    if (p.mimeType === 'text/plain') text += TAT_decodePart_(p);
    else if (p.mimeType === 'text/html') html += TAT_decodePart_(p);
  });

  const from = TAT_hdr_(h, 'from');
  return {
    id: m.id,
    threadId: m.threadId,
    labels: m.labelIds || [],
    from: from,
    fromAddr: TAT_addrs_(from)[0] || '',
    to: TAT_hdr_(h, 'to'),
    cc: TAT_hdr_(h, 'cc'),
    subject: TAT_hdr_(h, 'subject'),
    internalMs: internalMs,
    sentMs: Math.floor(dateMs / 60000) * 60000,
    text: text,
    html: html,
    hasAtt: hasAtt
  };
}

/**************************************************
 * THREAD LOGIC (same rules as the Python scripts)
 **************************************************/
/** All unique addresses of a thread: { all: n, outside: n } */
function TAT_countPeople_(msgs) {
  const all = {}, outside = {};
  msgs.forEach(function (m) {
    TAT_addrs_(m.from).concat(TAT_addrs_(m.to), TAT_addrs_(m.cc)).forEach(function (a) {
      all[a] = 1;
      if (!TAT_isEmployee_(a)) outside[a] = 1;
    });
  });
  return { all: Object.keys(all).length, outside: Object.keys(outside).length };
}

/** Bank / system mailboxes. Only the address is checked, not the display name. */
function TAT_isAutomatedSender_(from) {
  const addr = TAT_addrs_(from)[0] || '';
  return /(no-?reply|do-?not-?reply|statement|alerts?@|notification|mailer|bank)/i.test(addr);
}

function TAT_classify_(msgs) {
  const first = msgs[0];
  const plain = first.text.trim() || TAT_stripHtml_(first.html);

  const n = TAT_countPeople_(msgs).all;
  if (n > TAT_cfg_().MAX_PEOPLE) return 'Group mail (' + n + ' people)';

  // the body alone counts only for automated senders: customers often write "statement of account" in a real query
  if (TAT_matchesAny_(TAT_STATEMENT_PATTERNS, first.subject) ||
      (TAT_isAutomatedSender_(first.from) && TAT_matchesAny_(TAT_STATEMENT_PATTERNS, plain.substring(0, 3000)))) {
    return 'Bank/Account statement';
  }
  const hasAtt = msgs.some(function (m) { return m.hasAtt; });
  if (msgs.length === 1 && !hasAtt) {
    if (TAT_matchesAny_(TAT_GREETING_PATTERNS, first.subject)) return 'Greeting';
    if (plain.length <= TAT_cfg_().GREETING_MAX_BODY_CHARS && TAT_matchesAny_(TAT_GREETING_PATTERNS, plain)) return 'Greeting';
  }
  return '';
}

/** Returns the first entry of the list found in the From header (name or address, any case), else '' */
function TAT_matchSender_(from, list) {
  const f = String(from || '').toLowerCase();
  for (let i = 0; i < (list || []).length; i++) {
    if (list[i] && f.indexOf(String(list[i]).toLowerCase()) >= 0) return list[i];
  }
  return '';
}

/**
 * rawThread = Gmail API thread. range = {startMs, endMs} (minute precision, both inclusive).
 * Returns { kind: 'outOfRange' | 'skipped' | 'ok', reason, subject, from, rows, merged }
 */
function TAT_processThread_(rawThread, range) {
  const allMsgs = (rawThread.messages || []).map(TAT_parseMsg_);
  if (!allMsgs.length) return { kind: 'outOfRange' };
  allMsgs.sort(function (a, b) { return a.internalMs - b.internalMs; });

  // mails from ignored senders (HR Portal, bounce notices) count neither as customer mail nor as reply
  const ignoreSenders = TAT_cfg_().IGNORE_SENDERS;
  const msgs = [], ignored = [];
  allMsgs.forEach(function (m) {
    (TAT_matchSender_(m.from, ignoreSenders) ? ignored : msgs).push(m);
  });

  // customer mails inside the window
  function isDue(m) {
    return !TAT_isEmployee_(m.fromAddr) && m.sentMs >= range.startMs && m.sentMs <= range.endMs;
  }
  if (!msgs.some(isDue)) {
    const hit = ignored.filter(function (m) { return m.sentMs >= range.startMs && m.sentMs <= range.endMs; })[0];
    if (!hit) return { kind: 'outOfRange' };
    return { kind: 'skipped', reason: 'Sender: ' + TAT_matchSender_(hit.from, ignoreSenders), subject: hit.subject, from: hit.from };
  }

  const first = msgs[0];
  const info = { subject: first.subject, from: first.from };
  const skipSenders = TAT_cfg_().SKIP_SENDERS;
  for (let i = 0; i < msgs.length; i++) {
    const match = TAT_matchSender_(msgs[i].from, skipSenders);
    if (match) return { kind: 'skipped', reason: 'Sender: ' + match, subject: info.subject, from: info.from };
  }
  const reason = TAT_classify_(msgs);
  if (reason) return { kind: 'skipped', reason: reason, subject: info.subject, from: info.from };

  const outside = TAT_countPeople_(msgs).outside;

  // chronological order by the mail's own date (minute precision, like the Gmail print view)
  const ordered = msgs.slice().sort(function (a, b) { return (a.sentMs - b.sentMs) || (a.internalMs - b.internalMs); });
  const rows = [];
  const usedReply = {}, usedCustomer = {};
  let merged = 0;

  for (let i = 0; i < ordered.length; i++) {
    const cur = ordered[i];
    if (TAT_isEmployee_(cur.fromAddr)) continue;
    if (cur.sentMs < range.startMs || cur.sentMs > range.endMs) continue;
    if (usedCustomer[cur.sentMs]) continue;
    usedCustomer[cur.sentMs] = 1;

    let reply = null;
    for (let j = i + 1; j < ordered.length; j++) {
      if (TAT_isEmployee_(ordered[j].fromAddr)) { reply = ordered[j]; break; }
    }
    if (reply) {
      // One reply answers only the first customer mail it follows; later ones are merged into it
      if (usedReply[reply.sentMs]) { merged++; continue; }
      usedReply[reply.sentMs] = 1;
    }

    const body = TAT_cleanBody_(cur.text.trim() || TAT_stripHtml_(cur.html));
    rows.push({
      id: cur.id,
      threadId: rawThread.id,
      name: TAT_displayName_(cur.from) || cur.fromAddr,
      email: cur.fromAddr,
      sent: TAT_fmtWall_(cur.sentMs),
      reply: reply ? TAT_fmtWall_(reply.sentMs) : '',
      repliedBy: reply ? reply.from : '',
      replyId: reply ? reply.id : '',
      subject: first.subject,
      outside: outside,
      body: body
    });
  }
  return { kind: 'ok', rows: rows, merged: merged, subject: info.subject, from: info.from };
}

/**************************************************
 * AI SUB LINE
 **************************************************/
function TAT_openAiKey_() { return PropertiesService.getScriptProperties().getProperty('OPENAI_API_KEY') || ''; }

/** items: [{body, subject}] -> [string]. Falls back to the cleaned subject when AI is off or fails. */
function TAT_summarize_(items) {
  const key = TAT_openAiKey_();
  const out = items.map(function (it) { return TAT_cleanSubject_(it.subject); });
  if (!key) return { lines: out, aiOff: true };

  const idx = [], reqs = [];
  items.forEach(function (it, i) {
    if (String(it.body || '').trim().length < 20) return;
    idx.push(i);
    reqs.push({
      url: 'https://api.openai.com/v1/chat/completions',
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + key },
      muteHttpExceptions: true,
      payload: JSON.stringify({
        model: TAT_cfg_().OPENAI_MODEL,
        temperature: 0.2,
        messages: [
          { role: 'system', content: 'Summarize this customer email in 5-10 words only. No punctuation at end.' },
          { role: 'user', content: String(it.body).substring(0, 2000) }
        ]
      })
    });
  });
  for (let s = 0; s < reqs.length; s += 20) {
    const res = UrlFetchApp.fetchAll(reqs.slice(s, s + 20));
    res.forEach(function (r, k) {
      try {
        if (r.getResponseCode() !== 200) return;
        const t = JSON.parse(r.getContentText()).choices[0].message.content.trim().replace(/[.\s]+$/, '');
        if (t) out[idx[s + k]] = t;
      } catch (e) { /* keep the subject fallback */ }
    });
  }
  return { lines: out, aiOff: false };
}

/**************************************************
 * SPREADSHEET ACCESS + SETUP (tabs are created and checked here)
 **************************************************/
function TAT_ss_() {
  const id = TAT_cfg_().SPREADSHEET_ID;
  const ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Spreadsheet not found. Set SPREADSHEET_ID in TAT_CFG.');
  return ss;
}

function TAT_headerOk_(sh, expected) {
  const got = sh.getRange(1, 1, 1, expected.length).getDisplayValues()[0];
  for (let i = 0; i < expected.length; i++) {
    if (String(got[i]).trim().toLowerCase() !== String(expected[i]).trim().toLowerCase()) return false;
  }
  return true;
}

function TAT_listText_(v) { return Array.isArray(v) ? v.join(', ') : String(v); }

/** Creates / completes the Setup tab. Returns { sh, status } */
function TAT_ensureSetup_() {
  const ss = TAT_ss_();
  let sh = ss.getSheetByName(TAT_CFG.SHEET_SETUP);
  let status = 'OK';
  if (!sh) {
    sh = ss.insertSheet(TAT_CFG.SHEET_SETUP);
    status = 'Created with default values';
    sh.getRange(1, 1, 1, 3).setValues([['Setting', 'Value', 'What it does']]);
    sh.getRange(1, 5, 1, 2).setValues([['Project', 'CRM']]);
    sh.getRange(1, 8).setValue('CRM names');
    sh.getRange(1, 1, 1, 8).setFontWeight('bold').setBackground('#e8f0fe');
    sh.setFrozenRows(1);
    sh.setColumnWidth(1, 230); sh.setColumnWidth(2, 300); sh.setColumnWidth(3, 520);
    sh.setColumnWidth(5, 130); sh.setColumnWidth(6, 130); sh.setColumnWidth(8, 150);
    sh.getRange('B:B').setNumberFormat('@');
    const defs = TAT_SETTING_DEFS.map(function (d) { return [d[0], TAT_listText_(TAT_CFG[d[0]]), d[2]]; });
    sh.getRange(2, 1, defs.length, 3).setValues(defs);
    const proj = Object.keys(TAT_CFG.CRM_BY_PROJECT).map(function (k) { return [k.charAt(0).toUpperCase() + k.slice(1), TAT_CFG.CRM_BY_PROJECT[k]]; });
    sh.getRange(2, 5, proj.length, 2).setValues(proj);
    sh.getRange(2, 8, TAT_CFG.CRM_NAMES.length, 1).setValues(TAT_CFG.CRM_NAMES.map(function (n) { return [n]; }));
  } else {
    // a newer version of the app may know settings the tab does not have yet: add them at the bottom
    const last = sh.getLastRow();
    const have = {};
    if (last >= 2) sh.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) { have[String(r[0]).trim()] = 1; });
    const missing = TAT_SETTING_DEFS.filter(function (d) { return !have[d[0]]; });
    if (missing.length) {
      let at = 2;
      if (last >= 2) {
        const col = sh.getRange(2, 1, last - 1, 1).getValues();
        for (let i = col.length - 1; i >= 0; i--) if (String(col[i][0]).trim() !== '') { at = i + 3; break; }
      }
      sh.getRange(at, 1, missing.length, 3).setValues(missing.map(function (d) { return [d[0], TAT_listText_(TAT_CFG[d[0]]), d[2]]; }));
      status = 'OK (added ' + missing.length + ' new setting' + (missing.length > 1 ? 's' : '') + ')';
    }
  }
  if (TAT_renameCompany_(sh)) status = 'OK (company name changed to ' + TAT_CFG.COMPANY_NAME + ')';
  return { sh: sh, status: status };
}

/**
 * Runs once: an existing Setup tab still holds the old company name, which would win over the new default.
 * Only a cell with exactly the old value is changed. Later manual edits of COMPANY_NAME are kept.
 */
function TAT_renameCompany_(sh) {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('TAT_COMPANY_RENAMED')) return false;
  let changed = false;
  const last = sh.getLastRow();
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, 2).getValues().forEach(function (r, i) {
      if (String(r[0]).trim() === 'COMPANY_NAME' && String(r[1]).trim() === 'OSWAL GROUP') {
        sh.getRange(i + 2, 2).setValue(TAT_CFG.COMPANY_NAME);
        changed = true;
      }
    });
  }
  props.setProperty('TAT_COMPANY_RENAMED', 'yes');
  return changed;
}

/** Pure: Setup tab rows (8 columns each, from row 2) + defaults -> effective settings */
function TAT_parseSetup_(base, rows) {
  const cfg = JSON.parse(JSON.stringify(base));
  const types = {};
  TAT_SETTING_DEFS.forEach(function (d) { types[d[0]] = d[1]; });
  const proj = {}, crms = [];
  rows.forEach(function (r) {
    const k = String(r[0]).trim();
    if (k && types[k]) {
      const raw = r[1] === null || r[1] === undefined ? '' : String(r[1]).trim();
      if (types[k] === 'number') { const n = Number(raw); if (raw !== '' && isFinite(n) && n >= 0) cfg[k] = Math.floor(n); }
      else if (types[k] === 'list') cfg[k] = raw ? raw.split(',').map(function (x) { return x.trim(); }).filter(Boolean) : [];
      else if (raw !== '') cfg[k] = raw;
    }
    const p = String(r[4] === undefined ? '' : r[4]).trim(), c = String(r[5] === undefined ? '' : r[5]).trim();
    if (p && c) proj[p.toLowerCase()] = c;
    const n = String(r[7] === undefined ? '' : r[7]).trim();
    if (n) crms.push(n);
  });
  if (Object.keys(proj).length) cfg.CRM_BY_PROJECT = proj;
  if (crms.length) cfg.CRM_NAMES = crms;
  if (cfg.EMPLOYEE_DOMAIN.charAt(0) !== '@') cfg.EMPLOYEE_DOMAIN = '@' + cfg.EMPLOYEE_DOMAIN;
  if (!cfg.BATCH_SIZE) cfg.BATCH_SIZE = TAT_CFG.BATCH_SIZE;
  return cfg;
}

function TAT_readSetup_() {
  const sh = TAT_ss_().getSheetByName(TAT_CFG.SHEET_SETUP);
  if (!sh) return JSON.parse(JSON.stringify(TAT_CFG));
  const last = sh.getLastRow();
  const rows = last >= 2 ? sh.getRange(2, 1, last - 1, 8).getValues() : [];
  return TAT_parseSetup_(TAT_CFG, rows);
}

/** Legacy layout (first version of this app) -> current layout, in place. Only touches that exact old layout. */
function TAT_migrateLegacyReport_(sh) {
  const last = sh.getLastRow();
  let lastData = 1;
  const keyCols = last >= 2 ? sh.getRange(2, 1, last - 1, 2).getValues() : [];
  keyCols.forEach(function (r, i) { if (String(r[0]).trim() !== '' || String(r[1]).trim() !== '') lastData = i + 2; });
  const n = lastData - 1;
  if (n > 0) {
    const rg = sh.getRange(2, 1, n, 9);
    const vals = rg.getValues(), forms = rg.getFormulas();
    const ef = [], gv = [], iv = [];
    for (let i = 0; i < n; i++) {
      const r = i + 2;
      const has = String(vals[i][0]).trim() !== '' || String(vals[i][1]).trim() !== '';
      if (!has) { ef.push(['', '']); gv.push(['']); iv.push(['']); continue; }
      let crm = '';
      if (forms[i][8]) { const m = /^=\s*([A-Za-z][A-Za-z .'\-]*)$/.exec(forms[i][8]); crm = m ? m[1].trim() : ''; }
      else crm = String(vals[i][8] === null ? '' : vals[i][8]);
      if (/^#/.test(crm)) crm = '';
      ef.push(TAT_reportFormulas_(r));
      gv.push([vals[i][4]]);
      iv.push([crm]);
    }
    sh.getRange(2, 5, n, 2).setFormulas(ef);
    sh.getRange(2, 7, n, 1).setValues(gv);
    sh.getRange(2, 9, n, 1).setValues(iv);
  }
  sh.getRange(1, 1, 1, 9).setValues([TAT_REPORT_HEADERS]);
  return n;
}

function TAT_reportFormulas_(r) {
  return [
    '=IF(OR(C' + r + '="",D' + r + '=""),"",INT(D' + r + '-C' + r + ')&" days, "&HOUR(D' + r + '-C' + r + ')&" hours, "&MINUTE(D' + r + '-C' + r + ')&" minutes")',
    '=IF(C' + r + '="","",IF(D' + r + '="","No Response",IF((D' + r + '-C' + r + ')*24<=24,"Quick Response",IF((D' + r + '-C' + r + ')*24<=48,"Normal Response","Delay Response"))))'
  ];
}

/** Creates / checks / converts the TAT_Report tab. Returns { sh, status, ok } */
function TAT_ensureReport_() {
  const ss = TAT_ss_();
  let sh = ss.getSheetByName(TAT_CFG.SHEET_REPORT);
  if (!sh) {
    sh = ss.insertSheet(TAT_CFG.SHEET_REPORT);
    sh.getRange(1, 1, 1, TAT_REPORT_HEADERS.length).setValues([TAT_REPORT_HEADERS]).setFontWeight('bold').setBackground('#e8f0fe');
    sh.setFrozenRows(1);
    sh.getRange('C:D').setNumberFormat('yyyy-mm-dd hh:mm');
    sh.getRange('H:H').setNumberFormat('@');
    sh.setColumnWidths(1, 2, 200); sh.setColumnWidths(3, 2, 160); sh.setColumnWidths(5, 2, 170);
    sh.setColumnWidth(7, 320); sh.setColumnWidth(8, 220); sh.setColumnWidth(9, 130);
    return { sh: sh, status: 'Created', ok: true };
  }
  if (TAT_headerOk_(sh, TAT_REPORT_HEADERS)) return { sh: sh, status: 'OK', ok: true };

  const legacy = TAT_headerOk_(sh, TAT_LEGACY_REPORT_HEADERS) && !!ss.getSheetByName(TAT_CFG.SHEET_STAGING);
  if (legacy) {
    const n = TAT_migrateLegacyReport_(sh);
    sh.getRange('C:D').setNumberFormat('yyyy-mm-dd hh:mm');
    sh.setColumnWidth(7, 320); sh.setColumnWidth(8, 220);
    return { sh: sh, status: 'Converted ' + n + ' row' + (n === 1 ? '' : 's') + ' to the new column layout', ok: true };
  }
  return { sh: sh, status: 'Columns A to I do not match the expected headers. Fix the header row or rename this tab.', ok: false };
}

function TAT_reportSheet_() { return TAT_ensureReport_().sh; }

function TAT_assertReportLayout_(sh) {
  if (!TAT_headerOk_(sh, TAT_REPORT_HEADERS)) {
    throw new Error('TAT_Report header row (A1:I1) is not the expected one: ' + TAT_REPORT_HEADERS.join(' | '));
  }
}

function TAT_stagingSheet_() {
  const ss = TAT_ss_();
  let sh = ss.getSheetByName(TAT_CFG.SHEET_STAGING);
  if (!sh) {
    sh = ss.insertSheet(TAT_CFG.SHEET_STAGING);
    sh.getRange(1, 1, 1, TAT_STAGING_HEADERS.length).setValues([TAT_STAGING_HEADERS]).setFontWeight('bold').setBackground('#e8f0fe');
    sh.setFrozenRows(1);
    sh.getRange('E:F').setNumberFormat('@');            // keep 'yyyy-MM-dd HH:mm' as text
    sh.getRange('A:A').setNumberFormat('@');
    sh.getRange('K:L').setNumberFormat('@');
  }
  return sh;
}

function TAT_ensureStaging_() {
  const ss = TAT_ss_();
  const existed = !!ss.getSheetByName(TAT_CFG.SHEET_STAGING);
  const sh = TAT_stagingSheet_();
  if (!existed) return { sh: sh, status: 'Created' };
  if (String(sh.getRange(1, TAT_COL.EXT).getValue()).trim() === '') {
    sh.getRange(1, TAT_COL.EXT).setValue(TAT_STAGING_HEADERS[TAT_COL.EXT - 1]).setFontWeight('bold').setBackground('#e8f0fe');
    return { sh: sh, status: 'Upgraded (added column O)' };
  }
  return { sh: sh, status: 'OK' };
}

function TAT_storeSheet_() {
  const ss = TAT_ss_();
  let sh = ss.getSheetByName(TAT_CFG.SHEET_STORE);
  if (!sh) {
    sh = ss.insertSheet(TAT_CFG.SHEET_STORE);
    sh.getRange(1, 1, 1, TAT_STORE_HEADERS.length).setValues([TAT_STORE_HEADERS]).setFontWeight('bold').setBackground('#e8f0fe');
    sh.setFrozenRows(1);
    sh.getRange('C:D').setNumberFormat('yyyy-mm-dd hh:mm');
    sh.setColumnWidths(1, 2, 200); sh.setColumnWidths(3, 2, 160); sh.setColumnWidths(5, 2, 170);
    sh.setColumnWidth(7, 320); sh.setColumnWidth(8, 220); sh.setColumnWidths(9, 2, 130);
  }
  if (!TAT_headerOk_(sh, TAT_STORE_HEADERS)) {
    throw new Error('TAT_Store header row (A1:J1) is not the expected one: ' + TAT_STORE_HEADERS.join(' | '));
  }
  return sh;
}

function TAT_crmMapSheet_() {
  const ss = TAT_ss_();
  let sh = ss.getSheetByName(TAT_CFG.SHEET_CRM_MAP);
  if (!sh) {
    sh = ss.insertSheet(TAT_CFG.SHEET_CRM_MAP);
    sh.getRange(1, 1, 1, 3).setValues([['Customer_Name', 'CRM', 'Updated_On']]).setFontWeight('bold').setBackground('#e8f0fe');
    sh.setFrozenRows(1);
    sh.setColumnWidths(1, 2, 220);
  }
  return sh;
}

/** Creates every tab the app needs and returns a list of checks for the Setup window */
function TAT_ensureAll_() {
  const ss = TAT_ss_();
  const checks = [];
  const su = TAT_ensureSetup_();
  checks.push({ item: 'Setup tab', status: su.status, ok: true });
  const rp = TAT_ensureReport_();
  checks.push({ item: 'TAT_Report tab', status: rp.status, ok: rp.ok });
  const st = TAT_ensureStaging_();
  checks.push({ item: 'TAT_Staging tab', status: st.status, ok: true });
  const hadStore = !!ss.getSheetByName(TAT_CFG.SHEET_STORE);
  try { TAT_storeSheet_(); checks.push({ item: 'TAT_Store tab', status: hadStore ? 'OK' : 'Created', ok: true }); }
  catch (e) { checks.push({ item: 'TAT_Store tab', status: String(e.message || e), ok: false }); }
  const hadMap = !!ss.getSheetByName(TAT_CFG.SHEET_CRM_MAP);
  TAT_crmMapSheet_();
  checks.push({ item: 'CRM_Map tab', status: hadMap ? 'OK' : 'Created', ok: true });
  return checks;
}

const TAT_CACHE_KEY_ = 'tat_cfg_v6';

function TAT_loadConfig_(force) {
  const cache = CacheService.getScriptCache();
  if (!force) {
    const c = cache.get(TAT_CACHE_KEY_);
    if (c) { TAT_ACTIVE_ = JSON.parse(c); return []; }
  }
  TAT_ACTIVE_ = null;
  const checks = TAT_ensureAll_();
  TAT_ACTIVE_ = TAT_readSetup_();
  cache.put(TAT_CACHE_KEY_, JSON.stringify(TAT_ACTIVE_), 60);
  return checks;
}

/** Button "Run setup / check" in the app: forces a fresh read and returns the list of checks */
function TAT_runSetup() {
  TAT_assertAccessBoot_();
  const checks = TAT_loadConfig_(true);
  TAT_assertAccess_();
  let mailbox = '';
  try {
    mailbox = TAT_gmailGet_('profile').emailAddress || '';
    checks.push({ item: 'Gmail', status: 'Reading ' + mailbox, ok: mailbox.toLowerCase() === TAT_cfg_().EXPECTED_MAILBOX.toLowerCase() });
  } catch (e) { checks.push({ item: 'Gmail', status: String(e.message || e).substring(0, 160), ok: false }); }
  checks.push({ item: 'OpenAI key', status: TAT_openAiKey_() ? 'Set' : 'Missing: the mail subject will be used as sub line', ok: !!TAT_openAiKey_() });
  if (TAT_cfg_().LOOKUP_SPREADSHEET_ID) {
    const lk = TAT_loadLookups_();
    checks.push({ item: 'Old sheet (lookups)', status: lk.lookupError || 'Readable', ok: !lk.lookupError });
  }
  return { checks: checks, setupUrl: TAT_ss_().getUrl() + '#gid=' + TAT_ensureSetup_().sh.getSheetId() };
}

function TAT_assertAccessBoot_() { /* the first load of the config needs no user check; access is checked right after */ }

/**************************************************
 * LOOKUPS (project, CRM history, duplicate keys)
 **************************************************/
function TAT_readStaging_() {
  const sh = TAT_stagingSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const vals = sh.getRange(2, 1, last - 1, TAT_STAGING_HEADERS.length).getValues();
  return vals.map(function (r, i) {
    return {
      rowNum: i + 2,
      id: String(r[0]), status: String(r[1]), name: String(r[2]), email: String(r[3]),
      sent: String(r[4]), reply: String(r[5]), subline: String(r[6]), crmManual: String(r[7]),
      repliedBy: String(r[8]), subject: String(r[9]), threadId: String(r[10]), replyId: String(r[11]),
      ext: Number(r[14]) || 0
    };
  }).filter(function (r) { return r.id; });
}

/** pairs = [{name, crm}] -> add or update rows of CRM_Map (matched by lower-case trimmed name) */
function TAT_learnCrm_(pairs) {
  if (!pairs.length) return;
  const sh = TAT_crmMapSheet_();
  const last = sh.getLastRow();
  const data = last >= 2 ? sh.getRange(2, 1, last - 1, 3).getValues() : [];
  const pos = {};
  data.forEach(function (r, i) { pos[String(r[0]).trim().toLowerCase()] = i; });
  const now = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd HH:mm');
  const add = [];
  pairs.forEach(function (p) {
    const k = p.name.trim().toLowerCase();
    if (k in pos) { data[pos[k]][1] = p.crm; data[pos[k]][2] = now; }
    else { pos[k] = data.length + add.length; add.push([p.name.trim(), p.crm, now]); }
  });
  if (data.length) sh.getRange(2, 1, data.length, 3).setValues(data);
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, 3).setValues(add);
}

/**
 * Name -> project, name -> CRM. CRM history: CRM_Map of the backend sheet (newest), then Cust. Data G:H of the
 * old sheet. Projects come from Cust. Data A:B of the old sheet.
 */
function TAT_loadLookups_() {
  const byName = {}, byHist = {}, crmSeen = {};
  let lookupError = '';

  const own = TAT_crmMapSheet_();
  const ol = own.getLastRow();
  if (ol >= 2) {
    own.getRange(2, 1, ol - 1, 2).getValues().forEach(function (r) {
      const k = String(r[0]).trim().toLowerCase(), v = String(r[1]).trim();
      if (k && v) { byHist[k] = v; crmSeen[v] = 1; }
    });
  }

  const lookupId = TAT_cfg_().LOOKUP_SPREADSHEET_ID;
  if (lookupId) {
    try {
      const sh = SpreadsheetApp.openById(lookupId).getSheetByName(TAT_CFG.SHEET_CUST);
      if (!sh) throw new Error('tab "' + TAT_CFG.SHEET_CUST + '" not found in the old sheet');
      const last = sh.getLastRow();
      if (last >= 1) {
        sh.getRange(1, 1, last, 2).getValues().forEach(function (r) {
          const k = String(r[1]).trim().toLowerCase();
          if (k && !(k in byName)) byName[k] = String(r[0]).trim();
        });
        sh.getRange(1, 7, last, 2).getValues().forEach(function (r) {
          const k = String(r[0]).trim().toLowerCase(), v = String(r[1]).trim();
          if (k && v && !(k in byHist)) byHist[k] = v;
          if (v) crmSeen[v] = 1;
        });
      }
    } catch (e) {
      lookupError = 'Old sheet not readable (' + String(e.message || e) + '). Project and earlier-CRM lookups are off.';
    }
  }
  return { byName: byName, byHist: byHist, crmSeen: crmSeen, lookupError: lookupError };
}

function TAT_resolveCrm_(name, lookups) {
  const k = String(name || '').trim().toLowerCase();
  const project = lookups.byName[k] || '';
  const viaProject = TAT_cfg_().CRM_BY_PROJECT[project.toLowerCase()];
  if (viaProject) return { crm: viaProject, source: 'Project: ' + project };
  if (lookups.byHist[k]) return { crm: lookups.byHist[k], source: 'Earlier report' };
  return { crm: '', source: '' };
}

function TAT_collectKeys_(sh, tz, keys) {
  const last = sh.getLastRow();
  if (last < 2) return;
  sh.getRange(2, 1, last - 1, 3).getValues().forEach(function (r) {
    const email = String(r[1]).trim().toLowerCase();
    if (!email || !r[2]) return;
    const sent = r[2] instanceof Date ? Utilities.formatDate(r[2], tz, 'yyyy-MM-dd HH:mm') : String(r[2]).trim();
    keys[email + '|' + sent] = 1;
  });
}

/** Set of 'email|yyyy-MM-dd HH:mm' already reported: TAT_Report, TAT_Store and TAT_Report of the old sheet */
function TAT_reportKeys_() {
  const ss = TAT_ss_();
  const keys = {};
  TAT_collectKeys_(TAT_reportSheet_(), ss.getSpreadsheetTimeZone(), keys);
  TAT_collectKeys_(TAT_storeSheet_(), ss.getSpreadsheetTimeZone(), keys);
  const lookupId = TAT_cfg_().LOOKUP_SPREADSHEET_ID;
  if (lookupId) {
    try {
      const old = SpreadsheetApp.openById(lookupId);
      const sh = old.getSheetByName(TAT_CFG.SHEET_REPORT);
      if (sh) TAT_collectKeys_(sh, old.getSpreadsheetTimeZone(), keys);
    } catch (e) { /* old sheet not readable: the Setup window already shows it */ }
  }
  return keys;
}

/**************************************************
 * API - INIT / FETCH
 **************************************************/
function TAT_getInit() {
  const user = TAT_begin_();
  let mailbox = '', mailboxError = '';
  try { mailbox = TAT_gmailGet_('profile').emailAddress || ''; } catch (e) { mailboxError = String(e.message || e); }
  const ss = TAT_ss_();
  const rep = TAT_reportSheet_();
  return {
    user: user,
    mailbox: mailbox,
    mailboxError: mailboxError,
    mailboxOk: !!mailbox && mailbox.toLowerCase() === TAT_cfg_().EXPECTED_MAILBOX.toLowerCase(),
    expectedMailbox: TAT_cfg_().EXPECTED_MAILBOX,
    aiOn: !!TAT_openAiKey_(),
    range: TAT_defaultRange_(Date.now()),
    week: TAT_defaultWeek_(Date.now()),
    batchSize: TAT_cfg_().BATCH_SIZE,
    groupFlag: TAT_cfg_().GROUP_FLAG_EXTERNAL,
    avassaCrm: TAT_cfg_().AVASSA_CRM,
    reportUrl: ss.getUrl() + '#gid=' + rep.getSheetId(),
    backendUrl: ss.getUrl(),
    crmNames: TAT_crmOptions_(),
    lookupError: TAT_loadLookups_().lookupError
  };
}

function TAT_crmOptions_() {
  const set = {};
  TAT_cfg_().CRM_NAMES.forEach(function (n) { set[n] = 1; });
  try { Object.keys(TAT_loadLookups_().crmSeen).forEach(function (n) { set[n] = 1; }); } catch (e) { /* optional */ }
  return Object.keys(set);
}

function TAT_listThreads(startStr, endStr) {
  TAT_begin_();
  const s = TAT_parseWall_(startStr), e = TAT_parseWall_(endStr);
  if (isNaN(s) || isNaN(e)) throw new Error('Invalid date range.');
  if (e < s) throw new Error('End must be after start.');
  return { ids: TAT_listThreadIds_(s, e) };
}

function TAT_processBatch(ids, startStr, endStr) {
  TAT_begin_();
  const startMs = TAT_parseWall_(startStr), endMs = TAT_parseWall_(endStr);
  if (isNaN(startMs) || isNaN(endMs)) throw new Error('Invalid date range.');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const result = { read: 0, added: 0, already: 0, outOfRange: 0, merged: 0, skipped: [], failed: [], aiOff: false };
    const sh = TAT_stagingSheet_();
    const existing = {};
    TAT_readStaging_().forEach(function (r) { existing[r.id] = 1; });

    const fresh = [];
    TAT_fetchThreads_(ids).forEach(function (t) {
      if (t.error) { result.failed.push({ id: t.id, error: t.error }); return; }
      result.read++;
      let r;
      try { r = TAT_processThread_(t.thread, { startMs: startMs, endMs: endMs }); }
      catch (e) { result.failed.push({ id: t.id, error: String(e.message || e) }); return; }
      if (r.kind === 'outOfRange') { result.outOfRange++; return; }
      if (r.kind === 'skipped') { result.skipped.push({ subject: r.subject, from: r.from, reason: r.reason }); return; }
      result.merged += r.merged;
      r.rows.forEach(function (row) {
        if (existing[row.id]) { result.already++; return; }
        existing[row.id] = 1;
        fresh.push(row);
      });
    });

    if (fresh.length) {
      const ai = TAT_summarize_(fresh.map(function (r) { return { body: r.body, subject: r.subject }; }));
      result.aiOff = ai.aiOff;
      const now = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd HH:mm');
      const values = fresh.map(function (r, i) {
        return [r.id, 'PENDING', r.name, r.email, r.sent, r.reply, ai.lines[i], '', r.repliedBy, r.subject, r.threadId, r.replyId, now, '', r.outside];
      });
      sh.getRange(sh.getLastRow() + 1, 1, values.length, TAT_STAGING_HEADERS.length).setValues(values);
      result.added = values.length;
    }
    return result;
  } finally {
    lock.releaseLock();
  }
}

/**************************************************
 * API - STORE DATA AND CLEAR
 **************************************************/
/** 'email|yyyy-MM-dd HH:mm' of one A..I row, '' when e-mail or sent time is missing */
function TAT_rowKey_(email, sent, tz) {
  email = String(email || '').trim().toLowerCase();
  if (!email || !sent) return '';
  return email + '|' + (sent instanceof Date ? Utilities.formatDate(sent, tz, 'yyyy-MM-dd HH:mm') : String(sent).trim());
}

function TAT_hasData_(r) {
  return String(r[0]).trim() !== '' || String(r[1]).trim() !== '' || String(r[2]).trim() !== '';
}

/**
 * Button "Store data & clear". Copies the rows of TAT_Report and the not yet pushed (Pending) rows of
 * TAT_Staging into TAT_Store, then clears them so the next process starts empty. Nothing is cleared
 * before the store has been written. Removed rows are not stored. CRM_Map, Setup and the old sheet
 * are never touched.
 */
function TAT_storeAndClear() {
  TAT_begin_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = TAT_ss_();
    const tz = ss.getSpreadsheetTimeZone();
    const rep = TAT_reportSheet_();
    TAT_assertReportLayout_(rep);
    const store = TAT_storeSheet_();
    const stg = TAT_stagingSheet_();

    // 1. rows of TAT_Report
    const items = [], inBatch = {}, repRows = [];
    const repLast = rep.getLastRow();
    if (repLast >= 2) {
      rep.getRange(2, 1, repLast - 1, 9).getValues().forEach(function (r, i) {
        if (!TAT_hasData_(r)) return;
        const key = TAT_rowKey_(r[1], r[2], tz);
        if (key) inBatch[key] = 1;
        repRows.push(i + 2);
        items.push({ key: key, v: r });
      });
    }

    // 2. Pending rows of TAT_Staging that are not in TAT_Report
    const staging = TAT_readStaging_();
    const pending = staging.filter(function (r) { return r.status === 'PENDING'; });
    const bad = pending.filter(function (r) {
      return !r.name || !r.email || isNaN(TAT_parseWall_(r.sent)) || (r.reply && isNaN(TAT_parseWall_(r.reply)));
    });
    if (bad.length) {
      throw new Error('Fix these rows first (missing name/email or wrong time): ' +
        bad.slice(0, 5).map(function (r) { return r.name || r.email || r.id; }).join(', '));
    }
    const lookups = TAT_loadLookups_();
    function toDate(s) { return s ? Utilities.parseDate(s, tz, 'yyyy-MM-dd HH:mm') : ''; }
    pending.forEach(function (r) {
      const key = r.email.trim().toLowerCase() + '|' + r.sent;
      if (inBatch[key]) return;
      inBatch[key] = 1;
      items.push({ key: key, v: [r.name, r.email, toDate(r.sent), toDate(r.reply), '', '', r.subline, '',
        r.crmManual || TAT_resolveCrm_(r.name, lookups).crm] });
    });

    // 3. write into TAT_Store: a mail that is already stored is updated, everything else is appended
    const stLast = store.getLastRow();
    const old = stLast >= 2 ? store.getRange(2, 1, stLast - 1, 9).getValues() : [];
    const pos = {};
    old.forEach(function (r, i) { const k = TAT_rowKey_(r[1], r[2], tz); if (k) pos[k] = i; });
    const now = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd HH:mm');
    let next = Math.max(stLast, 1) + 1, added = 0, updated = 0;
    const appends = [];
    function storeRow(v, rowNum) {
      const f = TAT_reportFormulas_(rowNum);
      return [v[0], v[1], v[2], v[3], f[0], f[1], v[6], v[7], v[8], now];
    }
    items.forEach(function (it) {
      if (it.key && it.key in pos) {
        const i = pos[it.key];
        const v = it.v.slice();
        if (String(v[7]).trim() === '') v[7] = old[i][7];          // keep an earlier remark
        store.getRange(i + 2, 1, 1, TAT_STORE_HEADERS.length).setValues([storeRow(v, i + 2)]);
        updated++;
      } else {
        appends.push(storeRow(it.v, next++));
        added++;
      }
    });
    if (appends.length) {
      const first = next - appends.length, max = store.getMaxRows();
      if (next - 1 > max) store.insertRowsAfter(max, next - 1 - max);
      store.getRange(first, 1, appends.length, TAT_STORE_HEADERS.length).setValues(appends);
      store.getRange(first, 3, appends.length, 2).setNumberFormat('yyyy-mm-dd hh:mm');
    }
    SpreadsheetApp.flush();

    // 4. clear only what was handled above
    if (repRows.length) rep.getRangeList(repRows.map(function (n) { return 'A' + n + ':I' + n; })).clearContent();
    const stgLast = stg.getLastRow();
    if (stgLast >= 2) stg.getRange(2, 1, stgLast - 1, TAT_STAGING_HEADERS.length).clearContent();

    return { added: added, updated: updated, report: repRows.length, staging: staging.length };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Button "Clear wrong fetch". Discards the Pending and Removed rows of TAT_Staging without storing them.
 * Pushed rows, TAT_Report and TAT_Store are never touched.
 */
function TAT_clearWrongFetch() {
  TAT_begin_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = TAT_stagingSheet_();
    const rows = TAT_readStaging_().filter(function (r) { return r.status === 'PENDING' || r.status === 'REMOVED'; });
    if (rows.length) sh.getRangeList(rows.map(function (r) { return 'A' + r.rowNum + ':O' + r.rowNum; })).clearContent();
    return { cleared: rows.length };
  } finally {
    lock.releaseLock();
  }
}

/**************************************************
 * API - REVIEW
 **************************************************/
function TAT_tatInfo_(sentStr, replyStr) {
  const s = TAT_parseWall_(sentStr);
  if (isNaN(s)) return { cat: '', text: '' };
  if (!replyStr) return { cat: 'No Response', text: '' };
  const r = TAT_parseWall_(replyStr);
  if (isNaN(r)) return { cat: '', text: '' };
  const diff = r - s;
  const mins = Math.floor(Math.abs(diff) / 60000);
  const text = Math.floor(mins / 1440) + 'd ' + Math.floor((mins % 1440) / 60) + 'h ' + (mins % 60) + 'm';
  const hours = diff / 3600000;
  const cat = hours <= 24 ? 'Quick Response' : (hours <= 48 ? 'Normal Response' : 'Delay Response');
  return { cat: cat, text: (diff < 0 ? '-' : '') + text };
}

function TAT_decorate_(r, lookups, reportKeys) {
  const auto = TAT_resolveCrm_(r.name, lookups);
  const t = TAT_tatInfo_(r.sent, r.reply);
  return {
    id: r.id, status: r.status, name: r.name, email: r.email, sent: r.sent, reply: r.reply,
    subline: r.subline, crmManual: r.crmManual, crmAuto: auto.crm, crmSource: auto.source,
    crm: r.crmManual || auto.crm, repliedBy: r.repliedBy, subject: r.subject,
    threadId: r.threadId, replyId: r.replyId,
    ext: r.ext, group: r.ext > TAT_cfg_().GROUP_FLAG_EXTERNAL,
    dup: !!reportKeys[String(r.email).trim().toLowerCase() + '|' + r.sent],
    tat: t.text, cat: t.cat
  };
}

function TAT_getReview() {
  TAT_begin_();
  const lookups = TAT_loadLookups_();
  const keys = TAT_reportKeys_();
  const rows = TAT_readStaging_().map(function (r) { return TAT_decorate_(r, lookups, keys); });
  rows.sort(function (a, b) { return a.sent < b.sent ? -1 : (a.sent > b.sent ? 1 : 0); });
  return { rows: rows, crmNames: TAT_crmOptions_() };
}

function TAT_findRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === id) return i + 2;
  return 0;
}

/** Writes one value per staging row in a single call: byRow = { sheetRowNumber: value } */
function TAT_setCells_(sh, col, byRow) {
  const last = sh.getLastRow();
  const keys = Object.keys(byRow);
  if (last < 2 || !keys.length) return;
  const rg = sh.getRange(2, col, last - 1, 1);
  const vals = rg.getValues();
  keys.forEach(function (k) { vals[Number(k) - 2][0] = byRow[k]; });
  rg.setValues(vals);
}

const TAT_EDITABLE_ = { name: TAT_COL.NAME, email: TAT_COL.EMAIL, sent: TAT_COL.SENT, reply: TAT_COL.REPLY, subline: TAT_COL.SUBLINE };

function TAT_updateRow(id, field, value) {
  TAT_begin_();
  const col = TAT_EDITABLE_[field];
  if (!col) throw new Error('Field not editable: ' + field);
  value = String(value == null ? '' : value).trim();
  if (field === 'sent') {
    if (isNaN(TAT_parseWall_(value))) throw new Error('Sent time must look like 2026-01-08 16:30');
  } else if (field === 'reply') {
    if (value && isNaN(TAT_parseWall_(value))) throw new Error('Reply time must look like 2026-01-08 16:30 (or empty)');
  } else if (field === 'name' || field === 'email') {
    if (!value) throw new Error('This field cannot be empty.');
  }
  if (field === 'email') value = value.toLowerCase();
  const sh = TAT_stagingSheet_();
  const row = TAT_findRow_(sh, id);
  if (!row) throw new Error('Row not found. Reload the list.');
  sh.getRange(row, col).setValue(value);
  if (field === 'subline') return { ok: true };

  const r = TAT_readStaging_().filter(function (x) { return x.id === id; })[0];
  return TAT_decorate_(r, TAT_loadLookups_(), TAT_reportKeys_());
}

/** Sets (or clears, when crm is empty) the manual CRM for every PENDING row of this customer e-mail */
function TAT_setCrmForEmail(email, crm) {
  TAT_begin_();
  email = String(email || '').trim().toLowerCase();
  crm = String(crm || '').trim();
  const sh = TAT_stagingSheet_();
  const rows = TAT_readStaging_().filter(function (r) { return r.email.toLowerCase() === email && r.status === 'PENDING'; });
  const byRow = {};
  rows.forEach(function (r) { byRow[r.rowNum] = crm; });
  TAT_setCells_(sh, TAT_COL.CRM, byRow);
  return { updated: rows.map(function (r) { return r.id; }) };
}

function TAT_setStatus(ids, status) {
  TAT_begin_();
  if (['PENDING', 'REMOVED'].indexOf(status) < 0) throw new Error('Invalid status.');
  const want = {};
  ids.forEach(function (i) { want[i] = 1; });
  const sh = TAT_stagingSheet_();
  const byRow = {};
  let n = 0;
  TAT_readStaging_().forEach(function (r) {
    if (want[r.id] && r.status !== 'PUSHED') { byRow[r.rowNum] = status; n++; }
  });
  TAT_setCells_(sh, TAT_COL.STATUS, byRow);
  return { changed: n };
}

function TAT_getPreview(threadId, msgId, replyId) {
  TAT_begin_();
  const thread = TAT_gmailGet_('threads/' + encodeURIComponent(threadId) + '?format=full');
  const byId = {};
  (thread.messages || []).forEach(function (m) { byId[m.id] = TAT_parseMsg_(m); });
  function view(m) {
    if (!m) return null;
    const body = m.text.trim() || TAT_stripHtml_(m.html);
    return {
      from: m.from, to: m.to, cc: m.cc, subject: m.subject, date: TAT_fmtWall_(m.sentMs),
      text: TAT_cleanBody_(body).substring(0, 4000), attachments: m.hasAtt
    };
  }
  return {
    customer: view(byId[msgId]),
    reply: view(byId[replyId]),
    url: 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(TAT_cfg_().EXPECTED_MAILBOX) + '#all/' + threadId
  };
}

/**************************************************
 * API - PUSH TO TAT_Report
 **************************************************/
function TAT_push(allowDuplicates) {
  TAT_begin_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = TAT_ss_();
    const tz = ss.getSpreadsheetTimeZone();
    const rep = TAT_reportSheet_();
    TAT_assertReportLayout_(rep);
    const keys = TAT_reportKeys_();

    let rows = TAT_readStaging_().filter(function (r) { return r.status === 'PENDING'; });
    if (!rows.length) return { pushed: 0, skippedDup: 0, message: 'Nothing to push.' };

    const bad = [];
    rows.forEach(function (r) {
      if (!r.name || !r.email || isNaN(TAT_parseWall_(r.sent)) || (r.reply && isNaN(TAT_parseWall_(r.reply)))) {
        bad.push(r.name || r.email || r.id);
      }
    });
    if (bad.length) throw new Error('Fix these rows first (missing name/email or wrong time): ' + bad.slice(0, 5).join(', '));

    let skippedDup = 0;
    if (!allowDuplicates) {
      rows = rows.filter(function (r) {
        const d = !!keys[r.email.toLowerCase() + '|' + r.sent];
        if (d) skippedDup++;
        return !d;
      });
    }
    if (!rows.length) return { pushed: 0, skippedDup: skippedDup, message: 'Only duplicates were left.' };
    rows.sort(function (a, b) { return a.sent < b.sent ? -1 : (a.sent > b.sent ? 1 : 0); });

    // first free row = row after the last row that has a name, e-mail or sent time
    const maxRows = rep.getMaxRows();
    const abc = rep.getRange(1, 1, maxRows, 3).getValues();
    let lastFilled = 1;
    for (let i = abc.length - 1; i >= 1; i--) {
      if (String(abc[i][0]).trim() !== '' || String(abc[i][1]).trim() !== '' || String(abc[i][2]).trim() !== '') { lastFilled = i + 1; break; }
    }
    const first = lastFilled + 1;
    const n = rows.length;
    const lastRow = first + n - 1;
    if (lastRow > maxRows) rep.insertRowsAfter(maxRows, lastRow - maxRows);

    // nothing that is already there may be overwritten
    const rg = rep.getRange(first, 1, n, 9);
    const cur = rg.getValues(), curF = rg.getFormulas();
    const conflicts = [];
    for (let i = 0; i < n; i++) {
      let bad2 = false;
      [0, 1, 2, 3, 6, 7, 8].forEach(function (c) { if (cur[i][c] !== '' || curF[i][c] !== '') bad2 = true; });
      [4, 5].forEach(function (c) { if (curF[i][c] === '' && cur[i][c] !== '') bad2 = true; });
      if (bad2) conflicts.push(first + i);
    }
    if (conflicts.length) throw new Error('TAT_Report rows ' + conflicts.slice(0, 5).join(', ') + ' already contain data. Nothing was pushed.');

    // CRM name: the manual choice, else the automatic one
    const lookups = TAT_loadLookups_();
    const crmCol = rows.map(function (r) { return [r.crmManual || TAT_resolveCrm_(r.name, lookups).crm]; });

    function toDate(s) { return s ? Utilities.parseDate(s, tz, 'yyyy-MM-dd HH:mm') : ''; }
    rep.getRange(first, 1, n, 4).setValues(rows.map(function (r) { return [r.name, r.email, toDate(r.sent), toDate(r.reply)]; }));
    rep.getRange(first, 3, n, 2).setNumberFormat('yyyy-mm-dd hh:mm');
    rep.getRange(first, 5, n, 2).setFormulas(rows.map(function (r, i) {
      const f = TAT_reportFormulas_(first + i);
      return [curF[i][4] || f[0], curF[i][5] || f[1]];
    }));
    rep.getRange(first, 7, n, 1).setValues(rows.map(function (r) { return [r.subline]; }));
    rep.getRange(first, 9, n, 1).setValues(crmCol);          // plain values, never formulas

    // remember manual CRM choices so the same customer is filled automatically next time
    TAT_learnCrm_(rows.filter(function (r) { return r.crmManual; }).map(function (r) { return { name: r.name, crm: r.crmManual }; }));

    // mark staging rows as pushed
    const stg = TAT_stagingSheet_();
    const now = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd HH:mm');
    const st = {}, pu = {};
    rows.forEach(function (r) { st[r.rowNum] = 'PUSHED'; pu[r.rowNum] = now; });
    TAT_setCells_(stg, TAT_COL.STATUS, st);
    TAT_setCells_(stg, TAT_COL.PUSHED, pu);

    return {
      pushed: n, skippedDup: skippedDup, firstRow: first, lastRow: lastRow, warnings: [],
      url: ss.getUrl() + '#gid=' + rep.getSheetId() + '&range=A' + first
    };
  } finally {
    lock.releaseLock();
  }
}

/**************************************************
 * API - PRINT (Amritaya / Avassa)
 **************************************************/
/**
 * Rows of TAT_Report and TAT_Store whose customer message was sent inside the range (inclusive).
 * fromStr / toStr: 'yyyy-MM-dd' or 'yyyy-MM-dd HH:mm'. A mail present in both tabs is taken from TAT_Report.
 */
function TAT_printRows_(fromStr, toStr) {
  const ss = TAT_ss_();
  const tz = ss.getSpreadsheetTimeZone();
  const rep = TAT_reportSheet_();
  TAT_assertReportLayout_(rep);
  function toMs(s, defTime) {
    return Utilities.parseDate(s.length === 10 ? s + ' ' + defTime : s, tz, 'yyyy-MM-dd HH:mm').getTime();
  }
  const start = toMs(fromStr, '00:00');
  const end = toMs(toStr, '23:59') + 59999;
  const out = [], seen = {};

  [rep, TAT_storeSheet_()].forEach(function (sh) {
    const last = sh.getLastRow();
    if (last < 2) return;
    const rg = sh.getRange(2, 1, last - 1, 9);
    const vals = rg.getValues(), disp = rg.getDisplayValues();
    const found = [];
    vals.forEach(function (r, i) {
      if (String(disp[i][0]).trim() === '' && String(disp[i][1]).trim() === '') return;
      let ms = NaN;
      if (r[2] instanceof Date) ms = r[2].getTime();
      else { try { ms = Utilities.parseDate(String(disp[i][2]).trim(), tz, 'yyyy-MM-dd HH:mm').getTime(); } catch (e) { ms = NaN; } }
      if (isNaN(ms) || ms < start || ms > end) return;
      const key = String(r[1]).trim().toLowerCase() + '|' + Math.floor(ms / 60000);
      if (seen[key]) return;
      found.push(key);
      out.push({ ms: ms, cells: disp[i].map(function (v) { return String(v); }) });
    });
    found.forEach(function (k) { seen[k] = 1; });
  });
  out.sort(function (a, b) { return a.ms - b.ms; });
  return out;
}

function TAT_isAvassa_(cells) {
  return String(cells[8]).trim().toLowerCase() === String(TAT_cfg_().AVASSA_CRM).trim().toLowerCase();
}

function TAT_checkRange_(fromStr, toStr) {
  const re = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/;
  if (!re.test(String(fromStr)) || !re.test(String(toStr))) throw new Error('Choose both dates.');
  if (toStr < fromStr) throw new Error('The end date is before the start date.');
}

function TAT_getPrintSummary(fromStr, toStr) {
  TAT_begin_();
  TAT_checkRange_(fromStr, toStr);
  const rows = TAT_printRows_(fromStr, toStr);
  const av = rows.filter(function (r) { return TAT_isAvassa_(r.cells); }).length;
  return { amritaya: rows.length - av, avassa: av };
}

function TAT_getPrintData(which, fromStr, toStr) {
  TAT_begin_();
  TAT_checkRange_(fromStr, toStr);
  const wantAvassa = which === 'avassa';
  const rows = TAT_printRows_(fromStr, toStr).filter(function (r) { return TAT_isAvassa_(r.cells) === wantAvassa; });
  const tz = 'Asia/Kolkata';
  function nice(s) {
    const withTime = s.length > 10;
    return Utilities.formatDate(Utilities.parseDate(s, tz, withTime ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd'), tz,
      withTime ? 'dd-MMM-yyyy hh:mm a' : 'dd-MMM-yyyy');
  }
  const keep = wantAvassa ? [0, 1, 2, 3, 4, 5, 6, 7] : [0, 1, 2, 3, 4, 5, 6, 7, 8];   // the CRM column is the same for all Avassa rows
  const summary = { total: rows.length, quick: 0, normal: 0, delay: 0, noResponse: 0 };
  rows.forEach(function (r) {
    const f = String(r.cells[5]).toLowerCase();
    if (f.indexOf('quick') >= 0) summary.quick++;
    else if (f.indexOf('normal') >= 0) summary.normal++;
    else if (f.indexOf('delay') >= 0) summary.delay++;
    else if (f.indexOf('no response') >= 0) summary.noResponse++;
  });
  return {
    company: TAT_cfg_().COMPANY_NAME,
    reportTitle: 'TAT REPORT - ' + (wantAvassa ? String(TAT_cfg_().AVASSA_CRM).toUpperCase() : 'AMRITAYA'),
    period: nice(fromStr) + ' to ' + nice(toStr),
    generatedAt: Utilities.formatDate(new Date(), tz, 'dd-MMM-yyyy hh:mm a'),
    headers: keep.map(function (i) { return TAT_REPORT_HEADERS[i]; }),
    rows: rows.map(function (r) { return keep.map(function (i) { return r.cells[i]; }); }),
    summary: summary
  };
}

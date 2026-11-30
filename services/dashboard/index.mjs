// SafeMerge dashboard: serves the page, handles GitHub OAuth login, and acts as the
// API Gateway Lambda authorizer for /api routes. One function owns sessions: it issues
// them at login and checks them on every API call.
// CloudFront and Cognito are blocked in Learner Lab, so this Lambda sits behind
// API Gateway (HTTPS) and does the login itself with a signed session cookie.
import crypto from 'node:crypto';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';

const sm = new SecretsManagerClient({});
const ALLOWED = new Set(
  (process.env.ALLOWED_USERS || '').split(',').map((u) => u.trim().toLowerCase()).filter(Boolean)
);
const SESSION_SECONDS = 8 * 60 * 60;
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const DEFAULT_REPO = process.env.DASHBOARD_REPO || 'safemerge-cs6620/safemerge-demo-api';
let cached;

// Secrets are read once per Lambda container, then reused
async function getSecrets() {
  if (cached) return cached;
  const [oauth, session] = await Promise.all([
    sm.send(new GetSecretValueCommand({ SecretId: process.env.OAUTH_SECRET_ARN })),
    sm.send(new GetSecretValueCommand({ SecretId: process.env.SESSION_SECRET_ARN })),
  ]);
  cached = { oauth: JSON.parse(oauth.SecretString), sessionKey: session.SecretString };
  return cached;
}

// --- Signed session tokens: base64url(payload).HMAC ---
function sign(payload, key) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verify(token, key) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', key).update(body).digest('base64url');
  const a = Buffer.from(sig || '');
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return payload.exp > Date.now() / 1000 ? payload : null;
  } catch {
    return null;
  }
}

// A valid signature is not enough: the user must still be on the allowlist,
// so removing someone from ALLOWED_USERS ends their session right away.
async function currentUser(event) {
  const { sessionKey } = await getSecrets();
  const session = verify(getCookie(event, 'sm_session'), sessionKey);
  return session && ALLOWED.has(session.sub) ? session.sub : null;
}

// --- Cookies (API Gateway payload v2 sends them as an array, for requests and authorizers) ---
function getCookie(event, name) {
  for (const c of event.cookies || []) {
    const i = c.indexOf('=');
    if (i > 0 && c.slice(0, i).trim() === name) return decodeURIComponent(c.slice(i + 1));
  }
  return null;
}

const setCookie = (name, value, maxAge) =>
  `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// --- Responses ---
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

const escape = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
// Safe to place inside a <script> tag: no "</script>" can break out
const jsonForScript = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json', ...SECURITY_HEADERS },
  body: JSON.stringify(body),
});

function page(content, statusCode = 200, cookies = []) {
  return {
    statusCode,
    headers: { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS },
    cookies,
    body: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>SafeMerge</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 0; background: #0f172a; color: #e2e8f0; }
    header { padding: 20px 32px; background: #111827; border-bottom: 1px solid #1f2937; display: flex; justify-content: space-between; align-items: center; }
    h1 { margin: 0; font-size: 22px; }
    h3 { margin: 0 0 12px; font-size: 16px; }
    main { padding: 32px; }
    .card { background: #111827; border: 1px solid #1f2937; border-radius: 10px; padding: 20px; max-width: 640px; }
    .card.wide { max-width: 1000px; margin-bottom: 16px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; max-width: 1000px; margin-bottom: 16px; }
    .grid .card { max-width: none; }
    .muted { color: #94a3b8; }
    a { color: #93c5fd; }
    .button { display: inline-block; padding: 10px 16px; background: #238636; color: #fff; border-radius: 6px; text-decoration: none; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; text-transform: uppercase; }
    .badge.pass { background: #14532d; color: #bbf7d0; }
    .badge.fail { background: #7f1d1d; color: #fecaca; }
    .badge.error, .badge.unknown { background: #78350f; color: #fde68a; }
    .table-wrap { overflow-x: auto; }
    table { border-collapse: collapse; width: 100%; font-size: 14px; }
    th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #1f2937; white-space: nowrap; }
    th { color: #94a3b8; font-weight: 600; }
    .num { text-align: right; }
    .mono { font-family: ui-monospace, monospace; }
    .bars { display: grid; gap: 6px; }
    .bar-row { display: grid; grid-template-columns: 96px 1fr 220px; gap: 8px; align-items: center; font-size: 13px; }
    .bar { display: flex; height: 14px; background: #0f172a; border-radius: 4px; overflow: hidden; }
    .seg.high { background: #ef4444; }
    .seg.medium { background: #f59e0b; }
    .seg.low { background: #64748b; }
    button.link { background: none; border: 1px solid #334155; color: #93c5fd; border-radius: 6px; padding: 2px 8px; cursor: pointer; }
  </style>
</head>
<body>${content}</body>
</html>`,
  };
}

const redirect = (location, cookies = []) => ({
  statusCode: 302,
  headers: { location, ...SECURITY_HEADERS },
  cookies,
  body: '',
});

// --- The dashboard's browser code ---
// It calls the /api routes (behind the authorizer) and builds the page with textContent only,
// never innerHTML, so nothing in scan data can inject markup or scripts.
// Counts are read as HIGH or high, so it works before and after the uppercase change.
const DASHBOARD_SCRIPT = `
const API = '/api/repos/' + REPO + '/';
function $(id) { return document.getElementById(id); }
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function n(c, k) { c = c || {}; return Number(c[k] != null ? c[k] : (c[k.toLowerCase()] || 0)); }
function badge(status) { return el('span', 'badge ' + (status || 'unknown'), status || 'unknown'); }
function when(t) { const d = new Date(t); return isNaN(d) ? String(t || '') : d.toLocaleString(); }
function short(sha) { return String(sha || '').slice(0, 7); }
function message(text) { return el('p', 'muted', text); }
function fill(id, node) { const box = $(id); box.className = ''; box.replaceChildren(node); }

async function get(path) {
  const r = await fetch(API + path, { headers: { accept: 'application/json' } });
  if (r.status === 401 || r.status === 403) { const e = new Error('session'); e.code = 'session'; throw e; }
  if (r.status === 404) { const e = new Error('nodata'); e.code = 'nodata'; throw e; }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

function latest(scans, type) {
  return scans.find(function (s) { return String(s.type).toUpperCase() === type; });
}

function latestCard(s, emptyText) {
  if (!s) return message(emptyText);
  const box = el('div');
  const line = el('p');
  line.append(badge(s.status), document.createTextNode(
    ' ' + n(s.counts, 'HIGH') + ' HIGH, ' + n(s.counts, 'MEDIUM') + ' MEDIUM, ' + n(s.counts, 'LOW') + ' LOW'));
  box.append(line, el('p', 'muted', when(s.scanTime) + ', commit ' + short(s.sha) + (s.pr ? ', PR #' + s.pr : '')));
  if (s.summary) {
    box.append(el('p', 'muted', s.summary.new + ' new, ' + s.summary.existing + ' existing, ' + s.summary.fixed + ' fixed'));
  }
  return box;
}

function trendChart(rows) {
  if (!rows.length) return message('No scans in the last 30 days.');
  const max = Math.max(1, ...rows.map(function (r) { return n(r, 'HIGH') + n(r, 'MEDIUM') + n(r, 'LOW'); }));
  const list = el('div', 'bars');
  rows.forEach(function (r) {
    const h = n(r, 'HIGH'), m = n(r, 'MEDIUM'), l = n(r, 'LOW');
    const row = el('div', 'bar-row');
    const bar = el('div', 'bar');
    [['high', h], ['medium', m], ['low', l]].forEach(function (p) {
      if (!p[1]) return;
      const seg = el('span', 'seg ' + p[0]);
      seg.style.width = (p[1] / max * 100) + '%';
      seg.title = p[1] + ' ' + p[0].toUpperCase();
      bar.append(seg);
    });
    row.append(el('span', '', r.day), bar, el('span', 'muted', h + ' / ' + m + ' / ' + l + ' (' + (r.scans || 0) + ' scans)'));
    list.append(row);
  });
  const box = el('div');
  box.append(list, el('p', 'muted', 'Red is HIGH, amber is MEDIUM, gray is LOW. Totals are HIGH / MEDIUM / LOW.'));
  return box;
}

async function openReport(id, button) {
  button.disabled = true;
  button.textContent = 'Opening...';
  try {
    const r = await get('scans/' + encodeURIComponent(id) + '/report');
    window.open(r.url, '_blank', 'noopener');
    button.textContent = 'Open';
  } catch (e) {
    button.textContent = e.code === 'session' ? 'Sign in again' : 'Not available';
  } finally {
    button.disabled = false;
  }
}

function historyTable(scans) {
  if (!scans.length) return message('No scans in the last 30 days.');
  const table = el('table');
  const head = el('tr');
  ['Time', 'Type', 'PR', 'Commit', 'Status', 'HIGH', 'MEDIUM', 'LOW', 'New / fixed', 'Report'].forEach(function (h) {
    head.append(el('th', '', h));
  });
  table.append(head);
  scans.forEach(function (s) {
    const tr = el('tr');
    const status = el('td');
    status.append(badge(s.status));
    const report = el('td');
    if (s.hasReport) {
      const b = el('button', 'link', 'Open');
      b.onclick = function () { openReport(s.scanId, b); };
      report.append(b);
    }
    tr.append(
      el('td', '', when(s.scanTime)), el('td', '', s.type), el('td', '', s.pr ? '#' + s.pr : ''),
      el('td', 'mono', short(s.sha)), status,
      el('td', 'num', String(n(s.counts, 'HIGH'))), el('td', 'num', String(n(s.counts, 'MEDIUM'))),
      el('td', 'num', String(n(s.counts, 'LOW'))),
      el('td', '', s.summary ? '+' + s.summary.new + ' / -' + s.summary.fixed : ''), report);
    table.append(tr);
  });
  const wrap = el('div', 'table-wrap');
  wrap.append(table);
  return wrap;
}

async function load() {
  try {
    const both = await Promise.all([get('scans?days=30'), get('trends?days=30')]);
    const scans = both[0].scans || [];
    const trends = both[1].trends || [];
    fill('latest-sast', latestCard(latest(scans, 'SAST'), 'No PR scans yet.'));
    fill('latest-pentest', latestCard(latest(scans, 'PENTEST'), 'No deploy gate runs yet.'));
    fill('trend', trendChart(trends));
    fill('history', historyTable(scans));
  } catch (e) {
    const text = e.code === 'session' ? 'Your session has expired. Please sign in again.'
      : e.code === 'nodata' ? 'No data yet: the dashboard API is not deployed.'
      : 'Could not load scan data (' + e.message + ').';
    ['latest-sast', 'latest-pentest', 'trend', 'history'].forEach(function (id) { fill(id, message(text)); });
  }
}

load();
`;

// --- API Gateway Lambda authorizer (payload 2.0, simple responses) ---
// Called before every protected /api route. Fails closed: any error means "not authorized".
async function authorize(event) {
  try {
    const user = await currentUser(event);
    return user ? { isAuthorized: true, context: { user } } : { isAuthorized: false };
  } catch (err) {
    console.error('authorizer error', err.message);
    return { isAuthorized: false };
  }
}

// --- Routes ---
async function home(event) {
  const user = await currentUser(event);
  if (!user) {
    return page(`
      <header><div><h1>SafeMerge</h1><span class="muted">Security from pull request to production</span></div></header>
      <main><div class="card">
        <h2>Sign in</h2>
        <p class="muted">The dashboard is limited to the SafeMerge team.</p>
        <a class="button" href="/login">Sign in with GitHub</a>
      </div></main>`);
  }
  const q = event.queryStringParameters || {};
  const repo = REPO_RE.test(q.repo || '') ? q.repo : DEFAULT_REPO;
  return page(`
    <header>
      <div><h1>SafeMerge</h1><span class="muted">Security from pull request to production</span></div>
      <div class="muted">Signed in as ${escape(user)} &middot; <a href="/logout">Sign out</a></div>
    </header>
    <main>
      <p class="muted">Repository: <strong>${escape(repo)}</strong></p>
      <div class="grid">
        <div class="card"><h3>Latest PR scan (SAST)</h3><div id="latest-sast" class="muted">Loading...</div></div>
        <div class="card"><h3>Latest deploy gate (pentest)</h3><div id="latest-pentest" class="muted">Loading...</div></div>
      </div>
      <div class="card wide"><h3>Findings per day, last 30 days</h3><div id="trend" class="muted">Loading...</div></div>
      <div class="card wide"><h3>Scan history, last 30 days</h3><div id="history" class="muted">Loading...</div></div>
    </main>
    <script>
      const REPO = ${jsonForScript(repo)};
      ${DASHBOARD_SCRIPT}
    </script>`);
}

// Protected by the authorizer: API Gateway only calls this if authorize() allowed it
function whoami(event) {
  const user = event.requestContext?.authorizer?.lambda?.user;
  return json(200, { user });
}

async function login(event) {
  const { oauth } = await getSecrets();
  const state = crypto.randomBytes(16).toString('hex');
  const params = new URLSearchParams({
    client_id: oauth.client_id,
    redirect_uri: `https://${event.requestContext.domainName}/callback`,
    state,
    allow_signup: 'false',
  });
  // The state cookie proves the callback belongs to a login this browser started
  return redirect(`https://github.com/login/oauth/authorize?${params}`, [setCookie('sm_state', state, 600)]);
}

async function callback(event) {
  const { oauth, sessionKey } = await getSecrets();
  const q = event.queryStringParameters || {};
  const expectedState = getCookie(event, 'sm_state');
  if (!q.code || !q.state || !expectedState || q.state !== expectedState) {
    return page('<main><div class="card"><h2>Login failed</h2><p class="muted">Invalid login state. <a href="/">Try again</a>.</p></div></main>', 400);
  }

  // Exchange the one-time code for a GitHub access token
  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: oauth.client_id,
      client_secret: oauth.client_secret,
      code: q.code,
      redirect_uri: `https://${event.requestContext.domainName}/callback`,
    }),
  });
  const tokenJson = await tokenRes.json();
  if (!tokenJson.access_token) throw new Error(`token exchange failed: ${tokenJson.error || tokenRes.status}`);

  // Read the username. The GitHub token is used once here and then discarded.
  const userRes = await fetch('https://api.github.com/user', {
    headers: { Authorization: `Bearer ${tokenJson.access_token}`, 'User-Agent': 'safemerge' },
  });
  const user = await userRes.json();
  const loginName = String(user.login || '').toLowerCase();

  const clearState = setCookie('sm_state', '', 0);
  if (!ALLOWED.has(loginName)) {
    console.warn('access denied for', loginName);
    return page(`<main><div class="card"><h2>Access denied</h2><p class="muted">${escape(loginName)} is not on the SafeMerge team.</p></div></main>`, 403, [clearState]);
  }

  const token = sign({ sub: loginName, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS }, sessionKey);
  console.log('login ok for', loginName);
  return redirect('/', [clearState, setCookie('sm_session', token, SESSION_SECONDS)]);
}

export const handler = async (event) => {
  // API Gateway authorizer calls have type REQUEST and a routeArn, not a normal request path
  if (event.type === 'REQUEST' && event.routeArn) return authorize(event);

  try {
    switch (event.rawPath) {
      case '/login': return await login(event);
      case '/callback': return await callback(event);
      case '/logout': return redirect('/', [setCookie('sm_session', '', 0)]);
      case '/api/whoami': return whoami(event);
      default: return await home(event);
    }
  } catch (err) {
    console.error('dashboard error', err.message);
    return page('<main><div class="card"><h2>Something went wrong</h2><p class="muted">Please try again.</p></div></main>', 500);
  }
};

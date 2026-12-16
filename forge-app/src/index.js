import api, { route } from '@forge/api';
import { resolveToken } from './tokens.js';
import { start, poll } from './signin.js';

// Things that need the user's attention. Each rule is a JQL query run for the given account.
const RULES = [
  { kind: 'assigned', label: 'Newly assigned to you',
    jql: (u) => `assignee = "${u}" AND statusCategory != Done AND assignee CHANGED TO "${u}" AFTER -1d` },
  { kind: 'overdue', label: 'Overdue',
    jql: (u) => `assignee = "${u}" AND statusCategory != Done AND duedate < now()` },
  { kind: 'due-soon', label: 'Due within 2 days',
    jql: (u) => `assignee = "${u}" AND statusCategory != Done AND duedate >= now() AND duedate <= 2d` },
  { kind: 'blocker', label: 'High priority on you',
    jql: (u) => `assignee = "${u}" AND statusCategory != Done AND priority in (Highest, High) AND updated >= -1d` },
  { kind: 'reported-updated', label: 'Your issue was updated',
    jql: (u) => `reporter = "${u}" AND updated >= -1h AND updatedBy != "${u}"` },
];

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': ['application/json'] },
  body: JSON.stringify(body),
});

const header = (req, name) => {
  const v = req.headers?.[name] ?? req.headers?.[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

const op = (req) => {
  const v = req.queryParameters?.op;
  return Array.isArray(v) ? v[0] : v;
};

export const feed = async (req) => {
  if (req.method === 'POST' && op(req) === 'start') {
    let body = {};
    try { body = JSON.parse(req.body || '{}'); } catch {}
    return json(200, await start(body.label));
  }
  if (req.method === 'POST' && op(req) === 'poll') {
    const r = await poll((header(req, 'authorization') ?? '').replace(/^Bearer\s+/i, ''));
    const code = { approved: 200, pending: 202, denied: 403, expired: 410 }[r.status];
    return json(code, r);
  }

  const auth = header(req, 'authorization') ?? '';
  const accountId = await resolveToken(auth.replace(/^Bearer\s+/i, ''));
  if (!accountId) return json(401, { error: 'not signed in' });

  const items = new Map();
  for (const rule of RULES) {
    const res = await api.asUser(accountId).requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jql: rule.jql(accountId),
        fields: ['summary', 'updated', 'priority', 'duedate'],
        maxResults: 20,
      }),
    });
    if (!res.ok) {
      console.error(`rule ${rule.kind} failed: ${res.status} ${await res.text()}`);
      continue;
    }
    const data = await res.json();
    for (const issue of data.issues ?? []) {
      if (items.has(issue.key)) continue; // first (most important) rule wins
      items.set(issue.key, {
        id: `${rule.kind}:${issue.key}:${issue.fields.updated}`,
        kind: rule.kind,
        reason: rule.label,
        key: issue.key,
        summary: issue.fields.summary,
        updated: issue.fields.updated,
      });
    }
  }
  const info = await api.asApp().requestJira(route`/rest/api/3/serverInfo`);
  const site = info.ok ? (await info.json()).baseUrl : null;
  return json(200, { site, items: [...items.values()] });
};

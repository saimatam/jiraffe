import api, { route } from '@forge/api';
import { resolveToken } from './tokens.js';
import { start, poll, brokerOp } from './signin.js';
import { jiraMentions } from './mentions.js';
import { related } from './related.js';
import { getFilters, saveFilters, filterItems, filterMeta } from './filters.js';
import { mindMap } from './mindmap.js';
export { onMention } from './mentions.js';
export { onIssueUpdated } from './relchanges.js';
import { refreshRelations, checkPageEdits, relatedAlerts } from './relchanges.js';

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

// Confluence pages, blog posts and comments that @mention the user, changed in the last 3 days.
async function confluenceMentions(accountId, site) {
  const cql = `mention = "${accountId}" AND type IN (page, blogpost, comment) AND lastmodified >= now("-3d") ORDER BY lastmodified DESC`;
  const res = await api.asUser(accountId).requestConfluence(
    route`/wiki/rest/api/search?cql=${cql}&limit=20&expand=content.version`,
    { headers: { Accept: 'application/json' } },
  );
  if (!res.ok) {
    console.error(`confluence mentions failed: ${res.status} ${await res.text()}`);
    return [];
  }
  const data = await res.json();
  return (data.results ?? []).filter((r) => r.content).map((r) => {
    const c = r.content;
    const isComment = c.type === 'comment';
    return {
      id: `mention:${c.id}:${c.version?.number ?? r.lastModified}`,
      kind: 'mention',
      reason: 'Mentioned in Confluence',
      key: isComment ? 'Comment' : (c.type === 'blogpost' ? 'Blog' : 'Page'),
      summary: (r.title || c.title || '').replace(/@@@(end)?hl@@@/g, ''),
      updated: r.lastModified,
      url: site && r.url ? `${site}/wiki${r.url}` : null,
    };
  });
}

export const feed = async (req) => {
  if (req.method === 'POST' && op(req) === 'start') {
    let body = {};
    try { body = JSON.parse(req.body || '{}'); } catch {}
    const r = await start(body.label, body.site);
    return json(r.error ? 400 : 200, r);
  }
  if (req.method === 'POST' && ['lookup', 'deny', 'deliver'].includes(op(req))) {
    let body = {};
    try { body = JSON.parse(req.body || '{}'); } catch {}
    const r = await brokerOp(op(req), body);
    return json(r.ok ? 200 : 404, r);
  }
  if (req.method === 'POST' && op(req) === 'poll') {
    const r = await poll((header(req, 'authorization') ?? '').replace(/^Bearer\s+/i, ''));
    const code = { approved: 200, pending: 202, denied: 403, expired: 410 }[r.status];
    return json(code, r);
  }

  const auth = header(req, 'authorization') ?? '';
  const accountId = await resolveToken(auth.replace(/^Bearer\s+/i, ''));
  if (!accountId) return json(401, { error: 'not signed in' });

  if (op(req) === 'filterMeta') return json(200, await filterMeta(accountId));
  if (op(req) === 'mindmap') {
    const info = await api.asApp().requestJira(route`/rest/api/3/serverInfo`);
    const base = info.ok ? (await info.json()).baseUrl : '';
    const k = req.queryParameters?.key;
    const r = await mindMap(accountId, Array.isArray(k) ? k[0] : k, base);
    return json(r.error ? 400 : 200, r);
  }
  if (op(req) === 'filters') {
    if (req.method !== 'POST') return json(200, { filters: await getFilters(accountId) });
    let body = {};
    try { body = JSON.parse(req.body || '{}'); } catch {}
    const r = await saveFilters(accountId, body.filters);
    return json(r.error ? 400 : 200, r);
  }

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
        issueId: issue.id,
        summary: issue.fields.summary,
        updated: issue.fields.updated,
      });
    }
  }
  const info = await api.asApp().requestJira(route`/rest/api/3/serverInfo`);
  const site = info.ok ? (await info.json()).baseUrl : null;
  for (const m of await jiraMentions(accountId, site)) items.set(m.id, m);
  for (const m of await confluenceMentions(accountId, site)) items.set(m.id, m);
  for (const f of await filterItems(accountId)) items.set(f.id, f);
  try {
    await refreshRelations(accountId);
    await checkPageEdits(accountId);
  } catch (e) { console.warn(`related work check failed: ${e.message}`); }
  for (const a of await relatedAlerts(accountId, site)) items.set(a.id, a);
  // Related info across Atlassian apps for each Jira issue (cached; capped to keep calls low).
  const list = [...items.values()];
  await Promise.all(list.filter((i) => i.issueId).slice(0, 15).map(async (i) => { i.related = await related(accountId, i.issueId, site); }));
  return json(200, { site, items: list });
};

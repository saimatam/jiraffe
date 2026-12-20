import api, { route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';

// Alerts when work related to a user's issues changes: a blocker is resolved, a child issue
// finishes, a linked issue moves, or a linked Confluence page is edited.
//
// For each signed-in user we keep a relation map (relmap:<accountId>) of the items related to
// their open issues, rebuilt from the feed at most every 30 minutes. Jira and Confluence events
// are matched against those maps and stored as alerts (relalerts:<accountId>) for the feed;
// linked pages are checked for new versions on each poll (see checkPageEdits).

const MAP_TTL_MS = 30 * 60 * 1000;
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;
const PAGE_QUIET_MS = 60 * 60 * 1000; // at most one alert per page and issue per hour
const MAX_ALERTS = 30;
const MAX_ISSUES = 30;

const jira = (accountId, path, body) => api.asUser(accountId).requestJira(path, body ? {
  method: 'POST',
  headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
} : { headers: { Accept: 'application/json' } });

const pageIdOf = (link) => {
  const s = `${link.globalId ?? ''} ${link.object?.url ?? ''}`;
  return (s.match(/pageId=(\d+)/) || s.match(/\/pages\/(\d+)/) || [])[1] ?? null;
};

// Rebuilds the user's relation map when their set of open issues or links changed, or when
// it is older than MAP_TTL_MS. The search runs on every feed poll; the rest only on rebuild.
export async function refreshRelations(accountId) {
  const key = `relmap:${accountId}`;
  const current = await kvs.get(key);

  const res = await jira(accountId, route`/rest/api/3/search/jql`, {
    jql: `(assignee = "${accountId}" OR reporter = "${accountId}") AND statusCategory != Done AND updated >= -30d ORDER BY updated DESC`,
    fields: ['summary', 'issuelinks', 'subtasks'],
    maxResults: MAX_ISSUES,
  });
  if (!res.ok) { console.warn(`relations search failed: ${res.status}`); return; }
  const mine = (await res.json()).issues ?? [];
  const sig = mine.map((m) => `${m.key}:${(m.fields.issuelinks ?? []).map((l) => l.id).join('.')}:${(m.fields.subtasks ?? []).length}`).join('|');
  if (current && current.sig === sig && Date.now() - current.at < MAP_TTL_MS) return;

  const issues = {}; // related issue id -> [{ my, rel }]
  const pages = {}; // Confluence page id -> [my issue key]
  const add = (id, entry) => { (issues[id] ??= []).push(entry); };
  for (const m of mine) {
    for (const l of m.fields.issuelinks ?? []) {
      if (l.inwardIssue) add(l.inwardIssue.id, { my: m.key, rel: l.type.inward });
      if (l.outwardIssue) add(l.outwardIssue.id, { my: m.key, rel: l.type.outward });
    }
    for (const s of m.fields.subtasks ?? []) add(s.id, { my: m.key, rel: 'child' });
  }
  // Child issues that are not sub-tasks (stories under an epic and so on).
  if (mine.length) {
    const kids = await jira(accountId, route`/rest/api/3/search/jql`, {
      jql: `parent in (${mine.map((m) => m.key).join(',')})`, fields: ['parent'], maxResults: 100,
    });
    if (kids.ok) for (const k of (await kids.json()).issues ?? []) add(k.id, { my: k.fields.parent.key, rel: 'child' });
  }
  // Confluence pages linked from the user's issues.
  await Promise.all(mine.slice(0, 20).map(async (m) => {
    const r = await jira(accountId, route`/rest/api/3/issue/${m.id}/remotelink`);
    if (!r.ok) return;
    for (const link of await r.json()) {
      const id = pageIdOf(link);
      if (id && !(pages[id] ??= []).includes(m.key)) pages[id].push(m.key);
    }
  }));
  await kvs.set(key, { at: Date.now(), sig, issues, pages, pageVersions: current?.pageVersions });
}

async function* allMaps() {
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith('relmap:')).limit(50);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page.results) yield [r.key.slice('relmap:'.length), r.value];
    cursor = page.nextCursor;
  } while (cursor);
}

async function addAlert(accountId, alert, replaceIf) {
  const key = `relalerts:${accountId}`;
  const cutoff = Date.now() - KEEP_MS;
  let list = ((await kvs.get(key)) ?? []).filter((a) => Date.parse(a.updated) >= cutoff && a.id !== alert.id);
  if (replaceIf) list = list.filter((a) => !replaceIf(a));
  list.unshift(alert);
  await kvs.set(key, list.slice(0, MAX_ALERTS));
}

const CHANGED = ['status', 'resolution', 'priority'];

export const onIssueUpdated = async (event) => {
  const items = (event.changelog?.items ?? []).filter((i) => CHANGED.includes(i.field));
  if (!items.length || event.selfGenerated) return;
  const r = event.issue;
  const done = r.fields?.status?.statusCategory?.key === 'done';
  const status = items.find((i) => i.field === 'status');
  const priority = items.find((i) => i.field === 'priority');
  for await (const [accountId, map] of allMaps()) {
    if (accountId === event.atlassianId) continue;
    for (const { my, rel } of map.issues?.[r.id] ?? []) {
      let text = null;
      if (status && done && /blocked by/i.test(rel)) text = `Unblocked: ${r.key} is ${status.toString}`;
      else if (status && done && rel === 'child') text = `Child ${r.key} is ${status.toString}`;
      else if (status) text = `${r.key} moved to ${status.toString} (${rel === 'child' ? 'child issue' : rel})`;
      else if (priority && /^blocks$/i.test(rel)) text = `${r.key}, which you block, is now ${priority.toString} priority`;
      if (!text) continue;
      await addAlert(accountId, {
        id: `relissue:${event.changelog.id}:${my}`,
        kind: 'related-issue', my, text, path: `/browse/${r.key}`, updated: new Date().toISOString(),
      });
    }
  }
};

// Linked Confluence page edits. Confluence events go to the Confluence installation, whose
// storage is separate from this Jira installation's, so instead each feed poll compares the
// linked pages' version numbers with the last ones seen (one Confluence search per poll).
export async function checkPageEdits(accountId) {
  const key = `relmap:${accountId}`;
  const map = await kvs.get(key);
  const ids = Object.keys(map?.pages ?? {}).slice(0, 50);
  if (!ids.length) return;
  const cql = `id in (${ids.join(',')})`;
  const res = await api.asUser(accountId).requestConfluence(
    route`/wiki/rest/api/content/search?cql=${cql}&limit=50&expand=version`,
    { headers: { Accept: 'application/json' } },
  );
  if (!res.ok) { console.warn(`page versions failed: ${res.status}`); return; }
  const seen = map.pageVersions ?? {};
  const first = !map.pageVersions;
  const now = Date.now();
  const alerts = (await kvs.get(`relalerts:${accountId}`)) ?? [];
  for (const c of (await res.json()).results ?? []) {
    const v = c.version?.number ?? 0;
    const before = seen[c.id];
    seen[c.id] = v;
    if (first || before === undefined || v <= before) continue;
    if (c.version?.by?.accountId === accountId) continue; // their own edit
    for (const my of map.pages[c.id] ?? []) {
      const recent = alerts.find((a) => a.pageId === c.id && a.my === my && now - Date.parse(a.updated) < PAGE_QUIET_MS);
      if (recent) continue; // already told them within the hour
      await addAlert(accountId, {
        id: `relpage:${c.id}:${v}:${my}`,
        kind: 'related-page', my, pageId: c.id,
        text: `"${c.title}" was edited`, path: `/wiki/pages/viewpage.action?pageId=${c.id}`,
        updated: new Date(now).toISOString(),
      });
    }
  }
  await kvs.set(key, { ...map, pageVersions: seen });
}

// Feed items for the user's stored related-work alerts.
export async function relatedAlerts(accountId, site) {
  const cutoff = Date.now() - KEEP_MS;
  const list = ((await kvs.get(`relalerts:${accountId}`)) ?? []).filter((a) => Date.parse(a.updated) >= cutoff);
  return list.map((a) => ({
    id: a.id,
    kind: a.kind,
    reason: a.kind === 'related-page' ? 'Linked page edited' : 'Linked issue changed',
    key: a.my,
    summary: a.text,
    updated: a.updated,
    url: site ? `${site}${a.path}` : null,
  }));
}

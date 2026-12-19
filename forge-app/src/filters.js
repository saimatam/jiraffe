import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';

// User-defined JQL filters, stored per user so they follow them across devices.
const MAX_FILTERS = 10;
const MAX_JQL = 10000;
const key = (accountId) => `filters:${accountId}`;

export async function getFilters(accountId) {
  return (await kvs.get(key(accountId))) ?? [];
}

// The ORDER BY clause is ours to set; strip any the user typed.
const clean = (jql) => String(jql ?? '').replace(/\s+ORDER\s+BY\s+[\s\S]*$/i, '').trim();

// Validates every filter's JQL as the user, then saves the list. Returns {ok} or {error}.
export async function saveFilters(accountId, list) {
  if (!Array.isArray(list)) return { error: 'Expected a list of filters.' };
  if (list.length > MAX_FILTERS) return { error: `At most ${MAX_FILTERS} filters.` };
  const filters = list.map((f, i) => ({
    id: String(f.id || `${Date.now().toString(36)}${i}`).slice(0, 40),
    name: String(f.name ?? '').trim().slice(0, 60),
    jql: clean(f.jql),
    // The Mac editor's drop-down state, so a filter reopens the way it was built.
    builder: f.builder && JSON.stringify(f.builder).length <= 20000 ? f.builder : null,
  }));
  for (const f of filters) {
    if (!f.name || !f.jql) return { error: 'Each filter needs a name and a JQL query.' };
    if (f.jql.length > MAX_JQL) return { error: `"${f.name}": the query is too long.` };
  }
  if (filters.length) {
    const res = await api.asUser(accountId).requestJira(route`/rest/api/3/jql/parse?validation=strict`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ queries: filters.map((f) => f.jql) }),
    });
    if (!res.ok) return { error: `Couldn't check the JQL (${res.status}).` };
    const data = await res.json();
    for (const [i, q] of (data.queries ?? []).entries()) {
      if (q.errors?.length) return { error: `"${filters[i].name}": ${q.errors.join(' ')}` };
    }
  }
  await kvs.set(key(accountId), filters);
  return { ok: true, filters };
}

// Issues matching each filter. The id omits the update time, so the user is notified
// once when an issue starts matching, not on every later edit.
export async function filterItems(accountId) {
  const filters = await getFilters(accountId);
  const out = [];
  await Promise.all(filters.map(async (f) => {
    const res = await api.asUser(accountId).requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql: `(${f.jql}) ORDER BY updated DESC`, fields: ['summary', 'updated'], maxResults: 20 }),
    });
    if (!res.ok) {
      console.error(`filter ${f.id} failed: ${res.status} ${await res.text()}`);
      return;
    }
    const data = await res.json();
    for (const issue of data.issues ?? []) {
      out.push({
        id: `filter:${f.id}:${issue.key}`,
        kind: `filter:${f.id}`,
        reason: f.name,
        key: issue.key,
        issueId: issue.id,
        summary: issue.fields.summary,
        updated: issue.fields.updated,
      });
    }
  }));
  return out;
}

// Values for the Mac filter editor's drop-downs, fetched as the user.
export async function filterMeta(accountId) {
  // Lists the user may lack access to come back empty instead of failing the whole call.
  const get = async (path, asApp = false) => {
    try {
      const who = asApp ? api.asApp() : api.asUser(accountId);
      const res = await who.requestJira(path, { headers: { Accept: 'application/json' } });
      return res.ok ? res.json() : null;
    } catch (e) {
      console.warn(`filter meta ${path}: ${e.message}`);
      return null;
    }
  };
  const [projects, statuses, priorities, types, users] = await Promise.all([
    get(route`/rest/api/3/project/search?maxResults=100&orderBy=name`),
    get(route`/rest/api/3/status`),
    get(route`/rest/api/3/priority`),
    get(route`/rest/api/3/issuetype`),
    get(route`/rest/api/3/users/search?maxResults=100`, true),
  ]);
  const uniq = (a) => [...new Map(a.map((x) => [x.value, x])).values()];
  return {
    project: (projects?.values ?? []).map((p) => ({ label: `${p.name} (${p.key})`, value: p.key })),
    status: uniq((statuses ?? []).map((s) => ({ label: s.name, value: s.name }))),
    priority: (priorities ?? []).map((p) => ({ label: p.name, value: p.name })),
    issuetype: uniq((types ?? []).map((t) => ({ label: t.name, value: t.name }))),
    user: [
      { label: 'Me', value: 'currentUser()' },
      ...(users ?? []).filter((u) => u.accountType === 'atlassian' && u.active)
        .map((u) => ({ label: u.displayName, value: u.accountId })),
    ],
  };
}

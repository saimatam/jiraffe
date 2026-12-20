import api, { route, getAppContext } from '@forge/api';
import { kvs } from '@forge/kvs';

// Data for the tray's mind map window: one Jira issue and every kind of related work, always
// as the same fixed branches. Each branch says whether it has items, found none, or could not
// be checked, so the map can grey out empty branches and say why.

const MAX = 12; // items per branch
const CACHE_MS = 5 * 60 * 1000;

const GRAPH_QUERY = `query jiraffe_mindMap($id: ID!) {
  prs: jiraWorkItemLinkedExternalPullRequests(id: $id, first: ${MAX}) {
    edges { node { ... on ExternalPullRequest { title displayId url } } }
  }
  goals: jiraWorkItemGoals(id: $id, first: ${MAX}) {
    edges { node { ... on AtlassianGoal { name key url } } }
  }
}`;

const cloudId = () => getAppContext().installation?.contexts?.find((c) => c.cloudId)?.cloudId;
const graphNodes = (conn) => (conn?.edges ?? []).map((e) => e?.node).filter(Boolean);

// Where a branch's "open the whole list" link goes, for each code host.
// GitHub, Bitbucket and GitLab all match the issue key in titles and branch names.
function codeSearches(prs, key) {
  const repos = new Map();
  for (const pr of prs) {
    const u = pr.url ?? '';
    let m;
    if ((m = u.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\//))) {
      repos.set(`github:${m[1]}/${m[2]}`, { host: 'github', owner: m[1], name: `${m[1]}/${m[2]}`, url: `https://github.com/${m[1]}/${m[2]}/pulls?q=${encodeURIComponent(`is:pr ${key}`)}` });
    } else if ((m = u.match(/^https:\/\/bitbucket\.org\/([^/]+)\/([^/]+)\/pull-requests\//))) {
      repos.set(`bitbucket:${m[1]}/${m[2]}`, { host: 'bitbucket', name: `${m[1]}/${m[2]}`, url: `https://bitbucket.org/${m[1]}/${m[2]}/pull-requests/?query=${encodeURIComponent(key)}` });
    } else if ((m = u.match(/^(https:\/\/[^/]*gitlab[^/]*\/.+?)\/-\/merge_requests\//))) {
      repos.set(`gitlab:${m[1]}`, { host: 'gitlab', name: m[1].replace(/^https:\/\/[^/]+\//, ''), url: `${m[1]}/-/merge_requests?search=${encodeURIComponent(key)}` });
    }
  }
  const list = [...repos.values()];
  // Several GitHub repositories under one owner: one cross-repository search instead.
  const gh = list.filter((x) => x.host === 'github');
  if (gh.length > 1 && new Set(gh.map((x) => x.owner)).size === 1) {
    return [{ name: `${gh[0].owner} (all repositories)`, url: `https://github.com/pulls?q=${encodeURIComponent(`is:pr ${key} org:${gh[0].owner}`)}` },
      ...list.filter((x) => x.host !== 'github').map(({ name, url }) => ({ name, url }))];
  }
  return list.map(({ name, url }) => ({ name, url }));
}

const branch = (id, label, items, error, open = []) => ({
  id, label,
  state: error ? 'unavailable' : items.length ? 'ok' : 'none',
  reason: error || (items.length ? null : `No ${label.toLowerCase()}`),
  items: items.slice(0, MAX),
  more: Math.max(0, items.length - MAX),
  open, // links that show the whole list (a Jira search or a code host's pull request list)
});

const issueItem = (site, i, relation) => ({
  title: `${i.key}  ${i.fields?.summary ?? ''}`.trim(),
  key: i.key,
  status: i.fields?.status?.name ?? null,
  done: i.fields?.status?.statusCategory?.key === 'done',
  relation: relation ?? null,
  url: `${site}/browse/${i.key}`,
});

export async function mindMap(accountId, issueKey, site) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey ?? '')) return { error: 'Not a Jira issue key.' };
  const cacheKey = `mindmap:v2:${accountId}:${issueKey}`;
  const cached = await kvs.get(cacheKey);
  if (cached && Date.now() < cached.expires) return cached.map;

  const asUser = api.asUser(accountId);
  const res = await asUser.requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,status,parent,subtasks,issuelinks`);
  if (!res.ok) return { error: res.status === 404 ? `${issueKey} was not found or you can't see it.` : `Jira returned ${res.status}.` };
  const issue = await res.json();
  const f = issue.fields ?? {};

  const safe = (p) => p.then((v) => [v, null], (e) => { console.warn(`mindmap: ${e.message}`); return [[], 'Couldn’t check']; });

  const children = safe((async () => {
    const r = await asUser.requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql: `parent = ${issueKey} ORDER BY created ASC`, fields: ['summary', 'status'], maxResults: 50 }),
    });
    if (!r.ok) throw new Error(`children ${r.status}`);
    const found = (await r.json()).issues ?? [];
    const seen = new Set(found.map((i) => i.key));
    return [...found, ...(f.subtasks ?? []).filter((s) => !seen.has(s.key))].map((i) => issueItem(site, i));
  })());

  const pages = safe((async () => {
    const r = await asUser.requestJira(route`/rest/api/3/issue/${issue.id}/remotelink`);
    if (!r.ok) throw new Error(`remote links ${r.status}`);
    return (await r.json())
      .filter((l) => /confluence/i.test(l.application?.type ?? '') || /\/wiki\/|pageId=/.test(`${l.object?.url ?? ''} ${l.globalId ?? ''}`))
      .map((l) => ({ title: l.object?.title ?? 'Confluence page', url: l.object?.url }))
      .filter((l) => l.url);
  })());

  const graph = (async () => {
    try {
      const r = await asUser.requestTeamworkGraph(GRAPH_QUERY, { id: `ari:cloud:jira:${cloudId()}:issue/${issue.id}` });
      const body = await r.json();
      const d = body.data ?? {};
      const err = body.errors?.length ? 'Unavailable: Teamwork Graph didn’t respond' : null;
      if (err) console.warn('mindmap graph:', [...new Set(body.errors.map((e) => e.message))].join(' | ').slice(0, 200));
      return {
        err,
        prs: graphNodes(d.prs).map((n) => ({ title: n.displayId ? `${n.displayId}  ${n.title}` : n.title, url: n.url })),
        goals: graphNodes(d.goals).map((n) => ({ title: n.key ? `${n.key}  ${n.name}` : n.name, url: n.url })),
      };
    } catch (e) {
      return { err: 'Unavailable: Teamwork Graph didn’t respond', prs: [], goals: [] };
    }
  })();

  const linked = (f.issuelinks ?? []).map((l) => {
    const [rel, other] = l.outwardIssue ? [l.type?.outward, l.outwardIssue] : [l.type?.inward, l.inwardIssue];
    return other ? issueItem(site, other, rel) : null;
  }).filter(Boolean);

  const [[kids, kidsErr], [pageList, pagesErr], g] = await Promise.all([children, pages, graph]);
  const map = {
    issue: { key: issue.key, summary: f.summary ?? '', status: f.status?.name ?? null, url: `${site}/browse/${issue.key}` },
    branches: [
      branch('parent', 'Parent', f.parent ? [issueItem(site, f.parent)] : []),
      branch('children', 'Child issues', kids, kidsErr,
        [{ name: 'Jira', url: `${site}/issues/?jql=${encodeURIComponent(`parent = ${issue.key} ORDER BY created ASC`)}` }]),
      branch('links', 'Linked issues', linked, null,
        [{ name: 'Jira', url: `${site}/issues/?jql=${encodeURIComponent(`issue in linkedIssues(${issue.key})`)}` }]),
      branch('confluence', 'Confluence pages', pageList, pagesErr),
      branch('prs', 'Pull requests', g.prs, g.err, codeSearches(g.prs, issue.key)),
      branch('goals', 'Goals', g.goals, g.err),
    ],
  };
  await kvs.set(cacheKey, { expires: Date.now() + (g.err ? 60 * 1000 : CACHE_MS), map });
  return map;
}

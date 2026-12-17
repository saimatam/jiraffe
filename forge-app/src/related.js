import api, { route, getAppContext } from '@forge/api';
import { kvs } from '@forge/kvs';

// "Related" info for a Jira issue, gathered across Atlassian apps:
//  - Jira REST: parent, child issues and issue links (grouped by link type)
//  - Jira remote links: Confluence pages linked to the issue
//  - Teamwork Graph curated queries (preview API): pull requests and goals
// Results are cached per user and issue to keep polling cheap. If Teamwork Graph fails
// (it's in preview), the rest still shows and the cache expires sooner so it's retried.

const CACHE_MS = 10 * 60 * 1000;
const RETRY_MS = 2 * 60 * 1000;
const MAX = 8; // per group

const GRAPH_QUERY = `query jiraffe_relatedWork($id: ID!) {
  prs: jiraWorkItemLinkedExternalPullRequests(id: $id, first: ${MAX}) {
    edges { node { ... on ExternalPullRequest { title displayId url } } }
  }
  goals: jiraWorkItemGoals(id: $id, first: ${MAX}) {
    edges { node { ... on AtlassianGoal { name key url } } }
  }
}`;

const cloudId = () => getAppContext().installation?.contexts?.find((c) => c.cloudId)?.cloudId;
const nodes = (conn) => (conn?.edges ?? []).map((e) => e?.node).filter(Boolean);
const issueLink = (site, i) => ({ title: `${i.key}  ${i.fields?.summary ?? ''}`, url: `${site}/browse/${i.key}` });

async function fromJira(accountId, issueId, site) {
  const res = await api.asUser(accountId).requestJira(route`/rest/api/3/issue/${issueId}?fields=parent,subtasks,issuelinks`);
  if (!res.ok) return [];
  const f = (await res.json()).fields ?? {};
  const groups = new Map();
  const add = (label, link) => { if (!groups.has(label)) groups.set(label, []); groups.get(label).push(link); };
  if (f.parent) add('Parent', issueLink(site, f.parent));
  for (const s of f.subtasks ?? []) add('Child issues', issueLink(site, s));
  for (const l of f.issuelinks ?? []) {
    // e.g. "Blocks" / "Is blocked by" / "Relates to"
    const [label, other] = l.outwardIssue ? [l.type?.outward, l.outwardIssue] : [l.type?.inward, l.inwardIssue];
    if (other) add(label ? label[0].toUpperCase() + label.slice(1) : 'Linked issues', issueLink(site, other));
  }
  return [...groups].map(([label, links]) => ({ label, links: links.slice(0, MAX) }));
}

async function confluencePages(accountId, issueId) {
  const res = await api.asUser(accountId).requestJira(route`/rest/api/3/issue/${issueId}/remotelink`);
  if (!res.ok) return [];
  const links = (await res.json())
    .filter((l) => /confluence/i.test(l.application?.type ?? '') || /\/wiki\//.test(l.object?.url ?? ''))
    .slice(0, MAX)
    .map((l) => ({ title: l.object?.title ?? 'Confluence page', url: l.object?.url }));
  return [{ label: 'Confluence pages', links }];
}

// Returns { groups, ok } — ok is false when the preview API returned errors.
async function fromGraph(accountId, issueId) {
  const id = `ari:cloud:jira:${cloudId()}:issue/${issueId}`;
  const res = await api.asUser(accountId).requestTeamworkGraph(GRAPH_QUERY, { id });
  const body = await res.json();
  if (body.errors?.length) console.warn('teamwork graph:', [...new Set(body.errors.map((e) => e.message))].join(' | ').slice(0, 300));
  const d = body.data ?? {};
  return {
    ok: !body.errors?.length,
    groups: [
      { label: 'Pull requests', links: nodes(d.prs).map((n) => ({ title: n.displayId ? `${n.displayId}  ${n.title}` : n.title, url: n.url })) },
      { label: 'Goals', links: nodes(d.goals).map((n) => ({ title: n.key ? `${n.key}  ${n.name}` : n.name, url: n.url })) },
    ],
  };
}

export async function related(accountId, issueId, site) {
  const key = `related:v4:${accountId}:${issueId}`;
  const cached = await kvs.get(key);
  if (cached && Date.now() < cached.expires) return cached.groups;

  const safe = (p, fallback) => p.catch((e) => { console.error('related:', String(e)); return fallback; });
  const [jira, pages, graph] = await Promise.all([
    safe(fromJira(accountId, issueId, site), []),
    safe(confluencePages(accountId, issueId), []),
    safe(fromGraph(accountId, issueId), { ok: false, groups: [] }),
  ]);
  const groups = [...jira, ...pages, ...graph.groups]
    .map((g) => ({ ...g, links: g.links.filter((l) => l.url) }))
    .filter((g) => g.links.length);
  await kvs.set(key, { expires: Date.now() + (graph.ok ? CACHE_MS : RETRY_MS), groups });
  return groups;
}

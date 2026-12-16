import { kvs } from '@forge/kvs';

// Jira comment @mentions arrive as events (Jira search can't find them), so we record them
// per user and the feed reads them back. Only users with a connected device are recorded.
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;
const MAX = 30;

export const onMention = async (event) => {
  const author = event.comment?.author?.accountId;
  for (const accountId of event.mentionedAccountIds ?? []) {
    if (accountId === author) continue;
    const devices = await kvs.get(`devices:${accountId}`);
    if (!devices?.length) continue;
    const key = `jmentions:${accountId}`;
    const list = ((await kvs.get(key)) ?? []).filter((m) => m.commentId !== event.comment.id);
    list.unshift({
      commentId: event.comment.id,
      issueKey: event.issue.key,
      summary: event.issue.fields?.summary ?? '',
      updated: event.comment.updated,
    });
    await kvs.set(key, list.slice(0, MAX));
  }
};

export async function jiraMentions(accountId, site) {
  const cutoff = Date.now() - KEEP_MS;
  const list = ((await kvs.get(`jmentions:${accountId}`)) ?? []).filter((m) => Date.parse(m.updated) >= cutoff);
  return list.map((m) => ({
    id: `jmention:${m.commentId}:${m.updated}`,
    kind: 'jira-mention',
    reason: 'Mentioned in Jira',
    key: m.issueKey,
    summary: m.summary,
    updated: m.updated,
    url: site ? `${site}/browse/${m.issueKey}?focusedCommentId=${m.commentId}` : null,
  }));
}

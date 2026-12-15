import { kvs } from '@forge/kvs';
import { createHash, randomBytes } from 'node:crypto';

// Pairing tokens: only a SHA-256 hash is stored, keyed to the Jira user who created it.
// token:<hash> -> { accountId, label, created, lastSeen }
// devices:<accountId> -> [hash, ...]

export const hashToken = (t) => createHash('sha256').update(t).digest('hex');

export async function createToken(accountId, label) {
  const token = 'jrf_' + randomBytes(32).toString('base64url');
  const hash = hashToken(token);
  const now = new Date().toISOString();
  await kvs.set(`token:${hash}`, { accountId, label, created: now, lastSeen: null });
  const list = (await kvs.get(`devices:${accountId}`)) ?? [];
  await kvs.set(`devices:${accountId}`, [...list, hash]);
  return { token, id: hash.slice(0, 16) };
}

export async function listDevices(accountId) {
  const list = (await kvs.get(`devices:${accountId}`)) ?? [];
  const out = [];
  for (const hash of list) {
    const rec = await kvs.get(`token:${hash}`);
    if (rec) out.push({ id: hash.slice(0, 16), label: rec.label, created: rec.created, lastSeen: rec.lastSeen });
  }
  return out;
}

export async function revokeDevice(accountId, id) {
  const list = (await kvs.get(`devices:${accountId}`)) ?? [];
  const hash = list.find((h) => h.startsWith(id));
  if (!hash) return false;
  await kvs.delete(`token:${hash}`);
  await kvs.set(`devices:${accountId}`, list.filter((h) => h !== hash));
  return true;
}

// Returns the accountId for a valid token, or null. Updates lastSeen at most every 10 minutes.
export async function resolveToken(token) {
  if (typeof token !== 'string' || !token.startsWith('jrf_')) return null;
  const hash = hashToken(token);
  const rec = await kvs.get(`token:${hash}`);
  if (!rec) return null;
  const now = Date.now();
  if (!rec.lastSeen || now - Date.parse(rec.lastSeen) > 10 * 60 * 1000) {
    await kvs.set(`token:${hash}`, { ...rec, lastSeen: new Date(now).toISOString() });
  }
  return rec.accountId;
}

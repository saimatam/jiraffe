import api, { route, getAppContext } from '@forge/api';
import { kvs } from '@forge/kvs';
import { randomBytes, randomInt } from 'node:crypto';
import { hashToken, createToken } from './tokens.js';

// Device-style sign-in (like RFC 8628):
//  1. Tray POSTs ?op=start          -> { device_secret, user_code, verify_url, interval, expires_in }
//  2. User opens verify_url in Jira (normal Atlassian login), checks the code, clicks Approve.
//  3. Tray POSTs ?op=poll with Bearer device_secret until it gets { token }.
// Stored: pair:<hash(device_secret)> -> { userCode, label, status, accountId, expires }
//         code:<user_code>           -> hash(device_secret)

const TTL_MS = 10 * 60 * 1000;
const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789'; // no vowels or look-alikes

const newUserCode = () => {
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
};
export const normalizeCode = (c) => String(c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(.{4})(.{4})$/, '$1-$2');

async function siteUrl() {
  const res = await api.asApp().requestJira(route`/rest/api/3/serverInfo`);
  return res.ok ? (await res.json()).baseUrl : null;
}

export async function start(label) {
  const deviceSecret = 'jrd_' + randomBytes(32).toString('base64url');
  const hash = hashToken(deviceSecret);
  const userCode = newUserCode();
  await kvs.set(`pair:${hash}`, {
    userCode, label: String(label || 'Jiraffe tray').slice(0, 60), status: 'pending', accountId: null,
    expires: Date.now() + TTL_MS,
  });
  await kvs.set(`code:${userCode}`, hash);
  const { appAri, environmentAri } = getAppContext();
  const site = await siteUrl();
  const verify_url = `${site}/jira/apps/${appAri.appId}/${environmentAri.environmentId}?code=${userCode}`;
  return { device_secret: deviceSecret, user_code: userCode, verify_url, interval: 2, expires_in: TTL_MS / 1000 };
}

async function cleanup(hash, userCode) {
  await kvs.delete(`pair:${hash}`);
  if (userCode) await kvs.delete(`code:${userCode}`);
}

// Returns { status, token? }. status: pending | approved | denied | expired
export async function poll(deviceSecret) {
  if (typeof deviceSecret !== 'string' || !deviceSecret.startsWith('jrd_')) return { status: 'expired' };
  const hash = hashToken(deviceSecret);
  const p = await kvs.get(`pair:${hash}`);
  if (!p) return { status: 'expired' };
  if (Date.now() > p.expires) { await cleanup(hash, p.userCode); return { status: 'expired' }; }
  if (p.status === 'denied') { await cleanup(hash, p.userCode); return { status: 'denied' }; }
  if (p.status !== 'approved') return { status: 'pending' };
  await cleanup(hash, p.userCode); // single use
  const { token } = await createToken(p.accountId, p.label);
  return { status: 'approved', token };
}

async function pending(code) {
  const userCode = normalizeCode(code);
  const hash = await kvs.get(`code:${userCode}`);
  if (!hash) return null;
  const p = await kvs.get(`pair:${hash}`);
  if (!p || p.status !== 'pending' || Date.now() > p.expires) return null;
  return { hash, p, userCode };
}

export async function lookup(code) {
  const r = await pending(code);
  return r ? { userCode: r.userCode, label: r.p.label } : null;
}

export async function decide(code, accountId, approve) {
  const r = await pending(code);
  if (!r) return false;
  await kvs.set(`pair:${r.hash}`, { ...r.p, status: approve ? 'approved' : 'denied', accountId: approve ? accountId : null });
  return true;
}

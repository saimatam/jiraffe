import api, { route, getAppContext, webTrigger, fetch } from '@forge/api';
import { kvs } from '@forge/kvs';
import { randomBytes, randomInt } from 'node:crypto';
import { hashToken, createToken } from './tokens.js';

// Device-style sign-in that works across Jira sites (like RFC 8628).
//
// One installation acts as the *broker* (BROKER_URL, a forge variable naming its web trigger).
//  1. Tray POSTs broker ?op=start {label, site}  -> { device_secret, user_code, verify_url, ... }
//  2. The browser opens the Jiraffe page on the chosen site; the user logs in and approves.
//     That site's resolver creates a device token in its own storage and delivers
//     { feed, token } to the broker (?op=deliver).
//  3. Tray polls the broker (?op=poll) and receives { feed, token, site }.
// Broker storage: pair:<hash(device_secret)> -> { userCode, label, site, status, feed, token, expires }
//                 code:<user_code>           -> hash(device_secret)

const TTL_MS = 10 * 60 * 1000;
const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789';

const newUserCode = () => {
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
};
const normalizeCode = (c) => String(c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(.{4})(.{4})$/, '$1-$2');
export const normalizeSite = (s) => {
  const host = String(s ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!host) return null;
  const full = host.includes('.') ? host : `${host}.atlassian.net`;
  return /^[a-z0-9-]+\.(atlassian\.net|jira\.com|jira-dev\.com)$/.test(full) ? full : null;
};

async function siteUrl() {
  const res = await api.asApp().requestJira(route`/rest/api/3/serverInfo`);
  return res.ok ? (await res.json()).baseUrl : null;
}

// ---------------- broker side (web trigger) ----------------

async function pendingByCode(code) {
  const userCode = normalizeCode(code);
  const hash = await kvs.get(`code:${userCode}`);
  if (!hash) return null;
  const p = await kvs.get(`pair:${hash}`);
  if (!p || p.status !== 'pending' || Date.now() > p.expires) return null;
  return { hash, p, userCode };
}

async function cleanup(hash, userCode) {
  await kvs.delete(`pair:${hash}`);
  if (userCode) await kvs.delete(`code:${userCode}`);
}

export async function start(label, site) {
  const host = normalizeSite(site);
  if (!host) return { error: 'invalid site' };
  const deviceSecret = 'jrd_' + randomBytes(32).toString('base64url');
  const hash = hashToken(deviceSecret);
  const userCode = newUserCode();
  await kvs.set(`pair:${hash}`, {
    userCode, label: String(label || 'Jiraffe tray').slice(0, 60), site: host,
    status: 'pending', feed: null, token: null, expires: Date.now() + TTL_MS,
  });
  await kvs.set(`code:${userCode}`, hash);
  const { appAri, environmentAri } = getAppContext();
  const verify_url = `https://${host}/jira/apps/${appAri.appId}/${environmentAri.environmentId}?code=${userCode}`;
  return { device_secret: deviceSecret, user_code: userCode, verify_url, interval: 2, expires_in: TTL_MS / 1000 };
}

export async function poll(deviceSecret) {
  if (typeof deviceSecret !== 'string' || !deviceSecret.startsWith('jrd_')) return { status: 'expired' };
  const hash = hashToken(deviceSecret);
  const p = await kvs.get(`pair:${hash}`);
  if (!p) return { status: 'expired' };
  if (Date.now() > p.expires) { await cleanup(hash, p.userCode); return { status: 'expired' }; }
  if (p.status === 'denied') { await cleanup(hash, p.userCode); return { status: 'denied' }; }
  if (p.status !== 'approved') return { status: 'pending' };
  await cleanup(hash, p.userCode); // single use
  return { status: 'approved', feed: p.feed, token: p.token, site: `https://${p.site}` };
}

// Called by the approving site's resolver (possibly another installation).
export async function brokerOp(op, body) {
  const r = await pendingByCode(body?.code);
  if (!r) return { ok: false };
  if (normalizeSite(body?.site) !== r.p.site) return { ok: false, error: 'site mismatch' };
  if (op === 'lookup') return { ok: true, userCode: r.userCode, label: r.p.label };
  if (op === 'deny') {
    await kvs.set(`pair:${r.hash}`, { ...r.p, status: 'denied' });
    return { ok: true };
  }
  if (op === 'deliver') {
    if (typeof body.feed !== 'string' || !body.feed.startsWith('https://') || typeof body.token !== 'string') return { ok: false };
    await kvs.set(`pair:${r.hash}`, { ...r.p, status: 'approved', feed: body.feed, token: body.token });
    return { ok: true };
  }
  return { ok: false };
}

// ---------------- approving site (resolver) ----------------

// The address Jiraffe trays sign in through: the shared broker if one is configured,
// otherwise this installation's own web trigger.
export async function serverAddress() {
  return process.env.BROKER_URL || webTrigger.getUrl('attention-feed');
}

async function callBroker(op, body) {
  // No shared broker: this installation is its own broker, so call it directly.
  if (!process.env.BROKER_URL) return brokerOp(op, body);
  const res = await fetch(`${process.env.BROKER_URL}?op=${op}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.ok ? res.json() : { ok: false };
}

export async function lookup(code) {
  const r = await callBroker('lookup', { code, site: await siteUrl() });
  return r.ok ? { userCode: r.userCode, label: r.label } : null;
}

export async function decide(code, accountId, approve) {
  const site = await siteUrl();
  if (!approve) return (await callBroker('deny', { code, site })).ok;
  const info = await callBroker('lookup', { code, site });
  if (!info.ok) return false;
  const { token } = await createToken(accountId, info.label);
  const feed = await webTrigger.getUrl('attention-feed');
  return (await callBroker('deliver', { code, site, feed, token })).ok;
}

import Resolver from '@forge/resolver';
import { webTrigger } from '@forge/api';
import { createToken, listDevices, revokeDevice } from './tokens.js';

const resolver = new Resolver();

// The accountId always comes from the signed-in Jira session, never from the client.
resolver.define('listDevices', async ({ context }) => listDevices(context.accountId));

resolver.define('createPairing', async ({ payload, context }) => {
  const label = String(payload?.label || 'Jiraffe tray').slice(0, 60);
  const { token, id } = await createToken(context.accountId, label);
  const feed = await webTrigger.getUrl('attention-feed');
  // The pairing code bundles everything the tray app needs.
  const code = 'jiraffe:' + Buffer.from(JSON.stringify({ feed, token })).toString('base64url');
  return { code, id };
});

resolver.define('revokeDevice', async ({ payload, context }) =>
  revokeDevice(context.accountId, String(payload?.id ?? '')));

export const handler = resolver.getDefinitions();

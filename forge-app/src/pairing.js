import Resolver from '@forge/resolver';
import { listDevices, revokeDevice } from './tokens.js';
import { lookup, decide, serverAddress } from './signin.js';

const resolver = new Resolver();

// The accountId always comes from the signed-in Jira session, never from the client.
resolver.define('listDevices', async ({ context }) => listDevices(context.accountId));
resolver.define('lookupCode', async ({ payload }) => lookup(payload?.code));
resolver.define('approve', async ({ payload, context }) => decide(payload?.code, context.accountId, true));
resolver.define('deny', async ({ payload, context }) => decide(payload?.code, context.accountId, false));
resolver.define('revokeDevice', async ({ payload, context }) =>
  revokeDevice(context.accountId, String(payload?.id ?? '')));

resolver.define('serverAddress', async () => serverAddress());

export const handler = resolver.getDefinitions();

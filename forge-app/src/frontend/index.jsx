import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button, ButtonGroup, DynamicTable, Heading, SectionMessage, Stack, Text, Textfield, useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const fmt = (s) => (s ? new Date(s).toLocaleString() : 'Never');
const codeFromUrl = (loc) => {
  try { return new URL(loc).searchParams.get('code') || ''; } catch { return ''; }
};

const App = () => {
  const context = useProductContext();
  const [devices, setDevices] = useState(null);
  const [code, setCode] = useState('');
  const [request, setRequest] = useState(undefined); // undefined = not looked up, null = invalid
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = () => invoke('listDevices').then(setDevices);
  const check = async (c) => { setResult(null); setRequest(c ? await invoke('lookupCode', { code: c }) : undefined); };

  useEffect(() => { load(); }, []);
  useEffect(() => {
    const c = codeFromUrl(context?.extension?.location);
    if (c) { setCode(c); check(c); }
  }, [context]);

  const decide = async (approve) => {
    setBusy(true);
    try {
      const ok = await invoke(approve ? 'approve' : 'deny', { code });
      setResult(ok ? (approve ? 'approved' : 'denied') : 'expired');
      setRequest(undefined);
      await load();
    } finally { setBusy(false); }
  };
  const revoke = async (id) => { await invoke('revokeDevice', { id }); await load(); };

  return (
    <Stack space="space.300">
      <Heading as="h1">Jiraffe</Heading>

      {result === 'approved' && (
        <SectionMessage appearance="success" title="Jiraffe is signed in">
          <Text>You can close this tab. The giraffe in your menu bar will alert you when something needs your attention.</Text>
        </SectionMessage>
      )}
      {result === 'denied' && <SectionMessage appearance="warning" title="Sign-in request denied"><Text>Jiraffe was not connected.</Text></SectionMessage>}
      {result === 'expired' && <SectionMessage appearance="error" title="This sign-in request has expired"><Text>Choose Sign in in the Jiraffe menu to start again.</Text></SectionMessage>}

      {request && (
        <SectionMessage appearance="discovery" title={`Connect “${request.label}” to your Jira account?`}>
          <Stack space="space.150">
            <Text>Check that Jiraffe on your computer shows this code: {request.userCode}</Text>
            <Text>Only approve if you just chose Sign in in Jiraffe. It will be able to see the Jira issues you can see.</Text>
            <ButtonGroup>
              <Button appearance="primary" isDisabled={busy} onClick={() => decide(true)}>Approve</Button>
              <Button appearance="subtle" isDisabled={busy} onClick={() => decide(false)}>Deny</Button>
            </ButtonGroup>
          </Stack>
        </SectionMessage>
      )}
      {request === null && <SectionMessage appearance="error" title="Code not found or expired"><Text>Choose Sign in in the Jiraffe menu to get a new code.</Text></SectionMessage>}

      {!request && result !== 'approved' && (
        <Stack space="space.100">
          <Heading as="h2">Sign in Jiraffe</Heading>
          <Text>Choose Sign in in the Jiraffe menu. If this page didn't open with a code, type the code Jiraffe shows.</Text>
          <Textfield label="Code" placeholder="ABCD-EFGH" value={code} onChange={(e) => setCode(e.target.value)} />
          <Button isDisabled={!code} onClick={() => check(code)}>Continue</Button>
        </Stack>
      )}

      <Stack space="space.100">
        <Heading as="h2">Connected devices</Heading>
        <DynamicTable
          isLoading={devices === null}
          head={{ cells: [{ key: 'n', content: 'Device' }, { key: 'c', content: 'Connected' }, { key: 's', content: 'Last checked' }, { key: 'a', content: '' }] }}
          rows={(devices ?? []).map((d) => ({
            key: d.id,
            cells: [
              { key: 'n', content: d.label },
              { key: 'c', content: fmt(d.created) },
              { key: 's', content: fmt(d.lastSeen) },
              { key: 'a', content: <Button appearance="subtle" onClick={() => revoke(d.id)}>Disconnect</Button> },
            ],
          }))}
          emptyView={<Text>No devices connected yet.</Text>}
        />
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);

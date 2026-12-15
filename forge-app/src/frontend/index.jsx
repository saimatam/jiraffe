import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button, CodeBlock, DynamicTable, Heading, SectionMessage, Stack, Text, Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const fmt = (s) => (s ? new Date(s).toLocaleString() : 'Never');

const App = () => {
  const [devices, setDevices] = useState(null);
  const [label, setLabel] = useState('My Mac');
  const [pairing, setPairing] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = () => invoke('listDevices').then(setDevices);
  useEffect(() => { load(); }, []);

  const connect = async () => {
    setBusy(true);
    try { setPairing(await invoke('createPairing', { label })); await load(); }
    finally { setBusy(false); }
  };
  const revoke = async (id) => { await invoke('revokeDevice', { id }); await load(); };

  return (
    <Stack space="space.300">
      <Heading as="h1">Jiraffe</Heading>
      <Text>Connect the Jiraffe menu bar app to get alerts when something in Jira needs your attention. It only sees what you can see.</Text>

      <Stack space="space.100">
        <Heading as="h2">Connect a device</Heading>
        <Textfield label="Device name" value={label} onChange={(e) => setLabel(e.target.value)} />
        <Button appearance="primary" isDisabled={busy || !label} onClick={connect}>Create pairing code</Button>
      </Stack>

      {pairing && (
        <SectionMessage appearance="success" title="Copy this code, then choose “Sign in” in the Jiraffe menu">
          <Stack space="space.100">
            <CodeBlock text={pairing.code} language="text" shouldWrapLongLines />
            <Text>The code is shown only once. Treat it like a password.</Text>
          </Stack>
        </SectionMessage>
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

import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Box, Code, Heading, SectionMessage, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

// Jira admin page: shows the server address people paste into Jiraffe when they sign in.
const App = () => {
  const [address, setAddress] = useState(null);
  useEffect(() => { invoke('serverAddress').then(setAddress); }, []);
  return (
    <Stack space="space.200">
      <Heading size="medium">Jiraffe server address</Heading>
      <Text>Share this address with your team. Each person pastes it into Jiraffe on their Mac when they choose Sign in… after typing this site's name.</Text>
      <Box padding="space.150" backgroundColor="color.background.neutral">
        <Code>{address ?? 'Loading…'}</Code>
      </Box>
      <Text>Select the address and press ⌘C (Ctrl+C on Windows) to copy it.</Text>
      <SectionMessage appearance="information" title="If you reinstall Jiraffe">
        <Text>Reinstalling the app gives this site a new address. People then paste the new one into Server address in Jiraffe's Preferences, and sign in again.</Text>
      </SectionMessage>
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);

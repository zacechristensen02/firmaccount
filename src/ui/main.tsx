import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { LocalAppStore } from '../data/appStore';
import { remoteConfig } from '../data/supabase';
import { App } from './App';
import { RemoteGate } from './RemoteGate';
import './styles.css';

// Demo mode unless the build was explicitly configured for the database (see .env.example).
const cfg = remoteConfig();
createRoot(document.getElementById('root')!).render(
  <StrictMode>{cfg ? <RemoteGate cfg={cfg} /> : <App store={new LocalAppStore()} />}</StrictMode>,
);

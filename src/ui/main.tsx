import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { seedState } from '../domain/seed';
import { LocalStorageAdapter, Store } from '../domain/store';
import { App } from './App';
import './styles.css';

const adapter = new LocalStorageAdapter();
const store = new Store(adapter.load() ?? seedState(), adapter);
createRoot(document.getElementById('root')!).render(<StrictMode><App store={store} /></StrictMode>);

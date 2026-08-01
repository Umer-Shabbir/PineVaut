import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import App from './App';
import { watchDevicePreferences } from '@/lib/preferencesStore';
import './styles/fonts.css';
import './styles/tokens.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element not found');
}

/**
 * Keeps "match my device" honest for as long as the tab is open (DESIGN.md §4.10).
 *
 * Started here rather than from a component, and never torn down, because it is one subscription to three
 * facts for the whole app — the alternative is every screen listening to the same media queries. Importing the
 * store also applies the appearance this browser last showed, before React's first render, which is what stops
 * a dark-mode member seeing a light flash on every load.
 */
watchDevicePreferences();

createRoot(rootElement).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

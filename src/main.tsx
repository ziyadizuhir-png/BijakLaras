import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { errorKind, recordDiagnostic } from './diagnostics/log.ts';

recordDiagnostic('app.start');
window.addEventListener('error', (event) => {
  recordDiagnostic('app.error', { kind: errorKind(event.error), line: event.lineno, column: event.colno });
});
window.addEventListener('unhandledrejection', (event) => {
  recordDiagnostic('app.rejection', { kind: errorKind(event.reason) });
});
document.addEventListener('visibilitychange', () => {
  recordDiagnostic('app.visibility', { state: document.visibilityState });
});

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Elemen akar #root tidak ditemui.');
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

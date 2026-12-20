import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App.js';
import './index.css';
import 'tldraw/tldraw.css';

const rootElement = document.getElementById('root');
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </React.StrictMode>,
  );
}

// Register the service worker that backs the installed PWA.
//
// Registration only happens in a secure context (HTTPS, or localhost), so
// this is a no-op when the app is served over plain HTTP on a LAN address.
// The worker is registered from the site root so its scope covers the whole
// app, including the /board/:id routes.
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((error) => {
      console.warn('[OpenBoard] Service worker registration failed:', error);
    });
  });
}

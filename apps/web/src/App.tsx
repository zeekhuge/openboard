import React, { useEffect, useState } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Sidebar } from './components/Sidebar.js';
import { DashboardView } from './views/DashboardView.js';
import { BoardCanvasView } from './views/BoardCanvasView.js';
import { SettingsView } from './views/SettingsView.js';
import { DocsView } from './views/DocsView.js';
import { ToastProvider } from './components/ui/ToastContext.js';
import { useMediaQuery, MOBILE_QUERY } from './hooks/useMediaQuery.js';
import { IconMenu } from './components/icons/Icons.js';

export const App: React.FC = () => {
  const location = useLocation();
  const isBoardRoute = location.pathname.startsWith('/board/');

  // On narrow screens the sidebar becomes an off-canvas drawer behind a
  // top bar toggle; on wide screens it stays docked and the drawer state is
  // meaningless.
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const [navOpen, setNavOpen] = useState(false);

  // Growing past the breakpoint must not strand the sidebar off-canvas.
  useEffect(() => {
    if (!isMobile) {
      setNavOpen(false);
    }
  }, [isMobile]);

  // Any navigation closes the drawer — the destination is the new screen.
  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname, location.search]);

  // The board canvas runs full-bleed with its own toolbar, so it never
  // gets the shell chrome.
  const showDrawer = isMobile && !isBoardRoute;

  return (
    <ToastProvider>
      <div className={`app-layout ${isBoardRoute ? 'layout-board-mode' : ''}`}>
        {showDrawer && (
          <header className="mobile-topbar">
            <button
              id="btn-mobile-nav"
              type="button"
              className="mobile-nav-toggle"
              onClick={() => setNavOpen((open) => !open)}
              aria-label={navOpen ? 'Close navigation' : 'Open navigation'}
              aria-expanded={navOpen}
              aria-controls="app-sidebar"
            >
              <IconMenu size={18} />
            </button>
            <span className="mobile-topbar-title">OpenBoard</span>
          </header>
        )}

        {showDrawer && navOpen && (
          <div
            className="mobile-nav-scrim"
            role="presentation"
            onClick={() => setNavOpen(false)}
          />
        )}

        {!isBoardRoute && <Sidebar isOpen={showDrawer && navOpen} />}

        <main className={`app-main-content ${isBoardRoute ? 'app-main-fullscreen' : ''}`}>
          <Routes>
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<DashboardView />} />
            <Route path="/board/:id" element={<BoardCanvasView />} />
            <Route path="/docs" element={<DocsView />} />
            <Route path="/settings" element={<SettingsView />} />
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </main>
      </div>
    </ToastProvider>
  );
};

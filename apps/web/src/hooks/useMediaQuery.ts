import { useEffect, useState } from 'react';

/**
 * The breakpoint at which the app shell stops docking its sidebar and
 * switches to an off-canvas drawer.
 *
 * The drawer takes over when the viewport is narrow OR short: a phone held
 * in landscape is wide (844px) but only ~390px tall, so a docked sidebar
 * would both eat a quarter of the width and overflow vertically.
 *
 * This query MUST stay in step with the matching media query in
 * apps/web/src/index.css — the CSS decides where the drawer actually sits,
 * this decides where React starts rendering the toggle that opens it.
 */
export const MOBILE_QUERY = '(max-width: 900px), (max-height: 500px)';

/**
 * Subscribe to a CSS media query from React.
 *
 * The app shell switches between the fixed desktop sidebar and the
 * off-canvas mobile drawer based on the result, so the breakpoint lives in
 * exactly one place instead of being duplicated across components.
 *
 * The initial value is read synchronously so the first paint already has the
 * right layout — reading it in an effect would flash the desktop sidebar on
 * a phone before the drawer took over.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia(query).matches : false
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const handleChange = (event: MediaQueryListEvent) => setMatches(event.matches);

    // The query may have changed between the initial render and this effect.
    setMatches(mql.matches);
    mql.addEventListener('change', handleChange);
    return () => mql.removeEventListener('change', handleChange);
  }, [query]);

  return matches;
}

import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'pv-theme';

/**
 * Light is the default for everyone, on every machine. Dark is an explicit choice.
 *
 * The system preference is deliberately **not** consulted (DESIGN.md §6.2): the light mode is what
 * the design system is built around, and a member on a dark-preferring OS being dropped into the
 * secondary theme before they have expressed any opinion is the wrong first impression for a tool
 * whose job is to look orderly. `tokens.css` matches this — it carries no
 * `@media (prefers-color-scheme: dark)` block, so the CSS cannot disagree with this function.
 *
 * Dark remains first-class rather than an afterthought: it is fully designed (not inverted) and
 * meets AA in every pair, it is just reached by the toggle rather than by inference.
 */
function getStoredTheme(): ThemeMode | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : null;
  } catch {
    // Private-mode / disabled storage: fall back to the default rather than failing to render.
    return null;
  }
}

export function useTheme(): { theme: ThemeMode; toggleTheme: () => void } {
  const [theme, setTheme] = useState<ThemeMode>(() => getStoredTheme() ?? 'light');

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // The theme still applies for this session; it just won't be remembered.
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  return { theme, toggleTheme };
}

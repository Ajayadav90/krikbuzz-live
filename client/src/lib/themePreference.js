export const THEME_STORAGE_KEY = 'krikbuzz_theme';

export function loadTheme(storage) {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    return target?.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch { return 'light'; }
}

export function applyTheme(theme, root = typeof document !== 'undefined' ? document.documentElement : null) {
  if (root) root.dataset.theme = theme === 'dark' ? 'dark' : 'light';
}

export function saveTheme(theme, storage) {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    target?.setItem(THEME_STORAGE_KEY, theme === 'dark' ? 'dark' : 'light');
  } catch { /* theme still works when storage is blocked */ }
}

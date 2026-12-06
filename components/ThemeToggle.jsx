// asentum-explorer · Floating light/dark switch (bottom right).
// The class on <html> is set before paint by _document; this keeps it in
// sync, remembers the choice and follows the system until one is made.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import { Sun, Moon } from 'lucide-react';

const KEY = 'ex-theme';

function apply(theme) {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#1A1A1A' : '#FFFFFF');
}

export default function ThemeToggle() {
  const [theme, setTheme] = useState(null);

  useEffect(() => {
    setTheme(document.documentElement.classList.contains('dark') ? 'dark' : 'light');
    // Follow the system only while the person has not picked a side.
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e) => {
      let saved = null;
      try { saved = localStorage.getItem(KEY); } catch {}
      if (saved !== 'light' && saved !== 'dark') {
        const t = e.matches ? 'dark' : 'light';
        apply(t);
        setTheme(t);
      }
    };
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const choose = (t) => {
    apply(t);
    setTheme(t);
    try { localStorage.setItem(KEY, t); } catch {}
  };

  if (!theme) return null;

  return (
    <div
      className="ex-theme-toggle fixed bottom-5 right-5 md:bottom-6 md:right-6 z-[60] flex items-center gap-1 rounded-full p-1 shadow-[0_8px_28px_rgba(0,0,0,0.14)] backdrop-blur-md"
      role="radiogroup"
      aria-label="Colour theme"
    >
      {[
        ['light', Sun, 'Light'],
        ['dark', Moon, 'Dark'],
      ].map(([t, Icon, label]) => (
        <button
          key={t}
          type="button"
          role="radio"
          aria-checked={theme === t}
          aria-label={`${label} mode`}
          title={`${label} mode`}
          onClick={() => choose(t)}
          className={`ex-theme-btn flex h-9 w-9 items-center justify-center rounded-full transition-colors ${theme === t ? 'is-on' : ''}`}
        >
          <Icon className="h-[17px] w-[17px]" />
        </button>
      ))}
    </div>
  );
}

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { View } from '../types.ts';

const NAV: Array<{ id: View; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'live', label: 'Live' },
  { id: 'games', label: 'Games' },
  { id: 'film', label: 'Film' },
  { id: 'stats', label: 'Stats' },
  { id: 'roster', label: 'Roster' },
];

type FilmBar = { showing: boolean; toggle: () => void };

const FilmBarContext = createContext<{
  filmBar: FilmBar | null;
  setFilmBar: (bar: FilmBar | null) => void;
} | null>(null);

export function FilmBarProvider({ children }: { children: ReactNode }) {
  const [filmBar, setFilmBar] = useState<FilmBar | null>(null);
  const value = useMemo(() => ({ filmBar, setFilmBar }), [filmBar]);
  return <FilmBarContext.Provider value={value}>{children}</FilmBarContext.Provider>;
}

export function useFilmBar() {
  const value = useContext(FilmBarContext);
  if (!value) throw new Error('Film bar is missing');
  return value;
}

export function Shell({
  tone,
  view,
  teamName,
  hasLive,
  onNav,
  children,
}: {
  tone: 'running' | 'paused' | 'neutral';
  view: View;
  teamName: string;
  hasLive: boolean;
  onNav: (view: View) => void;
  children: ReactNode;
}) {
  const { filmBar } = useFilmBar();
  return (
    <div className={`app tone-${tone}`}>
      <header className="topbar">
        <div className="brand">
          <span className="mark">PJW</span>
          <div>
            <strong>Scorekeeper</strong>
            <small>{teamName}</small>
          </div>
        </div>
        {filmBar ? (
          <button type="button" className={filmBar.showing ? 'btn btn-green' : 'btn btn-ghost'} onClick={filmBar.toggle}>
            {filmBar.showing ? 'Hide film' : 'Play film'}
          </button>
        ) : null}
      </header>
      <main className="main">{children}</main>
      <nav className="nav">
        {NAV.map((item) => (
          <button
            key={item.id}
            type="button"
            className={view === item.id ? 'nav-btn on' : 'nav-btn'}
            aria-current={view === item.id ? 'page' : undefined}
            disabled={item.id === 'live' && !hasLive && view !== 'live'}
            onClick={() => onNav(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
    </div>
  );
}

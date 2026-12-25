import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { BoxScore } from '../components/BoxScore.tsx';
import { GoalieWindow } from '../components/GoalieWindow.tsx';
import { TimeNumber } from '../components/TimeNumber.tsx';
import { EventEditModal } from '../components/EventEdit.tsx';
import { FilmPlayer, type FilmPlayerHandle } from '../components/FilmPlayer.tsx';
import { Modal } from '../components/Modal.tsx';
import { PlayerGrid } from '../components/PlayerGrid.tsx';
import {
  INFRACTIONS,
  byNumber,
  formatClock,
  formatDurationLabel,
  formatGameStamp,
  formatVideo,
  ordinalPeriod,
  parseVideoClock,
  playerName,
  plusMinusFor,
  readPenaltyRemaining,
  readRemaining,
  situation,
  strengthLabel,
  youtubeId,
} from '../hockey.ts';
import { useApp } from '../store.tsx';
import type { ActivePenalty, Game, GameEvent, PenaltyKind, PenaltyLengths, Player, PlusMinus, ShotResult, Strength } from '../types.ts';

type GoalDraft = {
  step: 'scorer' | 'a1' | 'a2' | 'ice' | 'skip';
  scorerId: string | null;
  a1: string | null;
  a2: string | null;
  emptyNet: boolean;
  onIce: string[];
};

type OppGoalDraft = {
  step: 'info' | 'ice' | 'skip';
  oppNumber: string;
  emptyNet: boolean;
  onIce: string[];
};

type PenaltyDraft = {
  side: 'us' | 'opp';
  mode: 'box' | 'shot';
  playerId: string | null;
  bench: boolean;
  infraction: string;
  other: string;
  kind: PenaltyKind | 'double-minor';
  result: ShotResult;
};

type PenaltyEditDraft = {
  playerId: string | null;
  bench: boolean;
  infraction: string;
  other: string;
  kind: PenaltyKind;
  minutes: number;
  seconds: number;
};

type Wizard =
  | { type: 'shot' }
  | { type: 'goal'; draft: GoalDraft }
  | { type: 'opp-goal'; draft: OppGoalDraft }
  | { type: 'penalty'; draft: PenaltyDraft }
  | { type: 'penalty-edit'; penaltyId: string; side: 'us' | 'opp'; draft: PenaltyEditDraft }
  | { type: 'lengths' }
  | { type: 'event'; eventId: string }
  | { type: 'clock' }
  | { type: 'goalie' }
  | { type: 'period' }
  | { type: 'finish' };

function ClockDigits({ clock, filmTime }: { clock: Game['clock']; filmTime: RefObject<(() => number | null) | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const clockRef = useRef(clock);
  clockRef.current = clock;
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const draw = () => {
      const video = filmTime.current?.() ?? null;
      node.textContent = formatClock(readRemaining(clockRef.current, Date.now(), video));
    };
    if (!clock.running) {
      draw();
      return;
    }
    let frame = 0;
    const loop = () => {
      draw();
      frame = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(frame);
  }, [clock.running, clock.remainingMs, clock.anchorEpoch, clock.filmAnchorSeconds, clock.filmSeeking, filmTime]);
  return (
    <div className="clock-digits" ref={ref}>
      {formatClock(readRemaining(clock, Date.now()))}
    </div>
  );
}

function PenaltyTime({
  penalty,
  clock,
  filmTime,
}: {
  penalty: ActivePenalty;
  clock: Game['clock'];
  filmTime: RefObject<(() => number | null) | null>;
}) {
  const ref = useRef<HTMLElement>(null);
  const penaltyRef = useRef(penalty);
  const clockRef = useRef(clock);
  penaltyRef.current = penalty;
  clockRef.current = clock;
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const draw = () => {
      const video = filmTime.current?.() ?? null;
      node.textContent = formatClock(readPenaltyRemaining(penaltyRef.current, clockRef.current, Date.now(), video));
    };
    if (!clock.running) {
      draw();
      return;
    }
    let frame = 0;
    const loop = () => {
      draw();
      frame = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(frame);
  }, [clock.running, clock.anchorEpoch, clock.filmAnchorSeconds, clock.filmSeeking, penalty.id, penalty.remainingMs, filmTime]);
  return <b ref={ref}>{formatClock(readPenaltyRemaining(penalty, clock, Date.now()))}</b>;
}

function pmCopy(forUs: boolean, mode: PlusMinus, strength: Strength) {
  if (mode === 'none' && strength === 'PP') {
    return forUs
      ? 'Power-play goal. Plus/minus is not recorded on the power play.'
      : 'They scored on the power play. Plus/minus is not recorded while we are shorthanded.';
  }
  if (mode === 'plus' && strength === 'SH') return 'Shorthanded goal. Tap the skaters who were on the ice for the plus.';
  if (mode === 'plus') return 'Even strength. Tap the skaters who were on the ice for the plus.';
  if (mode === 'minus' && strength === 'SH') {
    return 'They scored shorthanded, into our power play. Tap our skaters who were on for the minus.';
  }
  if (mode === 'minus') return 'Even strength. Tap our skaters who were on the ice for the minus.';
  return 'Plus/minus does not apply to this goal.';
}

const SHEET_KEY = 'winterhawks-film-sheet';
const SHEET_MIN = 360;
const FILM_MIN = 280;
const SPLIT_GAP = 28;

function clampSheet(width: number, pageWidth: number) {
  const max = Math.max(SHEET_MIN, pageWidth - FILM_MIN - SPLIT_GAP);
  return Math.round(Math.min(max, Math.max(SHEET_MIN, width)));
}

function fitSheet(page: HTMLElement) {
  const frame = page.querySelector('.player-frame');
  const height = frame?.getBoundingClientRect().height ?? 0;
  const pageWidth = page.clientWidth;
  if (height < 80) return clampSheet(420, pageWidth);
  return clampSheet(pageWidth - height * (16 / 9) - SPLIT_GAP, pageWidth);
}

function savedSheetWidth() {
  try {
    const saved = Number(localStorage.getItem(SHEET_KEY));
    if (Number.isFinite(saved) && saved >= SHEET_MIN) return saved;
  } catch {
    /* private mode */
  }
  return null;
}

export function Live() {
  const app = useApp();
  const game = app.state.games.find((item) => item.id === app.gameId && item.status === 'live');
  const [wizard, setWizard] = useState<Wizard | null>(null);
  const [tick, setTick] = useState(0);
  const [videoText, setVideoText] = useState('');
  const [showFilm, setShowFilm] = useState(false);
  const [link, setLink] = useState('');
  const [tap, setTap] = useState<string | null>(null);
  const [filmPauseAt, setFilmPauseAt] = useState<number | null>(null);
  const [returnId, setReturnId] = useState<string | null>(null);
  const [sheetWidth, setSheetWidth] = useState<number | null>(() => savedSheetWidth());
  const [splitDrag, setSplitDrag] = useState(false);
  const pageRef = useRef<HTMLDivElement>(null);
  const sheetCustom = useRef(savedSheetWidth() != null);
  const videoRef = useRef(videoText);
  videoRef.current = videoText;
  const playerRef = useRef<FilmPlayerHandle>(null);
  const filmTime = useRef<(() => number | null) | null>(null);
  filmTime.current = () => (showFilm ? playerRef.current?.time() ?? null : null);
  const stampRef = useRef<number | null>(null);
  const expireLock = useRef(false);
  const tapTimer = useRef<number | null>(null);
  const promptedPeriod = useRef<number | null>(null);

  useEffect(() => {
    setVideoText(game?.videoSeconds == null ? '' : formatVideo(game.videoSeconds));
    setLink(game?.youtubeUrl ?? '');
    setShowFilm(false);
    setWizard(null);
    setFilmPauseAt(null);
    setTap(null);
    setReturnId(null);
    promptedPeriod.current = null;
  }, [game?.id]);

  useEffect(() => () => {
    if (tapTimer.current != null) window.clearTimeout(tapTimer.current);
  }, []);

  useEffect(() => {
    if (!showFilm) return;
    const id = window.setInterval(() => {
      if (stampRef.current != null) return;
      const seconds = playerRef.current?.seconds();
      if (seconds == null) return;
      setVideoText(formatVideo(seconds));
    }, 500);
    return () => window.clearInterval(id);
  }, [showFilm, game?.youtubeUrl]);

  useEffect(() => {
    if (!game?.clock.running) {
      expireLock.current = false;
      return;
    }
    const id = window.setInterval(() => {
      if (!game.clock.running || expireLock.current) return;
      const time = playerRef.current?.time() ?? null;
      if (readRemaining(game.clock, Date.now(), time) > 0) return;
      expireLock.current = true;
      if (time != null && game.clock.filmAnchorSeconds != null) app.followFilm(game.id, time);
      app.expire(game.id);
    }, 200);
    return () => window.clearInterval(id);
  }, [game?.clock.running, game?.clock.anchorEpoch, game?.clock.filmAnchorSeconds, game?.id, app]);

  useEffect(() => {
    if (!game?.clock.running || game.scoring === 'live') return;
    if (!showFilm) {
      if (game.clock.filmAnchorSeconds != null) app.releaseFilm(game.id);
      return;
    }
    const id = window.setInterval(() => {
      const time = playerRef.current?.time();
      if (time == null) return;
      if (game.clock.filmAnchorSeconds == null) app.anchorFilm(game.id, time);
      else app.followFilm(game.id, time);
    }, 400);
    return () => window.clearInterval(id);
  }, [showFilm, game?.scoring, game?.clock.running, game?.clock.filmAnchorSeconds, game?.id, app]);

  useEffect(() => {
    if (!game?.clock.running) return;
    const id = window.setInterval(() => setTick((value) => value + 1), 250);
    return () => window.clearInterval(id);
  }, [game?.clock.running, game?.id]);

  useEffect(() => {
    if (!game) return;
    if (game.clock.running || game.clock.remainingMs > 0) {
      if (game.clock.remainingMs > 0 && promptedPeriod.current === game.clock.period) promptedPeriod.current = null;
      return;
    }
    if (game.clock.period >= 4 || promptedPeriod.current === game.clock.period) return;
    promptedPeriod.current = game.clock.period;
    setWizard({ type: 'period' });
  }, [game]);

  useLayoutEffect(() => {
    if (!showFilm) return;
    const page = pageRef.current;
    if (!page) return;
    const apply = () => {
      if (window.innerWidth <= 760) return;
      setSheetWidth((current) => {
        const next = sheetCustom.current && current != null
          ? clampSheet(current, page.clientWidth)
          : fitSheet(page);
        return current === next ? current : next;
      });
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(page);
    const frame = page.querySelector('.player-frame');
    if (frame) observer.observe(frame);
    return () => observer.disconnect();
  }, [showFilm, game?.youtubeUrl]);

  const roster = app.state.roster;
  const dressed = useMemo(() => {
    if (!game) return [];
    return roster.filter((player) => game.dressedIds.includes(player.id)).sort(byNumber);
  }, [game, roster]);
  const skaters = dressed.filter((player) => player.position !== 'G');

  if (!game) {
    return (
      <div className="page">
        <p className="empty card">No live game. Create one from home, or resume an unfinished game.</p>
        <button type="button" className="btn btn-green" onClick={() => app.open('home')}>
          Home
        </button>
      </div>
    );
  }

  const filmId = youtubeId(game.youtubeUrl);
  const liveMode = game.scoring === 'live';
  const now = Date.now() + tick * 0;
  const filmSample = showFilm ? playerRef.current?.time() ?? null : null;
  const sit = situation(game.penalties, game.clock, now, filmSample);
  const remaining = readRemaining(game.clock, now, filmSample);
  const periodOver = !game.clock.running && remaining <= 0;
  const inBox = new Set(sit.penalties.filter((penalty) => penalty.side === 'us' && penalty.playerId).map((penalty) => penalty.playerId as string));
  const ourMode = plusMinusFor(true, sit.ourStrength, false);
  const theirMode = plusMinusFor(false, sit.theirStrength, false);

  function readPlayhead() {
    if (showFilm) {
      const seconds = playerRef.current?.seconds();
      if (seconds != null) return seconds;
    }
    const text = videoRef.current.trim();
    if (!text) return null;
    const parsed = parseVideoClock(text);
    return parsed == null ? game!.videoSeconds : parsed;
  }

  function videoNow() {
    return stampRef.current != null ? stampRef.current : readPlayhead();
  }

  function holdStamp() {
    stampRef.current = readPlayhead();
  }

  function flash(id: string) {
    setTap(id);
    if (tapTimer.current != null) window.clearTimeout(tapTimer.current);
    tapTimer.current = window.setTimeout(() => {
      setTap(null);
      tapTimer.current = null;
    }, 240);
  }

  function rememberFilmPause() {
    const at = playerRef.current?.time() ?? readPlayhead();
    if (at != null) setFilmPauseAt(at);
  }

  function syncFilm() {
    if (!showFilm || !game!.clock.running || game!.clock.filmAnchorSeconds == null) return;
    const time = playerRef.current?.time();
    if (time == null) return;
    app.followFilm(game!.id, time);
  }

  function begin(next: Wizard) {
    if (next.type === 'goal' || next.type === 'opp-goal' || next.type === 'penalty') holdStamp();
    syncFilm();
    app.pause(game!.id);
    setWizard(next);
  }

  function close() {
    stampRef.current = null;
    setWizard(null);
  }

  function rememberSheet(width: number) {
    sheetCustom.current = true;
    setSheetWidth(width);
    try {
      localStorage.setItem(SHEET_KEY, String(width));
    } catch {
      /* private mode */
    }
  }

  function startSplit(event: React.PointerEvent<HTMLDivElement>) {
    const page = pageRef.current;
    if (event.button !== 0 || !page) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sheetWidth ?? page.querySelector('.live-sheet')?.getBoundingClientRect().width ?? 420;
    setSplitDrag(true);
    document.body.classList.add('film-splitting');
    const move = (next: PointerEvent) => {
      rememberSheet(clampSheet(startWidth - (next.clientX - startX), page.clientWidth));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('film-splitting');
      setSplitDrag(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function resetSplit() {
    const page = pageRef.current;
    if (!page) return;
    sheetCustom.current = false;
    try {
      localStorage.removeItem(SHEET_KEY);
    } catch {
      /* private mode */
    }
    setSheetWidth(fitSheet(page));
  }

  function nudgeFilm(delta: number) {
    const precise = showFilm ? playerRef.current?.time() : null;
    const current = precise ?? readPlayhead() ?? 0;
    const next = app.shiftPlay(game!.id, delta * 1000, current, precise != null);
    if (precise != null) playerRef.current?.seek(next);
    setVideoText(formatVideo(next));
  }

  function restoreTo(event: GameEvent) {
    app.returnTo(game!.id, event.id);
    if (event.videoSeconds != null) playerRef.current?.seek(event.videoSeconds);
    setVideoText(event.videoSeconds == null ? '' : formatVideo(event.videoSeconds));
    setFilmPauseAt(null);
    setReturnId(null);
  }

  function penaltyLabel(penalty: ActivePenalty) {
    if (penalty.side === 'opp') return penalty.infraction;
    if (!penalty.playerId) return `Bench · ${penalty.infraction}`;
    const player = roster.find((item) => item.id === penalty.playerId) ?? game!.playerSnapshots[penalty.playerId];
    const name = player ? `#${player.number} ${player.last}` : 'Player';
    return `${name} · ${penalty.infraction}`;
  }

  function openPenalty(penalty: ActivePenalty) {
    const ms = readPenaltyRemaining(penalty, game!.clock, Date.now());
    const total = ms === 0 ? 0 : Math.ceil(ms / 1000);
    const known = (INFRACTIONS as readonly string[]).includes(penalty.infraction);
    setWizard({
      type: 'penalty-edit',
      penaltyId: penalty.id,
      side: penalty.side,
      draft: {
        playerId: penalty.playerId,
        bench: penalty.side === 'us' && !penalty.playerId,
        infraction: known ? penalty.infraction : 'Other',
        other: known ? '' : penalty.infraction,
        kind: penalty.kind,
        minutes: Math.floor(total / 60),
        seconds: total % 60,
      },
    });
  }

  const last = game.events[game.events.length - 1];
  const returnEvent = returnId ? (game.events.find((event) => event.id === returnId) ?? null) : null;

  return (
    <div
      ref={pageRef}
      className={`page live-page${showFilm ? ' with-film' : ''}`}
      style={showFilm && sheetWidth != null ? ({ '--sheet-width': `${sheetWidth}px` } as CSSProperties) : undefined}
    >
      {liveMode ? null : <section className={showFilm ? 'film-stage' : 'card film-dock'}>
        <div className="spread">
          <h2>Film</h2>
          <button
            type="button"
            className={showFilm ? 'btn btn-green' : 'btn btn-ghost'}
            onClick={() => {
              if (showFilm) {
                const time = playerRef.current?.time();
                if (time != null && game.clock.running) app.followFilm(game.id, time);
                if (game.clock.filmAnchorSeconds != null) app.releaseFilm(game.id);
              }
              setShowFilm((on) => !on);
            }}
          >
            {showFilm ? 'Hide film' : 'Play film here'}
          </button>
        </div>
        {showFilm ? (
          <>
            <div className="film-link-row">
              <input
                value={link}
                aria-label="YouTube link"
                placeholder="https://www.youtube.com/watch?v=…"
                onChange={(event) => setLink(event.target.value)}
              />
              <button type="button" className="btn btn-ghost" onClick={() => app.editYoutube(game.id, link)}>
                Save link
              </button>
            </div>
            {filmId ? (
              <>
                <FilmPlayer
                  key={filmId}
                  ref={playerRef}
                  videoId={filmId}
                  start={game.videoSeconds ?? 0}
                  onPause={() => {
                    if (game.clock.filmSeeking) return;
                    rememberFilmPause();
                    const time = playerRef.current?.time();
                    if (time != null && game.clock.running) app.followFilm(game.id, time);
                    if (game.clock.running) app.pause(game.id);
                  }}
                />
                <p className="muted">Pausing the film stops the clock. Start clock plays it.</p>
              </>
            ) : (
              <p className="muted">Save a YouTube link and the film plays here.</p>
            )}
          </>
        ) : (
          <p className="muted">Watch the uploaded film on this page. Each tag saves the moment you tap it.</p>
        )}
      </section>}

      {showFilm ? (
        <div
          className={`film-split${splitDrag ? ' dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize film and scoring"
          aria-valuemin={SHEET_MIN}
          aria-valuenow={sheetWidth ?? undefined}
          tabIndex={0}
          onPointerDown={startSplit}
          onDoubleClick={resetSplit}
          onKeyDown={(event) => {
            const page = pageRef.current;
            if (!page || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
            event.preventDefault();
            const delta = event.key === 'ArrowLeft' ? 24 : -24;
            rememberSheet(clampSheet((sheetWidth ?? 420) + delta, page.clientWidth));
          }}
        />
      ) : null}

      <div className="live-sheet">
      <div className="live-head">
        <div>
          <p className="kicker">
            {liveMode ? 'Live' : 'Film'} · {game.homeAway === 'home' ? 'Home' : 'Away'} · {formatDateSafe(game.date)}
          </p>
          <h1>{game.opponent}</h1>
        </div>
        {liveMode ? null : (
          <div className="film-skip">
            <button type="button" className="btn btn-ghost" onClick={() => nudgeFilm(-10)}>
              Back 10s
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => nudgeFilm(10)}>
              Forward 10s
            </button>
          </div>
        )}
      </div>
      <section className="scoreboard">
        <div className="score-side us">
          <span>Us</span>
          <strong>{game.scoreUs}</strong>
          <small>SOG {game.sogUs}</small>
        </div>
        <div className="clock-block">
          <div className="clock-top">
            <span className={game.clock.running ? 'status-pill run' : 'status-pill pause'}>
              {game.clock.running ? 'Running' : 'Paused'}
            </span>
            <span>{ordinalPeriod(game.clock.period)}</span>
            <span>{strengthLabel(sit.man)}</span>
          </div>
          <ClockDigits clock={game.clock} filmTime={filmTime} />
          <button
            type="button"
            className={game.clock.running ? 'clock-btn run' : 'clock-btn pause'}
            disabled={periodOver}
            onClick={() => {
              if (game.clock.running) {
                syncFilm();
                app.pause(game.id);
              } else {
                setFilmPauseAt(null);
                app.start(game.id);
                if (!liveMode && showFilm && filmId) {
                  const time = playerRef.current?.time();
                  if (time != null) app.anchorFilm(game.id, time);
                  playerRef.current?.play();
                }
              }
            }}
          >
            {periodOver ? 'Period over' : game.clock.running ? 'Stop clock' : 'Start clock'}
          </button>
          {filmPauseAt != null && !game.clock.running ? (
            <p className="pause-mark">
              <span>Paused film at {formatVideo(filmPauseAt)}</span>
              {showFilm && filmId ? (
                <button type="button" onClick={() => playerRef.current?.seek(filmPauseAt)}>
                  Return
                </button>
              ) : null}
            </p>
          ) : null}
          <p className="clock-hint">Green means paused. The page goes dark while the clock is running.</p>
          <div className="clock-links">
            <button type="button" onClick={() => begin({ type: 'clock' })}>
              Set clock
            </button>
            <button type="button" onClick={() => app.advancePeriod(game.id)} disabled={game.clock.period >= 4}>
              {game.clock.period === 3 ? 'Overtime' : game.clock.period === 4 ? 'In overtime' : 'Next period'}
            </button>
          </div>
          {liveMode ? null : <label className="yt-line">
            <span>YouTube</span>
            <input
              value={videoText}
              placeholder="12:34"
              aria-label="YouTube time for the next tag"
              readOnly={showFilm}
              onChange={(event) => setVideoText(event.target.value)}
              onBlur={() => {
                if (!showFilm) app.stampVideo(game.id, videoNow());
              }}
            />
          </label>}
        </div>
        <div className="score-side opp">
          <span>Opp</span>
          <strong>{game.scoreOpp}</strong>
          <small>SOG {game.sogOpp}</small>
        </div>
      </section>

      <div className="live-grid">
        <div className="stack">
          <section className="penalty-board" aria-label="Penalties">
            <div className="pen-teams">
              {(['us', 'opp'] as const).map((side) => {
                const active = sit.penalties.filter((penalty) => penalty.side === side);
                const count = Math.max(3, active.length);
                return (
                  <div className="pen-row" key={side}>
                    <span className={side === 'us' ? 'pen-side us' : 'pen-side opp'}>{side === 'us' ? 'Us' : 'Opp'}</span>
                    <div className="pen-slots">
                      {Array.from({ length: count }, (_, index) => {
                        const live = active[index];
                        if (!live) {
                          return (
                            <span key={`${side}-empty-${index}`} className={`pen-slot empty ${side}`}>
                              <em>Empty</em>
                              <b>0:00</b>
                            </span>
                          );
                        }
                        const penalty = game.penalties.find((item) => item.id === live.id) ?? live;
                        return (
                          <button
                            key={penalty.id}
                            type="button"
                            className={`pen-slot ${side}`}
                            onClick={() => openPenalty(penalty)}
                          >
                            <em>{penaltyLabel(penalty)}</em>
                            <PenaltyTime penalty={penalty} clock={game.clock} filmTime={filmTime} />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            <button type="button" className="pen-lengths" onClick={() => setWizard({ type: 'lengths' })}>
              Lengths
              <small>
                {formatDurationLabel(game.penaltyLengthsMs.minor)} · {formatDurationLabel(game.penaltyLengthsMs.major)} ·{' '}
                {formatDurationLabel(game.penaltyLengthsMs.misconduct)}
              </small>
            </button>
          </section>

          <div className="actions">
            <button type="button" className="action our-shot" onClick={() => { holdStamp(); setWizard({ type: 'shot' }); }}>
              Our shot
              <small>Clock keeps running</small>
            </button>
            <button
              type="button"
              className={`action opp-shot${tap === 'opp-shot' ? ' tapped' : ''}`}
              onClick={() => {
                syncFilm();
                app.oppShot(game.id, videoNow());
                flash('opp-shot');
              }}
            >
              Opp shot
              <small>Clock keeps running</small>
            </button>
            <button
              type="button"
              className="action our-goal"
              onClick={() =>
                begin({
                  type: 'goal',
                  draft: { step: 'scorer', scorerId: null, a1: null, a2: null, emptyNet: false, onIce: [] },
                })
              }
            >
              Our goal
              <small>Pauses clock</small>
            </button>
            <button
              type="button"
              className="action opp-goal"
              onClick={() =>
                begin({
                  type: 'opp-goal',
                  draft: { step: 'info', oppNumber: '', emptyNet: !game.goalieId, onIce: [] },
                })
              }
            >
              Opp goal
              <small>Pauses clock</small>
            </button>
            <button
              type="button"
              className="action our-pen"
              onClick={() => begin({ type: 'penalty', draft: freshPenalty('us') })}
            >
              Our penalty
              <small>Pauses clock</small>
            </button>
            <button
              type="button"
              className="action opp-pen"
              onClick={() => begin({ type: 'penalty', draft: freshPenalty('opp') })}
            >
              Opp penalty
              <small>Pauses clock</small>
            </button>
            <button
              type="button"
              className={`action great${tap === 'great' ? ' tapped' : ''}`}
              onClick={() => {
                syncFilm();
                app.greatPlay(game.id, '', videoNow());
                flash('great');
              }}
            >
              Great play
              <small>Stamps the time</small>
            </button>
            <button
              type="button"
              className={`action box${tap === 'box' ? ' tapped' : ''}`}
              onClick={() => {
                document.getElementById('box-score')?.scrollIntoView({ behavior: 'smooth' });
                flash('box');
              }}
            >
              Box score
              <small>Clock keeps running</small>
            </button>
            <button type="button" className="action goalie" onClick={() => setWizard({ type: 'goalie' })}>
              Goalie
              <small>{goalieLabel(roster, game.goalieId)}</small>
            </button>
          </div>
        </div>

        <aside className="card log-card">
          <div className="spread">
            <h2>Events</h2>
            <button type="button" className="btn btn-ghost" disabled={!last} onClick={() => app.undoLast(game.id)}>
              Undo
            </button>
          </div>
          <div className="log-scroll">
            {game.events.length === 0 ? <p className="empty">No events yet.</p> : null}
            <ol className="log">
              {[...game.events].reverse().map((event) => (
                <li key={event.id}>
                  <button type="button" className="log-item" onClick={() => setWizard({ type: 'event', eventId: event.id })}>
                    <span>{formatGameStamp(event.period, event.clockMs)}</span>
                    <strong>{event.detail}</strong>
                  </button>
                  <button type="button" className="log-return" onClick={() => setReturnId(event.id)}>
                    Return
                  </button>
                </li>
              ))}
            </ol>
          </div>
          <button type="button" className="btn btn-danger" onClick={() => setWizard({ type: 'finish' })}>
            Finalize game
          </button>
        </aside>
      </div>

      <section id="box-score" className="card">
        <h2>Box score</h2>
        <BoxScore game={game} roster={roster} />
      </section>
      </div>

      {wizard?.type === 'shot' ? (
        <Modal title="Our shot" subtitle="Clock keeps running." onClose={close} dock={showFilm && !liveMode}>
          <PlayerGrid players={skaters} onPick={(playerId) => { syncFilm(); app.ourShot(game.id, playerId, videoNow()); close(); }} />
        </Modal>
      ) : null}

      {wizard?.type === 'goal' ? (
        <GoalWindows
          game={game}
          skaters={skaters}
          draft={wizard.draft}
          mode={ourMode}
          strength={sit.ourStrength}
          expected={sit.man.our}
          inBox={inBox}
          dock={showFilm && !liveMode}
          onChange={(draft) => setWizard({ type: 'goal', draft })}
          onClose={close}
          onSave={(draft) => {
            if (!draft.scorerId) return;
            app.ourGoal(
              game.id,
              {
                scorerId: draft.scorerId,
                assist1Id: draft.a1,
                assist2Id: draft.a2,
                onIceIds: draft.onIce,
                emptyNet: draft.emptyNet,
              },
              videoNow(),
            );
            close();
          }}
        />
      ) : null}

      {wizard?.type === 'opp-goal' ? (
        <OppGoalWindows
          game={game}
          skaters={skaters}
          draft={wizard.draft}
          mode={theirMode}
          strength={sit.theirStrength}
          expected={sit.man.our}
          inBox={inBox}
          goalieName={goalieLabel(roster, game.goalieId)}
          dock={showFilm && !liveMode}
          onChange={(draft) => setWizard({ type: 'opp-goal', draft })}
          onClose={close}
          onSave={(draft) => {
            app.oppGoal(game.id, { oppNumber: draft.oppNumber, onIceIds: draft.onIce, emptyNet: draft.emptyNet }, videoNow());
            close();
          }}
        />
      ) : null}

      {wizard?.type === 'penalty' ? (
        <PenaltyWindow
          game={game}
          players={wizard.draft.side === 'us' ? dressed : []}
          draft={wizard.draft}
          dock={showFilm && !liveMode}
          onChange={(draft) => setWizard({ type: 'penalty', draft })}
          onClose={close}
          onSave={(draft) => {
            const infraction = draft.infraction === 'Other' ? draft.other.trim() || 'Other' : draft.infraction;
            if (draft.mode === 'shot') {
              if (draft.side === 'us') {
                if (!draft.playerId) return;
                app.ourPenaltyShot(game.id, { playerId: draft.playerId, result: draft.result }, videoNow());
              } else {
                app.oppPenaltyShot(game.id, { playerId: null, result: draft.result }, videoNow());
              }
            } else if (draft.side === 'us') {
              app.ourPenalty(
                game.id,
                { playerId: draft.bench ? null : draft.playerId, infraction, kind: draft.kind },
                videoNow(),
              );
            } else {
              app.oppPenalty(game.id, { playerId: null, infraction, kind: draft.kind }, videoNow());
            }
            close();
          }}
        />
      ) : null}

      {wizard?.type === 'penalty-edit' ? (
        <PenaltyEditWindow
          game={game}
          players={wizard.side === 'us' ? dressed : []}
          side={wizard.side}
          draft={wizard.draft}
          dock={showFilm && !liveMode}
          onChange={(draft) => setWizard({ type: 'penalty-edit', penaltyId: wizard.penaltyId, side: wizard.side, draft })}
          onClose={close}
          onSave={(draft) => {
            const infraction = draft.infraction === 'Other' ? draft.other.trim() || 'Other' : draft.infraction;
            app.editPenalty(game.id, wizard.penaltyId, {
              playerId: wizard.side === 'us' && !draft.bench ? draft.playerId : null,
              infraction,
              kind: draft.kind,
              remainingMs: (Math.max(0, draft.minutes) * 60 + Math.min(59, Math.max(0, draft.seconds))) * 1000,
            });
            close();
          }}
          onClear={() => {
            app.clearPenalty(game.id, wizard.penaltyId);
            close();
          }}
        />
      ) : null}

      {wizard?.type === 'event' ? (
        <EventEditor game={game} roster={roster} eventId={wizard.eventId} onClose={close} />
      ) : null}

      {returnEvent ? (
        <Modal
          title="Return to this tag?"
          subtitle={`${formatGameStamp(returnEvent.period, returnEvent.clockMs)} · ${returnEvent.detail}`}
          onClose={() => setReturnId(null)}
        >
          <p className="muted">
            The clock, the film, and the penalties go back to this tag.
            {last?.id === returnEvent.id ? '' : ' Tags after it are removed.'}
          </p>
          <button type="button" className="btn btn-green" onClick={() => restoreTo(returnEvent)}>
            Return
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setReturnId(null)}>
            Keep going
          </button>
        </Modal>
      ) : null}

      {wizard?.type === 'lengths' ? (
        <LengthsWindow
          game={game}
          onClose={close}
          onSave={(lengths) => {
            app.setLengths(game.id, lengths);
            close();
          }}
        />
      ) : null}

      {wizard?.type === 'clock' ? (
        <ClockWindow
          remainingMs={remaining}
          onClose={close}
          onSave={(ms) => {
            app.setRemaining(game.id, ms);
            close();
          }}
        />
      ) : null}

      {wizard?.type === 'goalie' ? (
        <GoalieWindow
          game={game}
          roster={roster}
          onClose={close}
          onSwitch={(goalieId) => {
            syncFilm();
            app.changeGoalie(game.id, goalieId, videoNow());
            close();
          }}
          onCorrect={(goalieId, periods) => {
            app.correctGoalie(game.id, goalieId, periods);
            close();
          }}
        />
      ) : null}

      {wizard?.type === 'period' ? (
        <Modal
          title={`${ordinalPeriod(game.clock.period)} period is over`}
          onClose={close}
        >
          <p>
            The clock is at 0:00. {game.clock.period === 3 ? 'Overtime' : 'Next period'} loads the{' '}
            {game.clock.period === 3 ? 'overtime' : `${ordinalPeriod(game.clock.period + 1)} period`} and leaves it paused
            until you hit Start clock.
          </p>
          <div className="row">
            <button
              type="button"
              className="btn btn-green"
              onClick={() => {
                app.advancePeriod(game.id);
                close();
              }}
            >
              {game.clock.period === 3 ? 'Overtime' : 'Next period'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={close}>
              Not yet
            </button>
          </div>
        </Modal>
      ) : null}

      {wizard?.type === 'finish' ? (
        <Modal title={`Finalize ${game.scoreUs}–${game.scoreOpp}?`} onClose={close}>
          <p>The clock stops and this game starts counting in the season stats.</p>
          <div className="row">
            <button
              type="button"
              className="btn btn-green"
              onClick={() => {
                app.finish(game.id);
                close();
                app.open('game', game.id);
              }}
            >
              Finalize game
            </button>
            <button type="button" className="btn btn-ghost" onClick={close}>
              Keep scoring
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function formatDateSafe(value: string) {
  const date = new Date(value.length === 10 ? `${value}T12:00:00` : value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function freshPenalty(side: 'us' | 'opp'): PenaltyDraft {
  return { side, mode: 'box', playerId: null, bench: false, infraction: 'Tripping', other: '', kind: 'minor', result: 'goal' };
}

function goalieLabel(roster: Player[], id: string | null) {
  const goalie = roster.find((player) => player.id === id);
  return goalie ? playerName(goalie) : 'Empty net';
}

function GoalWindows({
  game,
  skaters,
  draft,
  mode,
  strength,
  expected,
  inBox,
  dock,
  onChange,
  onClose,
  onSave,
}: {
  game: Game;
  skaters: Player[];
  draft: GoalDraft;
  mode: PlusMinus;
  strength: Strength;
  expected: number;
  inBox: Set<string>;
  dock: boolean;
  onChange: (draft: GoalDraft) => void;
  onClose: () => void;
  onSave: (draft: GoalDraft) => void;
}) {
  const scorer = skaters.find((player) => player.id === draft.scorerId);
  const badges = Object.fromEntries([...inBox].map((id) => [id, 'In the box']));
  const title =
    draft.step === 'scorer' ? 'Who scored?' : draft.step === 'a1' ? 'First assist' : draft.step === 'a2' ? 'Second assist' : mode === 'plus' ? 'Plus / minus' : 'Save goal';

  function afterAssists(next: GoalDraft) {
    if (mode === 'plus') {
      const preset = [next.scorerId, next.a1, next.a2].filter((id): id is string => id != null && !inBox.has(id));
      onChange({ ...next, step: 'ice', onIce: [...new Set(preset)] });
    } else {
      onChange({ ...next, step: 'skip', onIce: [] });
    }
  }

  return (
    <Modal title={title} subtitle={`${strengthLabelText(strength)} · clock stays paused.`} onClose={onClose} wide dock={dock}>
      {draft.step === 'scorer' ? (
        <>
          <label className="check">
            <input type="checkbox" checked={draft.emptyNet} onChange={(event) => onChange({ ...draft, emptyNet: event.target.checked })} />
            Empty net
          </label>
          <PlayerGrid players={skaters} onPick={(scorerId) => onChange({ ...draft, scorerId, step: 'a1' })} />
        </>
      ) : null}
      {draft.step === 'a1' ? (
        <>
          <p className="muted">{scorer ? playerName(scorer) : 'Goal'} · first assist, if there was one.</p>
          <button type="button" className="btn btn-ghost" onClick={() => afterAssists({ ...draft, a1: null, a2: null })}>
            Unassisted
          </button>
          <PlayerGrid
            players={skaters.filter((player) => player.id !== draft.scorerId)}
            onPick={(a1) => onChange({ ...draft, a1, step: 'a2' })}
          />
        </>
      ) : null}
      {draft.step === 'a2' ? (
        <>
          <p className="muted">Second assist, if there was one.</p>
          <button type="button" className="btn btn-ghost" onClick={() => afterAssists({ ...draft, a2: null })}>
            No second assist
          </button>
          <PlayerGrid
            players={skaters.filter((player) => player.id !== draft.scorerId && player.id !== draft.a1)}
            onPick={(a2) => afterAssists({ ...draft, a2 })}
          />
        </>
      ) : null}
      {draft.step === 'ice' ? (
        <>
          <p>{pmCopy(true, mode, strength)} Usually {expected} skaters. Goalies are not included.</p>
          <p className="muted">{draft.onIce.length} selected</p>
          <PlayerGrid
            players={skaters}
            selected={draft.onIce}
            badges={badges}
            onPick={(id) =>
              onChange({
                ...draft,
                onIce: draft.onIce.includes(id) ? draft.onIce.filter((item) => item !== id) : [...draft.onIce, id],
              })
            }
          />
          <button type="button" className="btn btn-green" onClick={() => onSave(draft)}>
            Save goal
          </button>
        </>
      ) : null}
      {draft.step === 'skip' ? (
        <>
          <p>{pmCopy(true, mode, strength)}</p>
          <button type="button" className="btn btn-green" onClick={() => onSave(draft)}>
            Save goal
          </button>
        </>
      ) : null}
      {draft.step !== 'scorer' ? (
        <button
          type="button"
          className="text-btn"
          onClick={() => onChange({ ...draft, step: draft.step === 'a1' ? 'scorer' : draft.step === 'a2' ? 'a1' : 'a2' })}
        >
          Back
        </button>
      ) : null}
      <p className="muted">Period {ordinalPeriod(game.clock.period)} · {formatClock(game.clock.remainingMs)}</p>
    </Modal>
  );
}

function strengthLabelText(strength: Strength) {
  if (strength === 'PP') return 'Power play';
  if (strength === 'SH') return 'Shorthanded';
  return 'Even strength';
}

function OppGoalWindows({
  skaters,
  draft,
  mode,
  strength,
  expected,
  inBox,
  goalieName,
  dock,
  onChange,
  onClose,
  onSave,
}: {
  game: Game;
  skaters: Player[];
  draft: OppGoalDraft;
  mode: PlusMinus;
  strength: Strength;
  expected: number;
  inBox: Set<string>;
  goalieName: string;
  dock: boolean;
  onChange: (draft: OppGoalDraft) => void;
  onClose: () => void;
  onSave: (draft: OppGoalDraft) => void;
}) {
  const badges = Object.fromEntries([...inBox].map((id) => [id, 'In the box']));
  return (
    <Modal
      title={draft.step === 'info' ? 'Opponent goal' : mode === 'minus' ? 'Plus / minus' : 'Save goal against'}
      subtitle="Clock stays paused."
      onClose={onClose}
      wide
      dock={dock}
    >
      {draft.step === 'info' ? (
        <>
          <label className="field">
            Opponent number, if you have it
            <input value={draft.oppNumber} onChange={(event) => onChange({ ...draft, oppNumber: event.target.value })} inputMode="numeric" />
          </label>
          <label className="check">
            <input type="checkbox" checked={draft.emptyNet} onChange={(event) => onChange({ ...draft, emptyNet: event.target.checked })} />
            Empty net — do not charge {goalieName}
          </label>
          <p className="muted">{strengthLabelText(strength)}.</p>
          <button
            type="button"
            className="btn btn-green"
            onClick={() => onChange({ ...draft, step: mode === 'minus' ? 'ice' : 'skip' })}
          >
            Continue
          </button>
        </>
      ) : null}
      {draft.step === 'ice' ? (
        <>
          <p>{pmCopy(false, mode, strength)} Usually {expected} skaters.</p>
          <p className="muted">{draft.onIce.length} selected</p>
          <PlayerGrid
            players={skaters}
            selected={draft.onIce}
            badges={badges}
            onPick={(id) =>
              onChange({
                ...draft,
                onIce: draft.onIce.includes(id) ? draft.onIce.filter((item) => item !== id) : [...draft.onIce, id],
              })
            }
          />
          <button type="button" className="btn btn-green" onClick={() => onSave(draft)}>
            Save goal against
          </button>
        </>
      ) : null}
      {draft.step === 'skip' ? (
        <>
          <p>{pmCopy(false, mode, strength)}</p>
          <button type="button" className="btn btn-green" onClick={() => onSave(draft)}>
            Save goal against
          </button>
        </>
      ) : null}
    </Modal>
  );
}

function PenaltyWindow({
  game,
  players,
  draft,
  dock,
  onChange,
  onClose,
  onSave,
}: {
  game: Game;
  players: Player[];
  draft: PenaltyDraft;
  dock: boolean;
  onChange: (draft: PenaltyDraft) => void;
  onClose: () => void;
  onSave: (draft: PenaltyDraft) => void;
}) {
  const lengths = game.penaltyLengthsMs;
  const needsPlayer = draft.side === 'us' && draft.mode === 'box' && !draft.bench && !draft.playerId;
  const needsShooter = draft.side === 'us' && draft.mode === 'shot' && !draft.playerId;
  return (
    <Modal title={draft.side === 'us' ? 'Our penalty' : 'Opponent penalty'} subtitle="Clock stays paused." onClose={onClose} wide dock={dock}>
      <div className="choice-row">
        <button type="button" className={draft.mode === 'box' ? 'choice on' : 'choice'} onClick={() => onChange({ ...draft, mode: 'box' })}>
          Penalty box
        </button>
        <button type="button" className={draft.mode === 'shot' ? 'choice on' : 'choice'} onClick={() => onChange({ ...draft, mode: 'shot' })}>
          Penalty shot
        </button>
      </div>
      {draft.mode === 'shot' ? (
        <>
          <p className="muted">A penalty shot does not put anyone in the box, and a goal does not change plus/minus.</p>
          {draft.side === 'us' ? (
            <PlayerGrid players={players.filter((player) => player.position !== 'G')} selected={draft.playerId ? [draft.playerId] : []} onPick={(playerId) => onChange({ ...draft, playerId })} />
          ) : (
            <p>Their penalty shot. {game.goalieId ? 'A goal is charged to the goalie in net.' : 'The net is empty.'}</p>
          )}
          <div className="choice-row">
            {(['goal', 'save', 'miss'] as const).map((result) => (
              <button key={result} type="button" className={draft.result === result ? 'choice on' : 'choice'} onClick={() => onChange({ ...draft, result })}>
                {result === 'goal' ? 'Goal' : result === 'save' ? 'Save' : 'Miss'}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          {draft.side === 'us' ? (
            <>
              <div className="choice-row">
                <button type="button" className={draft.bench ? 'choice on' : 'choice'} onClick={() => onChange({ ...draft, bench: true, playerId: null })}>
                  Bench
                </button>
              </div>
              <PlayerGrid
                players={players}
                selected={draft.playerId ? [draft.playerId] : []}
                onPick={(playerId) => onChange({ ...draft, playerId, bench: false })}
              />
            </>
          ) : null}
          <div className="picks compact">
            {INFRACTIONS.map((infraction) => (
              <button
                key={infraction}
                type="button"
                className={draft.infraction === infraction ? 'pick on' : 'pick'}
                onClick={() => onChange({ ...draft, infraction })}
              >
                <span>{infraction}</span>
              </button>
            ))}
          </div>
          {draft.infraction === 'Other' ? (
            <label className="field">
              Infraction
              <input value={draft.other} onChange={(event) => onChange({ ...draft, other: event.target.value })} />
            </label>
          ) : null}
          <div className="choice-row">
            <button type="button" className={draft.kind === 'minor' ? 'choice on' : 'choice'} onClick={() => onChange({ ...draft, kind: 'minor' })}>
              Minor {formatDurationLabel(lengths.minor)}
            </button>
            <button type="button" className={draft.kind === 'double-minor' ? 'choice on' : 'choice'} onClick={() => onChange({ ...draft, kind: 'double-minor' })}>
              Double minor
            </button>
            <button type="button" className={draft.kind === 'major' ? 'choice on' : 'choice'} onClick={() => onChange({ ...draft, kind: 'major' })}>
              Major {formatDurationLabel(lengths.major)}
            </button>
            <button type="button" className={draft.kind === 'misconduct' ? 'choice on' : 'choice'} onClick={() => onChange({ ...draft, kind: 'misconduct' })}>
              Misconduct {formatDurationLabel(lengths.misconduct)}
            </button>
          </div>
          {draft.kind === 'misconduct' ? <p className="muted">A misconduct does not change on-ice strength.</p> : null}
          {draft.kind === 'major' ? <p className="muted">A major stays on the clock when a goal is scored.</p> : null}
        </>
      )}
      <button type="button" className="btn btn-green" disabled={needsPlayer || needsShooter} onClick={() => onSave(draft)}>
        {draft.mode === 'shot' ? 'Save penalty shot' : 'Save penalty'}
      </button>
    </Modal>
  );
}

function EventEditor({
  game,
  roster,
  eventId,
  onClose,
}: {
  game: Game;
  roster: Player[];
  eventId: string;
  onClose: () => void;
}) {
  const app = useApp();
  const event = game.events.find((item) => item.id === eventId);
  if (!event) return null;
  return (
    <EventEditModal
      game={game}
      roster={roster}
      event={event}
      onClose={onClose}
      onSave={(edit) => {
        app.editEvent(game.id, eventId, edit);
        onClose();
      }}
      onRemove={() => {
        app.removeEvent(game.id, eventId);
        onClose();
      }}
    />
  );
}

function PenaltyEditWindow({
  game,
  players,
  side,
  draft,
  dock,
  onChange,
  onClose,
  onSave,
  onClear,
}: {
  game: Game;
  players: Player[];
  side: 'us' | 'opp';
  draft: PenaltyEditDraft;
  dock: boolean;
  onChange: (draft: PenaltyEditDraft) => void;
  onClose: () => void;
  onSave: (draft: PenaltyEditDraft) => void;
  onClear: () => void;
}) {
  const lengths = game.penaltyLengthsMs;
  const needsPlayer = side === 'us' && !draft.bench && !draft.playerId;
  return (
    <Modal title="Edit penalty" subtitle="The clock keeps running." onClose={onClose} wide dock={dock}>
      {side === 'us' ? (
        <>
          <div className="choice-row">
            <button type="button" className={draft.bench ? 'choice on' : 'choice'} onClick={() => onChange({ ...draft, bench: true, playerId: null })}>
              Bench
            </button>
          </div>
          <PlayerGrid
            players={players}
            selected={draft.playerId ? [draft.playerId] : []}
            onPick={(playerId) => onChange({ ...draft, playerId, bench: false })}
          />
        </>
      ) : (
        <p className="muted">Opponent penalty. Change the call or the time left.</p>
      )}
      <div className="picks compact">
        {INFRACTIONS.map((infraction) => (
          <button
            key={infraction}
            type="button"
            className={draft.infraction === infraction ? 'pick on' : 'pick'}
            onClick={() => onChange({ ...draft, infraction })}
          >
            <span>{infraction}</span>
          </button>
        ))}
      </div>
      {draft.infraction === 'Other' ? (
        <label className="field">
          Infraction
          <input value={draft.other} onChange={(event) => onChange({ ...draft, other: event.target.value })} />
        </label>
      ) : null}
      <div className="choice-row">
        {(['minor', 'major', 'misconduct'] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            className={draft.kind === kind ? 'choice on' : 'choice'}
            onClick={() => {
              const total = Math.round(lengths[kind] / 1000);
              onChange({ ...draft, kind, minutes: Math.floor(total / 60), seconds: total % 60 });
            }}
          >
            {kind === 'minor' ? 'Minor' : kind === 'major' ? 'Major' : 'Misconduct'} {formatDurationLabel(lengths[kind])}
          </button>
        ))}
      </div>
      <div className="pair">
        <label className="field">
          Minutes left
          <TimeNumber label="Minutes left" value={draft.minutes} onValue={(minutes) => onChange({ ...draft, minutes })} />
        </label>
        <label className="field">
          Seconds left
          <TimeNumber
            label="Seconds left"
            value={draft.seconds}
            max={59}
            maxDigits={2}
            onValue={(seconds) => onChange({ ...draft, seconds })}
          />
        </label>
      </div>
      {draft.kind === 'misconduct' ? <p className="muted">A misconduct does not change on-ice strength.</p> : null}
      <button type="button" className="btn btn-green" disabled={needsPlayer} onClick={() => onSave(draft)}>
        Save penalty
      </button>
      <button type="button" className="btn btn-danger" onClick={onClear}>
        Clear penalty
      </button>
    </Modal>
  );
}

function LengthsWindow({
  game,
  onClose,
  onSave,
}: {
  game: Game;
  onClose: () => void;
  onSave: (lengths: { periodLengthsMs: [number, number, number]; otLengthMs: number; penaltyLengthsMs: PenaltyLengths }) => void;
}) {
  const split = (ms: number) => {
    const total = Math.max(0, Math.round(ms / 1000));
    return { minutes: Math.floor(total / 60), seconds: total % 60 };
  };
  const [periods, setPeriods] = useState(game.periodLengthsMs.map(split) as Array<{ minutes: number; seconds: number }>);
  const [ot, setOt] = useState(split(game.otLengthMs));
  const [minor, setMinor] = useState(split(game.penaltyLengthsMs.minor));
  const [major, setMajor] = useState(split(game.penaltyLengthsMs.major));
  const [misconduct, setMisconduct] = useState(split(game.penaltyLengthsMs.misconduct));
  const pack = (part: { minutes: number; seconds: number }) =>
    (Math.max(0, part.minutes) * 60 + Math.min(59, Math.max(0, part.seconds))) * 1000;
  const row = (
    label: string,
    value: { minutes: number; seconds: number },
    setValue: (next: { minutes: number; seconds: number }) => void,
    current = false,
  ) => (
    <div className="length-line" key={label}>
      <span>
        {label}
        {current ? <small className="muted"> · now</small> : null}
      </span>
      <div className="length-time">
        <TimeNumber label={`${label} minutes`} value={value.minutes} onValue={(minutes) => setValue({ ...value, minutes })} />
        <span aria-hidden="true">:</span>
        <TimeNumber
          label={`${label} seconds`}
          value={value.seconds}
          max={59}
          maxDigits={2}
          onValue={(seconds) => setValue({ ...value, seconds })}
        />
      </div>
    </div>
  );
  return (
    <Modal title="Lengths" subtitle="The clock keeps running." onClose={onClose}>
      <p className="kicker">Periods</p>
      <p className="muted">
        The game clock and the stamps in that period move by the same amount. YouTube times stay put.
      </p>
      <div className="length-column">
        {(['1st Period', '2nd Period', '3rd Period'] as const).map((label, index) =>
          row(
            label,
            periods[index],
            (next) => {
              setPeriods((current) => current.map((item, i) => (i === index ? next : item)));
            },
            game.clock.period === index + 1,
          ),
        )}
        {row('Overtime', ot, setOt, game.clock.period === 4)}
      </div>
      <p className="kicker">Penalties</p>
      <p className="muted">
        These are the lengths for the next penalty. A penalty already on the clock that still uses the old length moves with the new time.
      </p>
      <div className="length-column">
        {row('Minor', minor, setMinor)}
        {row('Major', major, setMajor)}
        {row('Misconduct', misconduct, setMisconduct)}
      </div>
      <button
        type="button"
        className="btn btn-green"
        onClick={() =>
          onSave({
            periodLengthsMs: [pack(periods[0]), pack(periods[1]), pack(periods[2])],
            otLengthMs: pack(ot),
            penaltyLengthsMs: { minor: pack(minor), major: pack(major), misconduct: pack(misconduct) },
          })
        }
      >
        Save lengths
      </button>
    </Modal>
  );
}

function ClockWindow({ remainingMs, onClose, onSave }: { remainingMs: number; onClose: () => void; onSave: (ms: number) => void }) {
  const total = remainingMs === 0 ? 0 : Math.ceil(remainingMs / 1000);
  const [minutes, setMinutes] = useState(Math.floor(total / 60));
  const [seconds, setSeconds] = useState(total % 60);
  return (
    <Modal title="Set clock" subtitle="This corrects the game clock. It stays paused." onClose={onClose}>
      <div className="pair">
        <label className="field">
          Minutes
          <TimeNumber label="Minutes" value={minutes} onValue={setMinutes} />
        </label>
        <label className="field">
          Seconds
          <TimeNumber label="Seconds" value={seconds} max={59} maxDigits={2} onValue={setSeconds} />
        </label>
      </div>
      <button type="button" className="btn btn-green" onClick={() => onSave((minutes * 60 + Math.min(59, seconds)) * 1000)}>
        Set to {minutes}:{String(Math.min(59, Math.max(0, seconds))).padStart(2, '0')}
      </button>
    </Modal>
  );
}


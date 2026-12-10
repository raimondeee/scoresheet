import {
  clockElapsed,
  filmClockDeltaMs,
  formatClock,
  formatDurationLabel,
  formatGameStamp,
  gameElapsedMs,
  manpower,
  videoSecondsFromAnchor,
  minorToEnd,
  playerName,
  plusMinusFor,
  readPenaltyRemaining,
  readRemaining,
  strengthOf,
  uid,
} from './hockey.ts';
import type {
  ActivePenalty,
  BoardMark,
  AppState,
  BoxPenaltyInput,
  EventEdit,
  Game,
  GameEvent,
  GoalInput,
  NewGame,
  OppGoalInput,
  PenaltyEdit,
  PenaltyKind,
  PenaltyLengths,
  PenaltyShotInput,
  Player,
  PlayerSnapshot,
} from './types.ts';

function boardOf(game: Game, event: GameEvent, t: number): BoardMark {
  const freshIds = new Set(event.meta.penaltyIds ?? []);
  const elapsed = clockElapsed(game.clock, t);
  const goalieMs = { ...game.goalieMs };
  if (elapsed > 0 && game.goalieId) goalieMs[game.goalieId] = (goalieMs[game.goalieId] || 0) + elapsed;
  return {
    scoreUs: game.scoreUs,
    scoreOpp: game.scoreOpp,
    sogUs: game.sogUs,
    sogOpp: game.sogOpp,
    goalieId: game.goalieId,
    goalieMs,
    penalties: game.penalties
      .map((penalty) => ({
        ...penalty,
        remainingMs: freshIds.has(penalty.id) ? penalty.remainingMs : readPenaltyRemaining(penalty, game.clock, t),
      }))
      .filter((penalty) => penalty.remainingMs > 0),
  };
}

function append(game: Game, event: GameEvent, t: number): Game {
  const marked: GameEvent = { ...event, meta: { ...event.meta, board: boardOf(game, event, t) } };
  return { ...game, events: [...game.events, marked], updatedAt: new Date(t).toISOString() };
}

function stampEvent(
  game: Game,
  t: number,
  partial: Omit<GameEvent, 'id' | 'period' | 'clockMs' | 'at' | 'videoSeconds'>,
): GameEvent {
  return {
    id: uid('e'),
    period: game.clock.period,
    clockMs: readRemaining(game.clock, t),
    at: new Date(t).toISOString(),
    videoSeconds: game.videoSeconds,
    ...partial,
  };
}

function touch(game: Game, t: number, roster: Player[], ids: Array<string | null | undefined>): Game {
  const playerSnapshots: Record<string, PlayerSnapshot> = { ...game.playerSnapshots };
  for (const id of ids) {
    if (!id) continue;
    const player = roster.find((item) => item.id === id);
    if (!player) continue;
    playerSnapshots[id] = {
      number: player.number,
      first: player.first,
      last: player.last,
      position: player.position,
    };
  }
  return { ...game, updatedAt: new Date(t).toISOString(), playerSnapshots };
}

export function freeze(game: Game, t: number, keepRunning: boolean): Game {
  if (game.clock.running && game.clock.filmAnchorSeconds != null && game.clock.anchorRemainingMs != null) {
    const remaining = game.clock.anchorRemainingMs;
    const running = Boolean(keepRunning && remaining > 0);
    return {
      ...game,
      updatedAt: new Date(t).toISOString(),
      clock: {
        period: game.clock.period,
        running,
        remainingMs: remaining,
        anchorEpoch: running ? t : null,
        anchorRemainingMs: running ? remaining : null,
        filmAnchorSeconds: running ? game.clock.filmAnchorSeconds : null,
        filmSeeking: running ? Boolean(game.clock.filmSeeking) : false,
      },
    };
  }
  const runningBefore = game.clock.running && game.clock.anchorEpoch != null && game.clock.anchorRemainingMs != null;
  const dt = runningBefore ? Math.max(0, t - game.clock.anchorEpoch!) : 0;
  const baseRemaining = runningBefore ? game.clock.anchorRemainingMs! : game.clock.remainingMs;
  const remaining = Math.max(0, baseRemaining - dt);
  const running = Boolean(keepRunning && game.clock.running && remaining > 0);
  const penalties = game.penalties
    .map((penalty) => ({ ...penalty, remainingMs: Math.max(0, penalty.remainingMs - dt) }))
    .filter((penalty) => penalty.remainingMs > 0);
  const goalieMs = { ...game.goalieMs };
  if (dt > 0 && game.goalieId) goalieMs[game.goalieId] = (goalieMs[game.goalieId] || 0) + dt;
  return {
    ...game,
    updatedAt: new Date(t).toISOString(),
    clock: {
      period: game.clock.period,
      running,
      remainingMs: remaining,
      anchorEpoch: running ? t : null,
      anchorRemainingMs: running ? remaining : null,
      filmAnchorSeconds: null,
      filmSeeking: false,
    },
    penalties,
    goalieMs,
  };
}

export function startClock(game: Game, t: number): Game {
  if (game.status === 'final') return game;
  if (game.clock.running) return freeze(game, t, true);
  const paused = freeze(game, t, false);
  if (paused.clock.remainingMs <= 0) return paused;
  return {
    ...paused,
    clock: {
      ...paused.clock,
      running: true,
      anchorEpoch: t,
      anchorRemainingMs: paused.clock.remainingMs,
      filmAnchorSeconds: null,
      filmSeeking: false,
    },
  };
}

export function pauseClock(game: Game, t: number): Game {
  if (!game.clock.running) return game;
  return freeze(game, t, false);
}

export function createGame(roster: Player[], input: NewGame, t: number): Game {
  const id = uid('g');
  const createdAt = new Date(t).toISOString();
  const playerSnapshots: Record<string, PlayerSnapshot> = {};
  for (const playerId of input.dressedIds) {
    const player = roster.find((item) => item.id === playerId);
    if (!player) continue;
    playerSnapshots[player.id] = {
      number: player.number,
      first: player.first,
      last: player.last,
      position: player.position,
    };
  }
  return {
    id,
    opponent: input.opponent.trim(),
    date: input.date,
    homeAway: input.homeAway,
    youtubeUrl: input.scoring === 'live' ? '' : input.youtubeUrl.trim(),
    scoring: input.scoring === 'live' ? 'live' : 'film',
    status: 'live',
    createdAt,
    updatedAt: createdAt,
    finalizedAt: null,
    periodLengthsMs: input.periodLengthsMs,
    otLengthMs: input.otLengthMs,
    penaltyLengthsMs: input.penaltyLengthsMs,
    clock: {
      period: 1,
      running: false,
      remainingMs: input.periodLengthsMs[0],
      anchorEpoch: null,
      anchorRemainingMs: null,
    },
    starterGoalieId: input.goalieId,
    goalieId: input.goalieId,
    lastGoalieId: input.goalieId,
    goalieMs: {},
    dressedIds: [...input.dressedIds],
    playerSnapshots,
    scoreUs: 0,
    scoreOpp: 0,
    sogUs: 0,
    sogOpp: 0,
    penalties: [],
    events: [],
    videoSeconds: null,
  };
}

function findPlayer(roster: Player[], game: Game, id: string | null | undefined) {
  if (!id) return undefined;
  return roster.find((player) => player.id === id) ?? game.playerSnapshots[id];
}

export function addOurShot(game: Game, roster: Player[], playerId: string, t: number): Game {
  const player = findPlayer(roster, game, playerId);
  const next = touch(game, t, roster, [playerId]);
  const event = stampEvent(next, t, {
    type: 'SHOT',
    detail: `${playerName(player)} — On goal`,
    meta: { playerId },
  });
  return append({ ...next, sogUs: next.sogUs + 1 }, event, t);
}

export function addOppShot(game: Game, roster: Player[], t: number): Game {
  const goalie = findPlayer(roster, game, game.goalieId);
  const next = touch(game, t, roster, [game.goalieId]);
  const detail = goalie ? `Save — ${playerName(goalie)}` : 'Opp shot — empty net';
  const event = stampEvent(next, t, {
    type: 'OPP_SHOT',
    detail,
    meta: { goalieId: game.goalieId },
  });
  return append({ ...next, sogOpp: next.sogOpp + 1 }, event, t);
}

export function addOurGoal(game: Game, roster: Player[], input: GoalInput, t: number): Game {
  const man = manpower(game.penalties);
  const strength = strengthOf(man.our, man.opp);
  const plusMinus = plusMinusFor(true, strength, false);
  const onIceIds = plusMinus === 'plus' ? [...new Set(input.onIceIds)] : [];
  const ended = minorToEnd(game.penalties, 'opp', strength === 'PP');
  const penalties = ended ? game.penalties.filter((penalty) => penalty.id !== ended.id) : game.penalties;
  const scorer = findPlayer(roster, game, input.scorerId);
  const a1 = findPlayer(roster, game, input.assist1Id);
  const a2 = findPlayer(roster, game, input.assist2Id);
  const assistText = a1 ? `A: ${playerName(a1)}${a2 ? `, ${playerName(a2)}` : ''}` : 'Unassisted';
  const endedText = ended ? ' · minor ended' : '';
  const next = touch(game, t, roster, [input.scorerId, input.assist1Id, input.assist2Id, ...onIceIds, game.goalieId]);
  const event = stampEvent(next, t, {
    type: 'GOAL',
    detail: `${playerName(scorer)} — ${assistText} · ${strength}${endedText}`,
    meta: {
      scorerId: input.scorerId,
      assist1Id: input.assist1Id,
      assist2Id: input.assist2Id,
      onIceIds,
      strength,
      plusMinus,
      goalieId: game.goalieId,
      emptyNet: input.emptyNet,
      endedPenalty: ended,
    },
  });
  return append({ ...next, penalties, scoreUs: next.scoreUs + 1, sogUs: next.sogUs + 1 }, event, t);
}

export function addOppGoal(game: Game, roster: Player[], input: OppGoalInput, t: number): Game {
  const man = manpower(game.penalties);
  const strength = strengthOf(man.opp, man.our);
  const plusMinus = plusMinusFor(false, strength, false);
  const onIceIds = plusMinus === 'minus' ? [...new Set(input.onIceIds)] : [];
  const ended = minorToEnd(game.penalties, 'us', strength === 'PP');
  const penalties = ended ? game.penalties.filter((penalty) => penalty.id !== ended.id) : game.penalties;
  const emptyNet = input.emptyNet || !game.goalieId;
  const who = input.oppNumber.trim() ? `Opponent #${input.oppNumber.trim()}` : 'Opponent';
  const endedText = ended ? ' · minor ended' : '';
  const next = touch(game, t, roster, [...onIceIds, emptyNet ? null : game.goalieId]);
  const event = stampEvent(next, t, {
    type: 'OPP_GOAL',
    detail: `${who} · ${strength}${emptyNet ? ' · empty net' : ''}${endedText}`,
    meta: {
      oppNumber: input.oppNumber.trim(),
      onIceIds,
      strength,
      plusMinus,
      goalieId: emptyNet ? null : game.goalieId,
      emptyNet,
      endedPenalty: ended,
    },
  });
  return append({ ...next, penalties, scoreOpp: next.scoreOpp + 1, sogOpp: next.sogOpp + 1 }, event, t);
}

function penaltyLength(game: Game, kind: PenaltyKind) {
  return game.penaltyLengthsMs[kind];
}

function makePenalty(
  game: Game,
  side: 'us' | 'opp',
  playerId: string | null,
  infraction: string,
  kind: PenaltyKind,
): ActivePenalty {
  const durationMs = penaltyLength(game, kind);
  const affectsStrength = kind !== 'misconduct';
  return {
    id: uid('pen'),
    side,
    playerId,
    infraction,
    kind,
    durationMs,
    remainingMs: durationMs,
    affectsStrength,
    endsOnGoal: kind === 'minor',
  };
}

function addBoxedPenalty(
  game: Game,
  roster: Player[],
  side: 'us' | 'opp',
  input: BoxPenaltyInput,
  t: number,
): Game {
  const kinds: PenaltyKind[] = input.kind === 'double-minor' ? ['minor', 'minor'] : [input.kind];
  const created = kinds.map((kind) => makePenalty(game, side, input.playerId, input.infraction, kind));
  const before = manpower(game.penalties);
  const after = manpower([...game.penalties, ...created]);
  const openedPp = before.our <= before.opp && after.our > after.opp;
  const openedPk = before.our >= before.opp && after.our < after.opp;
  const player = findPlayer(roster, game, input.playerId);
  const who = side === 'opp' ? 'Opponent' : input.playerId ? playerName(player) : 'Bench';
  const lengthText =
    input.kind === 'double-minor'
      ? `${formatDurationLabel(game.penaltyLengthsMs.minor)} + ${formatDurationLabel(game.penaltyLengthsMs.minor)}`
      : formatDurationLabel(created[0].durationMs);
  const next = touch(game, t, roster, [input.playerId]);
  const event = stampEvent(next, t, {
    type: side === 'us' ? 'PENALTY' : 'OPP_PENALTY',
    detail: `${who} — ${input.infraction} (${lengthText})`,
    meta: {
      playerId: input.playerId,
      infraction: input.infraction,
      kind: input.kind,
      pimMs: created.reduce((sum, penalty) => sum + penalty.durationMs, 0),
      penaltyIds: created.map((penalty) => penalty.id),
      openedPp,
      openedPk,
    },
  });
  return append({ ...next, penalties: [...next.penalties, ...created] }, event, t);
}

export function addOurPenalty(game: Game, roster: Player[], input: BoxPenaltyInput, t: number) {
  return addBoxedPenalty(game, roster, 'us', input, t);
}

export function addOppPenalty(game: Game, roster: Player[], input: BoxPenaltyInput, t: number) {
  return addBoxedPenalty(game, roster, 'opp', input, t);
}

export function addOurPenaltyShot(game: Game, roster: Player[], input: PenaltyShotInput, t: number): Game {
  const player = findPlayer(roster, game, input.playerId);
  const next = touch(game, t, roster, [input.playerId]);
  const resultLabel = input.result === 'goal' ? 'Goal' : input.result === 'save' ? 'Save' : 'Miss';
  const counts = input.result === 'goal' || input.result === 'save';
  const event = stampEvent(next, t, {
    type: 'PENALTY_SHOT',
    detail: `Penalty shot — ${playerName(player)} — ${resultLabel}`,
    meta: { playerId: input.playerId, result: input.result, plusMinus: 'none', strength: 'EV' },
  });
  return append(
    {
      ...next,
      scoreUs: next.scoreUs + (input.result === 'goal' ? 1 : 0),
      sogUs: next.sogUs + (counts ? 1 : 0),
    },
    event,
    t,
  );
}

export function addOppPenaltyShot(game: Game, roster: Player[], input: PenaltyShotInput, t: number): Game {
  const goalie = findPlayer(roster, game, game.goalieId);
  const next = touch(game, t, roster, [game.goalieId]);
  const resultLabel = input.result === 'goal' ? 'Goal' : input.result === 'save' ? 'Save' : 'Miss';
  const counts = input.result === 'goal' || input.result === 'save';
  const goalieText = input.result === 'save' && goalie ? ` — ${playerName(goalie)}` : '';
  const event = stampEvent(next, t, {
    type: 'OPP_PENALTY_SHOT',
    detail: `Opp penalty shot — ${resultLabel}${goalieText}`,
    meta: {
      result: input.result,
      goalieId: counts && input.result !== 'miss' ? game.goalieId : game.goalieId,
      plusMinus: 'none',
      strength: 'EV',
      emptyNet: !game.goalieId,
    },
  });
  return append(
    {
      ...next,
      scoreOpp: next.scoreOpp + (input.result === 'goal' ? 1 : 0),
      sogOpp: next.sogOpp + (counts ? 1 : 0),
    },
    event,
    t,
  );
}

export function addGreatPlay(game: Game, note: string, t: number): Game {
  const clean = note.trim();
  const event = stampEvent(game, t, {
    type: 'GREAT_PLAY',
    detail: clean || 'Great play',
    meta: { note: clean },
  });
  return append(game, event, t);
}

export function switchGoalie(game: Game, roster: Player[], goalieId: string | null, t: number): Game {
  if (goalieId === game.goalieId) return game;
  const frozen = game.clock.running ? freeze(game, t, true) : game;
  const dressedIds =
    goalieId && !frozen.dressedIds.includes(goalieId) ? [...frozen.dressedIds, goalieId] : frozen.dressedIds;
  const nextGoalie = findPlayer(roster, frozen, goalieId);
  const next = touch({ ...frozen, dressedIds }, t, roster, [goalieId]);
  const event = stampEvent(next, t, {
    type: 'GOALIE',
    detail: nextGoalie ? `Goalie — ${playerName(nextGoalie)}` : 'Empty net',
    meta: { previousGoalieId: game.goalieId, nextGoalieId: goalieId },
  });
  return append({ ...next, goalieId, lastGoalieId: goalieId ?? next.lastGoalieId }, event, t);
}

type GoalieDrop = { period: number; goalieId: string | null; ms: number; eventIndex: number | null };

function periodLen(game: Game, period: number) {
  if (period >= 4) return game.otLengthMs;
  return game.periodLengthsMs[Math.min(2, Math.max(0, period - 1))] ?? 0;
}

/** Commit film time into the clock, penalties, and the goalie who is in. */
function commitFilm(game: Game, dt: number, videoSeconds: number, t: number): Game {
  const length = periodLen(game, game.clock.period);
  const base = game.clock.anchorRemainingMs ?? game.clock.remainingMs;
  const remaining = Math.min(length, Math.max(0, base - dt));
  const running = Boolean(game.clock.running && remaining > 0);
  const penalties = game.penalties
    .map((penalty) => ({
      ...penalty,
      remainingMs: Math.min(penalty.durationMs, Math.max(0, penalty.remainingMs - dt)),
    }))
    .filter((penalty) => penalty.remainingMs > 0);
  const goalieMs = { ...game.goalieMs };
  if (dt !== 0 && game.goalieId) {
    const next = Math.max(0, (goalieMs[game.goalieId] || 0) + dt);
    if (next) goalieMs[game.goalieId] = next;
    else delete goalieMs[game.goalieId];
  }
  return {
    ...game,
    updatedAt: new Date(t).toISOString(),
    penalties,
    goalieMs,
    clock: {
      period: game.clock.period,
      running,
      remainingMs: remaining,
      anchorEpoch: running ? t : null,
      anchorRemainingMs: running ? remaining : null,
      filmAnchorSeconds: running ? videoSeconds : null,
      filmSeeking: false,
    },
  };
}

/** Move the film and the game clock by the same amount. Positive delta counts the clock down. */
export function playStep(game: Game, deltaMs: number, videoSeconds: number, t: number, trackFilm = false): Game {
  let video = Math.max(0, videoSeconds);
  let base = game;
  if (game.clock.running && game.clock.filmAnchorSeconds != null && game.clock.anchorRemainingMs != null) {
    if (game.clock.filmSeeking) {
      video = game.clock.filmAnchorSeconds;
      base = {
        ...game,
        clock: {
          ...game.clock,
          anchorEpoch: t,
          remainingMs: game.clock.anchorRemainingMs,
          anchorRemainingMs: game.clock.anchorRemainingMs,
        },
      };
    } else {
      const dt = Math.round((video - game.clock.filmAnchorSeconds) * 1000);
      base = commitFilm(game, dt < -750 ? 0 : dt, video, t);
    }
  } else if (game.clock.running) {
    base = freeze(game, t, true);
  }
  const length = periodLen(base, base.clock.period);
  const remaining = base.clock.remainingMs;
  const videoMs = Math.max(0, Math.round(video * 1000));
  let applied = Math.round(deltaMs);
  if (applied > 0) applied = Math.min(applied, remaining);
  else applied = Math.max(applied, -(length - remaining), -videoMs);
  const nextRemaining = remaining - applied;
  const penalties = base.penalties
    .map((penalty) => ({
      ...penalty,
      remainingMs: Math.min(penalty.durationMs, Math.max(0, penalty.remainingMs - applied)),
    }))
    .filter((penalty) => penalty.remainingMs > 0);
  const goalieMs = { ...base.goalieMs };
  if (applied !== 0 && base.goalieId) {
    const next = Math.max(0, (goalieMs[base.goalieId] || 0) + applied);
    if (next) goalieMs[base.goalieId] = next;
    else delete goalieMs[base.goalieId];
  }
  const running = Boolean(base.clock.running && nextRemaining > 0);
  const nextVideo = Math.max(0, (videoMs + applied) / 1000);
  const track = Boolean(running && trackFilm);
  return {
    ...base,
    updatedAt: new Date(t).toISOString(),
    videoSeconds: nextVideo,
    penalties,
    goalieMs,
    clock: {
      period: base.clock.period,
      running,
      remainingMs: nextRemaining,
      anchorEpoch: running ? t : null,
      anchorRemainingMs: running ? nextRemaining : null,
      filmAnchorSeconds: track ? nextVideo : null,
      filmSeeking: track,
    },
  };
}

/** Catch the running clock up to the film playhead. A skip that has not landed does not count. */
export function followFilm(game: Game, videoSeconds: number, t: number): Game {
  const clock = game.clock;
  if (!clock.running || clock.filmAnchorSeconds == null || clock.anchorRemainingMs == null) return game;
  if (!Number.isFinite(videoSeconds)) return game;
  const video = Math.max(0, videoSeconds);
  const gapMs = Math.round((video - clock.filmAnchorSeconds) * 1000);
  if (clock.filmSeeking && gapMs > 750) {
    if (clock.anchorEpoch != null && t - clock.anchorEpoch < 250) return game;
    return {
      ...game,
      clock: { ...clock, anchorEpoch: t, remainingMs: clock.anchorRemainingMs },
    };
  }
  const dt = filmClockDeltaMs(clock, video);
  if (dt == null || (dt === 0 && !clock.filmSeeking)) return game;
  return commitFilm(game, dt, video, t);
}

/** Lock a running clock to the current playhead so the next seconds follow the film. */
export function anchorFilm(game: Game, videoSeconds: number, t: number): Game {
  if (!game.clock.running || !Number.isFinite(videoSeconds)) return game;
  const video = Math.max(0, videoSeconds);
  if (game.clock.filmAnchorSeconds != null) return followFilm(game, video, t);
  const frozen = freeze(game, t, true);
  if (!frozen.clock.running || frozen.clock.anchorRemainingMs == null) return frozen;
  return {
    ...frozen,
    updatedAt: new Date(t).toISOString(),
    clock: { ...frozen.clock, filmAnchorSeconds: video, filmSeeking: false, anchorEpoch: t },
  };
}

/** Leave the film clock and keep counting on the wall clock from the last committed time. */
export function releaseFilm(game: Game, t: number): Game {
  if (game.clock.filmAnchorSeconds == null && !game.clock.filmSeeking) return game;
  const remaining = game.clock.anchorRemainingMs ?? game.clock.remainingMs;
  const running = Boolean(game.clock.running && remaining > 0);
  return {
    ...game,
    updatedAt: new Date(t).toISOString(),
    clock: {
      period: game.clock.period,
      running,
      remainingMs: remaining,
      anchorEpoch: running ? t : null,
      anchorRemainingMs: running ? remaining : null,
      filmAnchorSeconds: null,
      filmSeeking: false,
    },
  };
}

/** Time the clock actually ran, split by the goalie who was in and the period it happened in. */
function collectGoalieDrops(game: Game): GoalieDrop[] {
  const drops: GoalieDrop[] = [];
  let period = 1;
  let remaining = periodLen(game, 1);
  let goalie = game.starterGoalieId;
  const note = (toRemaining: number, toPeriod: number, eventIndex: number | null) => {
    if (toPeriod === period && remaining > toRemaining) {
      drops.push({ period, goalieId: goalie, ms: remaining - toRemaining, eventIndex });
    }
    period = toPeriod;
    remaining = toRemaining;
  };
  game.events.forEach((event, index) => {
    if (event.type === 'CLOCK') {
      const prev = event.meta.previousRemainingMs;
      if (prev != null) note(prev, event.period, index);
      period = event.period;
      remaining = event.clockMs;
      return;
    }
    if (event.type === 'PERIOD') {
      const prevPeriod = event.meta.previousPeriod ?? period;
      const prevRemaining = event.meta.previousRemainingMs;
      if (prevRemaining != null) note(prevRemaining, prevPeriod, index);
      period = event.period;
      remaining = event.clockMs;
      return;
    }
    note(event.clockMs, event.period, index);
    if (event.type === 'GOALIE') goalie = event.meta.nextGoalieId ?? null;
  });
  if (game.clock.period === period && remaining > game.clock.remainingMs && goalie) {
    drops.push({ period, goalieId: goalie, ms: remaining - game.clock.remainingMs, eventIndex: null });
  }
  return drops;
}

function scaleGoalieDrops(drops: GoalieDrop[], goalieMs: Record<string, number>, fallbackPeriod: number): GoalieDrop[] {
  const grouped = new Map<string, GoalieDrop[]>();
  for (const drop of drops) {
    if (!drop.goalieId || drop.ms <= 0) continue;
    const list = grouped.get(drop.goalieId) ?? [];
    list.push(drop);
    grouped.set(drop.goalieId, list);
  }
  const scaled: GoalieDrop[] = [];
  for (const [id, actual] of Object.entries(goalieMs)) {
    if (actual <= 0) continue;
    const parts = grouped.get(id) ?? [];
    const face = parts.reduce((sum, drop) => sum + drop.ms, 0);
    if (face <= 0) {
      scaled.push({ period: fallbackPeriod, goalieId: id, ms: actual, eventIndex: null });
      continue;
    }
    let used = 0;
    parts.forEach((drop, index) => {
      const ms = index === parts.length - 1 ? actual - used : Math.min(actual - used, Math.round((drop.ms * actual) / face));
      used += ms;
      if (ms > 0) scaled.push({ ...drop, ms });
    });
  }
  return scaled;
}

export function goaliePeriodShares(game: Game) {
  const credits = new Map<number, Map<string, number>>();
  for (const drop of scaleGoalieDrops(collectGoalieDrops(game), game.goalieMs, game.clock.period)) {
    const bucket = credits.get(drop.period) ?? new Map<string, number>();
    const key = drop.goalieId ?? '';
    bucket.set(key, (bucket.get(key) || 0) + drop.ms);
    credits.set(drop.period, bucket);
  }
  const maxPeriod = Math.max(game.clock.period, ...game.events.map((event) => event.period), 1);
  const rows: { period: number; minutes: { goalieId: string | null; ms: number }[] }[] = [];
  for (let period = 1; period <= maxPeriod; period += 1) {
    const bucket = credits.get(period) ?? new Map<string, number>();
    rows.push({
      period,
      minutes: [...bucket.entries()]
        .filter(([, ms]) => ms > 0)
        .map(([key, ms]) => ({ goalieId: key || null, ms })),
    });
  }
  return rows;
}

function enteringGoalies(game: Game) {
  const starts = new Map<number, string | null>([[1, game.starterGoalieId]]);
  let goalie = game.starterGoalieId;
  let period = 1;
  for (const event of game.events) {
    if (event.period !== period) {
      if (!starts.has(event.period)) starts.set(event.period, goalie);
      period = event.period;
    }
    if (event.type === 'GOALIE') goalie = event.meta.nextGoalieId ?? null;
  }
  if (!starts.has(game.clock.period)) starts.set(game.clock.period, goalie);
  return starts;
}

function emptyNetDetail(detail: string, emptyNet: boolean) {
  const stripped = detail.replace(' · empty net', '');
  if (!emptyNet) return stripped;
  if (stripped.includes(' · minor ended')) return stripped.replace(' · minor ended', ' · empty net · minor ended');
  return `${stripped} · empty net`;
}

function recordedEmptyNet(event: GameEvent) {
  if (event.type === 'OPP_SHOT') return !event.meta.goalieId;
  if (event.type === 'OPP_GOAL' || event.type === 'OPP_PENALTY_SHOT') return Boolean(event.meta.emptyNet) || !event.meta.goalieId;
  return false;
}

function rewriteGoalieEvent(event: GameEvent, goalieId: string | null, name: string | null): GameEvent {
  if (event.type === 'OPP_SHOT') {
    return {
      ...event,
      detail: name ? `Save — ${name}` : 'Opp shot — empty net',
      meta: { ...event.meta, goalieId },
    };
  }
  if (event.type === 'OPP_GOAL') {
    const emptyNet = !goalieId;
    return {
      ...event,
      detail: emptyNetDetail(event.detail, emptyNet),
      meta: { ...event.meta, goalieId: emptyNet ? null : goalieId, emptyNet },
    };
  }
  if (event.type === 'OPP_PENALTY_SHOT') {
    const result = event.meta.result;
    const resultLabel = result === 'goal' ? 'Goal' : result === 'save' ? 'Save' : 'Miss';
    const goalieText = result === 'save' && name ? ` — ${name}` : '';
    return {
      ...event,
      detail: `Opp penalty shot — ${resultLabel}${goalieText}`,
      meta: { ...event.meta, goalieId, emptyNet: !goalieId },
    };
  }
  if (event.type === 'GOAL') {
    return { ...event, meta: { ...event.meta, goalieId } };
  }
  return event;
}

export function reassignGoalie(game: Game, roster: Player[], goalieId: string | null, periods: number[], t: number): Game {
  const selected = new Set(periods.filter((period) => period >= 1));
  if (!selected.size) return game;
  const frozen = game.clock.running ? freeze(game, t, true) : game;
  const name = goalieId ? playerName(findPlayer(roster, frozen, goalieId)) : null;
  const drops = scaleGoalieDrops(collectGoalieDrops(frozen), frozen.goalieMs, frozen.clock.period);
  const runningMs: Record<string, number> = {};
  const atEvent = new Map<number, Record<string, number>>();
  for (const drop of drops) {
    const receiver = selected.has(drop.period) ? goalieId : drop.goalieId;
    if (receiver && drop.ms > 0) runningMs[receiver] = (runningMs[receiver] || 0) + drop.ms;
    if (drop.eventIndex != null) atEvent.set(drop.eventIndex, { ...runningMs });
  }
  const starts = enteringGoalies(frozen);
  const starterGoalieId = selected.has(1) ? goalieId : frozen.starterGoalieId;
  let running = starterGoalieId;
  const events: GameEvent[] = [];
  const seen = new Set<number>();
  let lastMs: Record<string, number> = {};
  const openPeriod = (period: number, at: string) => {
    const desired = selected.has(period) ? goalieId : (starts.get(period) ?? running);
    if (period !== 1 && desired !== running) {
      events.push({
        id: uid('e'),
        type: 'GOALIE',
        period,
        clockMs: periodLen(frozen, period),
        at,
        videoSeconds: null,
        detail: desired ? `Goalie — ${playerName(findPlayer(roster, frozen, desired))}` : 'Empty net',
        meta: { previousGoalieId: running, nextGoalieId: desired },
      });
      running = desired;
    } else {
      running = desired;
    }
  };
  frozen.events.forEach((event, index) => {
    if (!seen.has(event.period)) {
      seen.add(event.period);
      openPeriod(event.period, event.at);
    }
    if (atEvent.has(index)) lastMs = atEvent.get(index)!;
    if (selected.has(event.period) && event.type === 'GOALIE') return;
    const keepEmpty = Boolean(goalieId) && recordedEmptyNet(event);
    let next = selected.has(event.period) && !keepEmpty ? rewriteGoalieEvent(event, goalieId, name) : event;
    if (!selected.has(event.period) && event.type === 'GOALIE') running = event.meta.nextGoalieId ?? null;
    if (next.meta.board) {
      next = {
        ...next,
        meta: { ...next.meta, board: { ...next.meta.board, goalieId: running, goalieMs: { ...lastMs } } },
      };
    }
    events.push(next);
  });
  if (!seen.has(frozen.clock.period)) openPeriod(frozen.clock.period, new Date(t).toISOString());
  const dressedIds =
    goalieId && !frozen.dressedIds.includes(goalieId) ? [...frozen.dressedIds, goalieId] : frozen.dressedIds;
  return touch(
    {
      ...frozen,
      dressedIds,
      events,
      starterGoalieId,
      goalieId: running,
      lastGoalieId: running ?? frozen.lastGoalieId,
      goalieMs: runningMs,
    },
    t,
    roster,
    [goalieId],
  );
}

export function setClock(game: Game, remainingMs: number, t: number): Game {
  const paused = pauseClock(game, t);
  const nextRemaining = Math.max(0, Math.round(remainingMs));
  if (nextRemaining === paused.clock.remainingMs) return paused;
  const event = stampEvent(paused, t, {
    type: 'CLOCK',
    detail: `Clock set to ${formatClock(nextRemaining)}`,
    meta: { previousRemainingMs: paused.clock.remainingMs },
  });
  event.clockMs = nextRemaining;
  return append(
    {
      ...paused,
      clock: { ...paused.clock, remainingMs: nextRemaining, running: false, anchorEpoch: null, anchorRemainingMs: null },
    },
    event,
    t,
  );
}

export function nextPeriod(game: Game, t: number): Game {
  const paused = pauseClock(game, t);
  if (paused.clock.period >= 4) return paused;
  const period = paused.clock.period + 1;
  const length = period <= 3 ? paused.periodLengthsMs[period - 1] : paused.otLengthMs;
  const event = stampEvent(
    { ...paused, clock: { ...paused.clock, period, remainingMs: length } },
    t,
    {
      type: 'PERIOD',
      detail: `${period === 4 ? 'Overtime' : `${['', '1st', '2nd', '3rd'][period]} period`} — ${formatClock(length)}`,
      meta: { previousPeriod: paused.clock.period, previousRemainingMs: paused.clock.remainingMs },
    },
  );
  event.period = period;
  event.clockMs = length;
  return append(
    {
      ...paused,
      clock: { period, running: false, remainingMs: length, anchorEpoch: null, anchorRemainingMs: null },
    },
    event,
    t,
  );
}

export function setVideoSeconds(game: Game, videoSeconds: number | null, t: number): Game {
  return { ...game, videoSeconds, updatedAt: new Date(t).toISOString() };
}

export function setEventVideo(game: Game, eventId: string, videoSeconds: number | null, t: number): Game {
  return {
    ...game,
    updatedAt: new Date(t).toISOString(),
    events: game.events.map((event) => (event.id === eventId ? { ...event, videoSeconds } : event)),
  };
}

export function alignFilm(
  game: Game,
  anchorEventId: string,
  anchorVideoSeconds: number,
  t: number,
  laterOnly = false,
): Game {
  const anchor = game.events.find((event) => event.id === anchorEventId);
  if (!anchor) return game;
  const video = Math.max(0, Math.round(anchorVideoSeconds));
  const anchorElapsed = gameElapsedMs(game, anchor.period, anchor.clockMs);
  const laterPins = laterOnly
    ? game.events
        .filter((event) => event.id !== anchor.id && event.meta.videoPinned)
        .map((event) => gameElapsedMs(game, event.period, event.clockMs))
        .filter((elapsed) => elapsed > anchorElapsed)
    : [];
  const stopAt = laterPins.length ? Math.min(...laterPins) : Number.POSITIVE_INFINITY;
  return {
    ...game,
    updatedAt: new Date(t).toISOString(),
    videoSeconds: video,
    events: game.events.map((event) => {
      const elapsed = gameElapsedMs(game, event.period, event.clockMs);
      if (laterOnly && (elapsed < anchorElapsed || elapsed >= stopAt)) return event;
      const seconds = event.id === anchor.id ? video : videoSecondsFromAnchor(game, anchor, video, event);
      return {
        ...event,
        videoSeconds: seconds,
        meta: { ...event.meta, videoPinned: event.id === anchor.id },
      };
    }),
  };
}

export function setYoutube(game: Game, youtubeUrl: string, t: number): Game {
  return { ...game, youtubeUrl: youtubeUrl.trim(), updatedAt: new Date(t).toISOString() };
}

export function renameGame(game: Game, opponent: string, date: string, t: number): Game {
  const name = opponent.trim();
  if (!name) return game;
  const nextDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : game.date;
  return { ...game, opponent: name, date: nextDate, updatedAt: new Date(t).toISOString() };
}

export function setDressed(game: Game, roster: Player[], dressedIds: string[], t: number): Game {
  const base = game.clock.running && game.goalieId && !dressedIds.includes(game.goalieId) ? freeze(game, t, true) : game;
  const next = touch({ ...base, dressedIds }, t, roster, dressedIds);
  if (!next.goalieId || dressedIds.includes(next.goalieId)) return next;
  const cleared = { ...next, goalieId: null };
  const event = stampEvent(cleared, t, {
    type: 'GOALIE',
    detail: 'Empty net',
    meta: { previousGoalieId: next.goalieId, nextGoalieId: null },
  });
  return append(cleared, event, t);
}

export function finalizeGame(game: Game, t: number): Game {
  const paused = pauseClock(game, t);
  if (paused.status === 'final') return paused;
  return { ...paused, status: 'final', finalizedAt: new Date(t).toISOString() };
}

export function undo(game: Game, t: number): Game {
  const last = game.events[game.events.length - 1];
  if (!last) return game;
  const events = game.events.slice(0, -1);
  const base: Game = { ...game, events, updatedAt: new Date(t).toISOString() };
  switch (last.type) {
    case 'SHOT':
      return { ...base, sogUs: Math.max(0, base.sogUs - 1) };
    case 'OPP_SHOT':
      return { ...base, sogOpp: Math.max(0, base.sogOpp - 1) };
    case 'GOAL':
      return {
        ...base,
        scoreUs: Math.max(0, base.scoreUs - 1),
        sogUs: Math.max(0, base.sogUs - 1),
        penalties: last.meta.endedPenalty ? [...base.penalties, last.meta.endedPenalty] : base.penalties,
      };
    case 'OPP_GOAL':
      return {
        ...base,
        scoreOpp: Math.max(0, base.scoreOpp - 1),
        sogOpp: Math.max(0, base.sogOpp - 1),
        penalties: last.meta.endedPenalty ? [...base.penalties, last.meta.endedPenalty] : base.penalties,
      };
    case 'PENALTY':
    case 'OPP_PENALTY': {
      const ids = new Set(last.meta.penaltyIds ?? []);
      return { ...base, penalties: base.penalties.filter((penalty) => !ids.has(penalty.id)) };
    }
    case 'PENALTY_SHOT':
      return {
        ...base,
        scoreUs: base.scoreUs - (last.meta.result === 'goal' ? 1 : 0),
        sogUs: base.sogUs - (last.meta.result === 'miss' ? 0 : 1),
      };
    case 'OPP_PENALTY_SHOT':
      return {
        ...base,
        scoreOpp: base.scoreOpp - (last.meta.result === 'goal' ? 1 : 0),
        sogOpp: base.sogOpp - (last.meta.result === 'miss' ? 0 : 1),
      };
    case 'GOALIE':
      return { ...base, goalieId: last.meta.previousGoalieId ?? null };
    case 'PERIOD':
      return {
        ...base,
        clock: {
          period: last.meta.previousPeriod ?? base.clock.period,
          running: false,
          remainingMs: last.meta.previousRemainingMs ?? base.clock.remainingMs,
          anchorEpoch: null,
          anchorRemainingMs: null,
        },
      };
    case 'CLOCK':
      return {
        ...base,
        clock: {
          ...base.clock,
          running: false,
          remainingMs: last.meta.previousRemainingMs ?? base.clock.remainingMs,
          anchorEpoch: null,
          anchorRemainingMs: null,
        },
      };
    case 'PENALTY_CLEAR': {
      const restored = last.meta.endedPenalty;
      if (!restored || base.penalties.some((penalty) => penalty.id === restored.id)) return base;
      return { ...base, penalties: [...base.penalties, restored] };
    }
    default:
      return base;
  }
}

function agePenalties(
  penalties: ActivePenalty[],
  fromPeriod: number,
  fromClock: number,
  toPeriod: number,
  toClock: number,
) {
  if (fromPeriod !== toPeriod) return penalties;
  const burned = fromClock - toClock;
  if (burned <= 0) return penalties;
  return penalties
    .map((penalty) => ({ ...penalty, remainingMs: penalty.remainingMs - burned }))
    .filter((penalty) => penalty.remainingMs > 0);
}

function penaltiesFromTag(event: GameEvent): ActivePenalty[] {
  const ids = event.meta.penaltyIds ?? [];
  if (!ids.length) return [];
  const side = event.type === 'OPP_PENALTY' ? 'opp' : 'us';
  const playerId = side === 'us' ? (event.meta.playerId ?? null) : null;
  const infraction = event.meta.infraction ?? '';
  const make = (id: string, kind: PenaltyKind, durationMs: number): ActivePenalty => ({
    id,
    side,
    playerId,
    infraction,
    kind,
    durationMs,
    remainingMs: durationMs,
    affectsStrength: kind !== 'misconduct',
    endsOnGoal: kind === 'minor',
  });
  if (event.meta.kind === 'double-minor') {
    const each = Math.round((event.meta.pimMs ?? 0) / Math.max(1, Math.min(2, ids.length)));
    return ids.slice(0, 2).map((id) => make(id, 'minor', each));
  }
  const kind: PenaltyKind =
    event.meta.kind === 'major' || event.meta.kind === 'misconduct' || event.meta.kind === 'minor' ? event.meta.kind : 'minor';
  return [make(ids[0], kind, event.meta.pimMs ?? 0)];
}

/** Rebuild the board for a tag saved before penalty snapshots existed. */
function replayBoard(game: Game, events: GameEvent[]): BoardMark {
  let scoreUs = 0;
  let scoreOpp = 0;
  let sogUs = 0;
  let sogOpp = 0;
  let goalieId = game.starterGoalieId;
  let penalties: ActivePenalty[] = [];
  let period = 1;
  let clockMs = game.periodLengthsMs[0];
  for (const event of events) {
    penalties = agePenalties(penalties, period, clockMs, event.period, event.clockMs);
    period = event.period;
    clockMs = event.clockMs;
    if (event.type === 'SHOT') sogUs += 1;
    else if (event.type === 'OPP_SHOT') sogOpp += 1;
    else if (event.type === 'GOAL') {
      scoreUs += 1;
      sogUs += 1;
      if (event.meta.endedPenalty) penalties = penalties.filter((penalty) => penalty.id !== event.meta.endedPenalty?.id);
    } else if (event.type === 'OPP_GOAL') {
      scoreOpp += 1;
      sogOpp += 1;
      if (event.meta.endedPenalty) penalties = penalties.filter((penalty) => penalty.id !== event.meta.endedPenalty?.id);
    } else if (event.type === 'PENALTY' || event.type === 'OPP_PENALTY') penalties = [...penalties, ...penaltiesFromTag(event)];
    else if (event.type === 'PENALTY_SHOT') {
      if (event.meta.result === 'goal') scoreUs += 1;
      if (event.meta.result !== 'miss') sogUs += 1;
    } else if (event.type === 'OPP_PENALTY_SHOT') {
      if (event.meta.result === 'goal') scoreOpp += 1;
      if (event.meta.result !== 'miss') sogOpp += 1;
    } else if (event.type === 'GOALIE') goalieId = event.meta.nextGoalieId ?? null;
    else if (event.type === 'PENALTY_CLEAR' && event.meta.endedPenalty) {
      penalties = penalties.filter((penalty) => penalty.id !== event.meta.endedPenalty?.id);
    }
  }
  return { scoreUs, scoreOpp, sogUs, sogOpp, goalieId, penalties };
}

export function returnToEvent(game: Game, eventId: string, t: number): Game {
  const index = game.events.findIndex((event) => event.id === eventId);
  if (index < 0) return game;
  const event = game.events[index];
  const events = game.events.slice(0, index + 1);
  const board = event.meta.board ?? replayBoard(game, events);
  return {
    ...game,
    updatedAt: new Date(t).toISOString(),
    events,
    videoSeconds: event.videoSeconds,
    scoreUs: board.scoreUs,
    scoreOpp: board.scoreOpp,
    sogUs: board.sogUs,
    sogOpp: board.sogOpp,
    goalieId: board.goalieId,
    ...(board.goalieMs ? { goalieMs: { ...board.goalieMs } } : {}),
    penalties: board.penalties.map((penalty) => ({ ...penalty })),
    clock: {
      period: event.period,
      running: false,
      remainingMs: Math.max(0, event.clockMs),
      anchorEpoch: null,
      anchorRemainingMs: null,
    },
  };
}

function penaltyWho(roster: Player[], game: Game, penalty: ActivePenalty) {
  if (penalty.side === 'opp') return 'Opponent';
  if (!penalty.playerId) return 'Bench';
  return playerName(findPlayer(roster, game, penalty.playerId));
}

function penaltyDetail(who: string, infraction: string, penalties: ActivePenalty[]) {
  const lengthText = penalties.map((penalty) => formatDurationLabel(penalty.durationMs)).join(' + ');
  return `${who} — ${infraction} (${lengthText})`;
}

export function updatePenalty(game: Game, roster: Player[], penaltyId: string, edit: PenaltyEdit, t: number): Game {
  const frozen = freeze(game, t, true);
  const current = frozen.penalties.find((penalty) => penalty.id === penaltyId);
  if (!current) return frozen;
  if (edit.remainingMs <= 0) return clearPenalty(frozen, roster, penaltyId, t);
  const durationMs = edit.kind === current.kind ? current.durationMs : frozen.penaltyLengthsMs[edit.kind];
  const nextPenalty: ActivePenalty = {
    ...current,
    playerId: current.side === 'us' ? edit.playerId : null,
    infraction: edit.infraction,
    kind: edit.kind,
    durationMs,
    remainingMs: Math.max(0, Math.round(edit.remainingMs)),
    affectsStrength: edit.kind !== 'misconduct',
    endsOnGoal: edit.kind === 'minor',
  };
  const penalties = frozen.penalties.map((penalty) => (penalty.id === penaltyId ? nextPenalty : penalty));
  const events = frozen.events.map((event) => {
    const ids = event.meta.penaltyIds;
    if (!ids?.includes(penaltyId)) return event;
    const group = ids
      .map((id) => penalties.find((penalty) => penalty.id === id))
      .filter((penalty): penalty is ActivePenalty => Boolean(penalty));
    if (!group.length) return event;
    const subject = group.find((penalty) => penalty.id === penaltyId) ?? group[0];
    return {
      ...event,
      detail: penaltyDetail(penaltyWho(roster, frozen, subject), subject.infraction, group),
      meta: {
        ...event.meta,
        playerId: subject.playerId,
        infraction: subject.infraction,
        kind: group.length > 1 ? event.meta.kind : subject.kind,
        pimMs: group.reduce((sum, penalty) => sum + penalty.durationMs, 0),
      },
    };
  });
  return { ...touch(frozen, t, roster, [nextPenalty.playerId]), penalties, events };
}

export function clearPenalty(game: Game, roster: Player[], penaltyId: string, t: number): Game {
  const frozen = freeze(game, t, true);
  const current = frozen.penalties.find((penalty) => penalty.id === penaltyId);
  if (!current) return frozen;
  const next = touch(frozen, t, roster, [current.playerId]);
  const event = stampEvent(next, t, {
    type: 'PENALTY_CLEAR',
    detail: `Penalty cleared — ${penaltyWho(roster, next, current)} ${current.infraction}`,
    meta: { penaltyIds: [current.id], endedPenalty: current, infraction: current.infraction, playerId: current.playerId },
  });
  return append({ ...next, penalties: next.penalties.filter((penalty) => penalty.id !== penaltyId) }, event, t);
}

function periodLengthAt(period: number, periods: [number, number, number], ot: number) {
  if (period >= 4) return ot;
  return periods[Math.min(2, Math.max(0, period - 1))];
}

function shiftPeriodLengths(game: Game, periodLengthsMs: [number, number, number], otLengthMs: number): Game {
  const previousLength = (period: number) => (period >= 4 ? game.otLengthMs : game.periodLengthsMs[period - 1]);
  const nextLength = (period: number) => periodLengthAt(period, periodLengthsMs, otLengthMs);
  const events = game.events.map((event) => {
    const delta = nextLength(event.period) - previousLength(event.period);
    if (!delta) return event;
    const clockMs = Math.min(nextLength(event.period), Math.max(0, event.clockMs + delta));
    if (clockMs === event.clockMs) return event;
    let detail = event.detail;
    if (event.type === 'CLOCK') detail = `Clock set to ${formatClock(clockMs)}`;
    if (event.type === 'PERIOD') {
      const label = event.period === 4 ? 'Overtime' : `${['', '1st', '2nd', '3rd'][event.period]} period`;
      detail = `${label} — ${formatClock(clockMs)}`;
    }
    return { ...event, clockMs, detail };
  });
  const delta = nextLength(game.clock.period) - previousLength(game.clock.period);
  let clock = game.clock;
  if (delta) {
    const remainingMs = Math.min(nextLength(game.clock.period), Math.max(0, game.clock.remainingMs + delta));
    const running = Boolean(game.clock.running && remainingMs > 0);
    clock = {
      ...game.clock,
      remainingMs,
      running,
      anchorEpoch: running ? game.clock.anchorEpoch : null,
      anchorRemainingMs: running ? remainingMs : null,
    };
  }
  return { ...game, periodLengthsMs, otLengthMs, clock, events };
}

export function setLengths(
  game: Game,
  lengths: { periodLengthsMs: [number, number, number]; otLengthMs: number; penaltyLengthsMs: PenaltyLengths },
  t: number,
): Game {
  const periodLengthsMs: [number, number, number] = [
    Math.max(0, Math.round(lengths.periodLengthsMs[0])),
    Math.max(0, Math.round(lengths.periodLengthsMs[1])),
    Math.max(0, Math.round(lengths.periodLengthsMs[2])),
  ];
  const otLengthMs = Math.max(0, Math.round(lengths.otLengthMs));
  const penaltyLengthsMs: PenaltyLengths = {
    minor: Math.max(0, Math.round(lengths.penaltyLengthsMs.minor)),
    major: Math.max(0, Math.round(lengths.penaltyLengthsMs.major)),
    misconduct: Math.max(0, Math.round(lengths.penaltyLengthsMs.misconduct)),
  };
  const samePeriods =
    periodLengthsMs.every((value, index) => value === game.periodLengthsMs[index]) && otLengthMs === game.otLengthMs;
  const samePenalties =
    penaltyLengthsMs.minor === game.penaltyLengthsMs.minor &&
    penaltyLengthsMs.major === game.penaltyLengthsMs.major &&
    penaltyLengthsMs.misconduct === game.penaltyLengthsMs.misconduct;
  if (samePeriods && samePenalties) return game;
  const frozen = freeze(game, t, true);
  const shifted = samePeriods ? frozen : shiftPeriodLengths(frozen, periodLengthsMs, otLengthMs);
  return samePenalties ? shifted : applyPenaltyLengths(shifted, penaltyLengthsMs, t);
}

function applyPenaltyLengths(frozen: Game, lengths: PenaltyLengths, t: number): Game {
  const nextLengths: PenaltyLengths = {
    minor: Math.max(0, Math.round(lengths.minor)),
    major: Math.max(0, Math.round(lengths.major)),
    misconduct: Math.max(0, Math.round(lengths.misconduct)),
  };
  const adjusted = new Set<string>();
  const penalties = frozen.penalties.flatMap((penalty) => {
    const previous = frozen.penaltyLengthsMs[penalty.kind];
    const updated = nextLengths[penalty.kind];
    if (penalty.durationMs !== previous || previous === updated) return [penalty];
    adjusted.add(penalty.id);
    const remainingMs = penalty.remainingMs + (updated - previous);
    if (remainingMs <= 0) return [];
    return [{ ...penalty, durationMs: updated, remainingMs }];
  });
  const events = frozen.events.map((event) => {
    const ids = event.meta.penaltyIds;
    if (!ids?.some((id) => adjusted.has(id))) return event;
    const parts = ids.map((id) => {
      const live = penalties.find((penalty) => penalty.id === id);
      if (live) return formatDurationLabel(live.durationMs);
      const before = frozen.penalties.find((penalty) => penalty.id === id);
      if (!before) return null;
      const previous = frozen.penaltyLengthsMs[before.kind];
      const duration = before.durationMs === previous ? nextLengths[before.kind] : before.durationMs;
      return formatDurationLabel(duration);
    });
    const pimMs = ids.reduce((sum, id) => {
      const live = penalties.find((penalty) => penalty.id === id);
      if (live) return sum + live.durationMs;
      const before = frozen.penalties.find((penalty) => penalty.id === id);
      if (!before) return sum;
      const previous = frozen.penaltyLengthsMs[before.kind];
      return sum + (before.durationMs === previous ? nextLengths[before.kind] : before.durationMs);
    }, 0);
    return {
      ...event,
      detail: event.detail.replace(/\s*\([^)]*\)\s*$/, ` (${parts.filter(Boolean).join(' + ')})`),
      meta: { ...event.meta, pimMs },
    };
  });
  return { ...frozen, penaltyLengthsMs: nextLengths, penalties, events, updatedAt: new Date(t).toISOString() };
}

export function setPenaltyLengths(game: Game, lengths: PenaltyLengths, t: number): Game {
  return applyPenaltyLengths(freeze(game, t, true), lengths, t);
}

function eventStamp(edit: EventEdit) {
  return {
    period: Math.min(4, Math.max(1, Math.round(edit.period))),
    clockMs: Math.max(0, Math.round(edit.clockMs)),
    videoSeconds: edit.videoSeconds,
  };
}

export function editEvent(game: Game, roster: Player[], eventId: string, edit: EventEdit, t: number): Game {
  const event = game.events.find((item) => item.id === eventId);
  if (!event) return game;
  const stamp = eventStamp(edit);
  let scoreUs = game.scoreUs;
  let scoreOpp = game.scoreOpp;
  let sogUs = game.sogUs;
  let sogOpp = game.sogOpp;
  let penalties = game.penalties;
  let next = { ...event, ...stamp };
  const ids: Array<string | null> = [];

  if (event.type === 'SHOT') {
    const player = findPlayer(roster, game, edit.playerId);
    ids.push(edit.playerId);
    next = { ...next, detail: `${playerName(player)} — On goal`, meta: { ...event.meta, playerId: edit.playerId } };
  } else if (event.type === 'GOAL') {
    const scorerId = edit.scorerId;
    const assist1Id = edit.assist1Id && edit.assist1Id !== scorerId ? edit.assist1Id : null;
    const assist2Id = edit.assist2Id && edit.assist2Id !== scorerId && edit.assist2Id !== assist1Id ? edit.assist2Id : null;
    const scorer = findPlayer(roster, game, scorerId);
    const a1 = findPlayer(roster, game, assist1Id);
    const a2 = findPlayer(roster, game, assist2Id);
    const assistText = a1 ? `A: ${playerName(a1)}${a2 ? `, ${playerName(a2)}` : ''}` : 'Unassisted';
    const endedText = event.meta.endedPenalty ? ' · minor ended' : '';
    const onIceIds = event.meta.plusMinus === 'plus' ? [...new Set(edit.onIceIds)] : [];
    ids.push(scorerId, assist1Id, assist2Id, ...onIceIds);
    next = {
      ...next,
      detail: `${playerName(scorer)} — ${assistText} · ${event.meta.strength ?? 'EV'}${endedText}`,
      meta: { ...event.meta, scorerId, assist1Id, assist2Id, onIceIds },
    };
  } else if (event.type === 'OPP_GOAL') {
    const number = edit.oppNumber.trim();
    const who = number ? `Opponent #${number}` : 'Opponent';
    const endedText = event.meta.endedPenalty ? ' · minor ended' : '';
    const onIceIds = event.meta.plusMinus === 'minus' ? [...new Set(edit.onIceIds)] : [];
    ids.push(...onIceIds);
    next = {
      ...next,
      detail: `${who} · ${event.meta.strength ?? 'EV'}${edit.emptyNet ? ' · empty net' : ''}${endedText}`,
      meta: {
        ...event.meta,
        oppNumber: number,
        emptyNet: edit.emptyNet,
        onIceIds,
        goalieId: edit.emptyNet ? null : event.meta.goalieId,
      },
    };
  } else if (event.type === 'PENALTY' || event.type === 'OPP_PENALTY') {
    const playerId = event.type === 'PENALTY' ? edit.playerId : null;
    const infraction = edit.infraction.trim() || event.meta.infraction || 'Penalty';
    const penaltyIds = new Set(event.meta.penaltyIds ?? []);
    penalties = game.penalties.map((penalty) =>
      penaltyIds.has(penalty.id) ? { ...penalty, playerId, infraction } : penalty,
    );
    const who = event.type === 'OPP_PENALTY' ? 'Opponent' : playerId ? playerName(findPlayer(roster, game, playerId)) : 'Bench';
    const length = event.detail.match(/\(([^)]+)\)\s*$/)?.[1];
    ids.push(playerId);
    next = {
      ...next,
      detail: `${who} — ${infraction}${length ? ` (${length})` : ''}`,
      meta: { ...event.meta, playerId, infraction },
    };
  } else if (event.type === 'PENALTY_SHOT' || event.type === 'OPP_PENALTY_SHOT') {
    const before = event.meta.result ?? 'miss';
    const after = edit.result;
    const goalDelta = (after === 'goal' ? 1 : 0) - (before === 'goal' ? 1 : 0);
    const sogDelta = (after === 'miss' ? 0 : 1) - (before === 'miss' ? 0 : 1);
    if (event.type === 'PENALTY_SHOT') {
      scoreUs += goalDelta;
      sogUs += sogDelta;
      const player = findPlayer(roster, game, edit.playerId);
      const resultLabel = after === 'goal' ? 'Goal' : after === 'save' ? 'Save' : 'Miss';
      ids.push(edit.playerId);
      next = {
        ...next,
        detail: `Penalty shot — ${playerName(player)} — ${resultLabel}`,
        meta: { ...event.meta, playerId: edit.playerId, result: after },
      };
    } else {
      scoreOpp += goalDelta;
      sogOpp += sogDelta;
      const resultLabel = after === 'goal' ? 'Goal' : after === 'save' ? 'Save' : 'Miss';
      next = {
        ...next,
        detail: `Opp penalty shot — ${resultLabel}`,
        meta: { ...event.meta, result: after },
      };
    }
  } else if (event.type === 'GREAT_PLAY') {
    const note = edit.note.trim();
    next = { ...next, detail: note || 'Great play', meta: { ...event.meta, note } };
  }

  const touched = touch(
    {
      ...game,
      scoreUs: Math.max(0, scoreUs),
      scoreOpp: Math.max(0, scoreOpp),
      sogUs: Math.max(0, sogUs),
      sogOpp: Math.max(0, sogOpp),
      penalties,
    },
    t,
    roster,
    ids,
  );
  return { ...touched, events: game.events.map((item) => (item.id === eventId ? next : item)) };
}

export function removeEvent(game: Game, eventId: string, t: number): Game {
  const event = game.events.find((item) => item.id === eventId);
  if (!event) return game;
  const events = game.events.filter((item) => item.id !== eventId);
  const next: Game = { ...game, events, updatedAt: new Date(t).toISOString() };
  if (event.type === 'SHOT') return { ...next, sogUs: Math.max(0, next.sogUs - 1) };
  if (event.type === 'OPP_SHOT') return { ...next, sogOpp: Math.max(0, next.sogOpp - 1) };
  if (event.type === 'GOAL' || event.type === 'OPP_GOAL') {
    const restored = event.meta.endedPenalty;
    const penalties =
      restored && !next.penalties.some((penalty) => penalty.id === restored.id)
        ? [...next.penalties, restored]
        : next.penalties;
    return event.type === 'GOAL'
      ? { ...next, penalties, scoreUs: Math.max(0, next.scoreUs - 1), sogUs: Math.max(0, next.sogUs - 1) }
      : { ...next, penalties, scoreOpp: Math.max(0, next.scoreOpp - 1), sogOpp: Math.max(0, next.sogOpp - 1) };
  }
  if (event.type === 'PENALTY' || event.type === 'OPP_PENALTY') {
    const ids = new Set(event.meta.penaltyIds ?? []);
    return { ...next, penalties: next.penalties.filter((penalty) => !ids.has(penalty.id)) };
  }
  if (event.type === 'PENALTY_SHOT') {
    return {
      ...next,
      scoreUs: Math.max(0, next.scoreUs - (event.meta.result === 'goal' ? 1 : 0)),
      sogUs: Math.max(0, next.sogUs - (event.meta.result === 'miss' ? 0 : 1)),
    };
  }
  if (event.type === 'OPP_PENALTY_SHOT') {
    return {
      ...next,
      scoreOpp: Math.max(0, next.scoreOpp - (event.meta.result === 'goal' ? 1 : 0)),
      sogOpp: Math.max(0, next.sogOpp - (event.meta.result === 'miss' ? 0 : 1)),
    };
  }
  return next;
}

export function gameClockLabel(game: Game, t = Date.now()) {
  return formatGameStamp(game.clock.period, readRemaining(game.clock, t));
}

export function replaceGame(state: AppState, game: Game): AppState {
  return { ...state, games: state.games.map((item) => (item.id === game.id ? game : item)) };
}

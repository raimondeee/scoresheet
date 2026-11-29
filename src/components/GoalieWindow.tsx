import { useState } from 'react';
import { freeze, goaliePeriodShares } from '../reducer.ts';
import { formatDurationLabel, ordinalPeriod, playerName } from '../hockey.ts';
import { Modal } from './Modal.tsx';
import type { Game, Player } from '../types.ts';

export function GoalieWindow({
  game,
  roster,
  onClose,
  onSwitch,
  onCorrect,
}: {
  game: Game;
  roster: Player[];
  onClose: () => void;
  onSwitch: (goalieId: string | null) => void;
  onCorrect: (goalieId: string | null, periods: number[]) => void;
}) {
  const goalies = [...roster].filter((player) => player.position === 'G').sort((a, b) => Number(a.number) - Number(b.number));
  const [picked, setPicked] = useState<string | null>(game.goalieId);
  const preview = game.clock.running ? freeze(game, Date.now(), true) : game;
  const shares = goaliePeriodShares(preview);
  const [checked, setChecked] = useState<number[]>(() => shares.map((share) => share.period));
  const name = (id: string | null) => {
    const player = roster.find((item) => item.id === id);
    return player ? playerName(player) : 'Empty net';
  };
  const toggle = (period: number) => {
    setChecked((current) => (current.includes(period) ? current.filter((item) => item !== period) : [...current, period]));
  };

  return (
    <Modal
      title="Goalie"
      subtitle="From now on leaves minutes already played where they are. Update selected periods moves those minutes, saves, and goals against. The clock keeps running."
      onClose={onClose}
      wide
    >
      <div className="picks">
        <button type="button" className={picked ? 'pick' : 'pick on'} onClick={() => setPicked(null)}>
          <b>—</b>
          <span>Empty net</span>
        </button>
        {goalies.map((player) => (
          <button
            type="button"
            key={player.id}
            className={picked === player.id ? 'pick goalie on' : 'pick goalie'}
            onClick={() => setPicked(player.id)}
          >
            <b>#{player.number}</b>
            <span>{player.last}</span>
            <small>{player.first}</small>
          </button>
        ))}
      </div>
      <h3>Periods to correct</h3>
      <div className="period-picks">
        {shares.map((share) => {
          const minutes = share.minutes.length
            ? share.minutes.map((part) => `${formatDurationLabel(part.ms)} ${name(part.goalieId)}`).join(' · ')
            : 'No minutes yet';
          return (
            <button
              type="button"
              key={share.period}
              className={checked.includes(share.period) ? 'period-pick on' : 'period-pick'}
              aria-pressed={checked.includes(share.period)}
              onClick={() => toggle(share.period)}
            >
              <strong>{ordinalPeriod(share.period)}</strong>
              <small>{minutes}</small>
            </button>
          );
        })}
      </div>
      <p className="muted">
        {picked
          ? 'Checked periods give their minutes, saves, and goals against to this goalie. An empty-net shot stays empty net.'
          : 'Checked periods count as an empty net. Those minutes come off the goalie who was credited.'}
      </p>
      <div className="row">
        <button type="button" className="btn btn-ghost" disabled={picked === game.goalieId} onClick={() => onSwitch(picked)}>
          From now on
        </button>
        <button
          type="button"
          className="btn btn-green"
          disabled={!checked.length}
          onClick={() => onCorrect(picked, checked)}
        >
          Update selected periods
        </button>
      </div>
    </Modal>
  );
}

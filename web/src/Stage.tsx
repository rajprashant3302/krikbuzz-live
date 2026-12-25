import { chase, currentInnings, oversText, ratePerOver } from '../../shared/scorecard.ts';
import type { MatchCard } from '../../shared/scorecard.ts';
import { surname, team } from '../../shared/teams.ts';
import { Ground } from './Ground.tsx';
import { Disc, Plates } from './ui.tsx';
import { useFeed } from './feed.ts';

export function situation(m: MatchCard): string {
  if (m.result) return m.result.text;
  const c = chase(m);
  const inn = currentInnings(m);
  if (inn.closed) return `${team(inn.bowlingTeam).name} need ${m.target} to win`;
  if (c) return `Need ${c.need} from ${c.ballsLeft} ball${c.ballsLeft === 1 ? '' : 's'}`;
  return `v ${team(inn.bowlingTeam).name}`;
}

export function Board({ m }: { m: MatchCard }) {
  const inn = currentInnings(m);
  const c = chase(m);
  const first = m.innings.length > 1 ? m.innings[0]! : null;
  const crease = [m.striker, m.nonStriker].flatMap((p) => inn.batters.filter((b) => b.id === p?.id));
  crease.sort((a, b) => inn.batters.indexOf(a) - inn.batters.indexOf(b));
  const bowler = inn.bowlers.find((b) => b.id === m.bowler?.id);

  return (
    <section className="board" aria-label="Scoreboard">
      <div className="board-top">
        <h1>{team(inn.battingTeam).name}</h1>
        <p>{situation(m)}</p>
      </div>
      <div className="board-score">
        <div><Plates value={inn.runs} pad={3} label="Runs" /><span className="painted-label">Runs</span></div>
        <div><Plates value={inn.wickets} pad={1} label="Wickets" /><span className="painted-label">Wkts</span></div>
        <div className="board-side">
          <div><Plates small value={oversText(inn.legalBalls)} label="Overs" /><span className="painted-label">Overs</span></div>
          <div><Plates small value={(c?.requiredRate ?? ratePerOver(inn.runs, inn.legalBalls)).toFixed(1)} label={c ? 'Required rate' : 'Run rate'} /><span className="painted-label">{c ? 'Req rate' : 'Run rate'}</span></div>
        </div>
      </div>
      <dl className="crease-list">
        {crease.map((b) => (
          <div key={b.id} className={b.id === m.striker?.id ? 'on-strike' : ''}>
            <dt>{b.name}{b.id === m.striker?.id && <span className="sr"> on strike</span>}</dt>
            <dd><b>{b.runs}</b> <span>{b.balls}</span></dd>
          </div>
        ))}
        {bowler && <div className="bowling"><dt>{bowler.name}</dt><dd><b>{bowler.wickets}/{bowler.runs}</b> <span>{oversText(bowler.legalBalls)}</span></dd></div>}
      </dl>
      {first && <p className="first-innings">{team(first.battingTeam).name} {first.runs}/{first.wickets} ({oversText(first.legalBalls)}), going at {ratePerOver(inn.runs, inn.legalBalls)} now</p>}
    </section>
  );
}

export function MiniBoard({ m }: { m: MatchCard }) {
  const inn = currentInnings(m);
  return (
    <section className="mini" aria-label="Score">
      <strong>{inn.battingTeam}</strong>
      <Plates small value={`${inn.runs}/${inn.wickets}`} label={team(inn.battingTeam).name} />
      <span className="mini-overs">{oversText(inn.legalBalls)}</span>
      <span className="mini-note">{situation(m)}</span>
    </section>
  );
}

export function OverStrip({ m }: { m: MatchCard }) {
  const inn = currentInnings(m);
  const over = inn.overs[inn.overs.length - 1];
  if (!over) return null;
  const left = Math.max(0, 6 - over.balls.filter((b) => b.isLegal).length);
  return (
    <section className="over-strip" aria-label={`Over ${over.over + 1}`}>
      <h2>Over {over.over + 1}</h2>
      <ol>
        {over.balls.map((b) => <li key={b.seq}><Disc ball={b} /></li>)}
        {!over.complete && Array.from({ length: left }, (_, i) => <li key={`e${i}`} aria-hidden="true"><span className="disc empty" /></li>)}
      </ol>
      <span className="over-total"><b>{over.runs}</b> run{over.runs === 1 ? '' : 's'}</span>
    </section>
  );
}

export function Stage() {
  const f = useFeed();
  const m = f.card!;
  return (
    <div className="stage">
      <Board m={m} />
      <Ground card={m} fresh={f.fresh} />
      <OverStrip m={m} />
    </div>
  );
}

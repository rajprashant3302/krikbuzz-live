import { useState } from 'react';
import type { Ball } from '../../shared/types.ts';
import { ratePerOver, strikeRate, oversText } from '../../shared/scorecard.ts';
import type { InningsCard, OverCard } from '../../shared/scorecard.ts';
import { surname, team } from '../../shared/teams.ts';
import { useFeed } from './feed.ts';
import { Disc } from './ui.tsx';

/** What the ball's own numbers say, shown until its commentary arrives. */
function plain(b: Ball) {
  if (b.wicket) return `${b.wicket.playerOut.name} is out, ${b.wicket.kind}.`;
  if (b.extraType) return `${b.extraType[0]!.toUpperCase()}${b.extraType.slice(1)}.`;
  return b.shot ? `${b.shot.name[0]!.toUpperCase()}${b.shot.name.slice(1)} to ${b.shot.zone}.` : 'No contact.';
}

function Delivery({ b }: { b: Ball }) {
  return (
    <li className={`delivery${b.wicket ? ' wicket' : ''}`}>
      <span className="label">{b.label}</span>
      <Disc ball={b} />
      <div>
        <p className="who">{surname(b.bowler.name)} to {surname(b.striker.name)}</p>
        <p className="line" key={b.commentary ? 'c' : 'p'}>{b.commentary ?? plain(b)}</p>
      </div>
    </li>
  );
}

function Over({ o }: { o: OverCard }) {
  return (
    <section className="over">
      <header>
        <h3>Over {o.over + 1}</h3>
        <span>{o.bowler}</span>
        <span className="sum">{o.runs} run{o.runs === 1 ? '' : 's'}{o.wickets ? `, ${o.wickets} wkt${o.wickets > 1 ? 's' : ''}` : ''}</span>
        <b>{o.scoreAfter.runs}/{o.scoreAfter.wickets}</b>
      </header>
      <ol>{o.balls.toReversed().map((b) => <Delivery key={b.seq} b={b} />)}</ol>
    </section>
  );
}

export function BallFeed() {
  const f = useFeed();
  const [shown, setShown] = useState(4);
  const m = f.card!;
  const overs = m.innings.flatMap((inn) => inn.overs.map((o) => ({ inn, o }))).reverse();
  const summary = (inn: InningsCard) => f.summaries.find((s) => s.round === m.round && s.innings === inn.innings);
  if (!overs.length) return <p className="empty">The first ball is on its way.</p>;
  return (
    <div className="feed">
      <h2 className="sr">Ball by ball</h2>
      {overs.slice(0, shown).map(({ inn, o }) => (
        <div key={`${inn.innings}-${o.over}`}>
          {inn.closed && inn.overs[inn.overs.length - 1] === o && <Wrap inn={inn} text={summary(inn)} />}
          <Over o={o} />
        </div>
      ))}
      {overs.length > shown && <button className="more" onClick={() => setShown(shown + 6)}>Show earlier overs</button>}
    </div>
  );
}

function Wrap({ inn, text }: { inn: InningsCard; text?: { summary: string; highlights: string[]; source: string } }) {
  return (
    <section className="wrap">
      <h3>{inn.innings === 1 ? 'Innings break' : 'Full time'}</h3>
      {text ? <><p>{text.summary}</p><ul>{text.highlights.map((h) => <li key={h}>{h}</li>)}</ul></>
        : <p>{team(inn.battingTeam).name} finished on {inn.runs}/{inn.wickets}. Writing up the innings.</p>}
    </section>
  );
}

function Card({ inn }: { inn: InningsCard }) {
  const e = inn.extras;
  const playing = new Set(inn.batters.map((b) => b.id));
  const toCome = team(inn.battingTeam).players.filter((p) => !playing.has(p.id)).map((p) => p.name);
  return (
    <section className="innings">
      <header><h2>{team(inn.battingTeam).name}</h2><b>{inn.runs}/{inn.wickets}</b><span>{oversText(inn.legalBalls)} ov</span></header>
      <table>
        <thead><tr><th scope="col">Batting</th><th scope="col">R</th><th scope="col">B</th><th scope="col"><abbr title="Fours">4s</abbr></th><th scope="col"><abbr title="Sixes">6s</abbr></th><th scope="col"><abbr title="Strike rate">SR</abbr></th></tr></thead>
        <tbody>{inn.batters.map((b) => (
          <tr key={b.id} className={b.out || inn.closed ? '' : 'in'}>
            <th scope="row">{b.name}<small>{b.out ?? 'not out'}</small></th>
            <td><b>{b.runs}</b></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{strikeRate(b.runs, b.balls).toFixed(0)}</td>
          </tr>))}
        </tbody>
      </table>
      <p className="note">Extras {e.total} (wides {e.wides}, no-balls {e.noBalls}, byes {e.byes}, leg-byes {e.legByes})</p>
      {toCome.length > 0 && <p className="note">{inn.closed ? 'Did not bat' : 'Still to bat'}: {toCome.join(', ')}</p>}
      <table>
        <thead><tr><th scope="col">Bowling</th><th scope="col">O</th><th scope="col">M</th><th scope="col">R</th><th scope="col">W</th><th scope="col"><abbr title="Economy">Econ</abbr></th></tr></thead>
        <tbody>{inn.bowlers.map((b) => (
          <tr key={b.id}><th scope="row">{b.name}</th><td>{oversText(b.legalBalls)}</td><td>{b.maidens}</td><td>{b.runs}</td><td><b>{b.wickets}</b></td><td>{ratePerOver(b.runs, b.legalBalls).toFixed(1)}</td></tr>))}
        </tbody>
      </table>
      {inn.fallOfWickets.length > 0 && (
        <p className="note">Fall of wickets: {inn.fallOfWickets.map((w) => `${w.runs}/${w.wicket} ${surname(w.name)} (${w.overs})`).join(', ')}</p>
      )}
    </section>
  );
}

export function Scorecard() {
  const f = useFeed();
  const m = f.card!;
  return (
    <div className="scorecard">
      {m.innings.toReversed().map((i) => <Card key={i.innings} inn={i} />)}
      {f.results.length > 0 && (
        <section className="past">
          <h2>Earlier matches</h2>
          <ul>{f.results.map((r) => (
            <li key={r.round}>
              <span>{r.innings.map((i) => `${i.team} ${i.runs}/${i.wickets}`).join(' v ')}</span>
              <b>{r.result}</b>
            </li>))}
          </ul>
        </section>
      )}
    </div>
  );
}

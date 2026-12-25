import { useState } from 'react';
import type { Ball } from '../../shared/types.ts';
import { currentInnings } from '../../shared/scorecard.ts';
import type { MatchCard } from '../../shared/scorecard.ts';
import { surname } from '../../shared/teams.ts';

const C = { x: 200, y: 146, rx: 188, ry: 134 };
const BAT = { x: 200, y: 166 };
const BOWL = { x: 200, y: 124 };

/** From the batter towards `angle`, as a share of the way to the rope in that direction. */
function spot(angle: number, distance: number) {
  const a = (angle * Math.PI) / 180;
  const dx = Math.sin(a), dy = -Math.cos(a);
  const oy = BAT.y - C.y;
  const A = (dx / C.rx) ** 2 + (dy / C.ry) ** 2;
  const B = (2 * oy * dy) / C.ry ** 2;
  const D = (oy / C.ry) ** 2 - 1;
  const t = (-B + Math.sqrt(B * B - 4 * A * D)) / (2 * A);
  return { x: BAT.x + dx * t * distance, y: BAT.y + dy * t * distance };
}

const FIELD: [angle: number, distance: number][] = [
  [180, 0.2], [142, 0.72], [92, 0.8], [56, 0.55], [24, 0.86], [-20, 0.5], [-48, 0.88], [-84, 0.6], [-138, 0.84],
].map(([a, d]) => [a!, d!]);

export function Ground({ card, fresh }: { card: MatchCard; fresh: Ball | null }) {
  const [wheel, setWheel] = useState(false);
  const ball = fresh && fresh.seq === card.lastSeq ? fresh : null;
  const inn = currentInnings(card);
  const shot = ball?.shot ?? null;
  const end = shot ? spot(shot.angle, shot.distance) : null;

  // The nearest fielder goes to the ball, unless it has beaten everyone to the rope.
  let chaser = -1;
  if (end && shot!.distance < 1) {
    let best = Infinity;
    FIELD.forEach(([a, d], i) => {
      const p = spot(a, d);
      const gap = Math.hypot(p.x - end.x, p.y - end.y);
      if (gap < best) { best = gap; chaser = i; }
    });
  }
  const strokes = wheel ? inn.overs.flatMap((o) => o.balls).filter((b) => b.shot && b.batRuns > 0) : [];
  const shout = ball?.wicket ? 'OUT' : ball?.batRuns === 6 ? 'SIX' : ball?.batRuns === 4 ? 'FOUR' : null;

  return (
    <figure className="ground">
      <svg viewBox="0 0 400 292" role="img" aria-label={wheel ? `Where ${strokes.length} scoring shots went this innings` : 'Overhead view of the ground with the last shot'}>
        <defs>
          <clipPath id="turf"><ellipse cx={C.x} cy={C.y} rx={C.rx} ry={C.ry} /></clipPath>
        </defs>
        <g clipPath="url(#turf)">
          <rect className="turf-a" width="400" height="292" />
          {Array.from({ length: 10 }, (_, i) => <rect key={i} className="turf-b" x={i * 42 - 6} width="21" height="292" />)}
          {shout && !wheel && <text key={ball!.seq} className={`painted ${shout.toLowerCase()}`} x="200" y="92" textAnchor="middle">{shout}</text>}
        </g>
        <ellipse className="ring" cx={C.x} cy={C.y} rx={C.rx * 0.54} ry={C.ry * 0.62} />
        <ellipse key={ball?.batRuns === 4 ? ball.seq : 'rope'} className={`rope${ball?.batRuns === 4 && !wheel ? ' hit' : ''}`} cx={C.x} cy={C.y} rx={C.rx} ry={C.ry} />
        <rect className="pitch" x="192" y="114" width="16" height="62" rx="1" />
        <path className="crease" d="M190 122h20M190 168h20" />

        {wheel ? strokes.map((b) => {
          const p = spot(b.shot!.angle, Math.min(b.shot!.distance, 1.02));
          return <line key={b.seq} className={`stroke r${b.batRuns >= 4 ? b.batRuns : 1}`} x1={BAT.x} y1={BAT.y} x2={p.x} y2={p.y} />;
        }) : (
          <>
            {FIELD.map(([a, d], i) => {
              const p = i === chaser ? end! : spot(a, d);
              return <circle key={i} className={`fielder${i === chaser ? ' run' : ''}`} r="4.200" style={{ transform: `translate(${p.x}px, ${p.y}px)` }} />;
            })}
            <circle className="fielder" r="4.200" style={{ transform: `translate(${BOWL.x + 9}px, ${BOWL.y - 12}px)` }} />
            <circle className="batter" cx={BAT.x - 5} cy={BAT.y + 2} r="4.200" />
            <circle className="batter" cx={BOWL.x - 13} cy={BOWL.y} r="4.200" />
            {ball && (
              <g key={ball.seq} style={{ '--x': `${end?.x ?? BAT.x}px`, '--y': `${end?.y ?? BAT.y + 14}px` } as React.CSSProperties}>
                {end && <line className={`trace r${ball.wicket ? 'w' : ball.batRuns}`} x1={BAT.x} y1={BAT.y} x2={end.x} y2={end.y} pathLength="1" />}
                <circle className={`ball${ball.batRuns === 6 ? ' lofted' : ''}`} r="3.400" />
              </g>
            )}
          </>
        )}
      </svg>
      <figcaption>
        <span className="cap" key={ball?.seq}>
          {wheel
            ? <><i className="key r1" />Runs <i className="key r4" />Fours <i className="key r6" />Sixes</>
            : ball ? caption(ball) : 'Waiting for the next ball'}
        </span>
        <button className="link" aria-pressed={wheel} onClick={() => setWheel(!wheel)}>{wheel ? 'Back to live' : 'All shots'}</button>
      </figcaption>
    </figure>
  );
}

function caption(b: Ball): string {
  if (b.wicket) return `${surname(b.wicket.playerOut.name)} ${b.wicket.kind}${b.wicket.fielder ? `, ${surname(b.wicket.fielder.name)}` : ''}`;
  if (b.extraType === 'wide') return `Wide, ${b.delivery.line}`;
  if (!b.shot) return `${surname(b.striker.name)} beaten, ${b.delivery.kph} kph`;
  return `${surname(b.striker.name)}, ${b.shot.name} to ${b.shot.zone}`;
}

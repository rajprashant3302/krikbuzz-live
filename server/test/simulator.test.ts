import test from 'node:test';
import assert from 'node:assert/strict';
import { bowl, chooseBowler, seeded } from '../src/simulator.ts';
import { applyBall, currentInnings, foldBalls, newMatch, oversText } from '../../shared/scorecard.ts';
import type { Ball } from '../../shared/types.ts';

function playMatches(seed: number, count: number): Ball[] {
  const rng = seeded(seed);
  const balls: Ball[] = [];
  let m = newMatch(1);
  while (count > 0) {
    const b = bowl(m, 'demo', rng);
    balls.push(b);
    m = applyBall(m, b);
    if (b.result) count--;
  }
  return balls;
}

const balls = playMatches(7, 60);
const rounds = Map.groupBy(balls, (b) => b.round);

test('sequence numbers have no gaps, across innings and across matches', () => {
  balls.forEach((b, i) => assert.equal(b.seq, i + 1));
  assert.equal(rounds.size, 60);
});

test('every ball carries a score that matches an independent recount', () => {
  for (const [, round] of rounds) for (const inn of [1, 2]) {
    let runs = 0, wickets = 0, legal = 0;
    for (const b of round.filter((x) => x.innings === inn)) {
      assert.equal(b.runs, b.batRuns + b.extras);
      runs += b.runs;
      wickets += b.isWicket ? 1 : 0;
      legal += b.extraType === 'wide' || b.extraType === 'no-ball' ? 0 : 1;
      assert.deepEqual([b.score.runs, b.score.wickets, b.score.legalBalls], [runs, wickets, legal]);
      assert.equal(b.score.overs, oversText(legal));
    }
    assert.ok(wickets <= 10 && legal <= 120);
  }
});

test('batters plus extras, and bowlers plus byes, both add up to the total', () => {
  for (const [r, round] of rounds) for (const inn of foldBalls(r, round).innings) {
    const bat = inn.batters.reduce((n, b) => n + b.runs, 0);
    const conceded = inn.bowlers.reduce((n, b) => n + b.runs, 0);
    assert.equal(bat + inn.extras.total, inn.runs);
    assert.equal(conceded + inn.extras.byes + inn.extras.legByes, inn.runs);
    assert.equal(inn.batters.filter((b) => b.out).length, inn.wickets);
    assert.equal(inn.overs.reduce((n, o) => n + o.runs, 0), inn.runs);
  }
});

test('no bowler exceeds four overs or bowls two in a row', () => {
  for (const [r, round] of rounds) for (const inn of foldBalls(r, round).innings) {
    for (const b of inn.bowlers) assert.ok(b.legalBalls <= 24, `${b.name} bowled ${b.legalBalls}`);
    inn.overs.forEach((o, i) => {
      assert.equal(new Set(o.balls.map((b) => b.bowler.id)).size, 1);
      if (i) assert.notEqual(o.bowler, inn.overs[i - 1]!.bowler);
    });
  }
});

test('strike rotates on odd runs and at the end of the over', () => {
  for (let i = 1; i < balls.length; i++) {
    const a = balls[i - 1]!, b = balls[i]!;
    if (!a.next) continue;
    assert.deepEqual([b.striker, b.nonStriker], [a.next.striker, a.next.nonStriker]);
    if (a.isWicket) continue;
    const ran = a.extraType === 'wide' ? 0 : a.batRuns < 4 ? a.batRuns + (a.extraType?.includes('bye') && a.extras < 4 ? a.extras : 0) : 0;
    assert.equal(b.striker.id !== a.striker.id, (ran % 2 === 1) !== a.overEnd);
  }
});

test('a chase stops on the winning run and results agree with the totals', () => {
  for (const [r, round] of rounds) {
    const m = foldBalls(r, round);
    const [one, two] = m.innings;
    assert.ok(m.result);
    if (two!.runs > one!.runs) assert.ok(two!.runs - round.at(-1)!.runs <= one!.runs);
    const winner = two!.runs > one!.runs ? two!.battingTeam : two!.runs < one!.runs ? one!.battingTeam : null;
    assert.equal(m.result.winner, winner);
  }
});

test('free hits follow no-balls and only a run out can dismiss on one', () => {
  let seen = 0;
  for (let i = 1; i < balls.length; i++) {
    const a = balls[i - 1]!, b = balls[i]!;
    if (a.extraType === 'no-ball' && !a.inningsEnd) { assert.ok(b.isFreeHit); seen++; }
    if (b.isFreeHit && b.wicket) assert.equal(b.wicket.kind, 'run out');
  }
  assert.ok(seen > 0);
});

test('scores look like T20 cricket', () => {
  const firsts = [...rounds.values()].map((r) => r.findLast((b) => b.innings === 1)!.score.runs);
  const avg = firsts.reduce((a, b) => a + b) / firsts.length;
  assert.ok(avg > 135 && avg < 195, `average first innings was ${avg}`);
});

test('there is always a legal bowler to throw the ball to', () => {
  for (let s = 0; s < 300; s++) {
    const rng = seeded(s);
    let m = newMatch(1);
    while (!currentInnings(m).closed) {
      if (currentInnings(m).legalBalls % 6 === 0) assert.ok(chooseBowler(m, rng));
      m = applyBall(m, bowl(m, 'demo', rng, 'dot'));
    }
  }
});

test('an admin can force an outcome', () => {
  const m = newMatch(1), rng = seeded(1);
  assert.equal(bowl(m, 'demo', rng, 'six').batRuns, 6);
  assert.ok(bowl(m, 'demo', rng, 'wicket').isWicket);
  assert.equal(bowl(m, 'demo', rng, 'wide').isLegal, false);
});

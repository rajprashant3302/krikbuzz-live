import type { PlayerRef } from './types.ts';

/** Every side and player here is made up for the simulator. */
export interface Player extends PlayerRef {
  /** 0 to 1. */
  bat: number;
  /** 0 to 1. Zero means they never bowl. */
  bowl: number;
  pace: boolean;
  leftHanded: boolean;
  keeper: boolean;
}
export interface Team { code: string; name: string; city: string; colour: string; players: Player[] }

type Row = [name: string, bat: number, bowl: number, tags?: string];

function side(code: string, city: string, nick: string, colour: string, rows: Row[]): Team {
  return {
    code, city, colour, name: `${city} ${nick}`,
    players: rows.map(([name, bat, bowl, tags = ''], i) => ({
      id: `${code}-${i + 1}`, name, bat, bowl,
      pace: tags.includes('p'), leftHanded: tags.includes('l'), keeper: tags.includes('k'),
    })),
  };
}

export const TEAMS: Record<string, Team> = {
  JAI: side('JAI', 'Jaipur', 'Lancers', '#d1495b', [
    ['Arjun Rathore', 0.82, 0], ['Ishaan Kothari', 0.76, 0, 'l'], ['Devansh Mehra', 0.85, 0],
    ['Tom Halloran', 0.74, 0, 'k'], ['Veer Shekhawat', 0.78, 0.3], ['Kunal Bhandari', 0.66, 0.6, 'p'],
    ['Yash Purohit', 0.55, 0.62, 'l'], ['Raghav Solanki', 0.36, 0.7, 'p'], ['Imran Qazi', 0.24, 0.78],
    ['Dhruv Nain', 0.18, 0.74, 'p'], ['Mohit Gurjar', 0.12, 0.82, 'p'],
  ]),
  KOC: side('KOC', 'Kochi', 'Monsoon', '#2a7f9e', [
    ['Nikhil Varghese', 0.8, 0, 'l'], ['Adithya Menon', 0.84, 0], ['Sanjay Kurup', 0.73, 0.2, 'l'],
    ['Ruan Esterhuizen', 0.83, 0], ['Joel Mathew', 0.7, 0, 'k'], ['Abin Chacko', 0.67, 0.61],
    ['Faisal Rahim', 0.52, 0.66, 'p'], ['Vishnu Nambiar', 0.38, 0.75], ['Gokul Pillai', 0.27, 0.72, 'p'],
    ['Roshan Kurian', 0.15, 0.8, 'pl'], ['Anoop Warrier', 0.1, 0.7, 'p'],
  ]),
  KOL: side('KOL', 'Kolkata', 'Trams', '#e08e1b', [
    ['Soumik Ghoshal', 0.79, 0], ['Anirban Dutta', 0.77, 0, 'l'], ['Rishav Lahiri', 0.86, 0],
    ['Luke Pennington', 0.8, 0.45, 'p'], ['Tanmoy Bagchi', 0.71, 0, 'k'], ['Subhro Kar', 0.64, 0.58],
    ['Arnab Sarkar', 0.5, 0.65, 'l'], ['Zeeshan Mallick', 0.33, 0.77, 'p'], ['Debjit Pal', 0.22, 0.76],
    ['Partha Hazra', 0.16, 0.73, 'p'], ['Nilanjan Bose', 0.11, 0.79, 'p'],
  ]),
  SHL: side('SHL', 'Shillong', 'Peaks', '#6a5acd', [
    ['Banshan Lyngdoh', 0.81, 0], ['Kevin Marbaniang', 0.75, 0], ['Rituraj Gogoi', 0.83, 0, 'l'],
    ['Dylan Moreau', 0.82, 0.3], ['Pynshai Kharkongor', 0.72, 0, 'k'], ['Hemanta Borah', 0.65, 0.6, 'p'],
    ['Lalrin Hmar', 0.54, 0.67], ['Samuel Nongrum', 0.35, 0.74, 'p'], ['Bikash Deka', 0.25, 0.75, 'l'],
    ['Kitbok Syiem', 0.17, 0.81, 'p'], ['Tashi Wangdi', 0.09, 0.71, 'p'],
  ]),
};

const PLAYERS = new Map(Object.values(TEAMS).flatMap((t) => t.players.map((p) => [p.id, p] as const)));

export function team(code: string): Team {
  const t = TEAMS[code];
  if (!t) throw new Error(`Unknown team ${code}`);
  return t;
}
export function player(id: string): Player {
  const p = PLAYERS.get(id);
  if (!p) throw new Error(`Unknown player ${id}`);
  return p;
}
export const surname = (name: string) => name.slice(name.indexOf(' ') + 1);

const PAIRINGS: [string, string][] = [
  ['JAI', 'KOC'], ['SHL', 'KOL'], ['KOC', 'KOL'], ['JAI', 'SHL'], ['KOL', 'JAI'], ['KOC', 'SHL'],
];

/** Fixtures depend only on the round number, so every server and client agrees without talking. */
export function fixture(round: number): { battingFirst: string; bowlingFirst: string } {
  const [a, b] = PAIRINGS[(round - 1) % PAIRINGS.length]!;
  return Math.floor((round - 1) / PAIRINGS.length) % 2 === 0
    ? { battingFirst: a, bowlingFirst: b }
    : { battingFirst: b, bowlingFirst: a };
}

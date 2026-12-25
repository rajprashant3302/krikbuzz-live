import { TEAMS, surname } from '../../shared/teams.ts';

const SMALL = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const NUMBER_WORDS = new Map<string, number>([
  ...SMALL.map((w, i) => [w, i] as const), ...TENS.flatMap((w, i) => (w ? [[w, i * 10] as const] : [])),
  ['hundred', 100], ['century', 100], ['fifties', 50], ['double', 2], ['triple', 3], ['hat-trick', 3],
  ['fours', 4], ['sixes', 6],
]);
// "One" is usually a pronoun ("a good one"), so it is not evidence of a statistic.
NUMBER_WORDS.delete('one');

export function numbersIn(text: string): string[] {
  const digits = text.match(/\d+(?:\.\d+)?/g) ?? [];
  const words = (text.toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) ?? [])
    .flatMap((w) => (NUMBER_WORDS.has(w) ? [w] : w.split('-')))
    .filter((w) => NUMBER_WORDS.has(w)).map((w) => String(NUMBER_WORDS.get(w)));
  return [...digits, ...words].map((n) => String(Number(n)));
}

const SURNAMES = Object.values(TEAMS).flatMap((t) => t.players.map((p) => surname(p.name)));

/**
 * The last check on anything a model writes: each number and each player it mentions must appear in
 * the facts it was given. Returns what does not, so an empty list means the text can be shown.
 */
export function ungrounded(text: string, facts: string): string[] {
  const known = new Set(numbersIn(facts));
  const bad = numbersIn(text).filter((n) => !known.has(n));
  const lower = facts.toLowerCase();
  for (const s of SURNAMES) {
    if (new RegExp(`\\b${s}\\b`, 'i').test(text) && !lower.includes(s.toLowerCase())) bad.push(s);
  }
  return bad;
}

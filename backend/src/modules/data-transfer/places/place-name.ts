import {
  plainCellText,
  sanitizeName,
  stripInvisible,
} from '@shared/utils/name-normalization.util';
import { trigrams } from '@shared/utils/trigram.util';
import { editKeys } from './one-edit';

const NUMBER_WORDS: ReadonlyMap<string, string> = new Map(
  [
    ...'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'
      .split(' ')
      .map((word, index): [string, number] => [word, index + 1]),
    ...'twenty thirty forty fifty sixty seventy eighty ninety hundred'
      .split(' ')
      .map((word, index): [string, number] => [word, (index + 2) * 10]),
  ].map(([word, value]) => [word, String(value)]),
);

// I, V and X only: a lone C, D, L or M is a block letter, and real words spell larger numerals.
const ROMAN = /^(?=[ivx])(x{0,3})(ix|iv|v?i{0,3})$/;
const ROMAN_ONES: ReadonlyMap<string, number> = new Map(
  ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix'].map(
    (numeral, value) => [numeral, value],
  ),
);

export interface LookForm {
  trigrams: ReadonlySet<string>;
  // The words without the marks, joined, one code point each.
  letters: string[];
  editKeys: ReadonlySet<string>;
  // Numbers and lone letters in order; "Phase 5" and "Phase 6", or "Block A" and "Block B", differ here.
  marks: string;
}

// The name a new place is stored under: the typed text without invisible characters.
export function placeName(text: string): string {
  return sanitizeName(stripInvisible(text).normalize('NFC'));
}

// Takes the name as normalizedNameSql returns it, so names equal in the unique index always share a key.
export function placeKey(normalizedName: string): string {
  return plainCellText(normalizedName).toLowerCase();
}

export function lookForm(name: string): LookForm {
  const tokens = compareTokens(name);
  const letters = Array.from(tokens.filter((token) => !isMark(token)).join(''));
  return {
    trigrams: trigrams(tokens),
    letters,
    editKeys: editKeys(letters),
    marks: tokens.filter(isMark).join(' '),
  };
}

function compareTokens(name: string): string[] {
  const plain = plainCellText(name)
    .normalize('NFKD')
    // Vowel signs of other scripts stay: there they are part of the word.
    .replace(/(?=[\p{Script=Inherited}\p{Script=Arabic}])\p{Mn}|ـ/gu, '')
    .toLowerCase()
    .replace(/['\p{Lm}]/gu, '')
    .replace(/(?<!\p{L})(\p{L})\./gu, '$1');
  const tokens: string[] = plain.match(/\p{Nd}+|[\p{L}\p{M}]+/gu) ?? [];
  return tokens.map(numberToken);
}

function numberToken(token: string): string {
  const digits = token.replace(/[٠-٩۰-۹]/g, (digit) =>
    String(digit.charCodeAt(0) & 0xf),
  );
  if (/^\d+$/.test(digits)) return digits.replace(/^0+(?=\d)/, '');
  const roman = ROMAN.exec(token);
  if (roman) return String(roman[1].length * 10 + ROMAN_ONES.get(roman[2])!);
  return NUMBER_WORDS.get(token) ?? token;
}

function isMark(token: string): boolean {
  return /^\p{Nd}+$/u.test(token) || Array.from(token).length === 1;
}

/**
 * Printed page labels: the string a reader sees at the foot of the page.
 *
 * A label is a prefix followed by a value rendered in a numbering style,
 * which is the model the PDF page label number tree uses and the model
 * every real document follows whether or not it is a PDF. "xiv" is roman
 * lowercase 14 with no prefix. "A-3" is decimal 3 with prefix "A-". "Plate"
 * repeated across four unnumbered inserts is prefix "Plate" with no
 * numbering at all.
 *
 * Formatting and parsing are inverses here, and that is enforced rather
 * than assumed. Every parse re-renders the value it recovered and rejects
 * the input unless the rendering is character for character what was
 * handed in. Without that rule "IIII" parses to 4, resolves to the page
 * whose label is "IV", and hands back a page whose printed label is not
 * the one the caller asked for. The lookup succeeds, the page exists, and
 * the citation is wrong in the one way nobody re-checks.
 */

import { AtlasError } from './errors.js';

export type LabelStyle =
  | 'decimal'
  | 'roman-upper'
  | 'roman-lower'
  | 'letter-upper'
  | 'letter-lower'
  /** No numbering at all. Every page in the range prints just the prefix. */
  | 'none';

export const LABEL_STYLES: readonly LabelStyle[] = [
  'decimal',
  'roman-upper',
  'roman-lower',
  'letter-upper',
  'letter-lower',
  'none',
];

export function isLabelStyle(value: unknown): value is LabelStyle {
  return typeof value === 'string' && (LABEL_STYLES as readonly string[]).includes(value);
}

/**
 * Roman numerals stop at 3999 because there is no agreed ASCII rendering
 * above it. Refusing beyond that is better than emitting "MMMM", which no
 * reader will find printed on a page.
 */
const ROMAN_MAX = 3999;

/**
 * Letter labels repeat: A, B, ... Z, AA, BB, ... ZZ, AAA. The cap is
 * arbitrary but finite, because a 5000 character label is not something a
 * document prints and a build that accepts it has a bug upstream that is
 * better caught here.
 */
const LETTER_MAX_REPEATS = 1024;
const LETTER_MAX = 26 * LETTER_MAX_REPEATS;

/** The largest value this style can render. Used to validate at build time. */
export function maxPrintableValue(style: LabelStyle): number {
  switch (style) {
    case 'roman-upper':
    case 'roman-lower':
      return ROMAN_MAX;
    case 'letter-upper':
    case 'letter-lower':
      return LETTER_MAX;
    case 'decimal':
    case 'none':
      return Number.MAX_SAFE_INTEGER;
  }
}

const ROMAN_PIECES: ReadonlyArray<readonly [number, string]> = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

const ROMAN_DIGITS: Readonly<Record<string, number>> = {
  I: 1,
  V: 5,
  X: 10,
  L: 50,
  C: 100,
  D: 500,
  M: 1000,
};

function formatRomanUpper(value: number): string {
  let remaining = value;
  let out = '';
  for (const piece of ROMAN_PIECES) {
    const [amount, glyphs] = piece;
    while (remaining >= amount) {
      out += glyphs;
      remaining -= amount;
    }
  }
  return out;
}

/**
 * PDF style letter labels are a repeated single letter, not spreadsheet
 * base 26. Value 27 is "AA", not "AB". Getting this wrong shifts every
 * label in an appendix by a growing amount, which looks like an off by one
 * at first and then stops looking like anything recognisable.
 */
function formatLetters(value: number, upper: boolean): string {
  const zeroBased = value - 1;
  const letter = String.fromCharCode((upper ? 65 : 97) + (zeroBased % 26));
  return letter.repeat(Math.floor(zeroBased / 26) + 1);
}

/** Renders the numeric part of a label. The prefix is added by the caller. */
export function formatLabelValue(style: LabelStyle, value: number): string {
  if (style === 'none') return '';
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new AtlasError(
      `Cannot render the page label value ${String(value)} in the ${style} style, because printed page label values start at 1 and must be whole numbers. This usually means a label range was given a start value below 1. Set the range's start to the first value the printed pages actually carry.`,
      'bad-input',
    );
  }
  const limit = maxPrintableValue(style);
  if (value > limit) {
    throw new AtlasError(
      `Cannot render the page label value ${value} in the ${style} style, because that style tops out at ${limit}. A label the document could never print would resolve to a page no reader can find. Split the range, or use the decimal style for values this large.`,
      'value-overflow',
    );
  }
  switch (style) {
    case 'decimal':
      return String(value);
    case 'roman-upper':
      return formatRomanUpper(value);
    case 'roman-lower':
      return formatRomanUpper(value).toLowerCase();
    case 'letter-upper':
      return formatLetters(value, true);
    case 'letter-lower':
      return formatLetters(value, false);
  }
}

/**
 * Case folding uses `toLowerCase`, not `toLocaleLowerCase`. A citation
 * string does not carry a locale, and the Turkish dotless i would make the
 * same document resolve differently depending on the machine running the
 * lookup.
 */
function sameLabel(a: string, b: string, caseSensitive: boolean): boolean {
  return caseSensitive ? a === b : a.toLowerCase() === b.toLowerCase();
}

export function startsWithPrefix(text: string, prefix: string, caseSensitive: boolean): boolean {
  if (prefix.length === 0) return true;
  if (text.length < prefix.length) return false;
  return sameLabel(text.slice(0, prefix.length), prefix, caseSensitive);
}

function romanDigitsToValue(upper: string): number | null {
  if (upper.length === 0) return null;
  let total = 0;
  let highest = 0;
  for (let i = upper.length - 1; i >= 0; i--) {
    const digit = ROMAN_DIGITS[upper.charAt(i)];
    if (digit === undefined) return null;
    if (digit < highest) {
      total -= digit;
    } else {
      total += digit;
      highest = digit;
    }
  }
  if (total < 1 || total > ROMAN_MAX) return null;
  return total;
}

function lettersToValue(upper: string): number | null {
  if (upper.length === 0 || upper.length > LETTER_MAX_REPEATS) return null;
  const code = upper.charCodeAt(0);
  if (code < 65 || code > 90) return null;
  for (let i = 1; i < upper.length; i++) {
    if (upper.charCodeAt(i) !== code) return null;
  }
  return code - 65 + 1 + 26 * (upper.length - 1);
}

/**
 * Recovers the value a rendered label represents, or null when the text is
 * not a label this style could have produced.
 *
 * Returns null for the `none` style even on empty input. A `none` range has
 * no value to recover: every page in it prints the same string, so the
 * caller resolves it by matching the prefix and taking the whole range.
 * Returning 1 here would quietly resolve a four page insert to its first
 * page.
 */
export function parseLabelValue(
  style: LabelStyle,
  text: string,
  caseSensitive: boolean,
): number | null {
  switch (style) {
    case 'none':
      return null;
    case 'decimal': {
      if (!/^[0-9]+$/.test(text)) return null;
      const value = Number(text);
      if (!Number.isSafeInteger(value) || value < 1) return null;
      // Rejects "007": the document prints "7", so a citation that says
      // "007" is citing a label that is not on any page.
      return String(value) === text ? value : null;
    }
    case 'roman-upper':
    case 'roman-lower': {
      const value = romanDigitsToValue(text.toUpperCase());
      if (value === null) return null;
      return sameLabel(formatLabelValue(style, value), text, caseSensitive) ? value : null;
    }
    case 'letter-upper':
    case 'letter-lower': {
      const value = lettersToValue(text.toUpperCase());
      if (value === null) return null;
      return sameLabel(formatLabelValue(style, value), text, caseSensitive) ? value : null;
    }
  }
}

/** Human readable style name, for error messages and `describe()`. */
export function styleName(style: LabelStyle): string {
  switch (style) {
    case 'decimal':
      return 'decimal';
    case 'roman-upper':
      return 'uppercase roman';
    case 'roman-lower':
      return 'lowercase roman';
    case 'letter-upper':
      return 'uppercase letters';
    case 'letter-lower':
      return 'lowercase letters';
    case 'none':
      return 'no numbering';
  }
}

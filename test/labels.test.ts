import { describe, expect, it } from 'vitest';
import {
  AtlasError,
  formatLabelValue,
  isLabelStyle,
  maxPrintableValue,
  parseLabelValue,
  styleName,
  type LabelStyle,
} from '../src/index.js';

describe('rendering label values', () => {
  it('renders lowercase roman the way front matter prints it', () => {
    expect(formatLabelValue('roman-lower', 1)).toBe('i');
    expect(formatLabelValue('roman-lower', 4)).toBe('iv');
    expect(formatLabelValue('roman-lower', 9)).toBe('ix');
    expect(formatLabelValue('roman-lower', 14)).toBe('xiv');
    expect(formatLabelValue('roman-lower', 40)).toBe('xl');
  });

  it('renders uppercase roman including the subtractive forms', () => {
    expect(formatLabelValue('roman-upper', 1994)).toBe('MCMXCIV');
    expect(formatLabelValue('roman-upper', 3999)).toBe('MMMCMXCIX');
    expect(formatLabelValue('roman-upper', 400)).toBe('CD');
  });

  it('refuses roman values it cannot express', () => {
    expect(() => formatLabelValue('roman-upper', 4000)).toThrowError(AtlasError);
    try {
      formatLabelValue('roman-upper', 4000);
    } catch (error) {
      expect((error as AtlasError).code).toBe('value-overflow');
      expect((error as AtlasError).message).toContain('3999');
    }
  });

  it('repeats a single letter rather than counting in base 26', () => {
    // PDF page labels go A..Z, AA, BB, .. ZZ, AAA. Spreadsheet style would
    // make value 28 "AB", which is a different page in a real appendix.
    expect(formatLabelValue('letter-upper', 1)).toBe('A');
    expect(formatLabelValue('letter-upper', 26)).toBe('Z');
    expect(formatLabelValue('letter-upper', 27)).toBe('AA');
    expect(formatLabelValue('letter-upper', 28)).toBe('BB');
    expect(formatLabelValue('letter-upper', 52)).toBe('ZZ');
    expect(formatLabelValue('letter-upper', 53)).toBe('AAA');
    expect(formatLabelValue('letter-lower', 27)).toBe('aa');
  });

  it('renders nothing for the none style, because nothing is printed', () => {
    expect(formatLabelValue('none', 1)).toBe('');
    expect(formatLabelValue('none', 999)).toBe('');
  });

  it('refuses values below 1 in any numbered style', () => {
    for (const style of ['decimal', 'roman-lower', 'letter-upper'] as LabelStyle[]) {
      expect(() => formatLabelValue(style, 0)).toThrowError(/at least 1|start at 1/);
    }
  });

  it('refuses fractional values', () => {
    expect(() => formatLabelValue('decimal', 3.5)).toThrowError(AtlasError);
  });
});

describe('parsing label values back', () => {
  it('round trips every roman value the style can express', () => {
    for (let value = 1; value <= 3999; value++) {
      const rendered = formatLabelValue('roman-upper', value);
      expect(parseLabelValue('roman-upper', rendered, true)).toBe(value);
    }
  });

  it('round trips letter labels well past the first repeat', () => {
    for (let value = 1; value <= 400; value++) {
      const rendered = formatLabelValue('letter-lower', value);
      expect(parseLabelValue('letter-lower', rendered, true)).toBe(value);
    }
  });

  it('rejects non canonical roman, because no page prints it', () => {
    // "IIII" sums to 4, and accepting it would hand back the page whose
    // printed label is "IV". The lookup succeeds and the citation is wrong.
    expect(parseLabelValue('roman-upper', 'IIII', true)).toBeNull();
    expect(parseLabelValue('roman-upper', 'VV', true)).toBeNull();
    expect(parseLabelValue('roman-upper', 'IC', true)).toBeNull();
    expect(parseLabelValue('roman-upper', 'XXXX', true)).toBeNull();
  });

  it('rejects roman digits that are not roman digits', () => {
    expect(parseLabelValue('roman-upper', 'ABC', true)).toBeNull();
    expect(parseLabelValue('roman-upper', '', true)).toBeNull();
    expect(parseLabelValue('roman-upper', 'I V', true)).toBeNull();
  });

  it('rejects leading zeros on decimal labels', () => {
    expect(parseLabelValue('decimal', '007', true)).toBeNull();
    expect(parseLabelValue('decimal', '7', true)).toBe(7);
    expect(parseLabelValue('decimal', '0', true)).toBeNull();
    expect(parseLabelValue('decimal', '-3', true)).toBeNull();
    expect(parseLabelValue('decimal', '3.0', true)).toBeNull();
  });

  it('rejects mixed letters, which the repeat rule never produces', () => {
    expect(parseLabelValue('letter-upper', 'AB', true)).toBeNull();
    expect(parseLabelValue('letter-upper', 'ABC', true)).toBeNull();
    expect(parseLabelValue('letter-upper', 'AA', true)).toBe(27);
  });

  it('returns null for the none style even on empty input', () => {
    // A none range has no value to recover. Answering 1 here would resolve
    // a four page plate insert to its first page and call it unique.
    expect(parseLabelValue('none', '', true)).toBeNull();
    expect(parseLabelValue('none', 'anything', true)).toBeNull();
  });

  it('keeps the two roman cases apart when matching case sensitively', () => {
    expect(parseLabelValue('roman-lower', 'IV', true)).toBeNull();
    expect(parseLabelValue('roman-upper', 'iv', true)).toBeNull();
    expect(parseLabelValue('roman-lower', 'iv', true)).toBe(4);
    expect(parseLabelValue('roman-upper', 'IV', true)).toBe(4);
  });

  it('folds case only when asked', () => {
    expect(parseLabelValue('roman-lower', 'IV', false)).toBe(4);
    expect(parseLabelValue('letter-upper', 'aa', false)).toBe(27);
  });
});

describe('style helpers', () => {
  it('recognises exactly the six styles', () => {
    for (const style of [
      'decimal',
      'roman-upper',
      'roman-lower',
      'letter-upper',
      'letter-lower',
      'none',
    ]) {
      expect(isLabelStyle(style)).toBe(true);
    }
    expect(isLabelStyle('arabic')).toBe(false);
    expect(isLabelStyle('Decimal')).toBe(false);
    expect(isLabelStyle(3)).toBe(false);
    expect(isLabelStyle(undefined)).toBe(false);
  });

  it('reports a printable ceiling per style', () => {
    expect(maxPrintableValue('roman-lower')).toBe(3999);
    expect(maxPrintableValue('decimal')).toBe(Number.MAX_SAFE_INTEGER);
    expect(maxPrintableValue('letter-upper')).toBeGreaterThan(26);
  });

  it('names styles in prose for error messages', () => {
    expect(styleName('roman-lower')).toBe('lowercase roman');
    expect(styleName('none')).toBe('no numbering');
  });
});

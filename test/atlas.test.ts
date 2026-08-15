import { describe, expect, it } from 'vitest';
import {
  AtlasError,
  PageLabelAtlas,
  buildAtlas,
  buildAtlasFromPageTexts,
  defaultLabelRanges,
  formatCitation,
  formatSpanCitation,
  type AtlasErrorCode,
  type PageLabelRange,
} from '../src/index.js';

/**
 * The document from the problem statement: a 240 page report with fourteen
 * roman numbered front matter pages, a numbered body, and an appendix that
 * restarts at 1. Printed label "3" is on physical page 17 and again on
 * physical page 212.
 */
const REPORT_RANGES: PageLabelRange[] = [
  { startIndex: 0, style: 'roman-lower', start: 1 },
  { startIndex: 14, style: 'decimal', start: 1 },
  { startIndex: 209, style: 'decimal', start: 1 },
];

function report(): PageLabelAtlas {
  return buildAtlas({ pageCount: 240, labelRanges: REPORT_RANGES });
}

function codeOf(fn: () => unknown): AtlasErrorCode | 'no-throw' {
  try {
    fn();
  } catch (error) {
    if (error instanceof AtlasError) return error.code;
    throw error;
  }
  return 'no-throw';
}

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

describe('the front matter skew, which verifies as correct and is not', () => {
  it('prints roman labels on the front matter and 1 on physical page 15', () => {
    const atlas = report();
    expect(atlas.labelAt(0)).toBe('i');
    expect(atlas.labelAt(13)).toBe('xiv');
    expect(atlas.labelAt(14)).toBe('1');
    expect(atlas.labelAt(16)).toBe('3');
  });

  it('shows the naive index plus one citation off by exactly fourteen', () => {
    const atlas = report();
    const naiveCitation = (index: number): number => index + 1;
    // The quote on physical page 17 is genuinely there, so a reviewer
    // checking it in a physical page viewer sees nothing wrong. The
    // printed page says 3.
    expect(naiveCitation(16)).toBe(17);
    expect(atlas.labelAt(16)).toBe('3');
    for (let index = 14; index < 209; index++) {
      expect(atlas.labelSkewAt(index)).toBe(-14);
    }
  });

  it('reports no comparable skew where the labels are not decimal', () => {
    const atlas = report();
    expect(atlas.labelSkewAt(0)).toBeNull();
    expect(atlas.labelSkewAt(13)).toBeNull();
  });

  it('refuses to certify a document whose labels are not the page numbers', () => {
    const atlas = report();
    expect(codeOf(() => atlas.assertLabelsMatchPhysical())).toBe('bad-input');
    const message = messageOf(() => atlas.assertLabelsMatchPhysical());
    expect(message).toContain('are not the physical page numbers');
    expect(message).toContain('"i"');
  });

  it('certifies a document that really is numbered 1 upward', () => {
    const plain = buildAtlas({ pageCount: 12, labelRanges: defaultLabelRanges() });
    expect(() => plain.assertLabelsMatchPhysical()).not.toThrow();
    expect(plain.labelSkewAt(0)).toBe(0);
    expect(plain.labelSkewAt(11)).toBe(0);
  });

  it('names the skew when only the tail of the document restarts', () => {
    const atlas = report();
    const message = messageOf(() => atlas.assertLabelsMatchPhysical());
    expect(message).toContain('citation built from the physical index plus one');
  });

  it('hands back both numbers separately so neither can be mistaken', () => {
    const citation = report().citeIndex(150);
    expect(citation.label).toBe('137');
    expect(citation.viewerPage).toBe(151);
    expect(citation.skew).toBe(-14);
    expect(formatCitation(citation)).toBe('p. 137');
  });

  it('says so in describe()', () => {
    const text = report().describe();
    expect(text).toContain('printed labels are NOT the physical page numbers');
    expect(text).toContain('240 physical pages');
    expect(text).toContain('lowercase roman');
  });
});

describe('labels are not unique, and the obvious reverse index loses one', () => {
  it('demonstrates the naive keyed lookup silently choosing the appendix', () => {
    const atlas = report();

    // This is the four line reverse index every pipeline writes first.
    const naive: Record<string, number> = {};
    for (let index = 0; index < atlas.pageCount; index++) {
      naive[atlas.labelAt(index)] = index;
    }

    // Label "3" was assigned twice and the later range won. Every citation
    // to page 3 now resolves 195 pages away, into the appendix, and
    // nothing about the result looks wrong.
    expect(naive['3']).toBe(211);
    expect(atlas.labelAt(211)).toBe('3');

    // The atlas keeps both.
    expect(atlas.indexesForLabel('3')).toEqual([16, 211]);
  });

  it('refuses to resolve an ambiguous label to a single page', () => {
    const atlas = report();
    expect(codeOf(() => atlas.indexForLabel('3'))).toBe('ambiguous-label');
    const message = messageOf(() => atlas.indexForLabel('3'));
    expect(message).toContain('physical page 17');
    expect(message).toContain('physical page 212');
    expect(message).toContain('2 different physical pages');
  });

  it('reports the ambiguity without throwing when asked to describe it', () => {
    const resolution = report().resolveLabel('3');
    expect(resolution.unique).toBe(false);
    expect(resolution.matches).toHaveLength(2);
    expect(resolution.matches.map((m) => m.rangeOrdinal)).toEqual([1, 2]);
  });

  it('still resolves labels that really are unique', () => {
    const atlas = report();
    expect(atlas.indexForLabel('xiv')).toBe(13);
    // The appendix restarts at 1 and runs to 31, so body labels above 31
    // are the only decimal labels this document prints exactly once.
    expect(atlas.indexForLabel('100')).toBe(113);
    expect(atlas.labelAt(113)).toBe('100');
    expect(atlas.resolveLabel('xiv').unique).toBe(true);
    expect(atlas.resolveLabel('100').unique).toBe(true);
  });

  it('returns candidates in physical order regardless of range order', () => {
    const atlas = report();
    const matches = atlas.resolveLabel('1').matches.map((m) => m.index);
    expect(matches).toEqual([14, 209]);
  });

  it('refuses a single page citation from the forward direction too', () => {
    const atlas = report();
    expect(codeOf(() => atlas.citeIndex(16))).toBe('ambiguous-label');
    const message = messageOf(() => atlas.citeIndex(16));
    expect(message).toContain('does not tell a reader which one to turn to');
  });

  it('qualifies an ambiguous citation when the caller opts in', () => {
    const atlas = report();
    const first = atlas.citeIndex(16, { onAmbiguous: 'qualify' });
    const second = atlas.citeIndex(211, { onAmbiguous: 'qualify' });
    expect(first.occurrence).toEqual({ ordinal: 1, total: 2 });
    expect(second.occurrence).toEqual({ ordinal: 2, total: 2 });
    expect(formatCitation(first)).toBe('p. 3 (occurrence 1 of 2)');
    expect(formatCitation(second)).toBe('p. 3 (occurrence 2 of 2)');
  });

  it('lists every duplicated label as a whole document diagnostic', () => {
    const collisions = report().collisions();
    expect(collisions).toHaveLength(31);
    const three = collisions.find((c) => c.label === '3');
    expect(three?.indexes).toEqual([16, 211]);
    for (const collision of collisions) {
      expect(collision.indexes.length).toBeGreaterThan(1);
      expect([...collision.indexes].sort((a, b) => a - b)).toEqual([...collision.indexes]);
    }
  });

  it('finds nothing to report on a document with unique labels', () => {
    const plain = buildAtlas({ pageCount: 40, labelRanges: defaultLabelRanges() });
    expect(plain.collisions()).toEqual([]);
    expect(plain.describe()).toContain('every printed label is unique');
  });

  it('keeps a prefixed appendix out of the collision set', () => {
    const atlas = buildAtlas({
      pageCount: 30,
      labelRanges: [
        { startIndex: 0, style: 'decimal', start: 1 },
        { startIndex: 20, style: 'decimal', prefix: 'A-', start: 1 },
      ],
    });
    expect(atlas.collisions()).toEqual([]);
    expect(atlas.indexForLabel('3')).toBe(2);
    expect(atlas.indexForLabel('A-3')).toBe(22);
    expect(atlas.indexesForLabel('A-99')).toEqual([]);
  });

  it('catches collisions across different numbering styles', () => {
    // Roman "II" is 2. Letter "II" is the ninth letter repeated twice,
    // which is 35 under the PDF repeat rule. Two styles, one string.
    const atlas = buildAtlas({
      pageCount: 60,
      labelRanges: [
        { startIndex: 0, style: 'roman-upper', start: 1 },
        { startIndex: 20, style: 'letter-upper', start: 1 },
      ],
    });
    expect(atlas.labelAt(1)).toBe('II');
    expect(atlas.labelAt(54)).toBe('II');
    expect(atlas.indexesForLabel('II')).toEqual([1, 54]);
    expect(atlas.collisions().map((c) => c.label).sort()).toEqual(['I', 'II', 'V', 'X']);
  });

  it('treats every page of an unnumbered insert as a candidate', () => {
    const atlas = buildAtlas({
      pageCount: 8,
      labelRanges: [
        { startIndex: 0, style: 'decimal', start: 1 },
        { startIndex: 4, style: 'none', prefix: 'Plate' },
      ],
    });
    expect(atlas.labelAt(4)).toBe('Plate');
    expect(atlas.labelAt(7)).toBe('Plate');
    expect(atlas.indexesForLabel('Plate')).toEqual([4, 5, 6, 7]);
    expect(codeOf(() => atlas.indexForLabel('Plate'))).toBe('ambiguous-label');
    expect(atlas.indexesForLabel('Plate1')).toEqual([]);
  });

  it('caps the candidate list in the error message rather than printing all of it', () => {
    const atlas = buildAtlas({
      pageCount: 40,
      labelRanges: [{ startIndex: 0, style: 'none', prefix: 'unnumbered' }],
    });
    const message = messageOf(() => atlas.indexForLabel('unnumbered'));
    expect(message).toContain('40 different physical pages');
    expect(message).toContain('34 more');
  });

  it('says something useful when the label is nowhere in the document', () => {
    const atlas = report();
    expect(codeOf(() => atlas.indexForLabel('999'))).toBe('unknown-label');
    const message = messageOf(() => atlas.indexForLabel('999'));
    expect(message).toContain('No page in this document prints the label "999"');
    expect(message).toContain('lowercase roman');
  });

  it('trims the query before resolving it', () => {
    const atlas = report();
    expect(atlas.indexForLabel('  xiv  ')).toBe(13);
    expect(atlas.resolveLabel('  xiv  ').query).toBe('xiv');
  });

  it('rejects a non string label instead of coercing it', () => {
    const atlas = report();
    expect(codeOf(() => atlas.indexForLabel(3 as unknown as string))).toBe('bad-input');
  });

  it('holds the round trip invariant for every page in the document', () => {
    const atlas = report();
    for (let index = 0; index < atlas.pageCount; index++) {
      expect(atlas.indexesForLabel(atlas.labelAt(index))).toContain(index);
    }
  });
});

describe('case folding is opt in, because folding invents ambiguity', () => {
  const mixed = (): PageLabelAtlas =>
    buildAtlas({
      pageCount: 10,
      labelRanges: [
        { startIndex: 0, style: 'roman-lower', start: 1 },
        { startIndex: 5, style: 'roman-upper', start: 1 },
      ],
    });

  it('keeps "iv" and "IV" as different pages by default', () => {
    const atlas = mixed();
    expect(atlas.labelAt(3)).toBe('iv');
    expect(atlas.labelAt(8)).toBe('IV');
    expect(atlas.indexForLabel('iv')).toBe(3);
    expect(atlas.indexForLabel('IV')).toBe(8);
    expect(atlas.collisions()).toEqual([]);
  });

  it('merges them and refuses, once folding is asked for', () => {
    const atlas = mixed();
    expect(atlas.indexesForLabel('iv', { caseSensitive: false })).toEqual([3, 8]);
    expect(codeOf(() => atlas.indexForLabel('iv', { caseSensitive: false }))).toBe(
      'ambiguous-label',
    );
  });

  it('folds the prefix as well as the value', () => {
    const atlas = buildAtlas({
      pageCount: 10,
      labelRanges: [{ startIndex: 0, style: 'decimal', prefix: 'App-', start: 1 }],
    });
    expect(atlas.indexesForLabel('app-4')).toEqual([]);
    expect(atlas.indexForLabel('app-4', { caseSensitive: false })).toBe(3);
  });
});

describe('building the atlas refuses inputs that would label pages wrongly', () => {
  it('rejects a page count that is not a positive whole number', () => {
    expect(codeOf(() => buildAtlas({ pageCount: 0, labelRanges: defaultLabelRanges() }))).toBe(
      'bad-input',
    );
    expect(codeOf(() => buildAtlas({ pageCount: 2.5, labelRanges: defaultLabelRanges() }))).toBe(
      'bad-input',
    );
  });

  it('rejects an empty range list', () => {
    expect(codeOf(() => buildAtlas({ pageCount: 10, labelRanges: [] }))).toBe('unlabeled-pages');
  });

  it('rejects a range list that leaves the opening pages unlabeled', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 10,
        labelRanges: [{ startIndex: 3, style: 'decimal', start: 1 }],
      }),
    );
    expect(code).toBe('unlabeled-pages');
  });

  it('rejects ranges that are not in strictly ascending order', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 40,
        labelRanges: [
          { startIndex: 0, style: 'decimal', start: 1 },
          { startIndex: 20, style: 'decimal', start: 1 },
          { startIndex: 10, style: 'decimal', start: 1 },
        ],
      }),
    );
    expect(code).toBe('range-order');
  });

  it('rejects two ranges starting on the same page', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 40,
        labelRanges: [
          { startIndex: 0, style: 'decimal', start: 1 },
          { startIndex: 0, style: 'roman-lower', start: 1 },
        ],
      }),
    );
    expect(code).toBe('range-order');
  });

  it('rejects a range that starts past the end of the document', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 10,
        labelRanges: [
          { startIndex: 0, style: 'decimal', start: 1 },
          { startIndex: 10, style: 'decimal', start: 1 },
        ],
      }),
    );
    expect(code).toBe('range-bounds');
  });

  it('rejects an unknown numbering style rather than guessing decimal', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 10,
        labelRanges: [{ startIndex: 0, style: 'arabic' as never, start: 1 }],
      }),
    );
    expect(code).toBe('bad-input');
  });

  it('rejects a start value below 1', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 10,
        labelRanges: [{ startIndex: 0, style: 'decimal', start: 0 }],
      }),
    );
    expect(code).toBe('bad-input');
  });

  it('rejects a negative startIndex', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 10,
        labelRanges: [{ startIndex: -1, style: 'decimal', start: 1 }],
      }),
    );
    expect(code).toBe('unlabeled-pages');
  });

  it('refuses a roman range that would run past 3999 at build time', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 200,
        labelRanges: [{ startIndex: 0, style: 'roman-upper', start: 3900 }],
      }),
    );
    expect(code).toBe('value-overflow');
    const message = messageOf(() =>
      buildAtlas({
        pageCount: 200,
        labelRanges: [{ startIndex: 0, style: 'roman-upper', start: 3900 }],
      }),
    );
    expect(message).toContain('4099');
  });

  it('allows a roman range that stops exactly at 3999', () => {
    const atlas = buildAtlas({
      pageCount: 100,
      labelRanges: [{ startIndex: 0, style: 'roman-upper', start: 3900 }],
    });
    expect(atlas.labelAt(99)).toBe('MMMCMXCIX');
  });

  it('defaults prefix to empty and start to 1', () => {
    const atlas = buildAtlas({
      pageCount: 3,
      labelRanges: [{ startIndex: 0, style: 'decimal' }],
    });
    expect(atlas.labelAt(0)).toBe('1');
    expect(atlas.ranges[0]?.prefix).toBe('');
    expect(atlas.ranges[0]?.start).toBe(1);
  });

  it('fills in each range end from the next range start', () => {
    const atlas = report();
    expect(atlas.ranges.map((r) => [r.startIndex, r.endIndex])).toEqual([
      [0, 14],
      [14, 209],
      [209, 240],
    ]);
  });

  it('rejects a physical index outside the document and hints at the cause', () => {
    const atlas = buildAtlas({ pageCount: 5, labelRanges: defaultLabelRanges() });
    expect(codeOf(() => atlas.labelAt(5))).toBe('index-out-of-range');
    expect(codeOf(() => atlas.labelAt(-1))).toBe('index-out-of-range');
    expect(messageOf(() => atlas.labelAt(5))).toContain('one based viewer page number');
  });
});

describe('character offsets', () => {
  const PAGES = [
    'front matter one',
    'front matter two',
    'body page one',
    'body page two',
    '',
    'body page four',
  ];

  const textual = (): PageLabelAtlas =>
    buildAtlasFromPageTexts(PAGES, [
      { startIndex: 0, style: 'roman-lower', start: 1 },
      { startIndex: 2, style: 'decimal', start: 1 },
    ]);

  it('derives extents that cover the joined text exactly', () => {
    const atlas = textual();
    expect(atlas.hasCharacterOffsets).toBe(true);
    expect(atlas.textLength).toBe(PAGES.join('\n').length);
    expect(atlas.extentAt(0)).toEqual({ start: 0, end: 17 });
    expect(atlas.extentAt(5)).toEqual({ start: 63, end: 77 });
  });

  it('maps an offset to the page whose text contains it', () => {
    const atlas = textual();
    expect(atlas.indexForOffset(0)).toBe(0);
    expect(atlas.indexForOffset(17)).toBe(1);
    expect(atlas.indexForOffset(34)).toBe(2);
    expect(atlas.labelAt(atlas.indexForOffset(34))).toBe('1');
    expect(atlas.indexForOffset(76)).toBe(5);
  });

  it('attributes the separator to the page it follows', () => {
    const atlas = textual();
    // Offset 16 is the newline joined onto the end of page one.
    expect(atlas.indexForOffset(16)).toBe(0);
  });

  it('rejects an offset past the end of the text', () => {
    const atlas = textual();
    expect(codeOf(() => atlas.indexForOffset(77))).toBe('offset-out-of-range');
    expect(messageOf(() => atlas.indexForOffset(77))).toContain('ends at offset 77');
  });

  it('rejects a negative or fractional offset', () => {
    const atlas = textual();
    expect(codeOf(() => atlas.indexForOffset(-1))).toBe('bad-input');
    expect(codeOf(() => atlas.indexForOffset(1.5))).toBe('bad-input');
  });

  it('never lets a page with no text layer claim an offset', () => {
    const atlas = buildAtlas({
      pageCount: 3,
      labelRanges: defaultLabelRanges(),
      pageExtents: [
        { start: 0, end: 10 },
        { start: 10, end: 10 },
        { start: 10, end: 20 },
      ],
    });
    expect(atlas.indexForOffset(9)).toBe(0);
    expect(atlas.indexForOffset(10)).toBe(2);
    expect(atlas.extentAt(1)).toEqual({ start: 10, end: 10 });
  });

  it('reports a gap between pages rather than picking a neighbour', () => {
    const atlas = buildAtlas({
      pageCount: 3,
      labelRanges: defaultLabelRanges(),
      pageExtents: [
        { start: 0, end: 10 },
        { start: 20, end: 30 },
        { start: 30, end: 40 },
      ],
    });
    expect(codeOf(() => atlas.indexForOffset(15))).toBe('offset-in-gap');
    const message = messageOf(() => atlas.indexForOffset(15));
    expect(message).toContain('physical page 1 ends at offset 10');
    expect(message).toContain('physical page 2 begins at offset 20');
  });

  it('rejects an offset before the text begins', () => {
    const atlas = buildAtlas({
      pageCount: 2,
      labelRanges: defaultLabelRanges(),
      pageExtents: [
        { start: 5, end: 10 },
        { start: 10, end: 20 },
      ],
    });
    expect(codeOf(() => atlas.indexForOffset(2))).toBe('offset-out-of-range');
  });

  it('refuses offset questions when the atlas was built without extents', () => {
    const atlas = report();
    expect(atlas.hasCharacterOffsets).toBe(false);
    expect(atlas.textLength).toBeNull();
    expect(codeOf(() => atlas.indexForOffset(10))).toBe('no-offsets');
    expect(codeOf(() => atlas.extentAt(0))).toBe('no-offsets');
    expect(codeOf(() => atlas.indexesForSpan(0, 5))).toBe('no-offsets');
    expect(messageOf(() => atlas.indexForOffset(10))).toContain('buildAtlasFromPageTexts');
  });

  it('rejects extents that do not line up with the page count', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 3,
        labelRanges: defaultLabelRanges(),
        pageExtents: [{ start: 0, end: 10 }],
      }),
    );
    expect(code).toBe('extent-count');
  });

  it('rejects overlapping extents, since one character cannot be on two pages', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 2,
        labelRanges: defaultLabelRanges(),
        pageExtents: [
          { start: 0, end: 10 },
          { start: 5, end: 20 },
        ],
      }),
    );
    expect(code).toBe('extent-order');
  });

  it('rejects a reversed extent', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 1,
        labelRanges: defaultLabelRanges(),
        pageExtents: [{ start: 10, end: 4 }],
      }),
    );
    expect(code).toBe('extent-order');
  });

  it('rejects a negative first extent', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 1,
        labelRanges: defaultLabelRanges(),
        pageExtents: [{ start: -1, end: 4 }],
      }),
    );
    expect(code).toBe('extent-order');
  });

  it('rejects non integer extent bounds', () => {
    const code = codeOf(() =>
      buildAtlas({
        pageCount: 1,
        labelRanges: defaultLabelRanges(),
        pageExtents: [{ start: 0, end: 4.5 }],
      }),
    );
    expect(code).toBe('bad-input');
  });

  it('rejects page texts that are not strings', () => {
    expect(
      codeOf(() =>
        buildAtlasFromPageTexts(['a', 3 as unknown as string], defaultLabelRanges()),
      ),
    ).toBe('bad-input');
    expect(
      codeOf(() =>
        buildAtlasFromPageTexts('one big string' as unknown as string[], defaultLabelRanges()),
      ),
    ).toBe('bad-input');
  });

  it('honours a custom joiner', () => {
    const atlas = buildAtlasFromPageTexts(['ab', 'cd'], defaultLabelRanges(), {
      joiner: '\f\n',
    });
    expect(atlas.extentAt(0)).toEqual({ start: 0, end: 4 });
    expect(atlas.extentAt(1)).toEqual({ start: 4, end: 6 });
    expect(atlas.textLength).toBe(['ab', 'cd'].join('\f\n').length);
  });
});

describe('spans across page breaks', () => {
  const PAGES = ['front one', 'front two', 'body one', 'body two', 'body three'];
  const spanning = (): PageLabelAtlas =>
    buildAtlasFromPageTexts(PAGES, [
      { startIndex: 0, style: 'roman-lower', start: 1 },
      { startIndex: 2, style: 'decimal', start: 1 },
    ]);

  it('returns every page a quotation touches', () => {
    const atlas = spanning();
    // page 2 runs [20, 29), page 3 runs [29, 38)
    expect(atlas.indexesForSpan(25, 32)).toEqual([2, 3]);
    expect(atlas.indexesForSpan(21, 25)).toEqual([2]);
  });

  it('rejects an empty or reversed span', () => {
    const atlas = spanning();
    expect(codeOf(() => atlas.indexesForSpan(5, 5))).toBe('span-empty');
    expect(codeOf(() => atlas.indexesForSpan(9, 3))).toBe('span-empty');
  });

  it('rejects a span that lies entirely in a gap', () => {
    const atlas = buildAtlas({
      pageCount: 2,
      labelRanges: defaultLabelRanges(),
      pageExtents: [
        { start: 0, end: 10 },
        { start: 20, end: 30 },
      ],
    });
    expect(codeOf(() => atlas.indexesForSpan(12, 18))).toBe('offset-out-of-range');
  });

  it('collapses a span inside one range into a page range citation', () => {
    const atlas = spanning();
    const citation = atlas.citeSpan(25, 32);
    expect(citation.pages.map((p) => p.label)).toEqual(['1', '2']);
    expect(citation.text).toBe('pp. 1-2');
    expect(citation.crossesRange).toBe(false);
  });

  it('never writes a backwards range across a numbering change', () => {
    const atlas = spanning();
    // page 1 runs [10, 20), page 2 runs [20, 29): "ii" into "1".
    const citation = atlas.citeSpan(15, 25);
    expect(citation.crossesRange).toBe(true);
    expect(citation.text).toBe('pp. ii, 1');
    expect(citation.text).not.toContain('ii-1');
  });

  it('cites a single page span without the plural marker', () => {
    const atlas = spanning();
    expect(atlas.citeSpan(21, 25).text).toBe('p. 1');
  });

  it('qualifies rather than refuses ambiguous labels inside a span', () => {
    // The span already pins the physical pages, so there is nothing to
    // guess. The qualifier passes that on to the reader.
    const atlas = buildAtlasFromPageTexts(
      ['aaaa', 'bbbb', 'cccc', 'dddd'],
      [
        { startIndex: 0, style: 'decimal', start: 1 },
        { startIndex: 2, style: 'decimal', start: 1 },
      ],
    );
    const citation = atlas.citeSpan(11, 16);
    expect(citation.pages.map((p) => p.occurrence?.ordinal)).toEqual([2, 2]);
    expect(citation.text).toBe('pp. 1 (occurrence 2 of 2), 2 (occurrence 2 of 2)');
  });

  it('can be told to refuse inside a span as well', () => {
    const atlas = buildAtlasFromPageTexts(
      ['aaaa', 'bbbb', 'cccc', 'dddd'],
      [
        { startIndex: 0, style: 'decimal', start: 1 },
        { startIndex: 2, style: 'decimal', start: 1 },
      ],
    );
    expect(codeOf(() => atlas.citeSpan(11, 16, { onAmbiguous: 'throw' }))).toBe(
      'ambiguous-label',
    );
  });
});

describe('citation rendering', () => {
  it('renders a printed label with the p. marker', () => {
    const atlas = report();
    expect(formatCitation(atlas.citeIndex(13))).toBe('p. xiv');
  });

  it('says which number it is giving you when nothing is printed', () => {
    const atlas = buildAtlas({
      pageCount: 3,
      labelRanges: [{ startIndex: 0, style: 'none' }],
    });
    expect(atlas.labelAt(0)).toBe('');
    const citation = atlas.citeIndex(0, { onAmbiguous: 'qualify' });
    expect(formatCitation(citation)).toBe('physical page 1 (occurrence 1 of 3)');
  });

  it('renders nothing sensible for an empty page list without crashing', () => {
    expect(formatSpanCitation([])).toBe('no pages');
  });

  it('cites by label when the label is unambiguous', () => {
    const atlas = report();
    const citation = atlas.citeLabel('xiv');
    expect(citation.index).toBe(13);
    expect(citation.viewerPage).toBe(14);
    expect(citation.style).toBe('roman-lower');
  });

  it('refuses to cite by an ambiguous label', () => {
    expect(codeOf(() => report().citeLabel('3'))).toBe('ambiguous-label');
  });

  it('cites from a character offset, which is what disambiguates page 3', () => {
    // The quoted text pins the physical page, so the appendix page 3 and
    // the body page 3 stop being interchangeable.
    const atlas = buildAtlasFromPageTexts(
      ['body a', 'body b', 'body c', 'appx a', 'appx b', 'appx c'],
      [
        { startIndex: 0, style: 'decimal', start: 1 },
        { startIndex: 3, style: 'decimal', start: 1 },
      ],
    );
    expect(codeOf(() => atlas.citeLabel('3'))).toBe('ambiguous-label');
    const fromBody = atlas.citeOffset(15, { onAmbiguous: 'qualify' });
    const fromAppendix = atlas.citeOffset(36, { onAmbiguous: 'qualify' });
    expect(fromBody.index).toBe(2);
    expect(fromAppendix.index).toBe(5);
    expect(fromBody.label).toBe('3');
    expect(fromAppendix.label).toBe('3');
    expect(fromBody.occurrence).toEqual({ ordinal: 1, total: 2 });
    expect(fromAppendix.occurrence).toEqual({ ordinal: 2, total: 2 });
  });

  it('carries the range ordinal so a caller can tell body from appendix', () => {
    const atlas = report();
    expect(atlas.citeIndex(0).rangeOrdinal).toBe(0);
    expect(atlas.citeIndex(150).rangeOrdinal).toBe(1);
    expect(atlas.citeIndex(211, { onAmbiguous: 'qualify' }).rangeOrdinal).toBe(2);
  });
});

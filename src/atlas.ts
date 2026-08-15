/**
 * The atlas itself: physical index, printed label and character offset,
 * mapped to each other, with the two lossy directions refused instead of
 * guessed.
 *
 * The reverse direction, label back to page, is not a function. It is a
 * relation, and the obvious implementation loses that. Building a plain
 * object keyed by label works perfectly on a document whose labels happen
 * to be unique, and on an appendix that restarts at 1 the later assignment
 * silently wins: the key "3" ends up pointing at the appendix page and
 * every citation to page 3 resolves 195 pages away from where it belongs.
 * Nothing throws, the page exists, the label matches, and the only signal
 * is a human reading the printed citation weeks later.
 *
 * So the labels live in an ordered range list and stay there. Resolution
 * walks every range, parses the query against that range's own prefix and
 * style, and collects every page that could be meant. There is no
 * short circuit on the first hit, because the first hit is exactly what
 * the broken version returns.
 */

import { AtlasError, joinList } from './errors.js';
import {
  formatLabelValue,
  isLabelStyle,
  maxPrintableValue,
  parseLabelValue,
  startsWithPrefix,
  styleName,
  type LabelStyle,
} from './labels.js';
import {
  formatSpanCitation,
  type Citation,
  type SpanCitation,
} from './citation.js';

/** One numbering run, as the caller declares it. */
export interface PageLabelRange {
  /** Zero based physical index of the first page in this run. */
  startIndex: number;
  /**
   * Required, with no default on purpose. The PDF specification treats a
   * missing numbering style as "no numbering at all", while almost every
   * caller writing a range by hand means decimal. Either default silently
   * produces the wrong label for the other intent, so the atlas makes you
   * say which one you mean.
   */
  style: LabelStyle;
  /** Printed before the value. Defaults to the empty string. */
  prefix?: string;
  /** First printed value in this run. Defaults to 1. */
  start?: number;
}

/** A numbering run after validation, with its end and length filled in. */
export interface ResolvedRange {
  readonly ordinal: number;
  readonly startIndex: number;
  /** Exclusive. */
  readonly endIndex: number;
  readonly style: LabelStyle;
  readonly prefix: string;
  readonly start: number;
  /** Exclusive upper bound of the printed values in this run. */
  readonly endValue: number;
}

/** Half open character range of one page inside the concatenated text. */
export interface PageExtent {
  readonly start: number;
  /** Exclusive. A page with no extractable text has `end === start`. */
  readonly end: number;
}

export interface AtlasInput {
  pageCount: number;
  labelRanges: readonly PageLabelRange[];
  /** Optional. One entry per physical page, ascending and non overlapping. */
  pageExtents?: readonly PageExtent[];
}

export interface LookupOptions {
  /**
   * Defaults to true. Folding case merges the uppercase and lowercase
   * roman runs of a document that uses both, which manufactures an
   * ambiguity the document does not have. It is available because plenty
   * of citation sources arrive lowercased, but you have to ask for it.
   */
  caseSensitive?: boolean;
}

export interface CitationOptions extends LookupOptions {
  /**
   * What to do when the page's printed label is not unique in the
   * document. Defaults to `throw`.
   */
  onAmbiguous?: 'throw' | 'qualify';
}

export interface LabelMatch {
  readonly index: number;
  readonly rangeOrdinal: number;
}

export interface LabelResolution {
  /** The query after trimming. */
  readonly query: string;
  /** Every physical page that prints this label, in document order. */
  readonly matches: readonly LabelMatch[];
  readonly unique: boolean;
}

export interface LabelCollision {
  readonly label: string;
  readonly indexes: readonly number[];
}

/** A single decimal run starting at 1 on the first physical page. */
export function defaultLabelRanges(): PageLabelRange[] {
  return [{ startIndex: 0, style: 'decimal', start: 1 }];
}

function requirePageCount(pageCount: number): void {
  if (!Number.isSafeInteger(pageCount) || pageCount < 1) {
    throw new AtlasError(
      `pageCount must be a whole number of at least 1, but it was ${String(pageCount)}. An atlas over zero pages cannot answer any question it is asked, so building one would only defer the failure to the first lookup. Pass the real page count of the document.`,
      'bad-input',
    );
  }
}

function resolveRanges(
  pageCount: number,
  ranges: readonly PageLabelRange[],
): ResolvedRange[] {
  if (ranges.length === 0) {
    throw new AtlasError(
      'labelRanges is empty, so no physical page in this document has a printed label. Every page must fall inside exactly one label range, otherwise a citation into the document has nothing to print and the caller is forced to invent a number. Pass defaultLabelRanges() if the document really is numbered 1 upward from its first page.',
      'unlabeled-pages',
    );
  }

  const first = ranges[0];
  if (first === undefined || first.startIndex !== 0) {
    const missing = first === undefined ? 0 : first.startIndex;
    throw new AtlasError(
      `The first label range starts at physical index ${missing}, so physical pages 1 through ${missing} would have no printed label at all. Every physical page must fall inside a label range, otherwise a citation into those pages has nothing to print. Add a leading range with startIndex 0 covering the front matter.`,
      'unlabeled-pages',
    );
  }

  const resolved: ResolvedRange[] = [];
  for (let i = 0; i < ranges.length; i++) {
    const raw = ranges[i];
    if (raw === undefined) continue;

    if (!Number.isSafeInteger(raw.startIndex) || raw.startIndex < 0) {
      throw new AtlasError(
        `Label range ${i} has startIndex ${String(raw.startIndex)}, which is not a whole number of at least 0. startIndex is a zero based physical page index, so a negative or fractional value cannot name a page. Use 0 for the first sheet of the document.`,
        'bad-input',
      );
    }
    if (raw.startIndex >= pageCount) {
      throw new AtlasError(
        `Label range ${i} starts at physical index ${raw.startIndex}, but the document only has ${pageCount} pages, the last of which is index ${pageCount - 1}. A range beyond the end of the document covers no pages, and keeping it would make the preceding range look shorter than it is and shift every label in it. Drop the range, or correct pageCount.`,
        'range-bounds',
      );
    }

    const previous = resolved[resolved.length - 1];
    if (previous !== undefined && raw.startIndex <= previous.startIndex) {
      throw new AtlasError(
        `Label range ${i} starts at physical index ${raw.startIndex}, which is not after label range ${i - 1} at physical index ${previous.startIndex}. Ranges must be listed in strictly ascending order of startIndex, because the atlas derives each range's length from where the next one begins, and an out of order list produces negative lengths and labels that quietly belong to the wrong pages. Sort labelRanges by startIndex before building.`,
        'range-order',
      );
    }

    if (!isLabelStyle(raw.style)) {
      throw new AtlasError(
        `Label range ${i} has style ${JSON.stringify(raw.style)}, which is not a numbering style this module knows. The style decides what a reader sees printed on the page, so guessing one would print labels the document does not carry. Use one of: decimal, roman-upper, roman-lower, letter-upper, letter-lower, none.`,
        'bad-input',
      );
    }

    const start = raw.start ?? 1;
    if (!Number.isSafeInteger(start) || start < 1) {
      throw new AtlasError(
        `Label range ${i} has start ${String(start)}, which is not a whole number of at least 1. Printed page numbering begins at 1, and a start below it would render labels no page carries. Set start to the first value actually printed in this run, or leave it out to default to 1.`,
        'bad-input',
      );
    }

    const prefix = raw.prefix ?? '';
    if (typeof prefix !== 'string') {
      throw new AtlasError(
        `Label range ${i} has a prefix that is not a string. The prefix is printed verbatim in front of the value, so a non string would end up coerced into the label text. Pass a string, or leave prefix out for no prefix.`,
        'bad-input',
      );
    }

    // endIndex is patched below once the next range's start is known. The
    // last range runs to the end of the document.
    resolved.push({
      ordinal: resolved.length,
      startIndex: raw.startIndex,
      endIndex: pageCount,
      style: raw.style,
      prefix,
      start,
      endValue: start,
    });
  }

  const finished: ResolvedRange[] = [];
  for (let i = 0; i < resolved.length; i++) {
    const current = resolved[i];
    if (current === undefined) continue;
    const next = resolved[i + 1];
    const endIndex = next === undefined ? pageCount : next.startIndex;
    const length = endIndex - current.startIndex;
    const endValue = current.start + length;

    if (current.style !== 'none') {
      const highest = endValue - 1;
      const limit = maxPrintableValue(current.style);
      if (highest > limit) {
        throw new AtlasError(
          `Label range ${i} covers ${length} pages starting at value ${current.start}, so its last page would print the value ${highest}, which the ${styleName(current.style)} style cannot express (it stops at ${limit}). A label the document could never print would resolve to a page no reader can find, and catching it here names the document rather than leaving a citation to fail months from now. Split the range, or use the decimal style.`,
          'value-overflow',
        );
      }
    }

    finished.push({ ...current, endIndex, endValue });
  }

  return finished;
}

function validateExtents(pageCount: number, extents: readonly PageExtent[]): PageExtent[] {
  if (extents.length !== pageCount) {
    throw new AtlasError(
      `pageExtents has ${extents.length} entries but the document has ${pageCount} pages. Extents are matched to pages by position, so a mismatched length silently attributes each page's text to a different page and every offset based citation lands somewhere else. Supply exactly one extent per physical page, using an empty extent for a page with no extractable text.`,
      'extent-count',
    );
  }

  const out: PageExtent[] = [];
  for (let i = 0; i < extents.length; i++) {
    const extent = extents[i];
    if (extent === undefined) continue;
    if (!Number.isSafeInteger(extent.start) || !Number.isSafeInteger(extent.end)) {
      throw new AtlasError(
        `The extent for physical page ${i + 1} has non integer bounds (start ${String(extent.start)}, end ${String(extent.end)}). Character offsets index into a string, so a fractional bound cannot name a character boundary. Round the bounds to whole character offsets before building.`,
        'bad-input',
      );
    }
    if (extent.end < extent.start) {
      throw new AtlasError(
        `The extent for physical page ${i + 1} ends at ${extent.end}, before it starts at ${extent.start}. A reversed extent contains no characters and would make every offset in the surrounding pages resolve to the wrong side of it. Use end equal to start for a page with no extractable text.`,
        'extent-order',
      );
    }
    const previous = out[out.length - 1];
    if (previous === undefined) {
      if (extent.start < 0) {
        throw new AtlasError(
          `The extent for physical page 1 starts at ${extent.start}, which is before the beginning of the text. Offsets are indexes into the concatenated document text and cannot be negative. Start the first page at 0, or at the offset where the document text actually begins.`,
          'extent-order',
        );
      }
    } else if (extent.start < previous.end) {
      throw new AtlasError(
        `The extent for physical page ${i + 1} starts at ${extent.start}, which is inside physical page ${i} (it runs to ${previous.end}). Overlapping extents make one character belong to two pages, so an offset in the overlap has no single correct citation and the resolver would have to pick one. Rebuild the extents so each page begins at or after the previous page's end.`,
        'extent-order',
      );
    }
    out.push({ start: extent.start, end: extent.end });
  }
  return out;
}

export class PageLabelAtlas {
  readonly pageCount: number;
  readonly ranges: readonly ResolvedRange[];
  readonly #extents: readonly PageExtent[] | null;

  constructor(input: AtlasInput) {
    requirePageCount(input.pageCount);
    this.pageCount = input.pageCount;
    this.ranges = resolveRanges(input.pageCount, input.labelRanges);
    this.#extents =
      input.pageExtents === undefined
        ? null
        : validateExtents(input.pageCount, input.pageExtents);
  }

  get hasCharacterOffsets(): boolean {
    return this.#extents !== null;
  }

  /** Total length of the concatenated text, or null without extents. */
  get textLength(): number | null {
    const extents = this.#extents;
    if (extents === null) return null;
    const last = extents[extents.length - 1];
    return last === undefined ? 0 : last.end;
  }

  #assertIndex(index: number): void {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.pageCount) {
      throw new AtlasError(
        `Physical page index ${String(index)} is outside this document, which has ${this.pageCount} pages numbered 0 through ${this.pageCount - 1}. Indexes here are zero based physical positions, so a value of ${this.pageCount} is the classic sign that a one based viewer page number was passed instead. Subtract one if that is what happened.`,
        'index-out-of-range',
      );
    }
  }

  /** The label range covering a physical index. */
  rangeAt(index: number): ResolvedRange {
    this.#assertIndex(index);
    let low = 0;
    let high = this.ranges.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      const candidate = this.ranges[mid];
      if (candidate !== undefined && candidate.startIndex <= index) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    const found = this.ranges[low];
    if (found === undefined) {
      throw new AtlasError(
        `No label range covers physical page index ${index}, which should be impossible because the atlas refuses to build with unlabeled pages. This is a bug in page-label-atlas. Please report the label ranges that produced it.`,
        'unlabeled-pages',
      );
    }
    return found;
  }

  /** The exact string printed on a physical page. */
  labelAt(index: number): string {
    const range = this.rangeAt(index);
    const value = range.start + (index - range.startIndex);
    return range.prefix + formatLabelValue(range.style, value);
  }

  /** The character extent of a physical page. */
  extentAt(index: number): PageExtent {
    this.#assertIndex(index);
    const extents = this.#requireExtents(`the extent of physical page ${index + 1}`);
    const extent = extents[index];
    if (extent === undefined) {
      throw new AtlasError(
        `No character extent is recorded for physical page ${index + 1}, which should be impossible because the atlas validates that there is one extent per page at build time. This is a bug in page-label-atlas.`,
        'extent-count',
      );
    }
    return extent;
  }

  #requireExtents(what: string): readonly PageExtent[] {
    const extents = this.#extents;
    if (extents === null) {
      throw new AtlasError(
        `This atlas was built without character offsets, so it cannot report ${what}. Offsets are optional because a label map is useful on its own, but nothing can be derived from text positions without them. Pass pageExtents to buildAtlas, or use buildAtlasFromPageTexts, which computes the extents from the page text itself.`,
        'no-offsets',
      );
    }
    return extents;
  }

  /**
   * Every physical page that prints this label, in document order.
   *
   * This walks all ranges and never stops early. Stopping at the first
   * range that parses the query is what a keyed lookup table amounts to,
   * and on a document with a restarted appendix it returns whichever range
   * happened to be checked first while the other candidate disappears.
   */
  resolveLabel(label: string, options?: LookupOptions): LabelResolution {
    if (typeof label !== 'string') {
      throw new AtlasError(
        `A page label must be a string, but ${JSON.stringify(label)} was passed. Labels are printed text such as "xiv" or "A-3", not numbers, because a number cannot express roman front matter or a prefixed appendix. Convert the value to its printed form first.`,
        'bad-input',
      );
    }
    const caseSensitive = options?.caseSensitive ?? true;
    const query = label.trim();
    const matches: LabelMatch[] = [];

    for (const range of this.ranges) {
      if (!startsWithPrefix(query, range.prefix, caseSensitive)) continue;
      const rest = query.slice(range.prefix.length);

      if (range.style === 'none') {
        // Nothing is printed after the prefix, so every page in the run
        // carries the identical label. All of them are candidates, and
        // returning only the first would make a four page plate insert
        // look like a single citable page.
        if (rest.length !== 0) continue;
        for (let i = range.startIndex; i < range.endIndex; i++) {
          matches.push({ index: i, rangeOrdinal: range.ordinal });
        }
        continue;
      }

      const value = parseLabelValue(range.style, rest, caseSensitive);
      if (value === null) continue;
      if (value < range.start || value >= range.endValue) continue;
      matches.push({
        index: range.startIndex + (value - range.start),
        rangeOrdinal: range.ordinal,
      });
    }

    matches.sort((a, b) => a.index - b.index);
    return { query, matches, unique: matches.length === 1 };
  }

  /** Every candidate index for a label. Empty when the label is not printed anywhere. */
  indexesForLabel(label: string, options?: LookupOptions): number[] {
    return this.resolveLabel(label, options).matches.map((m) => m.index);
  }

  /**
   * The one physical page that prints this label, or a refusal.
   *
   * There is no "pick the first" fallback, because the first candidate is
   * right exactly as often as it is wrong and the caller cannot tell which
   * happened.
   */
  indexForLabel(label: string, options?: LookupOptions): number {
    const resolution = this.resolveLabel(label, options);
    const only = resolution.matches[0];
    if (only === undefined) {
      throw new AtlasError(
        `No page in this document prints the label ${JSON.stringify(resolution.query)}. The document is labelled as ${this.#rangeSummary()}. A label that is not printed anywhere usually means the citation came from a different edition, or that a physical page number was passed where a printed label was expected. Check labelAt(index) for what a given physical page actually prints.`,
        'unknown-label',
      );
    }
    if (resolution.matches.length > 1) {
      throw new AtlasError(
        `The label ${JSON.stringify(resolution.query)} is printed on ${resolution.matches.length} different physical pages in this document: ${this.#describeMatches(resolution.matches)}. Resolving it to one of them would send a reader to a page that does not contain the quoted text, and the mistake is invisible from the inside because the page exists and its printed label matches. Choose a candidate explicitly with indexesForLabel, or resolve from the quoted text with indexForOffset so the physical page comes from the characters you actually quoted.`,
        'ambiguous-label',
      );
    }
    return only.index;
  }

  #describeMatches(matches: readonly LabelMatch[], limit = 6): string {
    const shown = matches.slice(0, limit).map((m) => {
      const range = this.ranges[m.rangeOrdinal];
      const where =
        range === undefined
          ? ''
          : ` (label range ${m.rangeOrdinal}, ${styleName(range.style)} starting at ${range.start})`;
      return `physical page ${m.index + 1}${where}`;
    });
    if (matches.length > limit) {
      shown.push(`${matches.length - limit} more`);
    }
    return joinList(shown);
  }

  #rangeSummary(): string {
    return joinList(
      this.ranges.map((r) => {
        const prefix = r.prefix.length === 0 ? '' : ` with prefix ${JSON.stringify(r.prefix)}`;
        return `physical pages ${r.startIndex + 1} to ${r.endIndex} in ${styleName(r.style)}${prefix} starting at ${r.start}`;
      }),
    );
  }

  /** The physical page containing a character offset. */
  indexForOffset(offset: number): number {
    const extents = this.#requireExtents(`the page at character offset ${String(offset)}`);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new AtlasError(
        `Character offset ${String(offset)} is not a whole number of at least 0. Offsets index into the concatenated document text, so a negative or fractional offset cannot name a character. Pass the index of the first character of the quoted text.`,
        'bad-input',
      );
    }

    const candidateIndex = lastStartAtOrBefore(extents, offset);
    const candidate = extents[candidateIndex];
    if (candidate !== undefined && candidate.start <= offset && offset < candidate.end) {
      return candidateIndex;
    }

    const firstExtent = extents[0];
    const lastExtent = extents[extents.length - 1];
    if (firstExtent === undefined || lastExtent === undefined) {
      throw new AtlasError(
        `Character offset ${offset} cannot be resolved because this atlas has no page extents at all, which should be impossible after validation. This is a bug in page-label-atlas.`,
        'extent-count',
      );
    }
    if (offset < firstExtent.start) {
      throw new AtlasError(
        `Character offset ${offset} is before the start of the document text, which begins at offset ${firstExtent.start}. An offset outside the text belongs to no page, and inventing the first page for it would produce a citation to text that is not there. Check that the offset was measured against the same concatenated text the extents describe.`,
        'offset-out-of-range',
      );
    }
    if (offset >= lastExtent.end) {
      throw new AtlasError(
        `Character offset ${offset} is past the end of the document text, which ends at offset ${lastExtent.end}. An offset outside the text belongs to no page. This is usually a sign that the offset was measured against a differently joined version of the text, for example one that used a different page separator.`,
        'offset-out-of-range',
      );
    }

    const next = extents[candidateIndex + 1];
    throw new AtlasError(
      `Character offset ${offset} falls between two pages: physical page ${candidateIndex + 1} ends at offset ${candidate?.end ?? 0} and physical page ${candidateIndex + 2} begins at offset ${next?.start ?? 0}. The characters in between belong to no page, usually because they are separators inserted while joining the page texts. Attributing them to a neighbour would put a citation on whichever side the resolver guessed, so the gap is reported instead. Move the offset onto a page, or build the extents so the separators belong to the page that precedes them.`,
      'offset-in-gap',
    );
  }

  /**
   * Every physical page a half open character span touches.
   *
   * A quotation that runs across a page break belongs to both pages, and
   * citing only the page the quote starts on hides the break from the
   * reader who then cannot find the second half.
   */
  indexesForSpan(start: number, end: number): number[] {
    const extents = this.#requireExtents(`the pages of the character span ${String(start)} to ${String(end)}`);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0) {
      throw new AtlasError(
        `A character span needs two whole, non negative offsets, but it was given start ${String(start)} and end ${String(end)}. Spans index into the concatenated document text. Pass the offsets of the first character and one past the last character of the quotation.`,
        'bad-input',
      );
    }
    if (end <= start) {
      throw new AtlasError(
        `The character span from ${start} to ${end} is empty or reversed, because end must be strictly greater than start in a half open span. An empty span touches no characters, so there is no page it can be said to come from, and answering with the page at the offset would silently turn a zero length selection into a citation. Pass end as one past the last quoted character.`,
        'span-empty',
      );
    }

    const from = Math.max(0, lastStartAtOrBefore(extents, start));
    const found: number[] = [];
    for (let i = from; i < extents.length; i++) {
      const extent = extents[i];
      if (extent === undefined) continue;
      if (extent.start >= end) break;
      if (extent.end > start && extent.start < end) found.push(i);
    }

    if (found.length === 0) {
      throw new AtlasError(
        `The character span from ${start} to ${end} does not overlap any page's text. It lies entirely in a gap between pages, or outside the document text, which runs from offset ${extents[0]?.start ?? 0} to ${extents[extents.length - 1]?.end ?? 0}. A span with no page cannot be cited. Check that the offsets were measured against the same concatenated text the extents describe.`,
        'offset-out-of-range',
      );
    }
    return found;
  }

  /**
   * `printedValue - viewerPage` for a page, or null when the label is not
   * a bare decimal number and the two are not comparable.
   *
   * This exists to make the first silent failure measurable. In a report
   * with fourteen roman numbered front matter pages, every citation built
   * as `index + 1` is off by exactly 14 and still verifies as correct,
   * because the reviewer checks it in a viewer whose page counter is also
   * physical and the quote really is on that sheet.
   */
  labelSkewAt(index: number): number | null {
    const range = this.rangeAt(index);
    if (range.style !== 'decimal' || range.prefix.length !== 0) return null;
    const value = range.start + (index - range.startIndex);
    return value - (index + 1);
  }

  /**
   * Throws unless every printed label in the document is exactly its
   * physical page number. Call it once at ingest to find out whether
   * `index + 1` was ever going to be safe for this document.
   */
  assertLabelsMatchPhysical(): void {
    for (const range of this.ranges) {
      const matches =
        range.style === 'decimal' &&
        range.prefix.length === 0 &&
        range.start === range.startIndex + 1;
      if (matches) continue;

      const example = range.startIndex;
      const label = this.labelAt(example);
      const skew = this.labelSkewAt(example);
      const drift =
        skew === null
          ? 'the printed label is not a decimal number at all, so there is no page number to compare against'
          : `a difference of ${Math.abs(skew)} ${Math.abs(skew) === 1 ? 'page' : 'pages'}`;
      throw new AtlasError(
        `The printed page labels in this document are not the physical page numbers. Physical page ${example + 1} prints the label ${JSON.stringify(label)}, ${drift}, because label range ${range.ordinal} numbers in ${styleName(range.style)} starting at ${range.start}. A citation built from the physical index plus one would name page ${example + 1} while the page itself says ${JSON.stringify(label)}, and it verifies as correct in any viewer whose page counter is also physical. Use labelAt or citeIndex so the citation carries the printed label.`,
        'bad-input',
      );
    }
  }

  /**
   * Every label printed on more than one physical page.
   *
   * This is the only operation that costs one step per page, and it exists
   * so a pipeline can find out at ingest whether this document can carry
   * unqualified citations at all. Resolution does not depend on it: the
   * resolver reads the range list and never materialises a per page map,
   * which is also why it never overwrites one candidate with another.
   */
  collisions(): LabelCollision[] {
    const byLabel = new Map<string, number[]>();
    for (let i = 0; i < this.pageCount; i++) {
      const label = this.labelAt(i);
      const bucket = byLabel.get(label);
      if (bucket === undefined) {
        byLabel.set(label, [i]);
      } else {
        bucket.push(i);
      }
    }
    const out: LabelCollision[] = [];
    for (const [label, indexes] of byLabel) {
      if (indexes.length > 1) out.push({ label, indexes });
    }
    out.sort((a, b) => (a.indexes[0] ?? 0) - (b.indexes[0] ?? 0));
    return out;
  }

  /** A citation for one physical page. */
  citeIndex(index: number, options?: CitationOptions): Citation {
    const range = this.rangeAt(index);
    const label = this.labelAt(index);

    // Asking the resolver how many pages print this same label costs one
    // pass over the range list, not one pass over the document. The whole
    // point of keeping labels as ranges is that this stays cheap enough to
    // do on every citation.
    //
    // The lookup options are passed through rather than pinned, so a
    // pipeline that resolves citations case insensitively also detects
    // ambiguity case insensitively. Checking under stricter rules than the
    // ones the citation will later be read under would certify a label as
    // unique and then have it resolve to two pages.
    const siblings = this.resolveLabel(label, options).matches;
    let occurrence: { ordinal: number; total: number } | null = null;

    if (siblings.length > 1) {
      const mode = options?.onAmbiguous ?? 'throw';
      if (mode === 'throw') {
        throw new AtlasError(
          `Physical page ${index + 1} prints the label ${JSON.stringify(label)}, but ${siblings.length} physical pages in this document print that same label: ${this.#describeMatches(siblings)}. A single page citation that says ${JSON.stringify(label)} does not tell a reader which one to turn to, and a reader who guesses lands on a page that does not contain the quoted text. Pass { onAmbiguous: 'qualify' } to get a citation that records which occurrence this is, or cite the surrounding character span so the citation carries enough context to be found.`,
          'ambiguous-label',
        );
      }
      const position = siblings.findIndex((m) => m.index === index);
      occurrence = { ordinal: position + 1, total: siblings.length };
    }

    return {
      label,
      index,
      viewerPage: index + 1,
      rangeOrdinal: range.ordinal,
      style: range.style,
      skew: this.labelSkewAt(index),
      occurrence,
    };
  }

  /** A citation for the one page printing a label, or a refusal. */
  citeLabel(label: string, options?: LookupOptions): Citation {
    return this.citeIndex(this.indexForLabel(label, options), {
      ...options,
      onAmbiguous: 'throw',
    });
  }

  /** A citation for the page containing a character offset. */
  citeOffset(offset: number, options?: CitationOptions): Citation {
    return this.citeIndex(this.indexForOffset(offset), options);
  }

  /**
   * A citation for a character span.
   *
   * Ambiguous labels are qualified rather than refused here, because a
   * span already pins the physical pages exactly: the caller is not
   * guessing which page 3 is meant, the text said which. The qualifier
   * tells the reader the same thing.
   */
  citeSpan(start: number, end: number, options?: CitationOptions): SpanCitation {
    const indexes = this.indexesForSpan(start, end);
    const mode = options?.onAmbiguous ?? 'qualify';
    const pages = indexes.map((i) => this.citeIndex(i, { ...options, onAmbiguous: mode }));
    const firstPage = pages[0];
    const lastPage = pages[pages.length - 1];
    const crossesRange =
      firstPage !== undefined &&
      lastPage !== undefined &&
      firstPage.rangeOrdinal !== lastPage.rangeOrdinal;
    return { pages, text: formatSpanCitation(pages), crossesRange };
  }

  /** A human readable report of how this document is numbered. */
  describe(): string {
    const lines: string[] = [];
    lines.push(
      `${this.pageCount} physical pages, ${this.ranges.length} label ${this.ranges.length === 1 ? 'range' : 'ranges'}, character offsets ${this.hasCharacterOffsets ? 'present' : 'absent'}`,
    );
    for (const range of this.ranges) {
      const firstLabel = this.labelAt(range.startIndex);
      const lastLabel = this.labelAt(range.endIndex - 1);
      const prefix = range.prefix.length === 0 ? '' : `, prefix ${JSON.stringify(range.prefix)}`;
      lines.push(
        `  [${range.ordinal}] physical pages ${range.startIndex + 1} to ${range.endIndex} (index ${range.startIndex} to ${range.endIndex - 1}): ${styleName(range.style)}${prefix}, prints ${JSON.stringify(firstLabel)} to ${JSON.stringify(lastLabel)}`,
      );
    }
    const duplicates = this.collisions();
    if (duplicates.length === 0) {
      lines.push('  every printed label is unique, so single page citations are safe');
    } else {
      const shown = duplicates
        .slice(0, 4)
        .map((c) => `${JSON.stringify(c.label)} on physical pages ${c.indexes.map((i) => i + 1).join(', ')}`);
      if (duplicates.length > 4) shown.push(`${duplicates.length - 4} more`);
      lines.push(`  ${duplicates.length} printed ${duplicates.length === 1 ? 'label is' : 'labels are'} not unique: ${joinList(shown)}`);
    }
    const firstMismatch = this.ranges.find(
      (r) => r.style !== 'decimal' || r.prefix.length !== 0 || r.start !== r.startIndex + 1,
    );
    if (firstMismatch !== undefined) {
      lines.push(
        `  printed labels are NOT the physical page numbers: physical page ${firstMismatch.startIndex + 1} prints ${JSON.stringify(this.labelAt(firstMismatch.startIndex))}`,
      );
    }
    return lines.join('\n');
  }
}

/** Index of the last extent whose start is at or before `offset`, or 0. */
function lastStartAtOrBefore(extents: readonly PageExtent[], offset: number): number {
  let low = 0;
  let high = extents.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    const candidate = extents[mid];
    if (candidate !== undefined && candidate.start <= offset) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low;
}

export function buildAtlas(input: AtlasInput): PageLabelAtlas {
  return new PageLabelAtlas(input);
}

export interface FromPageTextsOptions {
  /**
   * Inserted between page texts when they are concatenated. Defaults to a
   * single newline.
   */
  joiner?: string;
}

/**
 * Builds an atlas whose offsets index into `pageTexts.join(joiner)`.
 *
 * The joiner is attributed to the page that precedes it rather than left
 * as a gap between pages. It was emitted while that page was being
 * written, and leaving it unattributed would make an offset that lands on
 * a page break refuse to resolve, which is a hostile answer to a very
 * ordinary question. The consequence is that `extentAt(i)` for a non final
 * page includes the trailing separator, which is worth knowing if you
 * slice text out of it.
 */
export function buildAtlasFromPageTexts(
  pageTexts: readonly string[],
  labelRanges: readonly PageLabelRange[],
  options?: FromPageTextsOptions,
): PageLabelAtlas {
  if (!Array.isArray(pageTexts)) {
    throw new AtlasError(
      'pageTexts must be an array of strings, one entry per physical page. Passing a single joined string would give the atlas no way to tell where one page ends and the next begins, which is the only thing it needs the texts for. Split the extracted text by page first.',
      'bad-input',
    );
  }
  const joiner = options?.joiner ?? '\n';
  const extents: PageExtent[] = [];
  let offset = 0;
  for (let i = 0; i < pageTexts.length; i++) {
    const text = pageTexts[i];
    if (typeof text !== 'string') {
      throw new AtlasError(
        `pageTexts[${i}] is not a string. Every physical page needs its extracted text, using an empty string for a page with no text layer, because the atlas derives that page's character extent from the string's length. Replace the entry with the page's text or with an empty string.`,
        'bad-input',
      );
    }
    const start = offset;
    offset += text.length;
    if (i < pageTexts.length - 1) offset += joiner.length;
    extents.push({ start, end: offset });
  }
  return new PageLabelAtlas({
    pageCount: pageTexts.length,
    labelRanges,
    pageExtents: extents,
  });
}

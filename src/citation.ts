/**
 * What a citation carries, and how it is rendered.
 *
 * The field names are the defence against the first silent failure. There
 * is deliberately no field called `page`, because "page" is exactly the
 * word that hides the bug: in a document with fourteen roman numbered
 * front matter pages, the page a reader turns to and the page a viewer's
 * counter shows are two different numbers for the same sheet of paper, and
 * any API that offers one number called `page` will have the wrong one
 * printed into a bibliography.
 *
 * So a citation carries `label`, which is what the reader will see printed
 * on the page, and `viewerPage`, which is what a page counter shows while
 * scrolling. It also carries `skew`, the difference between the two when
 * they are comparable, so that a caller who did pick the wrong one can at
 * least assert that it is zero.
 */

import type { LabelStyle } from './labels.js';

export interface Citation {
  /**
   * The printed label. This is the thing to put in a citation, because it
   * is the thing printed on the page the reader is holding.
   */
  readonly label: string;
  /** Zero based physical index, counting every sheet including front matter. */
  readonly index: number;
  /**
   * One based physical page number, which is what a viewer's page counter
   * shows. Useful for navigation, wrong for citation whenever the document
   * has front matter or restarted numbering.
   */
  readonly viewerPage: number;
  /** Which label range this page falls in, zero based. */
  readonly rangeOrdinal: number;
  /** The numbering style printed on this page. */
  readonly style: LabelStyle;
  /**
   * `printedValue - viewerPage` when the label is a bare decimal number,
   * and null when it is not comparable (roman, letters, a prefix, or no
   * numbering). Zero means the naive `index + 1` citation happens to be
   * right for this page. Anything else means it is off by exactly that
   * much and will still verify as correct in a physical page viewer.
   */
  readonly skew: number | null;
  /**
   * Set when more than one physical page prints this same label and the
   * caller asked for a qualified citation instead of a refusal. `ordinal`
   * is one based across the document in physical order.
   */
  readonly occurrence: { readonly ordinal: number; readonly total: number } | null;
}

export interface SpanCitation {
  /** Every physical page the character span touches, in document order. */
  readonly pages: readonly Citation[];
  /** Rendered reference, for example `pp. 3-4`. */
  readonly text: string;
  /** True when the span crosses a label range boundary. */
  readonly crossesRange: boolean;
}

/**
 * Renders one page reference without the `p.` marker.
 *
 * A page in a range with no numbering has an empty label, and there is
 * nothing printed on it to cite. Rather than substitute the physical
 * number and let it read as a printed one, the reference says which number
 * it is giving you.
 */
export function formatPageReference(citation: Citation): string {
  const base =
    citation.label.length === 0 ? `physical page ${citation.viewerPage}` : citation.label;
  if (citation.occurrence === null) return base;
  return `${base} (occurrence ${citation.occurrence.ordinal} of ${citation.occurrence.total})`;
}

/** Renders a single page citation, for example `p. xiv`. */
export function formatCitation(citation: Citation): string {
  return citation.label.length === 0
    ? formatPageReference(citation)
    : `p. ${formatPageReference(citation)}`;
}

/**
 * Renders a multi page reference.
 *
 * Pages are collapsed to `pp. first-last` only when they sit in one label
 * range and their printed values are consecutive. A span running from the
 * last page of the front matter into the first numbered page would
 * otherwise render as `pp. xiv-1`, which reads as a backwards range and
 * tells the reader nothing about where to start. Those get listed instead.
 * Qualified occurrences are never collapsed either, because the qualifier
 * belongs to one specific page and a range hides it.
 */
export function formatSpanCitation(pages: readonly Citation[]): string {
  const first = pages[0];
  if (first === undefined) return 'no pages';
  if (pages.length === 1) return formatCitation(first);

  const last = pages[pages.length - 1];
  const collapsible =
    last !== undefined &&
    pages.every(
      (p) =>
        p.rangeOrdinal === first.rangeOrdinal && p.occurrence === null && p.label.length > 0,
    ) &&
    // Physical indexes of a span are contiguous by construction, and
    // within one range printed values advance in lockstep with them, so
    // this is the whole consecutiveness check.
    last.index - first.index === pages.length - 1;

  if (collapsible && last !== undefined) {
    return `pp. ${formatPageReference(first)}-${formatPageReference(last)}`;
  }
  return `pp. ${pages.map(formatPageReference).join(', ')}`;
}

/**
 * page-label-atlas: map physical page indices, printed page labels and
 * character offsets to each other, so a citation names the page a reader
 * will actually turn to.
 *
 * Two things go wrong when a pipeline cites pages, and both are silent.
 *
 * The first is arithmetic. The obvious citation is the physical index plus
 * one. A report with fourteen roman numbered front matter pages prints 1
 * on physical page 15, so every citation is off by exactly 14, and it
 * verifies as correct: the reviewer opens a viewer whose page counter is
 * also physical, turns to the page the citation names, and the quote
 * really is there. Nothing catches it until a human reads the printed
 * citation, turns to the printed page 3, and finds the table of contents.
 * This module answers with a `Citation` that has no field called `page`.
 * It has `label`, which is printed on the sheet, and `viewerPage`, which
 * is what a scroll position shows, and `skew`, which is the difference.
 * `assertLabelsMatchPhysical()` turns the whole question into one call.
 *
 * The second is that printed labels are not unique. An appendix that
 * restarts at 1 makes the label 3 name both physical 17 and physical 212.
 * The obvious reverse index is a plain object keyed by label, so the later
 * range overwrites the earlier one and every citation to page 3 resolves
 * into the appendix. The lookup returns a page, the page exists, the quote
 * is not on it. This module keeps the labels as an ordered range list,
 * returns every candidate, and refuses to emit a single page citation when
 * more than one range matches.
 *
 * Zero runtime dependencies. Node builtins only, and in fact none of
 * those either.
 */

export { AtlasError, type AtlasErrorCode } from './errors.js';

export {
  LABEL_STYLES,
  formatLabelValue,
  isLabelStyle,
  maxPrintableValue,
  parseLabelValue,
  styleName,
  type LabelStyle,
} from './labels.js';

export {
  formatCitation,
  formatPageReference,
  formatSpanCitation,
  type Citation,
  type SpanCitation,
} from './citation.js';

export {
  PageLabelAtlas,
  buildAtlas,
  buildAtlasFromPageTexts,
  defaultLabelRanges,
  type AtlasInput,
  type CitationOptions,
  type FromPageTextsOptions,
  type LabelCollision,
  type LabelMatch,
  type LabelResolution,
  type LookupOptions,
  type PageExtent,
  type PageLabelRange,
  type ResolvedRange,
} from './atlas.js';

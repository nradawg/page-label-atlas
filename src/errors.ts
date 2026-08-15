/**
 * One error type, one stable code per failure, and a message written for
 * the person who has to fix it.
 *
 * Codes exist because the interesting failures here are recoverable in
 * different ways. An `ambiguous-label` means the caller should pick a
 * candidate or cite by offset instead; an `unknown-label` means the label
 * is not in the document at all. Those need different handling, and
 * telling them apart by matching on message text is how a caller ends up
 * swallowing both.
 */

export type AtlasErrorCode =
  /** A required argument was missing, the wrong type, or out of its domain. */
  | 'bad-input'
  /** Label ranges were not in strictly ascending order of startIndex. */
  | 'range-order'
  /** A label range starts outside the document. */
  | 'range-bounds'
  /** Some physical pages fall outside every label range. */
  | 'unlabeled-pages'
  /** A range would need to print a value its numbering style cannot express. */
  | 'value-overflow'
  /** Page extents were not ascending and non overlapping. */
  | 'extent-order'
  /** The number of page extents does not match the page count. */
  | 'extent-count'
  /** A physical index is outside the document. */
  | 'index-out-of-range'
  /** A character offset is outside the document text. */
  | 'offset-out-of-range'
  /** A character offset falls between two pages rather than on one. */
  | 'offset-in-gap'
  /** A character span is empty or reversed. */
  | 'span-empty'
  /** An offset lookup was attempted on an atlas built without extents. */
  | 'no-offsets'
  /** No page in the document prints the requested label. */
  | 'unknown-label'
  /** More than one page prints the requested label. */
  | 'ambiguous-label';

export class AtlasError extends Error {
  constructor(
    message: string,
    readonly code: AtlasErrorCode,
  ) {
    super(message);
    this.name = 'AtlasError';
  }
}

/**
 * Joins a list into readable prose. Used inside error messages, where a
 * bare JSON array of candidates is exactly the thing a reader skims past.
 */
export function joinList(parts: readonly string[]): string {
  if (parts.length === 0) return 'nothing';
  if (parts.length === 1) return parts[0] ?? '';
  const head = parts.slice(0, -1).join(', ');
  const tail = parts[parts.length - 1] ?? '';
  return `${head} and ${tail}`;
}

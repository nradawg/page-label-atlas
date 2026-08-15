# page-label-atlas

Map physical page indices, printed page labels and character offsets to each other, so a citation names the page a reader will actually turn to.

```ts
import { buildAtlasFromPageTexts, formatCitation } from 'page-label-atlas';

const atlas = buildAtlasFromPageTexts(pageTexts, [
  { startIndex: 0,   style: 'roman-lower', start: 1 },  // i .. xiv
  { startIndex: 14,  style: 'decimal',     start: 1 },  // 1 .. 195
  { startIndex: 209, style: 'decimal',     start: 1 },  // appendix restarts at 1
]);

const citation = atlas.citeOffset(quoteStartOffset);

citation.label;       // "3"   the number printed on the page
citation.viewerPage;  // 17    what a viewer's page counter shows
citation.skew;        // -14
formatCitation(citation);  // "p. 3"

atlas.indexForLabel('3');
// AtlasError: The label "3" is printed on 2 different physical pages in this
// document: physical page 17 (label range 1, decimal starting at 1) and
// physical page 212 (label range 2, decimal starting at 1). ...
```

## Two ways a page citation is wrong and nothing complains

Both of them produce a citation that passes every automated check, resolves to a page that exists, and is only caught by a human holding the document weeks later.

### The physical index plus one

The obvious citation is `index + 1`. A report with fourteen roman numbered front matter pages prints **1** on physical page 15, so every citation into the body is off by exactly 14.

The reason it survives review is that it verifies. The reviewer opens the PDF, types 17 into the page box, and the quote is right there, because the viewer's page counter is also physical. The citation and the check share the same bug. What finally breaks is a person reading the printed citation, turning to the printed page 3, and finding the table of contents.

There is no clever algorithm here. The fix is that the API refuses to hand you a single number called "page":

```ts
interface Citation {
  label: string;       // printed on the sheet, this is what you cite
  viewerPage: number;  // what a scroll position shows, this is for navigation
  skew: number | null; // printedValue - viewerPage, when comparable
  ...
}
```

`skew` is `-14` through the whole body of that report and `null` in the roman front matter, where the two are not comparable at all. `assertLabelsMatchPhysical()` turns the whole question into one call at ingest: it throws unless every range is decimal, unprefixed, and starts at its own physical position, and the message names the first page where the two disagree and by how much.

### The label 3 is two different pages

An appendix that restarts at 1 makes the printed label **3** name physical page 17 and physical page 212. The obvious reverse index is four lines:

```ts
const byLabel: Record<string, number> = {};
for (let i = 0; i < pageCount; i++) byLabel[labelAt(i)] = i;
```

The second assignment to `"3"` overwrites the first. `byLabel['3']` is 211, the appendix page, and every citation to page 3 in that document now resolves 195 pages away from where it belongs. The lookup returned a page. The page exists. Its printed label really is 3. The quote is not on it.

This is exercised directly in the test suite: the naive map is built from the same atlas and asserted to return the wrong page, next to the atlas returning both.

The atlas keeps the labels as an ordered range list and never materialises a per page map. Resolution walks **every** range, parses the query against that range's own prefix and numbering style, and collects every page that could be meant:

```ts
atlas.indexesForLabel('3');   // [16, 211]
atlas.resolveLabel('3');      // { query: '3', matches: [...], unique: false }
atlas.indexForLabel('3');     // throws ambiguous-label, naming both candidates
```

There is no short circuit on the first hit, because the first hit is exactly what the broken version returns.

The refusal runs in the forward direction too. `citeIndex(16)` throws, even though the page is pinned and correct, because a citation reading "p. 3" does not tell a reader which page 3 to turn to. `{ onAmbiguous: 'qualify' }` gets you a citation carrying `occurrence: { ordinal: 1, total: 2 }` instead. Spans qualify by default rather than refusing, since a character range has already said which physical pages are meant.

## Labels are strings, and parsing is the exact inverse of rendering

A label is a prefix plus a value rendered in a numbering style, which is the model the PDF page label number tree uses and the model real documents follow anyway. `"xiv"` is lowercase roman 14. `"A-3"` is decimal 3 with prefix `"A-"`. Four unnumbered plates are prefix `"Plate"` with no numbering, so all four pages carry the identical label and all four come back as candidates.

Every parse re-renders the value it recovered and rejects the input unless the rendering is character for character what came in. Without that rule `"IIII"` parses to 4 and resolves to the page whose label is `"IV"`: the lookup succeeds and the citation is wrong in the one way nobody re-checks. The same rule rejects `"007"` for decimal 7 and `"AB"` for letters, since PDF letter labels repeat one character (A, B, ... Z, AA, BB, ... ZZ, AAA) rather than counting in base 26.

Case folding is off by default. Folding merges the uppercase and lowercase roman runs of a document that uses both, which manufactures an ambiguity the document does not have. It is available per lookup because plenty of citation sources arrive lowercased, and when it is on, `citeIndex` checks ambiguity under the same folding, so a label cannot be certified unique and then resolve to two pages later.

Style has no default. The PDF specification treats a missing numbering style as "no numbering at all", while almost every caller writing a range by hand means decimal. Either default silently produces the wrong label for the other intent, so you have to say.

## Character offsets

Offsets are half open extents, one per physical page, ascending and non overlapping. `buildAtlasFromPageTexts` derives them from the page texts, with offsets indexing into `pageTexts.join(joiner)`.

The separator is attributed to the page it follows rather than left as a gap. It was emitted while that page was being written, and leaving it unattributed would make an offset landing on a page break refuse to resolve, which is a hostile answer to an ordinary question. A page with no text layer gets an empty extent and never claims an offset. Hand supplied extents may have real gaps, and an offset inside one is reported as `offset-in-gap` naming both neighbours, rather than rounded to whichever side.

`citeSpan(start, end)` returns every page a quotation touches. It collapses to `pp. 1-2` only when the pages sit in one label range with consecutive values, because a span running from the last front matter page into the first numbered page would otherwise render `pp. xiv-1`, which reads as a backwards range and tells the reader nothing about where to start.

Resolving from an offset is also the honest way out of an ambiguous label: the quoted text pins the physical page, so the body page 3 and the appendix page 3 stop being interchangeable.

## Known limitations

**Offsets are UTF-16 code units, not Unicode code points.** They are JavaScript string indexes. A document containing astral characters (emoji, some CJK extension blocks, musical notation) counts each of them as 2, so offsets computed by a tool that uses code points or UTF-8 bytes will not line up. Convert before building.

**Case folding uses `toLowerCase`, not locale aware folding.** A citation string does not carry a locale, and locale aware folding would make the same document resolve differently on a Turkish machine. Prefix stripping under folding also assumes the prefix keeps its length when folded, which is true for ASCII prefixes and not guaranteed for every script.

**`collisions()` costs one step per page.** It is the only operation that does. It exists so a pipeline can find out at ingest whether a document can carry unqualified citations at all. Resolution never uses it, which is precisely why resolution never loses a candidate.

**No PDF is read.** This module takes a page count, a range list and optionally extents. Getting the ranges out of a `/PageLabels` number tree, or off the printed page with OCR, is somebody else's job. If your ranges are wrong, the atlas is confidently wrong with them.

**Roman numerals stop at 3999** and letter labels stop at 26 repeats. Both are refused at build time rather than at lookup, so the error names the document instead of a citation months later.

**Labels are compared as exact strings after trimming.** A document that prints `"3"` on one page and `"3."` on another has two different labels here, and one that prints a non breaking space or an en space inside a prefix will not match a query typed with a regular space. Normalise the prefix before building if that matters.

## Test

```bash
npm install
npm test   # 92 tests: label round trips, range validation, collisions, offsets, spans
```

## License

MIT

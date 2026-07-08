# Home Goods — Product Discovery

A small search/browse page over the ~4,000-item home goods catalog. No backend,
no build step: open `index.html` behind any static server and it works.

**Stack:** vanilla HTML/CSS/JS + [Fuse.js](https://fusejs.io) (vendored locally
in `vendor/`, ~24KB) for fuzzy text matching. Chose this over React/Vite/etc.
because the whole point was a one-hour build around search *decisions*, not
scaffolding — 4,000 items easily fits in the browser, so a framework and a
bundler would have bought nothing except setup time.

## Run it

Any static file server works, e.g.:

```
npx serve -l 4173 .
```

then open `http://localhost:4173`.

## What I actually spent the time on

The brief said the decisions around search matter more than the search
mechanics, so I started by opening `data/items.json` and reading it by hand
before writing any UI code. It's *messy on purpose* (or at least, messy in a
way that's realistic for a real catalog feed):

- **Prices** come back as clean numbers, comma-formatted strings
  (`"1,081.43"`), `null` (164 items), or literal `0` (14 items — clearly a
  data glitch, not a free rattan crate).
- **~600 duplicate titles** across different IDs/images/prices — these read
  like real product variants (same design, different material/batch), not
  bugs, so I left them as separate items rather than deduping.
- **Titles** are occasionally `"  ALL CAPS WITH STRAY SPACES  "`.
- **183 items have no image, 207 have no description, ~10% are out of
  stock.**

Decisions that came out of that:

1. **Normalize once, on load, never trust raw field types downstream.**
   `parsePrice()` strips commas/parses strings and treats `0` and unparsable
   values the same way: "price unavailable," shown as *Price on request*
   instead of `$0.00` or crashing a numeric sort. `cleanTitle()` trims/collapses
   whitespace and title-cases strings that are shouting in all-caps, since
   that's a formatting bug, not a brand choice.

2. **Search is fuzzy and weighted, not exact substring matching.**
   People don't type catalog-perfect queries. Fuse.js does typo-tolerant
   matching across `title` (weight 0.45), `tags` (0.25), `category` (0.15),
   `brand` (0.1), and `description` (0.05) — title matches dominate ranking,
   but a search for "linen" still surfaces items where linen is only a tag.
   Matched substrings are highlighted in the result title so it's obvious
   *why* something matched.

3. **Relevance leads, popularity only breaks ties.** Within a narrow band of
   near-identical text relevance, higher-rated/more-reviewed items are shown
   first. I deliberately didn't let popularity outrank a clearly better text
   match — that's the failure mode where every query on a real storefront
   converges on the same three bestsellers regardless of what you typed.

4. **A real "no results" state, not fake matches.** If the strict search
   finds nothing, the app retries with a looser threshold, but only accepts
   results below a relevance floor (Fuse score < 0.45). Without that floor,
   a nonsense query like "quartz countertop" was returning "Walnut Vase"
   results at a 0.86 score — technically the closest thing in the index, but
   useless to a person. Better to say "no matches, try something broader"
   than to show confident-looking garbage.

5. **Out-of-stock items are shown, not hidden**, with a badge and slightly
   dimmed styling, sorted just behind equally-relevant in-stock items. If
   someone searches for exactly the thing that's out of stock, silently
   erasing it from search results is worse than telling them it exists but
   isn't available right now.

6. **Browsing (empty query) defaults to "popular," not catalog order.**
   Item ID order is meaningless to a shopper. Popularity is `rating ×
   log10(reviews+1)`, so a 5.0 from 2 reviews doesn't beat a 4.6 from 1,800.

7. **Missing images get a labeled placeholder**, not a broken-image icon —
   small thing, but broken image icons read as "this site is broken" rather
   than "this product has no photo yet."

## What I'd do next

- **Instrument it.** Right now relevance tuning (the 0.32/0.45 thresholds,
  field weights) is my judgment call from spot-checking ~15 queries by hand.
  In a real product I'd want zero-result-rate and click-through-by-position
  logging before touching the weights again.
- **Facet counts that react to the current query**, not just the static
  category counts — right now the category chip counts are catalog-wide, so
  they lie a little once you've typed a search term.
- **Synonyms/aliases** (e.g. "sofa" → "couch", "rug" → "area rug") — Fuse's
  character-level fuzziness catches typos, not vocabulary gaps.

## The tradeoff I'd watch

The relevance-first, popularity-only-as-tiebreak design is deliberately
conservative — it protects specific/rare-item search but means a broad,
ambiguous query ("something for the kitchen") gets sorted by text-match
noise, not by what's actually good. That's the right default for a small
discovery page, but it's the first thing I'd reconsider once there's real
query volume to look at, since a broad-query experience matters a lot for
a home-goods store where browsing is at least as common as knowing exactly
what you want.

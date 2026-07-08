// ---------- data loading & normalization ----------
// The source data is intentionally messy (real-world catalogs are too):
// prices come back as numbers, comma-formatted strings, or null; some
// titles are "  ALL CAPS WITH STRAY SPACES  ". We normalize once on load
// rather than trusting the field types everywhere downstream.

function parsePrice(raw) {
  let n = null;
  if (typeof raw === "number" && Number.isFinite(raw)) n = raw;
  if (typeof raw === "string") {
    const parsed = parseFloat(raw.replace(/,/g, ""));
    if (Number.isFinite(parsed)) n = parsed;
  }
  // A $0.00 home-goods item is a data glitch, not a real price — treat
  // it the same as missing rather than showing "free" to a shopper.
  return n !== null && n > 0 ? n : null;
}

function cleanTitle(raw) {
  const trimmed = raw.trim().replace(/\s+/g, " ");
  const isShouting = trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed);
  if (!isShouting) return trimmed;
  return trimmed
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function normalizeItem(raw) {
  return {
    ...raw,
    title: cleanTitle(raw.title),
    price: parsePrice(raw.price),
    rating: typeof raw.rating === "number" ? raw.rating : null,
    reviews: typeof raw.reviews === "number" ? raw.reviews : 0,
  };
}

// A single popularity signal blending rating and review volume, so a
// 5.0 rating from 2 reviews doesn't outrank a 4.6 from 1,800 reviews.
function popularityScore(item) {
  const rating = item.rating ?? 0;
  return rating * Math.log10((item.reviews ?? 0) + 1);
}

// ---------- state ----------

const state = {
  query: "",
  categories: new Set(),
  inStockOnly: false,
  sort: "relevance",
};

let ITEMS = [];
let fuse = null;
let fuseLoose = null;

const els = {
  search: document.getElementById("search"),
  searchCount: document.getElementById("search-count"),
  chips: document.getElementById("category-chips"),
  sort: document.getElementById("sort-select"),
  inStock: document.getElementById("in-stock-only"),
  clear: document.getElementById("clear-filters"),
  results: document.getElementById("results"),
  banner: document.getElementById("banner"),
  empty: document.getElementById("empty-state"),
  emptyQuery: document.getElementById("empty-query"),
};

// ---------- init ----------

fetch("data/items.json")
  .then((r) => r.json())
  .then((raw) => {
    ITEMS = raw.map(normalizeItem);
    buildSearchIndex();
    buildCategoryChips();
    render();
  })
  .catch((err) => {
    els.results.innerHTML = `<p class="muted">Couldn't load the catalog (${err.message}).</p>`;
  });

function buildSearchIndex() {
  const options = {
    includeScore: true,
    includeMatches: true,
    minMatchCharLength: 2,
    ignoreLocation: true,
    keys: [
      { name: "title", weight: 0.45 },
      { name: "tags", weight: 0.25 },
      { name: "category", weight: 0.15 },
      { name: "brand", weight: 0.1 },
      { name: "description", weight: 0.05 },
    ],
  };
  fuse = new Fuse(ITEMS, { ...options, threshold: 0.32 });
  // A looser fallback index, only consulted when the strict search comes
  // up empty — better to show approximate matches than a dead end.
  fuseLoose = new Fuse(ITEMS, { ...options, threshold: 0.6 });
}

function buildCategoryChips() {
  const counts = new Map();
  ITEMS.forEach((it) => counts.set(it.category, (counts.get(it.category) || 0) + 1));
  const categories = [...counts.keys()].sort();

  els.chips.innerHTML = "";
  categories.forEach((cat) => {
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.type = "button";
    chip.textContent = `${cat} (${counts.get(cat)})`;
    chip.dataset.category = cat;
    chip.addEventListener("click", () => {
      if (state.categories.has(cat)) state.categories.delete(cat);
      else state.categories.add(cat);
      chip.classList.toggle("active");
      render();
    });
    els.chips.appendChild(chip);
  });
}

// ---------- search + filter + sort pipeline ----------

function getMatches() {
  const q = state.query.trim();
  let loose = false;
  let scored;

  if (q.length === 0) {
    scored = ITEMS.map((item) => ({ item, score: null, matches: [] }));
  } else {
    let res = fuse.search(q);
    if (res.length === 0) {
      // Widen the net, but only trust results that are still plausibly
      // related (score is on a 0=perfect..1=unrelated scale). Beyond
      // that we're just showing noise, so we'd rather say "no matches".
      res = fuseLoose.search(q).filter((r) => r.score < 0.45);
      loose = true;
    }
    scored = res.map((r) => ({ item: r.item, score: r.score, matches: r.matches }));
  }

  let filtered = scored.filter(({ item }) => {
    if (state.categories.size > 0 && !state.categories.has(item.category)) return false;
    if (state.inStockOnly && !item.inStock) return false;
    return true;
  });

  filtered = sortMatches(filtered, q.length > 0);

  return { filtered, loose, hasQuery: q.length > 0 };
}

function sortMatches(list, hasQuery) {
  const withStockNudge = (cmp) => (a, b) => {
    const c = cmp(a, b);
    if (c !== 0) return c;
    return (b.item.inStock ? 1 : 0) - (a.item.inStock ? 1 : 0);
  };

  switch (state.sort) {
    case "price-asc":
      return list.sort((a, b) => {
        if (a.item.price === null) return 1;
        if (b.item.price === null) return -1;
        return a.item.price - b.item.price;
      });
    case "price-desc":
      return list.sort((a, b) => {
        if (a.item.price === null) return 1;
        if (b.item.price === null) return -1;
        return b.item.price - a.item.price;
      });
    case "rating":
      return list.sort(
        withStockNudge((a, b) => (b.item.rating ?? 0) - (a.item.rating ?? 0) || b.item.reviews - a.item.reviews)
      );
    case "newest":
      return list.sort((a, b) => new Date(b.item.releasedAt) - new Date(a.item.releasedAt));
    case "popular":
      return list.sort(withStockNudge((a, b) => popularityScore(b.item) - popularityScore(a.item)));
    case "relevance":
    default:
      if (!hasQuery) {
        // No query and "relevance" selected: fall back to popularity,
        // since raw catalog order is meaningless to a shopper.
        return list.sort(withStockNudge((a, b) => popularityScore(b.item) - popularityScore(a.item)));
      }
      // Text relevance leads. Within near-identical relevance (rounded
      // score band), let popularity break ties, and nudge in-stock items
      // just ahead of otherwise-equal out-of-stock ones. We never let
      // popularity override a real relevance gap.
      return list.sort(
        withStockNudge((a, b) => {
          const band = (s) => Math.round((s ?? 0) * 20); // ~0.05 score bands
          const bandDiff = band(a.score) - band(b.score);
          if (bandDiff !== 0) return bandDiff;
          return popularityScore(b.item) - popularityScore(a.item);
        })
      );
  }
}

// ---------- rendering ----------

function highlightTitle(item, matches) {
  const titleMatch = matches?.find((m) => m.key === "title");
  if (!titleMatch) return escapeHtml(item.title);

  const indices = mergeRanges(titleMatch.indices);
  let out = "";
  let cursor = 0;
  for (const [start, end] of indices) {
    out += escapeHtml(item.title.slice(cursor, start));
    out += `<mark>${escapeHtml(item.title.slice(start, end + 1))}</mark>`;
    cursor = end + 1;
  }
  out += escapeHtml(item.title.slice(cursor));
  return out;
}

function mergeRanges(ranges) {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function cardHtml({ item, matches }) {
  const priceHtml = item.price === null
    ? `<span class="card-price unavailable">Price on request</span>`
    : `<span class="card-price">$${item.price.toFixed(2)}</span>`;

  const ratingHtml = item.rating
    ? `<span class="card-rating"><span class="star">&#9733;</span>${item.rating.toFixed(1)} (${item.reviews})</span>`
    : `<span class="card-rating muted">No ratings</span>`;

  const media = item.image
    ? `<img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.title)}" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'img-fallback',textContent:'No image available'}))" />`
    : `<div class="img-fallback">No image available</div>`;

  return `
    <article class="card ${item.inStock ? "" : "out-of-stock"}">
      <div class="card-media">
        ${media}
        ${item.inStock ? "" : `<span class="stock-badge">Out of stock</span>`}
      </div>
      <div class="card-body">
        <span class="card-category">${escapeHtml(item.category)}</span>
        <h3 class="card-title">${highlightTitle(item, matches)}</h3>
        <span class="card-brand">${escapeHtml(item.brand)}</span>
        <div class="card-meta">
          ${priceHtml}
          ${ratingHtml}
        </div>
      </div>
    </article>
  `;
}

function render() {
  if (ITEMS.length === 0) return;
  const { filtered, loose, hasQuery } = getMatches();

  els.searchCount.textContent = hasQuery
    ? `${filtered.length} result${filtered.length === 1 ? "" : "s"}`
    : `${filtered.length} products`;

  if (loose && filtered.length > 0) {
    els.banner.hidden = false;
    els.banner.textContent = `Nothing matched "${state.query.trim()}" exactly — showing the closest matches.`;
  } else {
    els.banner.hidden = true;
  }

  if (filtered.length === 0) {
    els.results.innerHTML = "";
    els.empty.hidden = false;
    els.emptyQuery.textContent = `"${state.query.trim()}"`;
    return;
  }
  els.empty.hidden = true;

  els.results.innerHTML = filtered.slice(0, 200).map(cardHtml).join("");
}

// ---------- event wiring ----------

let debounceTimer;
els.search.addEventListener("input", (e) => {
  clearTimeout(debounceTimer);
  const value = e.target.value;
  debounceTimer = setTimeout(() => {
    state.query = value;
    // Searching implies relevance ordering unless the user has picked
    // something else explicitly.
    render();
  }, 140);
});

els.sort.addEventListener("change", (e) => {
  state.sort = e.target.value;
  render();
});

els.inStock.addEventListener("change", (e) => {
  state.inStockOnly = e.target.checked;
  render();
});

els.clear.addEventListener("click", () => {
  state.categories.clear();
  state.inStockOnly = false;
  state.sort = "relevance";
  state.query = "";
  els.search.value = "";
  els.inStock.checked = false;
  els.sort.value = "relevance";
  document.querySelectorAll(".chip.active").forEach((c) => c.classList.remove("active"));
  render();
});

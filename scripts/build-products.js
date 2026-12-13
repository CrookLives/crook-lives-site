#!/usr/bin/env node
// Runs at Netlify build time (see netlify.toml).
//
// 1. Pulls the live Printify catalog and bakes real product cards into
//    shop.html + index.html (so search engines see them without JS), and
//    writes one page per product at /product/<slug> with a size/color picker.
// 2. Pulls paintings from Stripe (products with metadata type=art) and
//    writes art.html.
// 3. Writes cart.html, order-success.html, js/store-settings.js and the
//    store section of sitemap.xml.
//
// If Printify can't be reached the build FAILS on purpose: Netlify then keeps
// the last good version of the site live instead of publishing a shop with
// missing product pages.

const fs = require("fs");
const path = require("path");
const config = require("./lib/store-config");
const { fetchProducts, fetchBlueprintCached, classifyBlueprint } = require("./lib/printify");
const SIZE_CHARTS = require("./size-charts.json");
const { fetchArt } = require("./lib/art");
const layout = require("./lib/layout");

const ROOT = path.join(__dirname, "..");
const SITE = config.SITE_URL;
const SHELL = fs.readFileSync(path.join(__dirname, "templates", "shell.html"), "utf8");

function escapeHtml(str) {
  return String(str == null ? "" : str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function money(cents) {
  return "$" + (cents / 100).toFixed(2);
}

function priceLabel(p) {
  if (p.priceMin == null) return "";
  return p.priceMax !== p.priceMin ? `From ${money(p.priceMin)}` : money(p.priceMin);
}

function stripTags(html) {
  return String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

// JSON safe to drop inside <script type="application/json">.
function safeJson(obj) {
  return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/-->/g, "--\\u003e");
}

function renderPage({ title, description, canonical, ogImage, active, banner, content, scripts = "", extraHead = "" }) {
  const vals = {
    TITLE: escapeHtml(title),
    DESCRIPTION: escapeHtml(description),
    CANONICAL: escapeHtml(canonical),
    OG_IMAGE: escapeHtml(ogImage || `${SITE}/og-image.jpg`),
    EXTRA_HEAD: extraHead,
    HEADER: layout.headerHtml(active),
    BANNER: banner ? layout.shippingBannerHtml() : "",
    CONTENT: content,
    SCRIPTS: scripts
  };
  return SHELL.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vals ? vals[k] : m));
}

function write(rel, contents) {
  const p = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, contents);
}

function replaceBetweenMarkers(html, startMarker, endMarker, replacement) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker);
  if (start === -1 || end === -1) {
    throw new Error(`Markers ${startMarker} / ${endMarker} not found`);
  }
  return html.slice(0, start + startMarker.length) + "\n" + replacement + "\n" + html.slice(end);
}

// ---------------------------------------------------------------- clothing

function shopCardHtml(p) {
  const title = escapeHtml(p.title);
  return `<div class="record">
        <a class="card-link" href="${p.url}" aria-label="${title}"></a>
        <div class="sleeve">${p.image ? `<img src="${escapeHtml(p.image)}" alt="${title}" loading="lazy" style="width:100%;height:100%;object-fit:cover;">` : ""}</div>
        <p class="cat">In Stock</p>
        <h3>${title}</h3>
        <p class="price">${priceLabel(p)}</p>
        <a class="buy" href="${p.url}">Choose size →</a>
      </div>`;
}

function dropTrackHtml(p, idxLabel) {
  const title = escapeHtml(p.title);
  return `<div class="track">
        <div class="thumb">${p.image ? `<img src="${escapeHtml(p.image)}" alt="${title}">` : ""}</div>
        <span class="idx">${idxLabel}</span>
        <div>
          <h3><a href="${p.url}">${title}</a></h3>
          <p>${p.priceMin != null ? "In stock now — " + priceLabel(p) : "In stock now"}</p>
        </div>
        <a class="play" href="${p.url}" aria-label="Shop ${title}"><svg viewBox="0 0 24 24" fill="var(--ink)"><path d="M8 5v14l11-7z"/></svg></a>
      </div>`;
}

function productPageHtml(p) {
  const title = escapeHtml(p.title);
  const desc = stripTags(p.description).slice(0, 155) || `${p.title} — graffiti streetwear from Crook Lives.`;
  const flat = layout.dollars(config.CLOTHING_FLAT_SHIPPING_CENTS);
  const free = layout.dollars(config.CLOTHING_FREE_SHIPPING_CENTS);
  const data = {
    id: p.id,
    title: p.title,
    category: p.category,
    url: p.url,
    image: p.image,
    priceMin: p.priceMin,
    priceMax: p.priceMax,
    options: p.options,
    variants: p.variants,
    images: p.images
  };
  const ld = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.title,
    image: p.images.slice(0, 5).map((i) => i.src),
    description: desc,
    brand: { "@type": "Brand", name: "Crook Lives" },
    offers: {
      "@type": "AggregateOffer",
      priceCurrency: "USD",
      lowPrice: (p.priceMin / 100).toFixed(2),
      highPrice: (p.priceMax / 100).toFixed(2),
      availability: "https://schema.org/InStock",
      url: `${SITE}${p.url}`
    }
  };

  const content = `<div class="wrap">
  <p class="crumbs"><a href="/shop">Shop</a> &nbsp;/&nbsp; ${p.category === "print" ? '<a href="/prints">Prints</a>' : '<a href="/clothing">Clothing</a>'} &nbsp;/&nbsp; ${title}</p>
  <div class="product-wrap">
    <div>
      <div class="gallery-main"><img id="main-img" src="${escapeHtml(p.image || "")}" alt="${title}"></div>
      <div class="thumbs" id="thumbs"></div>
    </div>
    <div class="product-info">
      <span class="stamp-label">In stock</span>
      <h1>${title}</h1>
      <p class="product-price" id="price">${priceLabel(p).replace("From ", "")}${p.priceMax !== p.priceMin ? " – " + money(p.priceMax) : ""}</p>
      <div id="options"></div>
      <div class="qty-row">
        <div class="qty"><button type="button" id="qty-minus" aria-label="Less">−</button><input id="qty" type="number" min="1" max="${config.MAX_QTY_PER_ITEM}" value="1" aria-label="Quantity"><button type="button" id="qty-plus" aria-label="More">+</button></div>
      </div>
      <button class="btn block" id="add-btn" type="button" disabled>Choose a size</button>
      <p class="ship-note"><strong>Flat ${flat} shipping</strong> on clothing &amp; prints · <strong>free</strong> when your order hits ${free}. Printed to order and shipped within the US.</p>
      <p style="font-size:0.85rem;">Made to order — no returns for ${p.category === "print" ? "a change of mind" : "size or change of mind"}, but damaged, misprinted or wrong items are replaced free. <a href="/returns" style="border-bottom:1.5px solid var(--ink);">Return policy →</a></p>
      ${sizeChartHtml(p)}
      <div class="product-desc">${p.description || ""}</div>
    </div>
  </div>
</div>
<script type="application/json" id="product-data">${safeJson(data)}</script>
<noscript><p class="wrap">Turn on JavaScript to choose a size and check out.</p></noscript>`;

  return renderPage({
    title: `${p.title} | Crook Lives ${p.category === "print" ? "Prints" : "Streetwear"}`,
    description: desc,
    canonical: `${SITE}${p.url}`,
    ogImage: p.image,
    active: "Shop",
    banner: true,
    content,
    extraHead: `<script type="application/ld+json">${safeJson(ld)}</script>`,
    scripts: `<script src="/js/product-page.js" defer></script>`
  });
}


// ---------------------------------------------------------------- size charts

const SIZE_ORDER = ["XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"];

function sizeOption(p) {
  return (p.options || []).find((o) => o.type === "size" || /size/i.test(o.name));
}

// Picks a chart for each product: manual override → blank's brand/model → none.
async function attachCatalogInfo(products, token) {
  const blueprints = {};
  const ids = [...new Set(products.map((p) => p.blueprintId).filter(Boolean))];
  await Promise.all(ids.map(async (id) => {
    blueprints[id] = await fetchBlueprintCached({ token, blueprintId: id });
  }));
  const missing = [];
  products.forEach((p) => {
    const sizes = sizeOption(p);
    const values = sizes ? sizes.values.map((v) => v.title) : [];
    p.oneSize = !sizes || values.length <= 1;
    let key = SIZE_CHARTS.overrides[p.id];
    const bp = blueprints[p.blueprintId];
    if (!key && bp) {
      key = Object.keys(SIZE_CHARTS.charts).find((k) => {
        const m = SIZE_CHARTS.charts[k].match || {};
        return String(bp.brand || "").toLowerCase() === String(m.brand || "").toLowerCase() &&
          String(bp.model || "").toLowerCase() === String(m.model || "").toLowerCase();
      });
    }
    p.blank = bp ? `${bp.brand || ""} ${bp.model || ""}`.trim() : "";
    p.category = classifyBlueprint(bp, p.id);
    if (p.category === "print") { p.sizeChart = null; return; }
    p.sizeChart = key ? { key, ...SIZE_CHARTS.charts[key], offered: values } : null;
    if (!p.sizeChart && !p.oneSize) missing.push(`${p.title} [${p.blank || "blueprint " + p.blueprintId}]`);
  });
  if (missing.length) {
    console.warn("build-products: no exact size chart yet for: " + missing.join("; ") +
      " — add the blank to scripts/size-charts.json. These pages show the general fit guide.");
  }
}

function sizeChartHtml(p) {
  if (p.category === "print") {
    return `<div class="size-chart" id="size-chart"><h3>Print details</h3><p>Sizes are the print's dimensions. Printed to order on archival-quality stock and shipped flat or rolled to protect it. Frame not included unless the size says framed.</p></div>`;
  }
  if (p.oneSize) {
    return `<div class="size-chart" id="size-chart"><h3>Size &amp; fit</h3><p>One size fits most${/hat|cap|snapback|trucker/i.test(p.title) ? " — adjustable closure" : ""}.</p></div>`;
  }
  const howTo = `<p class="size-how"><strong>How to measure:</strong> lay a ${/hood/i.test(p.title) ? "hoodie" : "shirt"} that fits you well flat. <strong>Width</strong> is straight across the chest, 1 inch below the armholes. <strong>Length</strong> is from the highest point of the shoulder down to the bottom hem. Compare with the chart above.</p>`;
  const c = p.sizeChart;
  if (!c) {
    return `<div class="size-chart" id="size-chart"><h3>Size &amp; fit</h3>${howTo.replace(" Compare with the chart above.", "")}
      <p>Classic unisex fit — if you're between sizes, size up for a roomier fit. Want exact measurements before you order? Email <a href="mailto:Karz@crooklives.com">Karz@crooklives.com</a>.</p></div>`;
  }
  const sizes = SIZE_ORDER.filter((s) => c.rows[s] && (!c.offered.length || c.offered.includes(s)));
  const extra = c.offered.filter((s) => !SIZE_ORDER.includes(s) && c.rows[s]);
  const all = [...sizes, ...extra];
  return `<div class="size-chart" id="size-chart">
        <h3>Size chart <span>(inches)</span></h3>
        <div class="size-table-wrap"><table class="size-table">
          <thead><tr><th>Size</th>${c.columns.map((col) => `<th>${escapeHtml(col)}</th>`).join("")}</tr></thead>
          <tbody>${all.map((s) => `<tr><th>${s}</th>${c.rows[s].map((n) => `<td>${n}</td>`).join("")}</tr>`).join("")}</tbody>
        </table></div>
        ${howTo}
        <p class="size-how">${escapeHtml(c.label)}. Measurements may vary by up to ${c.tolerance} in. Made to order, so pick carefully — we can't exchange for size.</p>
      </div>`;
}


// ---------------------------------------------------------------- shop sections

const SECTIONS = {
  clothing: {
    tab: "Clothing", path: "/clothing", label: "Clothing",
    title: "Clothing — Graffiti Streetwear Tees, Hoodies & Hats | Crook Lives",
    description: "Crook Lives graffiti streetwear — tees, hoodies and hats, printed to order. Flat $7 shipping, free on orders $125+.",
    blurb: "Tees, hoodies and hats — printed to order. Pick your size and color on each item.",
    empty: "New clothing drops are on the way."
  },
  print: {
    tab: "Prints", path: "/prints", label: "Prints",
    title: "Art Prints of Original Drawings | Crook Lives",
    description: "Prints of original Crook Lives drawings — graffiti and hip-hop art, printed to order. Flat $7 shipping, free on orders $125+.",
    blurb: "Prints of original drawings, printed to order in multiple sizes.",
    empty: "Prints of original drawings are coming soon."
  }
};

function sectionOf(p) {
  return p.category === "print" ? "print" : "clothing";
}

function artTeaserHtml(a) {
  const title = escapeHtml(a.title);
  return `<div class="record">
        <a class="card-link" href="/art#${escapeHtml(a.slug)}" aria-label="${title}"></a>
        <div class="sleeve">${a.image ? `<img src="${escapeHtml(a.image)}" alt="${title}" loading="lazy" style="width:100%;height:100%;object-fit:cover;">` : ""}</div>
        <p class="cat">${a.sold ? "Sold" : "One of one"}</p>
        <h3>${title}</h3>
        <p class="price">${a.sold ? "Sold" : money(a.priceCents)}</p>
        <a class="buy" href="/art#${escapeHtml(a.slug)}">${a.sold ? "View →" : "See the piece →"}</a>
      </div>`;
}

function hubSectionHtml({ heading, href, linkLabel, cards, empty, count }) {
  return `<div class="shop-section">
      <div class="shop-section-head">
        <h2>${heading}</h2>
        ${count ? `<a href="${href}">${linkLabel} (${count}) →</a>` : ""}
      </div>
      ${cards.length ? `<div class="shop-grid">\n      ${cards.join("\n      ")}\n      </div>` : `<p class="art-empty" style="max-width:none;">${empty}</p>`}
    </div>`;
}

function shopHubHtml(products, pieces) {
  const clothing = products.filter((p) => sectionOf(p) === "clothing");
  const prints = products.filter((p) => sectionOf(p) === "print");
  const available = pieces.filter((a) => !a.sold);
  const artShown = (available.length ? available : pieces).slice(0, 4);
  return [
    hubSectionHtml({ heading: "Clothing", href: "/clothing", linkLabel: "See all clothing", count: clothing.length, cards: clothing.slice(0, 4).map(shopCardHtml), empty: SECTIONS.clothing.empty }),
    hubSectionHtml({ heading: "Prints", href: "/prints", linkLabel: "See all prints", count: prints.length, cards: prints.slice(0, 4).map(shopCardHtml), empty: SECTIONS.print.empty }),
    hubSectionHtml({ heading: "Original Art", href: "/art", linkLabel: "See all original art", count: pieces.length, cards: artShown.map(artTeaserHtml), empty: "One-of-one paintings are on the way." })
  ].join("\n    ");
}

function sectionPageHtml(key, products) {
  const S = SECTIONS[key];
  const items = products.filter((p) => sectionOf(p) === key);
  const content = `<section class="page-hero">
  <div class="wrap">
    <span class="stamp-label">Shop</span>
    <h1>${S.label}</h1>
    ${layout.shopTabsHtml(S.tab)}
    <p>${S.blurb}</p>
    <p class="ship-note" style="max-width:560px;">Clothing &amp; prints ship for a flat <strong>${layout.dollars(config.CLOTHING_FLAT_SHIPPING_CENTS)}</strong> — <strong>free</strong> when your order hits ${layout.dollars(config.CLOTHING_FREE_SHIPPING_CENTS)}. Made to order and shipped within the US.</p>
  </div>
</section>
<section>
  <div class="wrap">
    ${items.length ? `<div class="shop-grid">\n      ${items.map(shopCardHtml).join("\n      ")}\n    </div>` : `<p class="art-empty">${S.empty} <a href="/shop" style="border-bottom:1.5px solid var(--ink);">Back to the shop</a></p>`}
  </div>
</section>`;
  return renderPage({
    title: S.title,
    description: S.description,
    canonical: `${SITE}${S.path}`,
    ogImage: items[0] && items[0].image,
    active: "Shop",
    banner: true,
    content
  });
}

// ---------------------------------------------------------------- art

function artCardHtml(a) {
  const title = escapeHtml(a.title);
  const meta = [a.size, a.medium, a.year].filter(Boolean).map(escapeHtml).join(" · ");
  const data = { id: a.id, title: a.title, priceCents: a.priceCents, image: a.image, sold: a.sold, onHold: a.onHold, shippable: a.shippable };
  const insurable = a.priceCents > config.ART_INSURANCE_THRESHOLD_CENTS;
  const thumbs = a.images.length > 1
    ? `<div class="art-thumbs">${a.images.slice(0, 6).map((src) => `<button type="button" data-src="${escapeHtml(src)}" aria-label="Show image"><img src="${escapeHtml(src)}" alt="" loading="lazy"></button>`).join("")}</div>`
    : "";
  return `<article class="art-card${a.sold ? " is-sold" : ""}" data-art-id="${a.id}" id="${escapeHtml(a.slug)}">
      ${a.sold ? '<div class="sold-stamp">SOLD</div>' : ""}
      <div class="art-img">${a.image ? `<img src="${escapeHtml(a.image)}" alt="${title}" loading="lazy">` : ""}</div>
      ${thumbs}
      <h3>${title}</h3>
      ${meta ? `<p class="art-meta">${meta}</p>` : ""}
      <p class="art-price">${a.sold ? "Sold" : money(a.priceCents)}</p>
      ${a.description ? `<p class="art-desc">${escapeHtml(a.description)}</p>` : ""}
      ${a.sold ? "" : `<form class="quote-row" novalidate>
        <input name="zip" inputmode="numeric" maxlength="5" placeholder="Your ZIP" aria-label="ZIP code for a shipping quote">
        <button type="submit">UPS shipping quote</button>
      </form>
      <p class="quote-result" aria-live="polite">${insurable ? "Optional shipping insurance available at checkout." : ""}</p>
      <p class="art-meta" style="margin:0 0 10px;">Final sale · no returns</p>
      <button class="btn block" type="button" data-add ${a.shippable ? "" : "disabled"}>${a.shippable ? "Add to cart — " + money(a.priceCents) : "Email to buy"}</button>`}
      <script type="application/json">${safeJson(data)}</script>
    </article>`;
}

function artPageHtml(pieces) {
  const body = pieces.length
    ? `<div class="art-grid">\n    ${pieces.map(artCardHtml).join("\n    ")}\n    </div>`
    : `<div class="art-empty"><p style="color:var(--ink);margin:0;">New original pieces are on the way. Follow along on social, or email <a href="mailto:Karz@crooklives.com" style="border-bottom:1.5px solid var(--ink);">Karz@crooklives.com</a> about commissions.</p></div>`;

  const content = `<section class="page-hero">
  <div class="wrap">
    <span class="stamp-label">One of ones</span>
    <h1>Original Art</h1>
    ${layout.shopTabsHtml("Original Art")}
    <p>Paintings and originals by Crook Lives. Every piece is one of a kind — once it's gone, it's gone.</p>
    <div class="ship-note" style="max-width:640px;">
      <strong>How art shipping works:</strong> each piece ships by UPS, packed and dropped off by hand. Shipping is
      <strong>calculated per piece from its packed size and weight — not its price</strong> — so enter your ZIP for a quote,
      and the exact rate is added at checkout. Pieces over $${config.ART_INSURANCE_THRESHOLD_CENTS / 100} can add optional UPS shipping
      insurance for their full value; uninsured pieces over $${config.ART_INSURANCE_THRESHOLD_CENTS / 100} ship at the buyer's risk.
      Original art doesn't count toward the $125 free-shipping total.<br><br>
      <strong>All art sales are final</strong> — no returns or exchanges. <a href="/returns" style="border-bottom:1.5px solid var(--ink);">Details →</a>
    </div>
  </div>
</section>
<section>
  <div class="wrap">
    ${body}
  </div>
</section>`;

  return renderPage({
    title: "Original Art & Paintings | Crook Lives",
    description: "One-of-one paintings and original art by Crook Lives — graffiti and hip-hop culture on canvas. Ships by UPS.",
    canonical: `${SITE}/art`,
    ogImage: pieces[0] && pieces[0].image,
    active: "Shop",
    banner: false,
    content,
    scripts: `<script src="/js/art-page.js" defer></script>`
  });
}

// ---------------------------------------------------------------- cart + success

function cartPageHtml() {
  const states = "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" ");
  const content = `<section class="page-hero" style="padding-bottom:20px;">
  <div class="wrap">
    <span class="stamp-label">Almost yours</span>
    <h1>Cart</h1>
  </div>
</section>
<section style="padding-top:0;">
  <div class="wrap cart-grid">
    <div id="cart-lines"><p>Loading your cart…</p></div>
    <aside class="summary" id="cart-summary" hidden>
      <h2>Order</h2>
      <div id="summary-rows"></div>
      <div id="summary-meter"></div>
      <form id="checkout-form" autocomplete="on" style="margin-top:18px;">
        <p class="opt-label" style="margin-bottom:10px;">Ship to (US only)</p>
        <div class="field"><label for="f-name">Full name</label><input id="f-name" name="name" autocomplete="name" required></div>
        <div class="field"><label for="f-line1">Street address</label><input id="f-line1" name="line1" autocomplete="address-line1" required></div>
        <div class="field"><label for="f-line2">Apt, suite (optional)</label><input id="f-line2" name="line2" autocomplete="address-line2"></div>
        <div class="field-row">
          <div class="field"><label for="f-city">City</label><input id="f-city" name="city" autocomplete="address-level2" required></div>
          <div class="field"><label for="f-state">State</label><select id="f-state" name="state" autocomplete="address-level1" required><option value=""></option>${states.map((s) => `<option>${s}</option>`).join("")}</select></div>
          <div class="field"><label for="f-zip">ZIP</label><input id="f-zip" name="zip" inputmode="numeric" autocomplete="postal-code" maxlength="10" required></div>
        </div>
        <div class="field"><label for="f-phone">Phone (for delivery issues only)</label><input id="f-phone" name="phone" type="tel" autocomplete="tel" required></div>
        <div class="form-error" id="checkout-error" role="alert"></div>
        <button class="btn block" id="checkout-btn" type="submit">Continue to secure checkout →</button>
        <p style="font-size:0.8rem;margin-top:10px;">Payment is handled by Stripe. Sales tax is calculated on the next screen. Clothing &amp; prints are made to order — see our <a href="/returns" style="border-bottom:1px solid var(--ink);">return policy</a>. Art is final sale.</p>
      </form>
    </aside>
  </div>
</section>`;
  return renderPage({
    title: "Cart | Crook Lives",
    description: "Your Crook Lives cart.",
    canonical: `${SITE}/cart`,
    active: null,
    banner: true,
    content,
    extraHead: `<meta name="robots" content="noindex">`,
    scripts: `<script src="/js/cart-page.js" defer></script>`
  });
}

function successPageHtml() {
  const content = `<section class="page-hero">
  <div class="wrap">
    <span class="stamp-label">Paid in full</span>
    <h1>Thank you!</h1>
    <p>Your order is in. Stripe is emailing your receipt now.</p>
    <div class="ship-note" style="max-width:620px;">
      <strong>Clothing &amp; prints</strong> are printed to order and usually ship within a few business days — you'll get tracking by email.<br>
      <strong>Art</strong> is packed by hand and dropped off at UPS — tracking follows by email once it's on its way.
    </div>
    <p>Questions? <a href="mailto:Karz@crooklives.com" style="border-bottom:1.5px solid var(--ink);">Karz@crooklives.com</a></p>
    <p style="margin-top:24px;"><a class="btn" href="/shop">Keep shopping</a></p>
  </div>
</section>`;
  return renderPage({
    title: "Order confirmed | Crook Lives",
    description: "Thanks for your order.",
    canonical: `${SITE}/order-success`,
    active: null,
    banner: false,
    content,
    extraHead: `<meta name="robots" content="noindex">`,
    scripts: `<script>document.addEventListener("DOMContentLoaded",function(){ if (location.search.indexOf("session_id=") !== -1 && window.CL) window.CL.Cart.clear(); });</script>`
  });
}

// ---------------------------------------------------------------- returns

// Policy windows (days). Kept here and mirrored in js/returns-page.js.
const RETURNS = { defectDays: 30, lostWaitDays: 10, lostWindowDays: 30 };

function returnsPageHtml() {
  const issueOptions = [
    ["damaged", "Arrived damaged"],
    ["misprint", "Misprint / print quality problem"],
    ["wrong-item", "Wrong item, size or color sent"],
    ["defect", "Manufacturing defect (seams, fabric, sizing outside the size chart)"],
    ["lost", "Never arrived"]
  ];
  const content = `<section class="page-hero">
  <div class="wrap">
    <span class="stamp-label">We got you</span>
    <h1>Returns &amp; Order Problems</h1>
    <p>Every Crook Lives piece is printed to order just for you, so here's exactly what we cover — and how to get it fixed fast.</p>
  </div>
</section>
<section style="padding-top:0;">
  <div class="wrap returns-grid">
    <div class="policy">
      <h2>Clothing &amp; Prints</h2>
      <p><strong>What we fix — free.</strong> If your clothing or print arrives damaged, misprinted (faded or smudged print, print more than half an inch off, or printed in the wrong spot), has a manufacturing defect, or isn't what you ordered (wrong item, size or color), we'll make it right. Report it within <strong>${RETURNS.defectDays} days of delivery</strong> with a clear photo of the problem. You don't need to send anything back.</p>
      <p><strong>How we fix it.</strong> First we send you a <strong>free replacement</strong>. If the replacement also arrives with a problem, we <strong>refund</strong> that item in full.</p>
      <p><strong>Never arrived?</strong> Give it a little time first — you can report a missing package starting <strong>${RETURNS.lostWaitDays} days after the estimated delivery date</strong> in your shipping email, up to <strong>${RETURNS.lostWindowDays} days after</strong> that date. We'll send a replacement.</p>
      <p><strong>What we can't take back.</strong> Because each piece is made to order, we can't accept returns or exchanges for the wrong size or color chosen at checkout, or a change of mind. Check the size chart on each product page before you order.</p>
      <h2 style="margin-top:34px;">Original Art</h2>
      <p><strong>All art sales are final</strong> — no returns or exchanges. Every piece is packed by hand. If a piece you bought with shipping insurance arrives damaged or goes missing, email us with photos and we'll file the claim with UPS. Uninsured pieces over $${config.ART_INSURANCE_THRESHOLD_CENTS / 100} ship at the buyer's risk beyond UPS's standard $100 coverage.</p>
      <p style="margin-top:24px;">Questions? <a href="mailto:Karz@crooklives.com" style="border-bottom:1.5px solid var(--ink);">Karz@crooklives.com</a></p>
    </div>

    <form class="summary" id="return-form" name="return-request" method="POST" data-netlify="true" netlify-honeypot="company" enctype="multipart/form-data" action="/returns?sent=1">
      <h2>Report a problem with clothing or a print</h2>
      <input type="hidden" name="form-name" value="return-request">
      <p hidden><label>Leave this empty <input name="company"></label></p>
      <div class="field"><label for="r-name">Your name</label><input id="r-name" name="name" required autocomplete="name"></div>
      <div class="field"><label for="r-email">Email used for the order</label><input id="r-email" name="email" type="email" required autocomplete="email"></div>
      <div class="field"><label for="r-order">Order / receipt number (from your Stripe receipt, if you have it)</label><input id="r-order" name="order_number"></div>
      <div class="field"><label for="r-issue">What happened?</label><select id="r-issue" name="issue" required><option value=""></option>${issueOptions.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
      <div class="field" id="r-delivered-wrap"><label for="r-delivered">Date it was delivered</label><input id="r-delivered" name="delivered_date" type="date"></div>
      <div class="field" id="r-eta-wrap" hidden><label for="r-eta">Estimated delivery date (from your shipping email)</label><input id="r-eta" name="estimated_delivery_date" type="date"></div>
      <div class="field"><label for="r-items">Which item(s)? Include size &amp; color</label><input id="r-items" name="items" required placeholder="e.g. Sugar Whip tee, Black, L"></div>
      <div class="field"><label for="r-details">Tell us what's wrong</label><textarea id="r-details" name="details" rows="4" required style="font-family:'Work Sans',sans-serif;font-size:1rem;background:var(--paper);border:1.5px solid var(--ink);border-radius:2px;padding:10px 12px;"></textarea></div>
      <label class="insure" style="margin:0 0 12px;"><input type="checkbox" name="is_replacement" value="yes"><span>This is the <strong>replacement</strong> we already sent, and it has a problem too.</span></label>
      <div class="field" id="r-photos-wrap"><label for="r-photo1">Photos of the problem (up to 3)</label>
        <input id="r-photo1" name="photo1" type="file" accept="image/*">
        <input name="photo2" type="file" accept="image/*" style="margin-top:6px;">
        <input name="photo3" type="file" accept="image/*" style="margin-top:6px;">
      </div>
      <div class="form-error" id="return-error" role="alert"></div>
      <button class="btn block" id="return-btn" type="submit">Send request</button>
      <div class="ship-note" id="return-sent" hidden><strong>Got it.</strong> We'll email you within 48 hours with next steps.</div>
    </form>
  </div>
</section>`;
  return renderPage({
    title: "Returns & Order Problems | Crook Lives",
    description: "Crook Lives return policy: free replacement for damaged, misprinted or wrong items within 30 days. Original art is final sale.",
    canonical: `${SITE}/returns`,
    active: null,
    banner: false,
    content,
    extraHead: `<style>.returns-grid{display:grid;grid-template-columns:1.2fr 1fr;gap:44px;align-items:start;padding-bottom:70px}.returns-grid .policy h2{font-size:1.9rem;margin-bottom:12px}.returns-grid .policy p{color:var(--ink)}@media(max-width:900px){.returns-grid{grid-template-columns:1fr}}</style>`,
    scripts: `<script>window.CL_RETURNS=${JSON.stringify(RETURNS)};</script>\n<script src="/js/returns-page.js" defer></script>`
  });
}


// ---------------------------------------------------------------- art admin (private)

function artAdminPageHtml() {
  const content = `<section class="page-hero" style="padding-bottom:10px;">
  <div class="wrap">
    <span class="stamp-label">Private</span>
    <h1>Art admin</h1>
    <p>Add original pieces to the shop, and mark them sold when they sell in person.</p>
  </div>
</section>
<section style="padding-top:0;">
  <div class="wrap">
    <div id="gate" class="summary" style="max-width:420px;position:static;" hidden>
      <form id="gate-form">
        <div class="field"><label for="g-pw">Admin password</label><input id="g-pw" name="password" type="password" autocomplete="current-password" required></div>
        <div class="form-error" id="gate-error" role="alert"></div>
        <button class="btn block" type="submit">Open</button>
      </form>
    </div>

    <div id="admin-app" hidden>
      <p class="ship-note" id="hook-note" hidden>Heads up: <strong>NETLIFY_BUILD_HOOK</strong> isn't set, so changes show up after the next deploy instead of right away.</p>
      <div class="admin-grid">
        <form id="piece-form" class="summary" style="position:static;">
          <h2>Add a piece</h2>
          <div class="field"><label for="p-photos">Photos (first one is the main image, up to 8)</label><input id="p-photos" type="file" accept="image/*" multiple></div>
          <div class="photo-previews" id="photo-previews"></div>
          <div class="field"><label for="p-title">Title</label><input id="p-title" name="title" required maxlength="120"></div>
          <div class="field-row">
            <div class="field"><label for="p-price">Price ($)</label><input id="p-price" name="price" type="number" min="1" step="0.01" required></div>
            <div class="field"><label for="p-size">Size</label><input id="p-size" name="size" placeholder="24 x 18 in"></div>
            <div class="field"><label for="p-year">Year</label><input id="p-year" name="year" placeholder="2026"></div>
          </div>
          <div class="field"><label for="p-medium">Medium</label><input id="p-medium" name="medium" placeholder="Acrylic + spray paint on canvas"></div>
          <div class="field"><label for="p-desc">Description</label><textarea id="p-desc" name="description" rows="3" maxlength="1000" style="font-family:'Work Sans',sans-serif;font-size:1rem;background:var(--paper);border:1.5px solid var(--ink);border-radius:2px;padding:10px 12px;"></textarea></div>
          <p class="opt-label" style="margin:14px 0 8px;">Packed for shipping <span>(the box, not the canvas — used for UPS rates)</span></p>
          <div class="field-row four">
            <div class="field"><label for="p-l">Length (in)</label><input id="p-l" name="shipLength" type="number" min="1" step="0.5" required></div>
            <div class="field"><label for="p-w">Width (in)</label><input id="p-w" name="shipWidth" type="number" min="1" step="0.5" required></div>
            <div class="field"><label for="p-h">Height (in)</label><input id="p-h" name="shipHeight" type="number" min="1" step="0.5" required></div>
            <div class="field"><label for="p-lb">Weight (lb)</label><input id="p-lb" name="shipWeight" type="number" min="0.5" step="0.5" required></div>
          </div>
          <div class="form-error" id="piece-error" role="alert"></div>
          <button class="btn block" id="piece-save" type="submit">Add to shop</button>
          <p class="ship-note" id="piece-ok" hidden></p>
        </form>
        <div>
          <h2 style="font-size:1.6rem;">Your pieces</h2>
          <div id="piece-list"></div>
        </div>
      </div>
    </div>
  </div>
</section>`;
  return renderPage({
    title: "Art admin | Crook Lives",
    description: "Private.",
    canonical: `${SITE}/art-admin`,
    active: null,
    banner: false,
    content,
    extraHead: `<meta name="robots" content="noindex, nofollow">`,
    scripts: `<script src="/js/art-admin.js" defer></script>`
  });
}

// ---------------------------------------------------------------- main

async function main() {
  // Static store pages + settings (no API needed).
  write("js/store-settings.js", layout.settingsJs());
  write("cart.html", cartPageHtml());
  write("order-success.html", successPageHtml());
  write("returns.html", returnsPageHtml());
  write("art-admin.html", artAdminPageHtml());

  // Keep every page's shipping banner in sync with store-config.js.
  for (const f of fs.readdirSync(ROOT).filter((n) => n.endsWith(".html"))) {
    const p = path.join(ROOT, f);
    const html = fs.readFileSync(p, "utf8");
    const next = html.replace(/(<div class="ship-banner" data-ship-banner>)[\s\S]*?(<\/div>)/, (m, a, b) => a + layout.shippingBannerText() + b);
    if (next !== html) fs.writeFileSync(p, next);
  }

  // --- Printify clothing ---
  const products = await fetchProducts({ token: process.env.PRINTIFY_API_TOKEN, shopId: process.env.PRINTIFY_SHOP_ID });
  console.log(`build-products: fetched ${products.length} visible product(s) from Printify`);
  if (!products.length) throw new Error("Printify returned zero visible products");

  await attachCatalogInfo(products, process.env.PRINTIFY_API_TOKEN);
  fs.rmSync(path.join(ROOT, "product"), { recursive: true, force: true });
  products.forEach((p) => write(`product/${p.slug}.html`, productPageHtml(p)));
  console.log(`build-products: wrote ${products.length} product page(s)`);
  // The shop's live refresh only shows products that have a page in this build,
  // so a product published since the last rebuild never links to a missing page.
  write("js/built-products.js", `// Generated at build time.\nwindow.CL_BUILT_PRODUCT_IDS = ${JSON.stringify(products.map((p) => p.id))};\n`);

  let indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  indexHtml = replaceBetweenMarkers(
    indexHtml,
    "<!-- DROP:START -->",
    "<!-- DROP:END -->",
    products.slice(0, 5).map((p, i) => dropTrackHtml(p, "A" + (i + 1))).join("\n      ")
  );
  fs.writeFileSync(path.join(ROOT, "index.html"), indexHtml);

  // --- Stripe art ---
  let pieces = [];
  if (process.env.STRIPE_SECRET_KEY) {
    const { getStripe } = require("./lib/stripe-client");
    pieces = await fetchArt(getStripe());
    console.log(`build-products: ${pieces.length} art piece(s) from Stripe`);
  } else {
    console.warn("build-products: STRIPE_SECRET_KEY not set — Art page shows 'coming soon'");
  }
  write("art.html", artPageHtml(pieces));

  // --- Shop hub + section pages ---
  write("clothing.html", sectionPageHtml("clothing", products));
  write("prints.html", sectionPageHtml("print", products));
  let shopHtml = fs.readFileSync(path.join(ROOT, "shop.html"), "utf8");
  shopHtml = replaceBetweenMarkers(shopHtml, "<!-- SHOP:START -->", "<!-- SHOP:END -->", shopHubHtml(products, pieces));
  fs.writeFileSync(path.join(ROOT, "shop.html"), shopHtml);
  const counts = products.reduce((c, p) => ((c[sectionOf(p)] = (c[sectionOf(p)] || 0) + 1), c), {});
  console.log(`build-products: shop sections — clothing ${counts.clothing || 0}, prints ${counts.print || 0}, original art ${pieces.length}`);

  // --- Sitemap ---
  const urls = [`${SITE}/clothing`, `${SITE}/prints`, `${SITE}/art`, `${SITE}/returns`, ...products.map((p) => `${SITE}${p.url}`)];
  let sitemap = fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8");
  sitemap = replaceBetweenMarkers(
    sitemap,
    "<!-- STORE:START -->",
    "<!-- STORE:END -->",
    urls.map((u) => `  <url>\n    <loc>${escapeHtml(u)}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>${/\/(art|clothing|prints)$/.test(u) ? "0.8" : "0.7"}</priority>\n  </url>`).join("\n") + "\n  "
  );
  fs.writeFileSync(path.join(ROOT, "sitemap.xml"), sitemap);
  console.log("build-products: done");
}

main().catch((err) => {
  console.error("build-products FAILED:", err.message);
  process.exit(1);
});

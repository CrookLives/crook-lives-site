// Paintings / one-of-ones live as Products in the Stripe dashboard.
//
// To add a piece in Stripe (Product catalog → Add product):
//   - Name, description, image(s), and a one-time price
//   - Metadata (all keys lowercase):
//       type          = art              (required — this is what puts it on the Art page)
//       stock         = 1                (how many you have; one-of-ones = 1)
//       ship_length   = 30               (PACKED box length, inches)
//       ship_width    = 24               (PACKED box width, inches)
//       ship_height   = 4                (PACKED box height, inches)
//       ship_weight   = 9                (PACKED weight, pounds)
//       size          = 24 x 18 in       (optional — shown on the page)
//       medium        = Acrylic + spray paint on canvas   (optional)
//       year          = 2026             (optional)
//   The site manages these itself — don't fill them in:
//       sold, reserved_until, reserved_session, sold_session

const { slugify } = require("./printify");

function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function priceCents(product) {
  const dp = product.default_price;
  if (dp && typeof dp === "object" && typeof dp.unit_amount === "number" && dp.active !== false) {
    return dp.unit_amount;
  }
  return null;
}

function isArtProduct(product) {
  return product && product.metadata && String(product.metadata.type).toLowerCase() === "art";
}

function stockOf(product) {
  const m = product.metadata || {};
  if (m.sold === "true") return 0;
  const s = parseInt(m.stock, 10);
  return Number.isFinite(s) ? s : 1;
}

function reservedBy(product, nowSec = Math.floor(Date.now() / 1000)) {
  const m = product.metadata || {};
  const until = parseInt(m.reserved_until, 10);
  if (Number.isFinite(until) && until > nowSec && m.reserved_session) return m.reserved_session;
  return null;
}

function shippingBox(product) {
  const m = product.metadata || {};
  const box = {
    length: num(m.ship_length),
    width: num(m.ship_width),
    height: num(m.ship_height),
    weight: num(m.ship_weight)
  };
  return box.length && box.width && box.height && box.weight ? box : null;
}

function normalizeArt(product) {
  const cents = priceCents(product);
  const m = product.metadata || {};
  return {
    id: product.id,
    title: product.name,
    slug: slugify(product.name),
    description: product.description || "",
    images: product.images || [],
    image: (product.images || [])[0] || null,
    priceCents: cents,
    price: cents !== null ? (cents / 100).toFixed(2) : null,
    size: m.size || "",
    medium: m.medium || "",
    year: m.year || "",
    sold: stockOf(product) <= 0,
    onHold: !!reservedBy(product),
    shippable: !!shippingBox(product),
    created: product.created
  };
}

async function fetchArt(stripe) {
  const out = [];
  for await (const product of stripe.products.list({ active: true, limit: 100, expand: ["data.default_price"] })) {
    if (isArtProduct(product)) out.push(product);
  }
  // Newest first, available before sold.
  out.sort((a, b) => b.created - a.created);
  const normalized = out.map(normalizeArt).filter((a) => a.priceCents !== null);
  normalized.sort((a, b) => Number(a.sold) - Number(b.sold));
  return normalized;
}

module.exports = { fetchArt, normalizeArt, isArtProduct, stockOf, reservedBy, shippingBox, priceCents };

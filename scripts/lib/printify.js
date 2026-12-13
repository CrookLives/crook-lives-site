// Shared Printify fetch/filter logic.
// Used by:
//   - scripts/build-products.js (bakes product cards + product pages at build)
//   - netlify/functions/get-products.js (live refresh in the visitor's browser)
//   - netlify/functions/create-checkout.js (re-checks real prices server-side)
//   - netlify/functions/stripe-webhook.js (places the Printify order)

let hiddenProductIds = [];
try {
  hiddenProductIds = require("../../netlify/functions/hidden-products.json");
} catch (e) {
  hiddenProductIds = [];
}

const API = "https://api.printify.com/v1";

function headers(token) {
  return {
    Authorization: `Bearer ${token}`,
    "User-Agent": "CrookLivesSite",
    "Content-Type": "application/json"
  };
}

function requireCreds({ token, shopId }) {
  if (!token || !shopId) {
    throw new Error("Missing PRINTIFY_API_TOKEN or PRINTIFY_SHOP_ID");
  }
}

async function printifyRequest(url, { token, method = "GET", body } = {}) {
  const response = await fetch(url, {
    method,
    headers: headers(token),
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Printify API error (${response.status}): ${text.slice(0, 500)}`);
  }
  return text ? JSON.parse(text) : {};
}

function slugify(str) {
  return String(str)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "product";
}

function isHidden(id) {
  return hiddenProductIds.includes(id);
}

function sellableVariants(p) {
  return (p.variants || []).filter((v) => v.is_enabled && v.is_available !== false);
}

function isSellable(p) {
  return p && !isHidden(p.id) && p.visible && sellableVariants(p).length > 0;
}

// Strip anything script-like from Printify's description HTML.
function cleanDescription(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/\son\w+="[^"]*"/gi, "")
    .replace(/\son\w+='[^']*'/gi, "")
    .replace(/javascript:/gi, "");
}

// Full, detailed shape used for product pages.
function normalizeProduct(p) {
  const variants = sellableVariants(p);
  const prices = variants.map((v) => v.price).filter((n) => typeof n === "number");
  const min = prices.length ? Math.min(...prices) : null;
  const max = prices.length ? Math.max(...prices) : null;
  const images = p.images || [];
  const defaultImage = images.find((img) => img.is_default) || images[0];
  const enabledIds = new Set(variants.map((v) => v.id));

  // Only keep option values that at least one sellable variant uses.
  const usedValueIds = new Set();
  variants.forEach((v) => (v.options || []).forEach((id) => usedValueIds.add(id)));
  const options = (p.options || []).map((o) => ({
    name: o.name,
    type: o.type,
    values: (o.values || [])
      .filter((val) => usedValueIds.has(val.id))
      .map((val) => ({ id: val.id, title: val.title, colors: val.colors || [] }))
  })).filter((o) => o.values.length);

  return {
    id: p.id,
    blueprintId: p.blueprint_id || null,
    title: String(p.title || "").trim(),
    slug: slugify(p.title),
    description: cleanDescription(p.description),
    image: defaultImage ? defaultImage.src : null,
    price: min !== null ? (min / 100).toFixed(2) : null,
    priceMin: min,
    priceMax: max,
    options,
    variants: variants.map((v) => ({
      id: v.id,
      title: v.title,
      price: v.price,
      options: v.options || []
    })),
    images: images
      .filter((img) => !img.variant_ids || img.variant_ids.some((id) => enabledIds.has(id)))
      .slice(0, 40)
      .map((img) => ({
        src: img.src,
        variant_ids: (img.variant_ids || []).filter((id) => enabledIds.has(id)),
        is_default: !!img.is_default
      }))
  };
}

// Make slugs unique across the catalog (two products with the same title).
function assignUniqueSlugs(products) {
  const seen = {};
  products.forEach((p) => {
    let s = p.slug;
    if (seen[s]) s = `${s}-${p.id.slice(-6)}`;
    seen[s] = true;
    p.slug = s;
    p.url = `/product/${s}`;
  });
  return products;
}

async function fetchRawProducts({ token, shopId }) {
  requireCreds({ token, shopId });
  let all = [];
  let page = 1;
  let lastPage = 1;
  do {
    const data = await printifyRequest(`${API}/shops/${shopId}/products.json?page=${page}`, { token });
    const pageProducts = Array.isArray(data) ? data : data.data || [];
    all = all.concat(pageProducts);
    lastPage = data.last_page || 1;
    page += 1;
  } while (page <= lastPage);
  return all;
}

// Catalog list (used by the build and by get-products).
async function fetchProducts({ token, shopId }) {
  const raw = await fetchRawProducts({ token, shopId });
  return assignUniqueSlugs(raw.filter(isSellable).map(normalizeProduct));
}

// One product, live — used at checkout so prices can't be tampered with.
async function fetchProduct({ token, shopId, productId }) {
  requireCreds({ token, shopId });
  if (!/^[a-f0-9]{24}$/i.test(String(productId))) throw new Error("Bad product id");
  return printifyRequest(`${API}/shops/${shopId}/products/${productId}.json`, { token });
}

// Catalog info for a blank (brand + model), used to pick the size chart.
async function fetchBlueprint({ token, blueprintId }) {
  return printifyRequest(`${API}/catalog/blueprints/${blueprintId}.json`, { token });
}

// Sort a product into a shop section from its blank (Printify blueprint).
//   "clothing" — tees, hoodies, hats … (tax-exempt clothing in PA)
//   "print"    — posters, art prints, canvas (taxable)
//   "other"    — anything else (mugs, stickers …): listed with clothing, taxed as general goods
// To force a product into a section, add its ID to scripts/categories.json.
let categoryOverrides = {};
try {
  categoryOverrides = require("../categories.json").overrides || {};
} catch (e) {
  categoryOverrides = {};
}

const APPAREL = /\b(tees?|t-shirts?|shirts?|hoodies?|sweatshirts?|crewnecks?|zip|jackets?|tanks?|joggers?|sweatpants|pants|shorts|socks?|hats?|caps?|beanies?|snapbacks?|truckers?|bucket|visors?|polos?|longsleeve|long sleeve|onesies?|bodysuits?)\b/i;
const PRINT = /\b(posters?|prints?|canvas(es)?|framed|frames?|wall art|art paper|photo paper|giclee|giclée|lithographs?)\b/i;

function classifyBlueprint(bp, productId) {
  if (productId && categoryOverrides[productId]) return categoryOverrides[productId];
  const text = bp ? `${bp.title || ""} ${bp.model || ""}` : "";
  if (APPAREL.test(text)) return "clothing";
  if (PRINT.test(text)) return "print";
  return "other";
}

const blueprintCache = {};
async function fetchBlueprintCached({ token, blueprintId }) {
  if (!blueprintId) return null;
  if (!blueprintCache[blueprintId]) {
    blueprintCache[blueprintId] = fetchBlueprint({ token, blueprintId }).catch(() => null);
  }
  return blueprintCache[blueprintId];
}

async function createOrder({ token, shopId, order }) {
  requireCreds({ token, shopId });
  return printifyRequest(`${API}/shops/${shopId}/orders.json`, { token, method: "POST", body: order });
}

async function sendToProduction({ token, shopId, orderId }) {
  requireCreds({ token, shopId });
  return printifyRequest(`${API}/shops/${shopId}/orders/${orderId}/send_to_production.json`, {
    token,
    method: "POST"
  });
}

module.exports = {
  fetchProducts,
  fetchProduct,
  fetchBlueprint,
  fetchBlueprintCached,
  classifyBlueprint,
  createOrder,
  sendToProduction,
  isSellable,
  isHidden,
  sellableVariants,
  slugify
};

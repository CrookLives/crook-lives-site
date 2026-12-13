// POST /.netlify/functions/art-admin   (used by the private /art-admin page)
// Header: x-admin-password  (must match the ADMIN_PASSWORD Netlify variable)
// Body:   { action, ... }
//   list                      → all art pieces, sold ones included
//   upload  { dataUrl }       → stores one photo, returns its public URL
//   create  { piece }         → creates the Stripe product + price, rebuilds the site
//   update  { id, status }    → "sold" | "available" | "hidden", rebuilds the site

const crypto = require("crypto");
const { getStore, connectLambda } = require("@netlify/blobs");
const { getStripe } = require("../../scripts/lib/stripe-client");
const { normalizeArt } = require("../../scripts/lib/art");
const config = require("../../scripts/lib/store-config");

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

function reply(statusCode, body) {
  return { statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) };
}

function passwordOk(event) {
  const expected = process.env.ADMIN_PASSWORD || "";
  const given = (event.headers && (event.headers["x-admin-password"] || event.headers["X-Admin-Password"])) || "";
  if (expected.length < 8) return false; // refuse to run with no (or a weak) password set
  const a = crypto.createHash("sha256").update(String(given)).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

// Images are served back from the site the admin page is on.
function siteBase(event) {
  const h = event.headers || {};
  const host = h.host || h.Host || "";
  if (/(^|\.)crooklives\.com$/.test(host) || /\.netlify\.app$/.test(host)) return `https://${host}`;
  return config.SITE_URL;
}

function str(v, max) {
  return String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

function positive(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function rebuild() {
  if (!process.env.NETLIFY_BUILD_HOOK) return false;
  try {
    await fetch(process.env.NETLIFY_BUILD_HOOK, { method: "POST", body: "{}" });
    return true;
  } catch (e) {
    return false;
  }
}

async function listPieces(stripe) {
  const out = [];
  for await (const p of stripe.products.list({ limit: 100, expand: ["data.default_price"] })) {
    if (p.metadata && String(p.metadata.type).toLowerCase() === "art") {
      const n = normalizeArt(p);
      out.push({ ...n, hidden: !p.active });
    }
  }
  out.sort((a, b) => b.created - a.created);
  return out;
}

exports.handler = async function (event) {
  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
  if (!process.env.ADMIN_PASSWORD) return reply(503, { error: "Set ADMIN_PASSWORD in Netlify first." });
  if (!passwordOk(event)) return reply(401, { error: "Wrong password." });

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch (e) {
    return reply(400, { error: "Bad request" });
  }

  try {
    const stripe = getStripe();

    if (body.action === "list") {
      return reply(200, { pieces: await listPieces(stripe), buildHook: !!process.env.NETLIFY_BUILD_HOOK });
    }

    if (body.action === "upload") {
      const m = /^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.dataUrl || ""));
      if (!m) return reply(400, { error: "That file isn't a JPG, PNG or WebP image." });
      const bytes = Buffer.from(m[3], "base64");
      if (bytes.length > MAX_IMAGE_BYTES) return reply(400, { error: "Image is too large (max 4 MB after resizing)." });
      connectLambda(event);
      const store = getStore("art-images");
      const ext = m[2] === "jpeg" ? "jpg" : m[2];
      const key = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`;
      await store.set(key, bytes, { metadata: { contentType: m[1] } });
      return reply(200, { url: `${siteBase(event)}/.netlify/functions/art-image?key=${encodeURIComponent(key)}` });
    }

    if (body.action === "create") {
      const p = body.piece || {};
      const name = str(p.title, 120);
      const priceCents = Math.round((parseFloat(p.price) || 0) * 100);
      const images = (Array.isArray(p.images) ? p.images : []).filter((u) => /^https:\/\/[^\s]+$/.test(u)).slice(0, 8);
      const box = { length: positive(p.shipLength), width: positive(p.shipWidth), height: positive(p.shipHeight), weight: positive(p.shipWeight) };
      if (!name) return reply(400, { error: "Give the piece a title." });
      if (priceCents < 100) return reply(400, { error: "Enter a price of at least $1." });
      if (!images.length) return reply(400, { error: "Add at least one photo." });
      if (!box.length || !box.width || !box.height || !box.weight) {
        return reply(400, { error: "Fill in the packed box size and weight — that's how UPS shipping is priced." });
      }

      const product = await stripe.products.create({
        name,
        description: str(p.description, 1000) || undefined,
        images,
        metadata: {
          type: "art",
          stock: String(Math.max(1, parseInt(p.stock, 10) || 1)),
          ship_length: String(box.length),
          ship_width: String(box.width),
          ship_height: String(box.height),
          ship_weight: String(box.weight),
          size: str(p.size, 60),
          medium: str(p.medium, 80),
          year: str(p.year, 10)
        },
        default_price_data: { currency: "usd", unit_amount: priceCents, tax_behavior: "exclusive" }
      });
      const rebuilt = await rebuild();
      return reply(200, { id: product.id, rebuilt });
    }

    if (body.action === "update") {
      const id = String(body.id || "");
      if (!/^prod_[A-Za-z0-9]+$/.test(id)) return reply(400, { error: "Unknown piece." });
      const product = await stripe.products.retrieve(id);
      if (!product.metadata || String(product.metadata.type).toLowerCase() !== "art") return reply(400, { error: "Not an art piece." });

      if (body.status === "sold") {
        await stripe.products.update(id, { active: true, metadata: { stock: "0", sold: "true", reserved_until: "", reserved_session: "" } });
      } else if (body.status === "available") {
        await stripe.products.update(id, { active: true, metadata: { stock: "1", sold: "", sold_session: "" } });
      } else if (body.status === "hidden") {
        await stripe.products.update(id, { active: false });
      } else {
        return reply(400, { error: "Unknown status." });
      }
      const rebuilt = await rebuild();
      return reply(200, { ok: true, rebuilt });
    }

    return reply(400, { error: "Unknown action." });
  } catch (err) {
    console.error("art-admin failed:", err);
    return reply(500, { error: err && err.message ? err.message.slice(0, 200) : "Something went wrong." });
  }
};

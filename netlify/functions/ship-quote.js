// POST /.netlify/functions/ship-quote   { productId: "prod_...", zip: "16148" }
// Returns a UPS Ground estimate for one painting to a ZIP code, plus the
// optional insurance cost when the piece is over $100. The exact rate is
// re-calculated at checkout using the full address.

const config = require("../../scripts/lib/store-config");
const ups = require("../../scripts/lib/ups");
const art = require("../../scripts/lib/art");
const { getStripe } = require("../../scripts/lib/stripe-client");

function reply(statusCode, body) {
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

exports.handler = async function (event) {
  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch (e) {
    return reply(400, { error: "Bad request" });
  }
  const zip = String(body.zip || "").trim();
  const productId = String(body.productId || "");
  if (!/^\d{5}$/.test(zip)) return reply(400, { error: "Enter a 5-digit US ZIP code." });
  if (!/^prod_[A-Za-z0-9]+$/.test(productId)) return reply(400, { error: "Unknown piece." });
  if (!ups.isConfigured()) return reply(503, { error: "Shipping quotes aren't switched on yet." });

  try {
    const stripe = getStripe();
    const product = await stripe.products.retrieve(productId, { expand: ["default_price"] });
    const cents = art.priceCents(product);
    const box = art.shippingBox(product);
    if (!art.isArtProduct(product) || !product.active || cents === null) return reply(404, { error: "Unknown piece." });
    if (!box) return reply(409, { error: "Shipping for this piece isn't set up yet — email Karz@crooklives.com." });

    const q = await ups.quotePiece({
      to: { zip },
      box,
      priceCents: cents,
      insuranceThresholdCents: config.ART_INSURANCE_THRESHOLD_CENTS
    });
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "private, max-age=600" },
      body: JSON.stringify({ zip, shippingCents: q.shippingCents, insuranceCents: q.insuranceCents })
    };
  } catch (err) {
    console.error("ship-quote failed:", err.message);
    return reply(502, { error: "UPS didn't answer — try again in a moment." });
  }
};

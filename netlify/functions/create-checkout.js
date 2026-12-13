// POST /.netlify/functions/create-checkout
// Body: { items: [...], address: {...} }
//   clothing item: { kind: "p", productId, variantId, qty }
//   art item:      { kind: "a", productId, insure: true|false }
//   address:       { name, line1, line2, city, state, zip, phone? }
//
// Every price is re-checked here against Printify / Stripe — whatever the
// browser sends for prices is ignored. Shipping follows store-config.js:
// clothing flat rate (free over the threshold) + live UPS rate per painting.

const config = require("../../scripts/lib/store-config");
const printify = require("../../scripts/lib/printify");
const ups = require("../../scripts/lib/ups");
const art = require("../../scripts/lib/art");
const { getStripe } = require("../../scripts/lib/stripe-client");
const { encodeItems } = require("../../scripts/lib/order-meta");

const US_STATES = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" "));

function reply(statusCode, body) {
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

class UserError extends Error {}

function cleanStr(v, max = 100) {
  return String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

function validateAddress(a = {}) {
  const addr = {
    name: cleanStr(a.name, 80),
    line1: cleanStr(a.line1, 100),
    line2: cleanStr(a.line2, 100),
    city: cleanStr(a.city, 60),
    state: cleanStr(a.state, 2).toUpperCase(),
    zip: cleanStr(a.zip, 10),
    phone: cleanStr(a.phone, 20)
  };
  if (!addr.name || !addr.line1 || !addr.city) throw new UserError("Please fill in your name and full shipping address.");
  if (!US_STATES.has(addr.state)) throw new UserError("Please choose a US state — we ship within the United States only.");
  if (!/^\d{5}(-\d{4})?$/.test(addr.zip)) throw new UserError("Please enter a valid 5-digit ZIP code.");
  if (addr.phone.replace(/\D/g, "").length < 10) throw new UserError("Please enter a phone number — the shipping carrier needs it for delivery problems.");
  return addr;
}

function variantLabel(product, variant) {
  return variant.title || "";
}

async function priceClothing(items) {
  const token = process.env.PRINTIFY_API_TOKEN;
  const shopId = process.env.PRINTIFY_SHOP_ID;
  const ids = [...new Set(items.map((i) => i.productId))];
  const products = {};
  await Promise.all(
    ids.map(async (id) => {
      try {
        products[id] = await printify.fetchProduct({ token, shopId, productId: id });
      } catch (e) {
        products[id] = null;
      }
    })
  );

  const lines = [];
  const problems = [];
  for (const item of items) {
    const p = products[item.productId];
    if (!p || !printify.isSellable(p)) {
      problems.push(`An item in your cart is no longer available.`);
      continue;
    }
    const v = printify.sellableVariants(p).find((x) => x.id === Number(item.variantId));
    if (!v) {
      problems.push(`${p.title.trim()} — that size/color is sold out. Please pick another.`);
      continue;
    }
    const qty = Math.min(config.MAX_QTY_PER_ITEM, Math.max(1, parseInt(item.qty, 10) || 1));
    const images = (p.images || []).filter((img) => (img.variant_ids || []).includes(v.id));
    const img = (images.find((i) => i.is_default) || images[0] || (p.images || [])[0] || {}).src;
    const bp = await printify.fetchBlueprintCached({ token, blueprintId: p.blueprint_id });
    const category = printify.classifyBlueprint(bp, p.id);
    lines.push({
      productId: p.id,
      variantId: v.id,
      qty,
      category,
      unitCents: v.price,
      name: `${p.title.trim()} — ${variantLabel(p, v)}`.slice(0, 250),
      image: img
    });
  }
  return { lines, problems };
}

async function priceArt(stripe, items, address) {
  const nowSec = Math.floor(Date.now() / 1000);
  const lines = [];
  const problems = [];
  const ids = [...new Set(items.map((i) => i.productId))];
  for (const id of ids) {
    if (!/^prod_[A-Za-z0-9]+$/.test(id)) {
      problems.push("An art piece in your cart couldn't be found.");
      continue;
    }
    let product;
    try {
      product = await stripe.products.retrieve(id, { expand: ["default_price"] });
    } catch (e) {
      problems.push("An art piece in your cart couldn't be found.");
      continue;
    }
    const cents = art.priceCents(product);
    if (!product.active || !art.isArtProduct(product) || cents === null) {
      problems.push(`${product.name} is no longer available.`);
      continue;
    }
    if (art.stockOf(product) <= 0) {
      problems.push(`${product.name} has already sold.`);
      continue;
    }
    if (art.reservedBy(product, nowSec)) {
      problems.push(`${product.name} is on hold while someone else checks out. Try again in about 30 minutes.`);
      continue;
    }
    const box = art.shippingBox(product);
    if (!box) {
      problems.push(`${product.name} doesn't have shipping set up yet — email Karz@crooklives.com to buy it.`);
      continue;
    }
    const wantsInsurance =
      !!(items.find((i) => i.productId === id) || {}).insure && cents > config.ART_INSURANCE_THRESHOLD_CENTS;
    lines.push({ product, cents, box, wantsInsurance });
  }
  if (problems.length || !lines.length) return { lines: [], problems };

  // Live UPS quotes, one package per piece, to the real address.
  const to = { name: address.name, line1: address.line1, line2: address.line2, city: address.city, state: address.state, zip: address.zip };
  await Promise.all(
    lines.map(async (l) => {
      const q = await ups.quotePiece({
        to,
        box: l.box,
        priceCents: l.cents,
        insuranceThresholdCents: config.ART_INSURANCE_THRESHOLD_CENTS
      });
      l.shippingCents = q.shippingCents;
      l.insuranceCents = l.wantsInsurance ? q.insuranceCents || 0 : 0;
    })
  );
  return { lines, problems: [] };
}

// Send the buyer back to the site they started on, so a Netlify Deploy
// Preview returns to the preview, not the live site. Only trusted hosts.
function returnBase(event) {
  const h = event.headers || {};
  const origin = h.origin || h.Origin || "";
  try {
    const u = new URL(origin);
    if (u.protocol === "https:" && (/(^|\.)crooklives\.com$/.test(u.hostname) || /\.netlify\.app$/.test(u.hostname))) {
      return u.origin;
    }
  } catch (e) {}
  return config.SITE_URL;
}

function money(cents) {
  return "$" + (cents / 100).toFixed(2);
}

exports.handler = async function (event) {
  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch (e) {
    return reply(400, { error: "Bad request" });
  }

  try {
    const stripe = getStripe();
    const address = validateAddress(body.address);
    const rawItems = Array.isArray(body.items) ? body.items.slice(0, 50) : [];

    // Merge duplicate clothing lines.
    const clothingMap = new Map();
    const artItems = [];
    for (const it of rawItems) {
      if (it && it.kind === "p" && /^[a-f0-9]{24}$/i.test(it.productId) && Number.isInteger(Number(it.variantId))) {
        const key = `${it.productId}:${Number(it.variantId)}`;
        const prev = clothingMap.get(key);
        clothingMap.set(key, { kind: "p", productId: it.productId, variantId: Number(it.variantId), qty: (prev ? prev.qty : 0) + (parseInt(it.qty, 10) || 1) });
      } else if (it && it.kind === "a" && typeof it.productId === "string") {
        artItems.push({ productId: it.productId, insure: !!it.insure });
      }
    }
    const clothingItems = [...clothingMap.values()];
    if (!clothingItems.length && !artItems.length) throw new UserError("Your cart is empty.");

    if (artItems.length && !ups.isConfigured()) {
      throw new UserError("Art checkout isn't open yet — email Karz@crooklives.com to buy a piece.");
    }

    const clothing = clothingItems.length ? await priceClothing(clothingItems) : { lines: [], problems: [] };
    let artResult = { lines: [], problems: [] };
    if (artItems.length) {
      try {
        artResult = await priceArt(stripe, artItems, address);
      } catch (e) {
        console.error("UPS quote failed:", e.message);
        throw new UserError("We couldn't get a UPS shipping rate for that address. Double-check it and try again.");
      }
    }
    const problems = [...clothing.problems, ...artResult.problems];
    if (problems.length) return reply(409, { error: problems[0], problems });

    // --- Shipping ---
    const clothingSubtotal = clothing.lines.reduce((s, l) => s + l.unitCents * l.qty, 0);
    const clothingShip = clothing.lines.length
      ? clothingSubtotal >= config.CLOTHING_FREE_SHIPPING_CENTS ? 0 : config.CLOTHING_FLAT_SHIPPING_CENTS
      : 0;
    const artShip = artResult.lines.reduce((s, l) => s + l.shippingCents, 0);
    const artInsurance = artResult.lines.reduce((s, l) => s + l.insuranceCents, 0);
    const shippingTotal = clothingShip + artShip + artInsurance;

    const parts = [];
    if (clothing.lines.length) parts.push(clothingShip ? `Flat ${money(clothingShip)}` : "Free shipping");
    if (artResult.lines.length) parts.push(`UPS Ground for art ${money(artShip)}`);
    if (artInsurance) parts.push(`insurance ${money(artInsurance)}`);
    const shippingName = parts.join(" + ").slice(0, 100) || "Shipping";

    // --- Line items ---
    const lineItems = [
      ...clothing.lines.map((l) => ({
        quantity: l.qty,
        price_data: {
          currency: "usd",
          unit_amount: l.unitCents,
          tax_behavior: "exclusive",
          product_data: {
            name: l.name,
            images: l.image ? [l.image] : undefined,
            // Only real apparel is labeled clothing (tax-exempt in PA); prints and
            // anything we can't identify are taxed as general goods.
            tax_code: l.category === "clothing" ? config.TAX_CODE_CLOTHING : config.TAX_CODE_GENERAL
          }
        }
      })),
      ...artResult.lines.map((l) => ({
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: l.cents,
          tax_behavior: "exclusive",
          product: l.product.id
        }
      }))
    ];

    const stripeAddress = {
      line1: address.line1,
      line2: address.line2 || undefined,
      city: address.city,
      state: address.state,
      postal_code: address.zip.slice(0, 5),
      country: "US"
    };

    // The customer record carries the address, so Stripe Tax and the
    // shipping quote both use the exact address the buyer entered.
    const customer = await stripe.customers.create({
      name: address.name,
      phone: address.phone || undefined,
      address: stripeAddress,
      shipping: { name: address.name, phone: address.phone || undefined, address: stripeAddress },
      metadata: { source: "crooklives.com" }
    });

    const meta = encodeItems({
      clothing: clothing.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, qty: l.qty })),
      art: artResult.lines.map((l) => ({
        productId: l.product.id,
        insured: l.insuranceCents > 0 || l.wantsInsurance,
        shippingCents: l.shippingCents,
        insuranceCents: l.insuranceCents
      }))
    });
    meta.clothing_shipping_cents = String(clothingShip);
    meta.art_shipping_cents = String(artShip);
    meta.art_insurance_cents = String(artInsurance);
    // Record which over-$100 pieces shipped uninsured by the buyer's choice.
    const declined = artResult.lines.filter((l) => l.cents > config.ART_INSURANCE_THRESHOLD_CENTS && !l.wantsInsurance);
    if (declined.length) meta.insurance_declined = declined.map((l) => l.product.id).join(",").slice(0, 500);

    const useTax = process.env.STRIPE_TAX_ENABLED !== "false";
    const sessionParams = {
      mode: "payment",
      customer: customer.id,
      line_items: lineItems,
      shipping_options: [
        {
          shipping_rate_data: {
            type: "fixed_amount",
            display_name: shippingName,
            fixed_amount: { amount: shippingTotal, currency: "usd" },
            tax_behavior: "exclusive",
            tax_code: config.TAX_CODE_SHIPPING
          }
        }
      ],
      automatic_tax: { enabled: useTax },
      // The ship-to address lives on the customer record (Stripe Tax won't
      // accept payment_intent_data.shipping alongside automatic tax).
      payment_intent_data: {
        metadata: meta,
        description: "crooklives.com order"
      },
      metadata: meta,
      success_url: `${returnBase(event)}/order-success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${returnBase(event)}/cart`
    };
    if (artResult.lines.length) {
      sessionParams.expires_at = Math.floor(Date.now() / 1000) + config.ART_HOLD_SECONDS;
    }

    const session = await stripe.checkout.sessions.create(sessionParams);

    // Hold each painting for this shopper until the session pays or expires.
    await Promise.all(
      artResult.lines.map((l) =>
        stripe.products.update(l.product.id, {
          metadata: { reserved_until: String(session.expires_at), reserved_session: session.id }
        })
      )
    );

    return reply(200, { url: session.url });
  } catch (err) {
    if (err instanceof UserError) return reply(400, { error: err.message });
    console.error("create-checkout failed:", err);
    return reply(500, { error: "Checkout hit a snag on our end. Please try again in a minute." });
  }
};

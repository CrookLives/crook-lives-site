// Stripe → POST /.netlify/functions/stripe-webhook
// Events to send (Stripe dashboard → Developers → Webhooks):
//   checkout.session.completed   → mark paintings sold, place the Printify order
//   checkout.session.expired     → release paintings that were on hold
//
// Env: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, PRINTIFY_API_TOKEN (needs
// orders.write), PRINTIFY_SHOP_ID, optional NETLIFY_BUILD_HOOK (rebuilds the
// site so a sold painting shows SOLD everywhere), optional
// PRINTIFY_SEND_TO_PRODUCTION=true (skip Printify's own approval step).

const { getStripe } = require("../../scripts/lib/stripe-client");
const { decodeItems } = require("../../scripts/lib/order-meta");
const printify = require("../../scripts/lib/printify");

function ok(msg) {
  return { statusCode: 200, body: msg || "ok" };
}

function splitName(full) {
  const parts = String(full || "").trim().split(/\s+/);
  const first = parts.shift() || "Customer";
  return { first, last: parts.join(" ") || "-" };
}

async function triggerRebuild() {
  const hook = process.env.NETLIFY_BUILD_HOOK;
  if (!hook) return;
  try {
    await fetch(hook, { method: "POST" });
  } catch (e) {
    console.warn("Build hook failed:", e.message);
  }
}

async function markArtSold(stripe, session, artItems) {
  for (const a of artItems) {
    const product = await stripe.products.retrieve(a.productId);
    const m = product.metadata || {};
    if (m.sold === "true" && m.sold_session && m.sold_session !== session.id) {
      // Two people paid for the same piece at the same instant. Very rare —
      // flag it loudly so Ben can refund the second buyer.
      console.error(`DOUBLE SALE: ${product.name} (${product.id}) already sold in ${m.sold_session}; also paid in ${session.id}`);
      continue;
    }
    const stock = Math.max(0, (parseInt(m.stock, 10) || 1) - 1);
    await stripe.products.update(a.productId, {
      metadata: {
        stock: String(stock),
        sold: stock <= 0 ? "true" : "",
        sold_session: session.id,
        reserved_until: "",
        reserved_session: ""
      }
    });
  }
}

async function placePrintifyOrder(stripe, session, clothing) {
  const token = process.env.PRINTIFY_API_TOKEN;
  const shopId = process.env.PRINTIFY_SHOP_ID;

  const pi = await stripe.paymentIntents.retrieve(session.payment_intent);
  let ship = pi.shipping || null;
  if (!ship && session.customer) {
    const customer = await stripe.customers.retrieve(session.customer);
    ship = customer.shipping || null;
  }
  ship = ship || (session.collected_information && session.collected_information.shipping_details) || {};
  const addr = ship.address || {};
  const name = splitName(ship.name || (session.customer_details || {}).name);
  const details = session.customer_details || {};

  const order = {
    external_id: session.id,
    label: `crooklives.com ${session.id.slice(-8)}`,
    line_items: clothing.map((c) => ({ product_id: c.productId, variant_id: c.variantId, quantity: c.qty })),
    shipping_method: 1,
    send_shipping_notification: true,
    address_to: {
      first_name: name.first,
      last_name: name.last,
      email: details.email || undefined,
      // Printify requires a phone. Older orders without one fall back to
      // PRINTIFY_FALLBACK_PHONE (your business number), then a placeholder.
      phone: ship.phone || details.phone || process.env.PRINTIFY_FALLBACK_PHONE || "0000000000",
      country: addr.country || "US",
      region: addr.state || "",
      address1: addr.line1 || "",
      address2: addr.line2 || "",
      city: addr.city || "",
      zip: addr.postal_code || ""
    }
  };

  const created = await printify.createOrder({ token, shopId, order });
  if (process.env.PRINTIFY_SEND_TO_PRODUCTION === "true" && created && created.id) {
    await printify.sendToProduction({ token, shopId, orderId: created.id });
  }
  return created && created.id;
}

async function handleCompleted(stripe, session) {
  if (session.payment_status !== "paid") return ok("not paid yet");
  if (!session.payment_intent) return ok("no payment intent");

  const pi = await stripe.paymentIntents.retrieve(session.payment_intent);
  const done = pi.metadata || {};
  const items = decodeItems(session.metadata || {});

  // Each step records that it finished, so Stripe's automatic retries never
  // double-place an order.
  if (items.art.length && done.art_marked_sold !== "true") {
    await markArtSold(stripe, session, items.art);
    await stripe.paymentIntents.update(pi.id, { metadata: { art_marked_sold: "true" } });
    await triggerRebuild();
  }

  if (items.clothing.length && !done.printify_order_id) {
    const orderId = await placePrintifyOrder(stripe, session, items.clothing);
    await stripe.paymentIntents.update(pi.id, { metadata: { printify_order_id: String(orderId || "created") } });
  }

  return ok("fulfilled");
}

async function handleExpired(stripe, session) {
  const items = decodeItems(session.metadata || {});
  for (const a of items.art) {
    const product = await stripe.products.retrieve(a.productId);
    if ((product.metadata || {}).reserved_session === session.id) {
      await stripe.products.update(a.productId, { metadata: { reserved_until: "", reserved_session: "" } });
    }
  }
  return ok("released");
}

exports.handler = async function (event) {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method not allowed" };

  const stripe = getStripe();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const sig = event.headers["stripe-signature"] || event.headers["Stripe-Signature"];
  const raw = event.isBase64Encoded ? Buffer.from(event.body || "", "base64") : event.body || "";

  let evt;
  try {
    evt = stripe.webhooks.constructEvent(raw, sig, secret);
  } catch (e) {
    console.warn("Webhook signature check failed:", e.message);
    return { statusCode: 400, body: "Bad signature" };
  }

  try {
    if (evt.type === "checkout.session.completed" || evt.type === "checkout.session.async_payment_succeeded") {
      return await handleCompleted(stripe, evt.data.object);
    }
    if (evt.type === "checkout.session.expired") {
      return await handleExpired(stripe, evt.data.object);
    }
    return ok("ignored");
  } catch (err) {
    // A 500 makes Stripe retry for up to 3 days, and Stripe emails you if a
    // webhook keeps failing — so a Printify hiccup never silently drops an order.
    console.error(`Webhook ${evt.type} failed:`, err);
    return { statusCode: 500, body: "fulfillment error" };
  }
};

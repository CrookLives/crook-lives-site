// Packs the cart into Stripe metadata (max 50 keys, 500 chars per value)
// so the webhook knows what to fulfill after payment.
//   c0, c1, ...  clothing:  "productId:variantId:qty|productId:variantId:qty"
//   a0, a1, ...  art:       "prod_xxx:insured(0/1):shipCents:insCents|..."

const CHUNK = 480;

function pack(prefix, entries) {
  const out = {};
  let i = 0;
  let cur = "";
  for (const e of entries) {
    if (cur && (cur + "|" + e).length > CHUNK) {
      out[prefix + i++] = cur;
      cur = e;
    } else {
      cur = cur ? cur + "|" + e : e;
    }
  }
  if (cur) out[prefix + i] = cur;
  return out;
}

function unpack(prefix, meta) {
  const parts = [];
  for (let i = 0; meta[prefix + i] !== undefined; i++) {
    parts.push(...String(meta[prefix + i]).split("|").filter(Boolean));
  }
  return parts;
}

function encodeItems({ clothing, art }) {
  return {
    ...pack("c", clothing.map((c) => `${c.productId}:${c.variantId}:${c.qty}`)),
    ...pack("a", art.map((a) => `${a.productId}:${a.insured ? 1 : 0}:${a.shippingCents}:${a.insuranceCents}`))
  };
}

function decodeItems(meta = {}) {
  return {
    clothing: unpack("c", meta).map((s) => {
      const [productId, variantId, qty] = s.split(":");
      return { productId, variantId: Number(variantId), qty: Number(qty) };
    }),
    art: unpack("a", meta).map((s) => {
      const [productId, insured, shippingCents, insuranceCents] = s.split(":");
      return { productId, insured: insured === "1", shippingCents: Number(shippingCents), insuranceCents: Number(insuranceCents) };
    })
  };
}

module.exports = { encodeItems, decodeItems };

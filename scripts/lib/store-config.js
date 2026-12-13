// One place for the store rules Ben decided on (Dec 2026).
// Change a number here and the site, cart and checkout all follow.

module.exports = {
  // Clothing (Printify) shipping: flat rate, free once the CLOTHING subtotal
  // reaches the threshold. Paintings never count toward the threshold.
  CLOTHING_FLAT_SHIPPING_CENTS: 700, // $7.00
  CLOTHING_FREE_SHIPPING_CENTS: 12500, // $125.00

  // Paintings: optional shipping insurance is offered only when the piece is
  // priced OVER this amount (UPS already covers the first $100).
  ART_INSURANCE_THRESHOLD_CENTS: 10000, // $100.00

  // Max quantity of a single clothing variant per order.
  MAX_QTY_PER_ITEM: 10,

  // How long a painting is held for a shopper sitting on the Stripe payment
  // page. Stripe's minimum session length is 30 minutes.
  ART_HOLD_SECONDS: 31 * 60,

  // Stripe Tax product tax codes.
  TAX_CODE_CLOTHING: "txcd_30011000", // Clothing and footwear
  TAX_CODE_GENERAL: "txcd_99999999", // General tangible goods (prints, everything else)
  TAX_CODE_SHIPPING: "txcd_92010001", // Shipping

  SITE_URL: (process.env.SITE_URL || process.env.URL || "https://crooklives.com").replace(/\/$/, "")
};

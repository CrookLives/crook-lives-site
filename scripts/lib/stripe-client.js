// Creates the Stripe client from STRIPE_SECRET_KEY.
// Uses Stripe's fetch-based HTTP client so it runs the same everywhere.
const Stripe = require("stripe");

let client = null;

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("Missing STRIPE_SECRET_KEY");
  if (!client) {
    client = Stripe(key, {
      httpClient: Stripe.createFetchHttpClient(),
      appInfo: { name: "CrookLivesSite" }
    });
  }
  return client;
}

module.exports = { getStripe, Stripe };

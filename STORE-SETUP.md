# Crook Lives store — setup checklist

Everything below is a one-time setup. Do it all in **Stripe test mode** first
(test keys start with `sk_test_` / `whsec_`), place a few test orders, then
swap in the live keys.

## 1. Netlify environment variables
Netlify → Site configuration → Environment variables:

| Variable | Where it comes from |
|---|---|
| `PRINTIFY_API_TOKEN` | Printify → My account → Connections → **new token with orders.read + orders.write** (plus products.read). Your old token can't place orders. |
| `PRINTIFY_SHOP_ID` | already set |
| `STRIPE_SECRET_KEY` | Stripe → Developers → API keys (secret key) |
| `STRIPE_WEBHOOK_SECRET` | step 3 below |
| `UPS_CLIENT_ID` / `UPS_CLIENT_SECRET` | developer.ups.com → My Apps → create an app, add the **Rating** API |
| `UPS_ACCOUNT_NUMBER` | your 6-character UPS shipper number |
| `SHIP_FROM_ADDRESS`, `SHIP_FROM_CITY`, `SHIP_FROM_STATE`, `SHIP_FROM_ZIP` | where you drop paintings off from |
| `NETLIFY_BUILD_HOOK` | Netlify → Build & deploy → Build hooks → add one. Used for the **daily midnight rebuild** (new Printify products go live overnight) and after a painting sells |
| `SITE_URL` | optional — defaults to https://crooklives.com |
| `ADMIN_PASSWORD` | a password you choose (8+ characters) for the private **/art-admin** page |

Optional switches:
- `UPS_CUSTOMER_CLASSIFICATION` — `04` (default) quotes UPS retail counter rates, the safe higher number for drop-off. Set `00` to quote your account's own rates.
- `PRINTIFY_SEND_TO_PRODUCTION=true` — skip Printify's order-approval step. Leave unset to keep using Printify's approval setting.
- `STRIPE_TAX_ENABLED=false` — only if you need to test before Stripe Tax is on.

## 2. Stripe Tax
Stripe → Tax → turn it on, set your origin address, and **add your Pennsylvania registration**.
Leave the default product tax code as "General – Tangible Goods" (used for paintings).
Clothing is sent as "Clothing and footwear", so PA's clothing exemption applies automatically.

## 3. Stripe webhook
Stripe → Developers → Webhooks → Add endpoint
- URL: `https://crooklives.com/.netlify/functions/stripe-webhook`
- Events: `checkout.session.completed`, `checkout.session.expired`
- Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.

## 4. Order emails
- Stripe → Settings → Customer emails → turn on **successful payment receipts** (buyer gets a receipt).
- Stripe → your profile → Communication preferences → turn on **Successful payments** (you get an email for every order, with the ship-to address — that's your cue to pack a painting).

## 5. Return requests (Netlify Forms)
The /returns page sends requests through Netlify Forms — no extra account.
- After the first deploy: Netlify → Forms → make sure form detection is enabled and **return-request** shows up.
- Netlify → Forms → Form notifications → add an email notification to Karz@crooklives.com so each request (with photos) lands in your inbox.
- To handle a claim: open a Printify support ticket for that order with the buyer's photos (within 30 days of delivery). Printify reprints for free. If the buyer ticked "this is the replacement", refund that item from the payment in Stripe.

## 6. Shop sections (clothing, prints, original art)
- **/shop** shows all three sections; **/clothing**, **/prints** and **/art** list each one in full.
- Printify products sort themselves by their blank: tees, hoodies and hats go to Clothing; posters, art prints and canvas go to Prints. Prints are taxed as general goods (taxable in PA); only real apparel is labeled clothing.
- If a product lands in the wrong section, add `"<printify product id>": "print"` (or `"clothing"`) to `scripts/categories.json`.
- Prints count toward the $125 free-shipping line, same as clothing.

## 6b. Size charts
Every product page shows a size section, built from `scripts/size-charts.json`:
- Products made on a **Gildan 5000 tee**, **Gildan 18500 hoodie** or **Gildan SF500 hoodie** get the exact chart automatically (the build looks up each product's blank in Printify).
- Hats and other one-size items show "One size fits most".
- Anything else shows a how-to-measure fit guide, and the Netlify build log lists it as "no exact size chart yet". Send Claude the blank's name (e.g. from the Printify product page) and its chart gets added.
- To force a chart on one product, add `"<printify product id>": "gildan-5000"` under `overrides`.

## 7. Adding a painting
**Easiest: go to crooklives.com/art-admin**, enter your admin password, fill in the form (photos, title, price, packed box size and weight) and click **Add to shop**. It shows up in about a minute. The same page has **Mark sold (cash sale)**, **Put back for sale** and **Hide from site** buttons for each piece.

The page isn't linked anywhere on the site and search engines are told to skip it. Bookmark it on your phone.

You can still do it by hand in Stripe → Product catalog → Add product: name, description, photos, one-time price. Then add **metadata**:

| key | example | notes |
|---|---|---|
| `type` | `art` | required — puts it on the Art page |
| `stock` | `1` | one-of-ones = 1 |
| `ship_length` / `ship_width` / `ship_height` | `30` / `24` / `4` | **packed box**, inches |
| `ship_weight` | `9` | **packed** weight, pounds |
| `size` | `24 x 18 in` | optional, shown on the page |
| `medium` | `Acrylic + spray paint on canvas` | optional |
| `year` | `2026` | optional |

Then trigger a deploy (or use the build hook) so it shows up. Don't touch `sold`, `reserved_until`, `reserved_session`, `sold_session` — the site manages those.
When you sell a piece in person, set `stock` to `0` (or archive the product) and redeploy.

## 8. Changing the rules
Shipping amounts, the free-shipping line and the insurance threshold all live in
`scripts/lib/store-config.js`. The top banner updates itself; also update the
wording in `shop.html` and `index.html` (search for "ship-note").

## How an order flows
1. Buyer fills the cart, enters their address on /cart.
2. `create-checkout` re-checks every price with Printify/Stripe, adds $7 clothing shipping (free at $125+ of clothing) plus a live UPS rate per painting (+ insurance if they ticked it), and opens Stripe Checkout. Paintings are held for that buyer for ~30 minutes.
3. Buyer pays → Stripe calls `stripe-webhook` → paintings marked sold (site rebuilds), clothing order created in Printify.
4. If a step fails, Stripe retries the webhook automatically for up to 3 days and emails you if it keeps failing — check Stripe → Webhooks for the error.

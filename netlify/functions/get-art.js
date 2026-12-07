// GET /.netlify/functions/get-art
// Live sold / on-hold status for the Art page, so a piece that just sold shows
// SOLD right away (the page itself is rebuilt shortly after).

const { getStripe } = require("../../scripts/lib/stripe-client");
const { fetchArt } = require("../../scripts/lib/art");

exports.handler = async function () {
  try {
    const pieces = await fetchArt(getStripe());
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=30" },
      body: JSON.stringify({
        pieces: pieces.map((p) => ({ id: p.id, sold: p.sold, onHold: p.onHold, price: p.price }))
      })
    };
  } catch (err) {
    return { statusCode: 500, body: JSON.stringify({ error: "Failed to load art" }) };
  }
};

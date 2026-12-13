// GET /.netlify/functions/art-image?key=...
// Serves the art photos uploaded from the /art-admin page (stored in Netlify Blobs).

const { getStore, connectLambda } = require("@netlify/blobs");

exports.handler = async function (event) {
  const key = (event.queryStringParameters || {}).key || "";
  if (!/^[0-9]+-[a-f0-9]{12}\.(jpg|png|webp)$/.test(key)) return { statusCode: 404, body: "Not found" };
  try {
    connectLambda(event);
    const store = getStore("art-images");
    const res = await store.getWithMetadata(key, { type: "arrayBuffer" });
    if (!res || !res.data) return { statusCode: 404, body: "Not found" };
    return {
      statusCode: 200,
      headers: {
        "Content-Type": (res.metadata && res.metadata.contentType) || "image/jpeg",
        "Cache-Control": "public, max-age=31536000, immutable"
      },
      body: Buffer.from(res.data).toString("base64"),
      isBase64Encoded: true
    };
  } catch (err) {
    console.error("art-image failed:", err.message);
    return { statusCode: 500, body: "Error" };
  }
};

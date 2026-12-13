// Runs once a day (schedule in netlify.toml) and asks Netlify to rebuild the
// site, so new or changed Printify products and Stripe art are live by morning.
// Needs NETLIFY_BUILD_HOOK (Netlify → Project configuration → Build & deploy →
// Build hooks). Scheduled functions only run on the published production site.

exports.handler = async function () {
  const hook = process.env.NETLIFY_BUILD_HOOK;
  if (!hook) {
    console.warn("scheduled-rebuild: NETLIFY_BUILD_HOOK is not set — skipping");
    return { statusCode: 200, body: "no build hook" };
  }
  const res = await fetch(hook, { method: "POST", body: "{}" });
  console.log(`scheduled-rebuild: build hook answered ${res.status}`);
  return { statusCode: 200, body: "rebuild requested" };
};

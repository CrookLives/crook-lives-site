// Live UPS Ground rates for paintings.
//
// Netlify environment variables:
//   UPS_CLIENT_ID, UPS_CLIENT_SECRET   from your app at developer.ups.com (Rating API added)
//   UPS_ACCOUNT_NUMBER                 your 6-character UPS shipper number
//   SHIP_FROM_ADDRESS, SHIP_FROM_CITY, SHIP_FROM_STATE, SHIP_FROM_ZIP
//   UPS_ENV               "production" (default) or "test" (UPS sandbox)
//   UPS_CUSTOMER_CLASSIFICATION   "04" = retail counter rates (default — the
//                         safe, higher number for drop-off at a UPS Store),
//                         "00" = your account's own rates.

const BASES = {
  production: "https://onlinetools.ups.com",
  test: "https://wwwcie.ups.com"
};

let cachedToken = null;

function cfg() {
  const c = {
    clientId: process.env.UPS_CLIENT_ID,
    clientSecret: process.env.UPS_CLIENT_SECRET,
    account: process.env.UPS_ACCOUNT_NUMBER,
    from: {
      address: process.env.SHIP_FROM_ADDRESS,
      city: process.env.SHIP_FROM_CITY,
      state: process.env.SHIP_FROM_STATE,
      zip: process.env.SHIP_FROM_ZIP
    },
    base: BASES[process.env.UPS_ENV === "test" ? "test" : "production"],
    classification: process.env.UPS_CUSTOMER_CLASSIFICATION || "04",
    version: process.env.UPS_RATING_VERSION || "v2205"
  };
  return c;
}

function isConfigured() {
  const c = cfg();
  return !!(c.clientId && c.clientSecret && c.account && c.from.zip && c.from.state && c.from.city);
}

async function getToken(c) {
  if (cachedToken && cachedToken.expires > Date.now() + 60000) return cachedToken.value;
  const res = await fetch(`${c.base}/security/v1/oauth/token`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
      "x-merchant-id": c.account
    },
    body: "grant_type=client_credentials"
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`UPS auth failed (${res.status})`);
  }
  cachedToken = {
    value: data.access_token,
    expires: Date.now() + (parseInt(data.expires_in, 10) || 3600) * 1000
  };
  return cachedToken.value;
}

// to: { zip, state?, city?, line1?, line2?, name? }
// box: { length, width, height, weight }  (inches / pounds)
// declaredValueCents: optional — include to price insured shipping
async function rateGround({ to, box, declaredValueCents }) {
  const c = cfg();
  if (!isConfigured()) throw new Error("UPS is not set up yet");
  const token = await getToken(c);

  const shipperAddress = {
    AddressLine: c.from.address ? [c.from.address] : undefined,
    City: c.from.city,
    StateProvinceCode: c.from.state,
    PostalCode: c.from.zip,
    CountryCode: "US"
  };
  const toAddress = {
    AddressLine: [to.line1, to.line2].filter(Boolean),
    City: to.city || undefined,
    StateProvinceCode: to.state || undefined,
    PostalCode: String(to.zip).slice(0, 5),
    CountryCode: "US",
    ResidentialAddressIndicator: ""
  };
  if (!toAddress.AddressLine.length) delete toAddress.AddressLine;

  const pkg = {
    PackagingType: { Code: "02", Description: "Package" },
    Dimensions: {
      UnitOfMeasurement: { Code: "IN" },
      Length: String(Math.ceil(box.length)),
      Width: String(Math.ceil(box.width)),
      Height: String(Math.ceil(box.height))
    },
    PackageWeight: {
      UnitOfMeasurement: { Code: "LBS" },
      Weight: String(Math.max(1, Math.ceil(box.weight)))
    }
  };
  if (declaredValueCents) {
    pkg.PackageServiceOptions = {
      DeclaredValue: { CurrencyCode: "USD", MonetaryValue: (declaredValueCents / 100).toFixed(2) }
    };
  }

  const body = {
    RateRequest: {
      Request: { RequestOption: "Rate", TransactionReference: { CustomerContext: "crooklives-art" } },
      PickupType: { Code: "03" }, // customer counter (drop-off)
      CustomerClassification: { Code: c.classification },
      Shipment: {
        Shipper: { Name: "Crook Lives", ShipperNumber: c.account, Address: shipperAddress },
        ShipFrom: { Name: "Crook Lives", Address: shipperAddress },
        ShipTo: { Name: to.name || "Customer", Address: toAddress },
        Service: { Code: "03", Description: "UPS Ground" },
        Package: pkg
      }
    }
  };

  const res = await fetch(`${c.base}/api/rating/${c.version}/Rate`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      transId: `cl-${Date.now()}`,
      transactionSrc: "crooklives"
    },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data && data.response && data.response.errors && data.response.errors[0];
    throw new Error(`UPS rate failed (${res.status})${msg ? ": " + msg.message : ""}`);
  }
  let rated = data && data.RateResponse && data.RateResponse.RatedShipment;
  if (Array.isArray(rated)) rated = rated[0];
  const total = rated && rated.TotalCharges && parseFloat(rated.TotalCharges.MonetaryValue);
  if (!Number.isFinite(total)) throw new Error("UPS returned no rate");
  return Math.round(total * 100);
}

// Returns { shippingCents, insuranceCents|null } for one painting.
// insuranceCents is the extra cost UPS charges to cover the piece's full value,
// only priced when the piece is over the insurance threshold.
async function quotePiece({ to, box, priceCents, insuranceThresholdCents }) {
  const base = await rateGround({ to, box });
  let insurance = null;
  if (priceCents > insuranceThresholdCents) {
    const insured = await rateGround({ to, box, declaredValueCents: priceCents });
    insurance = Math.max(0, insured - base);
  }
  return { shippingCents: base, insuranceCents: insurance };
}

module.exports = { rateGround, quotePiece, isConfigured };

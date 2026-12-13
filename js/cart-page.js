/* Cart page: lists clothing + art, shows the shipping rules, collects the
   shipping address, then hands off to Stripe Checkout. */
(function () {
  var Cart = window.CL.Cart;
  var money = window.CL.money;
  var S = window.CL.settings;

  var linesEl = document.getElementById("cart-lines");
  var summaryEl = document.getElementById("cart-summary");
  var form = document.getElementById("checkout-form");
  var errorEl = document.getElementById("checkout-error");
  var submitBtn = document.getElementById("checkout-btn");

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function lineHtml(it) {
    var k = Cart.keyOf(it);
    var img = it.image ? '<img src="' + esc(it.image) + '" alt="">' : "";
    if (it.kind === "a") {
      var insurable = it.priceCents > S.insuranceThresholdCents;
      return '<div class="cart-line" data-key="' + esc(k) + '">' +
        '<div class="thumb">' + img + "</div>" +
        "<div><h3>" + esc(it.title) + '</h3><p class="variant">Original art · one of one</p>' +
        (insurable
          ? '<label class="insure"><input type="checkbox" data-insure ' + (it.insure ? "checked" : "") + '>' +
            "<span><strong>Add UPS shipping insurance</strong> for the full " + money(it.priceCents) + " value." +
            "<small>Priced by UPS at checkout. Without it, UPS only covers the first $100 — uninsured pieces over $100 ship at the buyer's risk.</small></span></label>"
          : "") +
        '<button class="remove" type="button" data-remove>Remove</button></div>' +
        '<div class="line-price">' + money(it.priceCents) + "</div></div>";
    }
    return '<div class="cart-line" data-key="' + esc(k) + '">' +
      '<div class="thumb">' + img + "</div>" +
      "<div><h3>" + (it.url ? '<a href="' + esc(it.url) + '">' + esc(it.title) + "</a>" : esc(it.title)) + "</h3>" +
      '<p class="variant">' + esc(it.variantTitle) + "</p>" +
      '<div class="qty"><button type="button" data-minus aria-label="Less">−</button><input type="number" min="1" max="' + S.maxQty + '" value="' + (it.qty || 1) + '" data-qty aria-label="Quantity"><button type="button" data-plus aria-label="More">+</button></div>' +
      '<br><button class="remove" type="button" data-remove>Remove</button></div>' +
      '<div class="line-price">' + money(it.priceCents * (it.qty || 1)) + "</div></div>";
  }

  function render() {
    var items = Cart.items();
    var clothing = items.filter(function (i) { return i.kind === "p"; });
    var art = items.filter(function (i) { return i.kind === "a"; });

    if (!items.length) {
      linesEl.innerHTML = '<div class="empty-cart"><p style="color:var(--ink);">Your cart is empty.</p><a class="btn" href="/shop">Go to the shop</a></div>';
      summaryEl.hidden = true;
      return;
    }
    summaryEl.hidden = false;

    var html = "";
    if (clothing.length) {
      html += '<div class="cart-section-title">Clothing &amp; Prints</div>' + clothing.map(lineHtml).join("");
    }
    if (art.length) {
      html += '<div class="cart-section-title" style="margin-top:28px;">Original Art</div>' + art.map(lineHtml).join("") +
        '<p class="ship-note">Art ships by UPS. Shipping is <strong>calculated per piece</strong> from its packed size and weight — not its price — and is added at checkout. Original art doesn\'t count toward the free-shipping total. <strong>All art sales are final.</strong></p>';
    }
    linesEl.innerHTML = html;

    // Summary
    var clothingSub = Cart.clothingSubtotal();
    var artSub = art.reduce(function (s, i) { return s + i.priceCents; }, 0);
    var clothingShip = Cart.clothingShipping();
    var rows = "";
    if (clothing.length) rows += row("Clothing & prints", money(clothingSub));
    if (art.length) rows += row("Art", money(artSub));
    if (clothing.length) rows += row("Shipping (flat rate)", clothingShip ? money(clothingShip) : "FREE");
    if (art.length) rows += row("Art shipping (UPS)", '<span class="muted">at checkout</span>');
    rows += row("Tax", '<span class="muted">at checkout</span>');
    var known = clothingSub + artSub + clothingShip;
    rows += '<div class="sum-row total"><span>' + (art.length ? "Subtotal so far" : "Subtotal") + "</span><span>" + money(known) + "</span></div>";

    var meter = "";
    if (clothing.length) {
      var pct = Math.min(100, (clothingSub / S.freeShippingCents) * 100);
      var left = S.freeShippingCents - clothingSub;
      meter = '<div class="free-meter"><div class="bar"><div class="fill" style="width:' + pct + '%"></div></div><p>' +
        (left > 0 ? money(left) + " more in clothing &amp; prints for <strong>free shipping</strong>" : "You've got <strong>free shipping</strong> on clothing &amp; prints") +
        "</p></div>";
    }
    document.getElementById("summary-rows").innerHTML = rows;
    document.getElementById("summary-meter").innerHTML = meter;
  }

  function row(label, value) {
    return '<div class="sum-row"><span>' + label + "</span><span>" + value + "</span></div>";
  }

  linesEl.addEventListener("click", function (e) {
    var line = e.target.closest(".cart-line");
    if (!line) return;
    var k = line.dataset.key;
    var input = line.querySelector("[data-qty]");
    if (e.target.matches("[data-remove]")) Cart.remove(k);
    else if (e.target.matches("[data-minus]")) Cart.setQty(k, (parseInt(input.value, 10) || 1) - 1);
    else if (e.target.matches("[data-plus]")) Cart.setQty(k, (parseInt(input.value, 10) || 1) + 1);
  });
  linesEl.addEventListener("change", function (e) {
    var line = e.target.closest(".cart-line");
    if (!line) return;
    if (e.target.matches("[data-qty]")) Cart.setQty(line.dataset.key, parseInt(e.target.value, 10) || 1);
    if (e.target.matches("[data-insure]")) Cart.setInsure(line.dataset.key, e.target.checked);
  });
  document.addEventListener("cl:cart", render);

  // Remember the address in this browser so a returning buyer doesn't retype it.
  var ADDR_KEY = "cl_ship_addr_v1";
  try {
    var saved = JSON.parse(localStorage.getItem(ADDR_KEY) || "null");
    if (saved) Object.keys(saved).forEach(function (k) { if (form.elements[k]) form.elements[k].value = saved[k]; });
  } catch (e) {}

  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    errorEl.textContent = "";
    var address = {
      name: form.elements.name.value,
      line1: form.elements.line1.value,
      line2: form.elements.line2.value,
      city: form.elements.city.value,
      state: form.elements.state.value,
      zip: form.elements.zip.value,
      phone: form.elements.phone.value
    };
    try { localStorage.setItem(ADDR_KEY, JSON.stringify(address)); } catch (err) {}

    var items = Cart.items().map(function (it) {
      return it.kind === "a"
        ? { kind: "a", productId: it.productId, insure: !!it.insure }
        : { kind: "p", productId: it.productId, variantId: it.variantId, qty: it.qty || 1 };
    });

    submitBtn.disabled = true;
    var label = submitBtn.textContent;
    submitBtn.textContent = Cart.items().some(function (i) { return i.kind === "a"; }) ? "Getting UPS rates…" : "Opening secure checkout…";
    try {
      var res = await fetch("/.netlify/functions/create-checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: items, address: address })
      });
      var data = await res.json().catch(function () { return {}; });
      if (res.ok && data.url) {
        window.location.href = data.url;
        return;
      }
      errorEl.textContent = data.error || "Something went wrong. Please try again.";
    } catch (err) {
      errorEl.textContent = "Couldn't reach checkout — check your connection and try again.";
    }
    submitBtn.disabled = false;
    submitBtn.textContent = label;
  });

  render();
})();

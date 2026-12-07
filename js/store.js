/* Crook Lives store — shared cart logic for every page.
   The cart lives in this browser's localStorage. Prices stored here are only
   for display; checkout re-checks every price on the server. */
(function () {
  var KEY = "cl_cart_v1";
  var S = window.CL_SETTINGS || {
    flatShippingCents: 700,
    freeShippingCents: 12500,
    insuranceThresholdCents: 10000,
    maxQty: 10
  };

  function read() {
    try {
      var data = JSON.parse(localStorage.getItem(KEY) || "[]");
      return Array.isArray(data) ? data : [];
    } catch (e) {
      return [];
    }
  }
  function write(items) {
    try {
      localStorage.setItem(KEY, JSON.stringify(items));
    } catch (e) {}
    renderCount();
    document.dispatchEvent(new CustomEvent("cl:cart", { detail: items }));
  }
  function money(cents) {
    return "$" + (Math.round(cents) / 100).toFixed(2);
  }
  function keyOf(it) {
    return it.kind === "a" ? "a:" + it.productId : "p:" + it.productId + ":" + it.variantId;
  }

  var Cart = {
    items: read,
    count: function () {
      return read().reduce(function (n, it) { return n + (it.kind === "a" ? 1 : it.qty || 1); }, 0);
    },
    add: function (item) {
      var items = read();
      var k = keyOf(item);
      var existing = items.find(function (it) { return keyOf(it) === k; });
      if (existing) {
        if (item.kind === "a") return false; // one-of-ones: only one in the cart
        existing.qty = Math.min(S.maxQty, (existing.qty || 1) + (item.qty || 1));
      } else {
        if (item.kind === "p") item.qty = Math.min(S.maxQty, Math.max(1, item.qty || 1));
        items.push(item);
      }
      write(items);
      return true;
    },
    setQty: function (k, qty) {
      var items = read();
      items.forEach(function (it) {
        if (keyOf(it) === k) it.qty = Math.min(S.maxQty, Math.max(1, qty));
      });
      write(items);
    },
    setInsure: function (k, on) {
      var items = read();
      items.forEach(function (it) { if (keyOf(it) === k) it.insure = !!on; });
      write(items);
    },
    remove: function (k) {
      write(read().filter(function (it) { return keyOf(it) !== k; }));
    },
    clear: function () { write([]); },
    has: function (k) { return read().some(function (it) { return keyOf(it) === k; }); },
    keyOf: keyOf,
    clothingSubtotal: function () {
      return read().reduce(function (s, it) { return it.kind === "p" ? s + it.priceCents * (it.qty || 1) : s; }, 0);
    },
    clothingShipping: function () {
      var items = read().filter(function (it) { return it.kind === "p"; });
      if (!items.length) return 0;
      return Cart.clothingSubtotal() >= S.freeShippingCents ? 0 : S.flatShippingCents;
    }
  };

  function renderCount() {
    var n = Cart.count();
    document.querySelectorAll("[data-cart-count]").forEach(function (el) {
      el.textContent = n;
      el.setAttribute("data-empty", n ? "false" : "true");
    });
  }

  var toastTimer;
  function toast(html) {
    var el = document.getElementById("cl-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "cl-toast";
      el.className = "toast";
      el.setAttribute("role", "status");
      document.body.appendChild(el);
    }
    el.innerHTML = html;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 3500);
  }

  // Keep the count in sync across tabs.
  window.addEventListener("storage", function (e) { if (e.key === KEY) renderCount(); });
  document.addEventListener("DOMContentLoaded", renderCount);

  window.CL = { Cart: Cart, money: money, settings: S, toast: toast, renderCount: renderCount };
})();

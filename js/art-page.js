/* Art page: live sold/on-hold status, UPS quote by ZIP, add to cart. */
(function () {
  var Cart = window.CL.Cart;
  var money = window.CL.money;
  var S = window.CL.settings;

  function cardData(card) {
    return JSON.parse(card.querySelector("script[type='application/json']").textContent);
  }

  function setState(card, state) {
    var btn = card.querySelector("[data-add]");
    var stamp = card.querySelector(".sold-stamp");
    card.classList.toggle("is-sold", state === "sold");
    if (state === "sold") {
      btn.disabled = true;
      btn.textContent = "Sold";
      if (!stamp) {
        stamp = document.createElement("div");
        stamp.className = "sold-stamp";
        stamp.textContent = "SOLD";
        card.prepend(stamp);
      }
      card.querySelector(".quote-row") && (card.querySelector(".quote-row").hidden = true);
    } else if (state === "hold") {
      btn.disabled = true;
      btn.textContent = "On hold — checking out";
    } else {
      var d = cardData(card);
      var inCart = Cart.has("a:" + d.id);
      btn.disabled = inCart || !d.shippable;
      btn.textContent = !d.shippable ? "Email to buy" : inCart ? "In your cart ✓" : "Add to cart — " + money(d.priceCents);
    }
  }

  var cards = Array.prototype.slice.call(document.querySelectorAll(".art-card[data-art-id]"));

  cards.forEach(function (card) {
    var d = cardData(card);
    if (!d.sold) setState(card, d.onHold ? "hold" : "ok");

    // Thumbnails swap the main image.
    card.querySelectorAll(".art-thumbs button").forEach(function (b) {
      b.addEventListener("click", function () { card.querySelector(".art-img img").src = b.dataset.src; });
    });

    var addBtn = card.querySelector("[data-add]");
    addBtn && addBtn.addEventListener("click", function () {
      if (Cart.add({ kind: "a", productId: d.id, title: d.title, priceCents: d.priceCents, image: d.image, insure: false })) {
        window.CL.toast("Added to cart <a href=\"/cart\">View cart →</a>");
      }
      setState(card, "ok");
    });

    var form = card.querySelector(".quote-row");
    var out = card.querySelector(".quote-result");
    form && form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var zip = form.elements.zip.value.trim();
      if (!/^\d{5}$/.test(zip)) { out.textContent = "Enter a 5-digit ZIP."; return; }
      out.textContent = "Asking UPS…";
      try {
        var res = await fetch("/.netlify/functions/ship-quote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ productId: d.id, zip: zip })
        });
        var q = await res.json();
        if (!res.ok) { out.textContent = q.error || "Couldn't get a quote right now."; return; }
        var msg = "UPS Ground to " + zip + ": about " + money(q.shippingCents);
        if (q.insuranceCents !== null && q.insuranceCents !== undefined && d.priceCents > S.insuranceThresholdCents) {
          msg += " · optional insurance +" + money(q.insuranceCents);
        }
        out.textContent = msg;
      } catch (err) {
        out.textContent = "Couldn't reach UPS — try again.";
      }
    });
  });

  document.addEventListener("cl:cart", function () {
    cards.forEach(function (card) { if (!card.classList.contains("is-sold")) setState(card, "ok"); });
  });

  // Live status — a piece that sold since the last site build shows SOLD.
  if (cards.length) {
    fetch("/.netlify/functions/get-art")
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data || !data.pieces) return;
        var byId = {};
        data.pieces.forEach(function (p) { byId[p.id] = p; });
        cards.forEach(function (card) {
          var p = byId[card.dataset.artId];
          if (!p) return setState(card, "sold"); // removed or archived
          setState(card, p.sold ? "sold" : p.onHold ? "hold" : "ok");
        });
      })
      .catch(function () {});
  }
})();

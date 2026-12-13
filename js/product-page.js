/* Product page: size/color picker, image switching, add to cart.
   Reads the product data the build script embeds in #product-data. */
(function () {
  var dataEl = document.getElementById("product-data");
  if (!dataEl) return;
  var P = JSON.parse(dataEl.textContent);
  var money = window.CL.money;

  var selected = {}; // optionIndex -> valueId
  var mainImg = document.getElementById("main-img");
  var thumbsEl = document.getElementById("thumbs");
  var priceEl = document.getElementById("price");
  var addBtn = document.getElementById("add-btn");
  var qtyInput = document.getElementById("qty");
  var optsEl = document.getElementById("options");

  function variantFor(sel) {
    return P.variants.find(function (v) {
      return P.options.every(function (o, i) {
        return sel[i] === undefined || v.options.indexOf(sel[i]) !== -1;
      });
    });
  }
  function exactVariant() {
    if (P.options.some(function (o, i) { return selected[i] === undefined; })) return null;
    return variantFor(selected);
  }
  function isPossible(optIndex, valueId) {
    var trial = Object.assign({}, selected);
    trial[optIndex] = valueId;
    return !!variantFor(trial);
  }

  function imagesFor(variant) {
    var imgs = variant
      ? P.images.filter(function (img) { return img.variant_ids.indexOf(variant.id) !== -1; })
      : [];
    if (!imgs.length) {
      // Fall back to images for the chosen color, then everything.
      var colorIdx = P.options.findIndex(function (o) { return o.type === "color"; });
      if (colorIdx !== -1 && selected[colorIdx] !== undefined) {
        var ids = P.variants.filter(function (v) { return v.options.indexOf(selected[colorIdx]) !== -1; }).map(function (v) { return v.id; });
        imgs = P.images.filter(function (img) { return img.variant_ids.some(function (id) { return ids.indexOf(id) !== -1; }); });
      }
    }
    if (!imgs.length) imgs = P.images;
    return imgs.slice(0, 8);
  }

  function showImage(src) {
    if (!src) return;
    mainImg.src = src;
    thumbsEl.querySelectorAll("button").forEach(function (b) {
      b.setAttribute("aria-current", b.dataset.src === src ? "true" : "false");
    });
  }

  function renderThumbs(imgs) {
    thumbsEl.innerHTML = "";
    imgs.forEach(function (img) {
      var b = document.createElement("button");
      b.type = "button";
      b.dataset.src = img.src;
      b.setAttribute("aria-label", "Show image");
      b.innerHTML = '<img src="' + img.src + '" alt="" loading="lazy">';
      b.addEventListener("click", function () { showImage(img.src); });
      thumbsEl.appendChild(b);
    });
    if (imgs[0]) showImage((imgs.find(function (i) { return i.is_default; }) || imgs[0]).src);
  }

  function renderOptions() {
    optsEl.innerHTML = "";
    P.options.forEach(function (o, i) {
      var group = document.createElement("div");
      group.className = "opt-group";
      var chosen = o.values.find(function (v) { return v.id === selected[i]; });
      var chartLink = (o.type === "size" || /size/i.test(o.name)) && o.values.length > 1 && document.getElementById("size-chart")
        ? ' <a class="size-link" href="#size-chart">' + (P.category === "print" ? "Print details" : "Size chart") + "</a>" : "";
      group.innerHTML = '<div class="opt-label">' + o.name.replace(/s$/i, "") + (chosen ? ": <span>" + chosen.title + "</span>" : "") + chartLink + "</div>";
      var wrap = document.createElement("div");
      wrap.className = "opt-values";
      o.values.forEach(function (val) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "opt-btn" + (o.type === "color" && val.colors && val.colors[0] ? " swatch" : "");
        if (b.classList.contains("swatch")) {
          b.style.background = val.colors[0];
          b.title = val.title;
          b.setAttribute("aria-label", val.title);
        } else {
          b.textContent = val.title;
        }
        b.setAttribute("aria-pressed", selected[i] === val.id ? "true" : "false");
        b.disabled = !isPossible(i, val.id);
        b.addEventListener("click", function () {
          selected[i] = selected[i] === val.id ? undefined : val.id;
          // Drop any other choice that no longer fits.
          P.options.forEach(function (_, j) {
            if (j !== i && selected[j] !== undefined && !variantFor(selected)) selected[j] = undefined;
          });
          update(o.type === "color");
        });
        wrap.appendChild(b);
      });
      group.appendChild(wrap);
      optsEl.appendChild(group);
    });
  }

  function update(colorChanged) {
    renderOptions();
    var v = exactVariant();
    if (v) {
      priceEl.textContent = money(v.price);
      addBtn.disabled = false;
      addBtn.textContent = "Add to cart — " + money(v.price);
    } else {
      priceEl.textContent = P.priceMin === P.priceMax ? money(P.priceMin) : money(P.priceMin) + " – " + money(P.priceMax);
      addBtn.disabled = true;
      var missing = P.options.filter(function (o, i) { return selected[i] === undefined; }).map(function (o) { return o.name.replace(/s$/i, "").toLowerCase(); });
      addBtn.textContent = missing.length ? "Choose " + missing.join(" & ") : "Unavailable";
    }
    if (colorChanged || v) renderThumbs(imagesFor(v));
  }

  // Pre-select any option that has only one value (e.g. "One size").
  P.options.forEach(function (o, i) { if (o.values.length === 1) selected[i] = o.values[0].id; });

  document.getElementById("qty-minus").addEventListener("click", function () { qtyInput.value = Math.max(1, (parseInt(qtyInput.value, 10) || 1) - 1); });
  document.getElementById("qty-plus").addEventListener("click", function () { qtyInput.value = Math.min(window.CL.settings.maxQty, (parseInt(qtyInput.value, 10) || 1) + 1); });

  addBtn.addEventListener("click", function () {
    var v = exactVariant();
    if (!v) return;
    var img = (imagesFor(v)[0] || {}).src || P.image;
    window.CL.Cart.add({
      kind: "p",
      productId: P.id,
      variantId: v.id,
      qty: parseInt(qtyInput.value, 10) || 1,
      title: P.title,
      variantTitle: v.title,
      priceCents: v.price,
      image: img,
      url: P.url
    });
    window.CL.toast("Added to cart <a href=\"/cart\">View cart →</a>");
  });

  renderThumbs(P.images.slice(0, 8));
  update(false);
})();

/* Private art admin: add a piece (photos + details) and mark pieces sold.
   Talks to /.netlify/functions/art-admin with the admin password. */
(function () {
  var KEY = "cl_admin_pw";
  var pw = "";
  try { pw = sessionStorage.getItem(KEY) || ""; } catch (e) {}

  var gate = document.getElementById("gate");
  var app = document.getElementById("admin-app");
  var gateForm = document.getElementById("gate-form");
  var gateErr = document.getElementById("gate-error");
  var form = document.getElementById("piece-form");
  var formErr = document.getElementById("piece-error");
  var formOk = document.getElementById("piece-ok");
  var saveBtn = document.getElementById("piece-save");
  var fileInput = document.getElementById("p-photos");
  var previews = document.getElementById("photo-previews");
  var listEl = document.getElementById("piece-list");
  var hookNote = document.getElementById("hook-note");
  var photos = []; // { file, url (object URL) }

  function money(c) { return "$" + (c / 100).toFixed(2); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  async function api(payload) {
    var res = await fetch("/.netlify/functions/art-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-password": pw },
      body: JSON.stringify(payload)
    });
    var data = await res.json().catch(function () { return {}; });
    if (res.status === 401) {
      try { sessionStorage.removeItem(KEY); } catch (e) {}
      showGate("Wrong password.");
      throw new Error("Wrong password.");
    }
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  }

  function showGate(msg) {
    gate.hidden = false;
    app.hidden = true;
    gateErr.textContent = msg || "";
  }

  async function enter() {
    gate.hidden = true;
    app.hidden = false;
    await loadList();
  }

  gateForm.addEventListener("submit", async function (e) {
    e.preventDefault();
    pw = gateForm.elements.password.value;
    try {
      await api({ action: "list" });
      try { sessionStorage.setItem(KEY, pw); } catch (err) {}
      enter();
    } catch (err) {
      gateErr.textContent = err.message;
    }
  });

  // ---- photos: resize in the browser so uploads stay small ----
  function shrink(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () {
        var max = 2000, w = img.naturalWidth, h = img.naturalHeight;
        var scale = Math.min(1, max / Math.max(w, h));
        var c = document.createElement("canvas");
        c.width = Math.round(w * scale);
        c.height = Math.round(h * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL("image/jpeg", 0.86));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("Couldn't read " + file.name)); };
      img.src = url;
    });
  }

  function renderPreviews() {
    previews.innerHTML = "";
    photos.forEach(function (p, i) {
      var d = document.createElement("div");
      d.className = "photo-thumb";
      d.innerHTML = '<img src="' + p.url + '" alt="">' + (i === 0 ? '<span class="badge">Main</span>' : "") +
        '<button type="button" aria-label="Remove photo">×</button>';
      d.querySelector("button").addEventListener("click", function () {
        URL.revokeObjectURL(p.url);
        photos.splice(i, 1);
        renderPreviews();
      });
      previews.appendChild(d);
    });
  }

  fileInput.addEventListener("change", function () {
    Array.prototype.forEach.call(fileInput.files, function (f) {
      if (photos.length < 8 && /^image\//.test(f.type)) photos.push({ file: f, url: URL.createObjectURL(f) });
    });
    fileInput.value = "";
    renderPreviews();
  });

  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    formErr.textContent = "";
    formOk.hidden = true;
    if (!photos.length) { formErr.textContent = "Add at least one photo."; return; }
    saveBtn.disabled = true;
    try {
      var urls = [];
      for (var i = 0; i < photos.length; i++) {
        saveBtn.textContent = "Uploading photo " + (i + 1) + " of " + photos.length + "…";
        var dataUrl = await shrink(photos[i].file);
        var up = await api({ action: "upload", dataUrl: dataUrl });
        urls.push(up.url);
      }
      saveBtn.textContent = "Adding to the shop…";
      var f = form.elements;
      var result = await api({
        action: "create",
        piece: {
          title: f.title.value, price: f.price.value, description: f.description.value,
          size: f.size.value, medium: f.medium.value, year: f.year.value,
          shipLength: f.shipLength.value, shipWidth: f.shipWidth.value, shipHeight: f.shipHeight.value, shipWeight: f.shipWeight.value,
          images: urls
        }
      });
      formOk.hidden = false;
      formOk.innerHTML = "<strong>Added.</strong> " + (result.rebuilt
        ? "The site is rebuilding — it'll be in the shop in about a minute."
        : "It'll appear in the shop after the next site rebuild (tonight at midnight, or Trigger deploy in Netlify).");
      form.reset();
      photos.forEach(function (p) { URL.revokeObjectURL(p.url); });
      photos = [];
      renderPreviews();
      loadList();
    } catch (err) {
      formErr.textContent = err.message;
    }
    saveBtn.disabled = false;
    saveBtn.textContent = "Add to shop";
  });

  // ---- existing pieces ----
  async function loadList() {
    listEl.innerHTML = "<p>Loading…</p>";
    try {
      var data = await api({ action: "list" });
      hookNote.hidden = !!data.buildHook;
      if (!data.pieces.length) { listEl.innerHTML = "<p>No pieces yet — add your first one above.</p>"; return; }
      listEl.innerHTML = data.pieces.map(function (p) {
        var status = p.hidden ? "Hidden" : p.sold ? "Sold" : p.onHold ? "On hold (checkout)" : "For sale";
        return '<div class="admin-piece" data-id="' + esc(p.id) + '">' +
          '<div class="thumb">' + (p.image ? '<img src="' + esc(p.image) + '" alt="">' : "") + "</div>" +
          '<div><h3>' + esc(p.title) + '</h3><p class="variant">' + esc(status) + " · " + (p.price ? money(p.priceCents) : "no price") + "</p>" +
          '<div class="admin-actions">' +
          (!p.hidden && !p.sold ? '<button type="button" data-status="sold">Mark sold (cash sale)</button>' : "") +
          (p.sold || p.hidden ? '<button type="button" data-status="available">Put back for sale</button>' : "") +
          (!p.hidden ? '<button type="button" data-status="hidden">Hide from site</button>' : "") +
          "</div></div></div>";
      }).join("");
    } catch (err) {
      listEl.innerHTML = '<p class="form-error">' + esc(err.message) + "</p>";
    }
  }

  listEl.addEventListener("click", async function (e) {
    var btn = e.target.closest("button[data-status]");
    if (!btn) return;
    var row = btn.closest(".admin-piece");
    var labels = { sold: "Mark this piece as sold?", available: "Put this piece back up for sale?", hidden: "Hide this piece from the site?" };
    if (!window.confirm(labels[btn.dataset.status])) return;
    btn.disabled = true;
    try {
      await api({ action: "update", id: row.dataset.id, status: btn.dataset.status });
      await loadList();
    } catch (err) {
      btn.disabled = false;
      window.alert(err.message);
    }
  });

  if (pw) {
    api({ action: "list" }).then(enter).catch(function () {});
  } else {
    showGate("");
  }
})();

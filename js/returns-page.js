/* Returns form: checks the policy windows, shrinks phone photos so the
   upload fits Netlify Forms' size limit, then submits to Netlify Forms
   (Ben gets the request by email with the photos attached). */
(function () {
  var R = window.CL_RETURNS || { defectDays: 30, lostWaitDays: 10, lostWindowDays: 30 };
  var form = document.getElementById("return-form");
  if (!form) return;
  var errorEl = document.getElementById("return-error");
  var btn = document.getElementById("return-btn");
  var sentEl = document.getElementById("return-sent");
  var issue = form.elements.issue;
  var deliveredWrap = document.getElementById("r-delivered-wrap");
  var etaWrap = document.getElementById("r-eta-wrap");
  var photosWrap = document.getElementById("r-photos-wrap");
  var DAY = 86400000;

  function today() { var d = new Date(); d.setHours(0, 0, 0, 0); return d; }
  function parseDate(v) { if (!v) return null; var p = v.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function fmt(d) { return d.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" }); }

  function syncFields() {
    var lost = issue.value === "lost";
    etaWrap.hidden = !lost;
    deliveredWrap.hidden = lost;
    photosWrap.hidden = lost;
    form.elements.estimated_delivery_date.required = lost;
    form.elements.delivered_date.required = !lost && !!issue.value;
  }
  issue.addEventListener("change", syncFields);
  syncFields();

  if (/[?&]sent=1/.test(location.search)) {
    sentEl.hidden = false;
  }

  function checkWindows() {
    var now = today();
    if (issue.value === "lost") {
      var eta = parseDate(form.elements.estimated_delivery_date.value);
      if (!eta) return "Enter the estimated delivery date from your shipping email.";
      var opens = new Date(eta.getTime() + R.lostWaitDays * DAY);
      var closes = new Date(eta.getTime() + R.lostWindowDays * DAY);
      if (now < opens) return "Packages sometimes run late — you can report this one as missing starting " + fmt(opens) + ". If it shows up before then, you're all set.";
      if (now > closes) return "Missing-package reports need to be made within " + R.lostWindowDays + " days of the estimated delivery date (" + fmt(closes) + "). Email Karz@crooklives.com and we'll take a look.";
      return "";
    }
    var delivered = parseDate(form.elements.delivered_date.value);
    if (!delivered) return "Enter the date your order was delivered.";
    if (delivered > now) return "The delivery date can't be in the future.";
    var last = new Date(delivered.getTime() + R.defectDays * DAY);
    if (now > last) return "Problems need to be reported within " + R.defectDays + " days of delivery (" + fmt(last) + "). Email Karz@crooklives.com and we'll take a look.";
    var hasPhoto = ["photo1", "photo2", "photo3"].some(function (n) { return form.elements[n].files.length; });
    if (!hasPhoto) return "Please add at least one photo showing the problem.";
    return "";
  }

  // Resize to max 1600px JPEG so 3 phone photos stay well under the upload limit.
  function shrink(file) {
    return new Promise(function (resolve) {
      if (!file || !/^image\//.test(file.type)) return resolve(file);
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () {
        var max = 1600, w = img.naturalWidth, h = img.naturalHeight;
        var scale = Math.min(1, max / Math.max(w, h));
        var c = document.createElement("canvas");
        c.width = Math.round(w * scale); c.height = Math.round(h * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(function (blob) {
          resolve(blob ? new File([blob], (file.name || "photo").replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : file);
        }, "image/jpeg", 0.82);
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }

  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    errorEl.textContent = "";
    var problem = checkWindows();
    if (problem) { errorEl.textContent = problem; return; }

    btn.disabled = true;
    btn.textContent = "Sending…";
    try {
      var data = new FormData(form);
      for (var i = 1; i <= 3; i++) {
        var f = form.elements["photo" + i].files[0];
        data.delete("photo" + i);
        if (f && issue.value !== "lost") data.append("photo" + i, await shrink(f));
      }
      var res = await fetch("/", { method: "POST", body: data });
      if (!res.ok) throw new Error("status " + res.status);
      form.querySelectorAll(".field, .insure, #return-btn").forEach(function (el) { el.hidden = true; });
      sentEl.hidden = false;
      sentEl.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (err) {
      errorEl.textContent = "That didn't send — try again, or email Karz@crooklives.com with your photos.";
      btn.disabled = false;
      btn.textContent = "Send request";
    }
  });
})();

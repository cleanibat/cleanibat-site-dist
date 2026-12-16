/* ==========================================================================
   Cleanibat - complément facultatif sur merci.html (refonte du 16/12/2026)
   --------------------------------------------------------------------------
   La demande est déjà enregistrée : ici, le client peut ajouter 1 à 3 photos
   et une précision. Envoi natif (POST multipart) vers /contact.php avec
   complement=1 et ref=<lead_id> (lu dans l'URL ?ref=…) ; contact.php répond
   par une redirection vers /merci.html?ref=…&complement=ok.
   - formulaire affiché seulement si ?ref= est présent ;
   - photos réduites à 1600 px (JPEG 0,72) avant l'envoi ;
   - jeton anti-robot (/contact.php?jeton=1) attendu au moins 2,5 s.
   ========================================================================== */
(function () {
  "use strict";

  var form = document.getElementById("complementForm");
  var okMsg = document.getElementById("complementOk");
  if (!form) return;

  var params = window.location.search || "";
  var m = /[?&]ref=(\d{6}-\d{6}-[0-9a-f]{6})(?:&|$)/.exec(params);
  if (/[?&]complement=ok(&|$)/.test(params)) {
    if (okMsg) okMsg.hidden = false;
    return;
  }
  if (!m) return;
  form.elements.ref.value = m[1];
  form.hidden = false;
  var errBox = document.getElementById("cp-photos-err");
  if (/[?&]complement=erreur(&|$)/.test(params) && errBox) {
    errBox.textContent = "Vos photos n'ont pas pu être lues (format JPEG, PNG ou HEIC, 8 Mo max). Essayez-en d'autres.";
  }

  var MAX_PHOTOS = 3;
  var MAX_PHOTO_BYTES = 8 * 1024 * 1024;
  var PHOTO_MAX_SIDE = 1600;
  var TOKEN_MIN_AGE = 2500;
  var MSG = {
    max: "3 photos maximum.",
    lourde: "Cette photo est trop lourde (8 Mo max). Essayez-en une autre.",
    vide: "Ajoutez une photo ou écrivez une précision."
  };
  var input = document.getElementById("cp-photos");
  var thumbs = document.getElementById("cpThumbs");
  var errEl = document.getElementById("cp-photos-err");
  var submitBtn = form.querySelector('button[type="submit"]');
  var submitLabel = submitBtn ? submitBtn.textContent : "";
  var photos = [];
  var jobs = 0;
  var waiters = [];
  var tokenAt = 0;
  var canDT = false;
  try { canDT = typeof DataTransfer === "function" && !!new DataTransfer().items; } catch (e) { canDT = false; }

  function setErr(t) { if (errEl) errEl.textContent = t || ""; }

  /* ---------- Jeton ---------- */
  function fetchToken() {
    if (!window.fetch) return Promise.resolve(false);
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 8000) : null;
    return fetch("/contact.php?jeton=1", ctrl ? { cache: "no-store", credentials: "same-origin", signal: ctrl.signal }
      : { cache: "no-store", credentials: "same-origin" })
      .then(function (r) { if (timer) clearTimeout(timer); if (!r.ok) throw new Error("jeton"); return r.json(); })
      .then(function (j) {
        if (!j || !j.t || !j.h) throw new Error("jeton");
        form.elements._t.value = j.t;
        form.elements._h.value = j.h;
        tokenAt = Date.now();
        return true;
      })
      .catch(function () { return false; });
  }
  var tokenPromise = fetchToken();

  /* ---------- Photos ---------- */
  function idle() { return jobs === 0 ? Promise.resolve() : new Promise(function (res) { waiters.push(res); }); }
  function jobDone() {
    jobs = Math.max(0, jobs - 1);
    if (jobs === 0) { var w = waiters; waiters = []; w.forEach(function (f) { f(); }); }
  }
  function decodeImg(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve({ src: img, done: function () { URL.revokeObjectURL(url); } }); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("decode")); };
      img.src = url;
    });
  }
  function decode(file) {
    if (window.createImageBitmap) {
      try {
        return createImageBitmap(file, { imageOrientation: "from-image" })
          .then(function (bmp) { return { src: bmp, done: function () { if (bmp.close) bmp.close(); } }; })
          .catch(function () { return decodeImg(file); });
      } catch (e) { return decodeImg(file); }
    }
    return decodeImg(file);
  }
  function compress(file, n) {
    var keep = function () { return file.size <= MAX_PHOTO_BYTES ? file : null; };
    return decode(file).then(function (d) {
      var w = d.src.naturalWidth || d.src.width;
      var h = d.src.naturalHeight || d.src.height;
      if (!w || !h) { d.done(); return keep(); }
      var scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(w, h));
      var canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(d.src, 0, 0, canvas.width, canvas.height);
      d.done();
      return new Promise(function (resolve) {
        if (!canvas.toBlob) { resolve(keep()); return; }
        canvas.toBlob(function (blob) {
          if (!blob) { resolve(keep()); return; }
          try {
            var out = new File([blob], "photo-" + n + ".jpg", { type: "image/jpeg", lastModified: Date.now() });
            resolve(out.size < file.size || file.size > MAX_PHOTO_BYTES ? out : keep());
          } catch (e) { resolve(keep()); }
        }, "image/jpeg", 0.72);
      });
    }).catch(function () { return keep(); });
  }
  function sync() {
    if (!canDT || !input) return;
    try {
      var dt = new DataTransfer();
      photos.forEach(function (p) { dt.items.add(p.file); });
      input.files = dt.files;
    } catch (e) {}
  }
  function render() {
    if (!thumbs) return;
    thumbs.innerHTML = "";
    photos.forEach(function (p, i) {
      var li = document.createElement("li");
      var img = document.createElement("img");
      img.alt = "";
      img.width = 72;
      img.height = 72;
      img.src = p.url;
      var b = document.createElement("button");
      b.type = "button";
      b.setAttribute("aria-label", "Retirer la photo " + (i + 1));
      b.textContent = "×";
      b.addEventListener("click", function () {
        try { URL.revokeObjectURL(p.url); } catch (e) {}
        photos.splice(photos.indexOf(p), 1);
        sync();
        render();
        setErr("");
      });
      li.appendChild(img);
      li.appendChild(b);
      thumbs.appendChild(li);
    });
    thumbs.hidden = photos.length === 0;
  }
  if (input) {
    input.addEventListener("change", function () {
      setErr("");
      var picked = [].slice.call(input.files || []);
      if (!canDT) {
        if (picked.length > MAX_PHOTOS) { input.value = ""; setErr(MSG.max); }
        return;
      }
      var room = MAX_PHOTOS - photos.length;
      if (picked.length > room) setErr(MSG.max);
      picked = picked.slice(0, Math.max(0, room));
      sync();
      picked.forEach(function (file) {
        jobs++;
        var n = photos.length + jobs;
        compress(file, n).then(function (out) {
          if (!out) { setErr(MSG.lourde); return; }
          if (photos.length >= MAX_PHOTOS) { setErr(MSG.max); return; }
          var url = "";
          try { url = URL.createObjectURL(out); } catch (e) {}
          photos.push({ file: out, url: url });
          sync();
          render();
        }).then(jobDone, jobDone);
      });
    });
  }

  /* ---------- Envoi ---------- */
  var ready = false;
  function setBusy(on) {
    if (!submitBtn) return;
    submitBtn.disabled = on;
    submitBtn.textContent = on ? "Envoi en cours…" : submitLabel;
  }
  form.addEventListener("submit", function (e) {
    if (ready) return; // second passage : envoi natif
    e.preventDefault();
    var nb = canDT ? photos.length : (input && input.files ? input.files.length : 0);
    var msg = form.elements.message ? form.elements.message.value.trim() : "";
    if (!nb && !msg && jobs === 0) { setErr(MSG.vide); return; }
    setBusy(true);
    idle()
      .then(function () { return tokenAt ? true : tokenPromise.then(function (ok) { return ok || fetchToken(); }); })
      .then(function () {
        var wait = tokenAt ? TOKEN_MIN_AGE - (Date.now() - tokenAt) : 0;
        return new Promise(function (res) { setTimeout(res, Math.max(0, wait)); });
      })
      .then(function () {
        ready = true;
        HTMLFormElement.prototype.submit.call(form);
      });
  });
})();

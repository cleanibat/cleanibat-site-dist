/* ==========================================================================
   Cleanibat - assistant de devis en 4 écrans courts (refonte du 16/12/2026)
   --------------------------------------------------------------------------
   Amélioration progressive du formulaire #devisForm (site/form.py) :
   sans JS, tous les écrans s'affichent et le formulaire s'envoie en POST
   classique vers /contact.php. Ce script :
   - affiche un écran à la fois (classe .is-wizard), avec Retour / Continuer ;
   - écran 1 : plusieurs tuiles possibles (services[]) ;
   - écran 2 (taille) : une seule échelle (toiture/façade ou terrasse), un
     clic passe à la suite ; écran sauté si seulement gouttières / autre ;
   - valide chaque écran (mêmes règles que contact.php), annonce les erreurs ;
   - propose la commune à partir du code postal (geo.api.gouv.fr) ;
   - récupère le jeton anti-robot (/contact.php?jeton=1) ;
   - compte les écrans vus, sans cookie (/contact.php?etape=N) ;
   - sauvegarde le brouillon dans sessionStorage 'cb_devis_v2' ;
   - pose sessionStorage 'cb_lead' juste avant l'envoi (CONTRAT avec
     assets/js/lead.js, qui le lit sur merci.html) ;
   - pousse form_start, form_step, form_error, form_submit_attempt dans le
     dataLayer (diagnostic, PAS des conversions).
   L'envoi reste NATIF (pas de fetch) : contact.php répond par une
   redirection 303 vers /merci.html?ref=<lead_id>.
   ========================================================================== */
(function () {
  "use strict";

  var form = document.getElementById("devisForm");
  if (!form || !form.classList || !form.classList.contains("devis")) return;

  var FORM_ID = "devisForm";
  var STORE_KEY = "cb_devis_v2";
  var LEAD_KEY = "cb_lead";
  var TOKEN_URL = "/contact.php?jeton=1";
  var STAT_URL = "/contact.php?etape=";
  var GEO_URL = "https://geo.api.gouv.fr/communes?fields=nom,codeDepartement&format=json&codePostal=";
  var TOKEN_MIN_AGE = 4500; // ms : contact.php refuse un jeton de moins de 4 s
  var TOKEN_MAX_AGE = 3600 * 1000; // ms : au-delà, on en redemande un (validité serveur : 2 h)
  var STEP_NAMES = ["travaux", "taille", "chantier", "coordonnees"];
  var TILES = ["toiture", "facade", "terrasse", "gouttieres", "autre"];
  var SIZED = ["toiture", "facade", "terrasse"];
  // ?besoin=… (liens internes et pubs) -> tuile, ou « pro »
  var ALIASES = { hydrofuge: "toiture", "toiture-hydrofuge": "toiture", gouttieres: "gouttieres",
    "gouttières": "gouttieres", "toiture-gouttieres": "gouttieres", "façade": "facade", allee: "terrasse",
    pro: "pro", professionnel: "pro", professionnels: "pro" };
  var LEGENDS = {
    toiture: "Quelle est la taille de votre toiture ?",
    facade: "Quelle est la taille de votre façade ?",
    terrasse: "Quelle est la taille de votre terrasse ?"
  };
  var MSG = {
    service: "Choisissez au moins un type de travaux.",
    code_postal: "Indiquez le code postal du chantier (ex : 62300).",
    ville: "Indiquez la commune.",
    nom_complet: "Indiquez votre nom.",
    telephone_vide: "Indiquez votre numéro pour que nous puissions vous rappeler.",
    telephone: "Ce numéro ne semble pas complet. Exemple : 06 12 34 56 78 (Belgique : +32 470 12 34 56).",
    email: "Vérifiez l'email, ou laissez ce champ vide."
  };

  var steps = [].slice.call(form.querySelectorAll(".devis-step"));
  var N = steps.length;
  if (!N) return;
  var current = 1;
  var reducedMotion = false;
  try { reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) {}

  window.dataLayer = window.dataLayer || [];
  function push(obj) { try { window.dataLayer.push(obj); } catch (e) {} }
  function ssGet(k) { try { return window.sessionStorage.getItem(k); } catch (e) { return null; } }
  function ssSet(k, v) { try { window.sessionStorage.setItem(k, v); } catch (e) {} }
  function el(name) { return form.elements[name] || null; }
  function q(sel, root) { return (root || form).querySelector(sel); }
  function qa(sel, root) { return [].slice.call((root || form).querySelectorAll(sel)); }
  function val(name) { var f = el(name); return f && typeof f.value === "string" ? f.value.trim() : ""; }
  function setHidden(name, value) {
    var f = el(name);
    if (!f) {
      f = document.createElement("input");
      f.type = "hidden";
      f.name = name;
      form.appendChild(f);
    }
    f.value = value == null ? "" : String(value);
  }
  function formLocation() { return form.getAttribute("data-form-location") || ""; }
  function lastCta() { return ssGet("cleanibat_last_cta") || ""; }
  function services() {
    return qa('input[name="services[]"]:checked').map(function (c) { return c.value; });
  }
  function has(list, v) { return list.indexOf(v) !== -1; }
  function isUpper(w) { return letters(w) >= 2 && w.toUpperCase() === w; }
  function firstName(full) {
    var p = String(full || "").trim().split(/\s+/);
    if (p.length < 2) return "";
    return isUpper(p[0]) && !isUpper(p[p.length - 1]) ? p[1] : p[0];
  }
  function needsSize() { var s = services(); return SIZED.some(function (v) { return has(s, v); }); }
  var LETTER_RE = null;
  try { LETTER_RE = new RegExp("\\p{L}", "gu"); } catch (e) { LETTER_RE = /[A-Za-zÀ-ɏ]/g; }
  function letters(s) { return (String(s).match(LETTER_RE) || []).length; }

  /* ---------- Téléphone (même règle que contact.php) : France ou Belgique ---------- */
  function phoneE164(raw) {
    var d = String(raw || "").replace(/\(0\)/g, "").replace(/[\s.\-()\/]/g, "");
    var m;
    // Code postal belge (4 chiffres) : « 0470 12 34 56 » = numéro belge.
    if (/^\d{4}$/.test(val("code_postal"))) {
      m = /^0(\d{8,9})$/.exec(d);
      if (m && !/(\d)\1{6}/.test(m[1])) return "+32" + m[1];
    }
    m = /^(?:\+33|0033|0)([1-79]\d{8})$/.exec(d);
    if (m) {
      if (/(\d)\1{7}/.test(m[1]) || "0" + m[1] === "0123456789") return null;
      return "+33" + m[1];
    }
    m = /^(?:\+32|0032)(\d{8,9})$/.exec(d);
    if (m && !/(\d)\1{6}/.test(m[1])) return "+32" + m[1];
    return null;
  }
  function phonePretty(e164) {
    if (e164.indexOf("+33") === 0) return ("0" + e164.slice(3)).replace(/(\d{2})(?=\d)/g, "$1 ");
    return e164;
  }
  function emailOk(s) { return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[A-Za-z]{2,}$/.test(s); }

  /* ---------- Initialisation ---------- */
  form.classList.add("is-wizard");
  form.noValidate = true;
  setHidden("_js", "1");
  setHidden("form_location", formLocation());
  try {
    if (/[?&]test=1(&|$)/.test(window.location.search)) setHidden("_test", "1");
  } catch (e) {}

  var bar = q(".devis-bar span");
  var countEl = q(".devis-count");
  var liveEl = document.getElementById("devisLive");
  var submitBtn = q(".devis-submit");
  var submitLabel = submitBtn ? submitBtn.textContent : "";

  var nav = q(".devis-nav");
  if (!nav) {
    nav = document.createElement("div");
    nav.className = "devis-nav";
    nav.innerHTML =
      '<button type="button" class="btn btn-ghost devis-back">Retour</button>' +
      '<button type="button" class="btn btn-accent devis-next">Continuer</button>';
    form.appendChild(nav);
  }
  var backBtn = q(".devis-back", nav);
  var nextBtn = q(".devis-next", nav);

  /* Rappel des travaux choisis (écrans 2 à 4) : « Pour : Toiture + Gouttières · Modifier » */
  var recap = document.createElement("p");
  recap.className = "devis-recap";
  recap.hidden = true;
  var head = q(".devis-head");
  if (head) head.appendChild(recap);
  function tileLabel(v) {
    var c = q('input[name="services[]"][value="' + v + '"]');
    var t = c && c.parentNode ? q(".choice-title", c.parentNode) : null;
    return t ? t.textContent : v;
  }
  function renderRecap(n) {
    var s = services();
    recap.hidden = n === 1 || !s.length;
    if (recap.hidden) return;
    recap.textContent = "Pour : " + s.map(tileLabel).join(" + ") + " · ";
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = "Modifier";
    b.addEventListener("click", function () { goTo(1, true); });
    recap.appendChild(b);
  }

  /* ---------- Écran 2 : une seule échelle de taille ---------- */
  function scaleFor(s) {
    if (has(s, "toiture") || has(s, "facade")) return "toiture";
    if (has(s, "terrasse")) return "terrasse";
    return "";
  }
  function applyScale() {
    var s = services();
    var scale = scaleFor(s);
    qa(".size-group").forEach(function (g) {
      var show = g.getAttribute("data-scale") === scale;
      g.hidden = !show;
      qa("input", g).forEach(function (f) {
        f.disabled = !show;
        if (!show) f.checked = false;
      });
    });
    qa("[data-scale-title]").forEach(function (t) { t.hidden = t.getAttribute("data-scale-title") !== scale; });
    var legend = q(".devis-legend", steps[1]);
    if (legend) {
      var key = has(s, "toiture") ? "toiture" : has(s, "facade") ? "facade" : "terrasse";
      legend.textContent = LEGENDS[key];
    }
  }
  function applyPro() {
    var box = q(".devis-societe");
    var pro = el("pro");
    if (box && pro) {
      if (pro.checked) box.removeAttribute("data-off");
      else box.setAttribute("data-off", "");
    }
  }

  /* ---------- Écrans actifs ---------- */
  function active() {
    var list = [1];
    if (needsSize()) list.push(2);
    list.push(3, 4);
    return list;
  }
  function nextOf(n) { var a = active(); for (var i = 0; i < a.length; i++) if (a[i] > n) return a[i]; return n; }
  function prevOf(n) { var a = active(); for (var i = a.length - 1; i >= 0; i--) if (a[i] < n) return a[i]; return 1; }

  /* ---------- Erreurs ---------- */
  function errorTarget(name) {
    if (name === "service") return document.getElementById("g-service");
    return el(name);
  }
  function setError(name, msg) {
    var p = document.getElementById(name + "-err");
    if (p) p.textContent = msg;
    var t = errorTarget(name);
    if (t && t.setAttribute) t.setAttribute("aria-invalid", "true");
  }
  function clearError(name) {
    var p = document.getElementById(name + "-err");
    if (p) p.textContent = "";
    var t = errorTarget(name);
    if (t && t.removeAttribute) t.removeAttribute("aria-invalid");
  }
  function focusField(name) {
    var t = name === "service" ? q('input[name="services[]"]') : errorTarget(name);
    if (t && t.focus) {
      try { t.focus({ preventScroll: false }); } catch (e) { t.focus(); }
    }
  }

  var errorsPushed = {};
  function validate(n) {
    var errs = [];
    if (n === 1) {
      if (!services().length) errs.push(["service", MSG.service]);
    } else if (n === 3) {
      if (!/^\d{4,5}$/.test(val("code_postal"))) errs.push(["code_postal", MSG.code_postal]);
      if (!val("ville")) errs.push(["ville", MSG.ville]);
    } else if (n === 4) {
      if (letters(val("nom_complet")) < 2) errs.push(["nom_complet", MSG.nom_complet]);
      var tel = val("telephone");
      if (!tel) errs.push(["telephone", MSG.telephone_vide]);
      else if (!phoneE164(tel)) errs.push(["telephone", MSG.telephone]);
      var mail = val("email");
      if (mail && !emailOk(mail)) errs.push(["email", MSG.email]);
    }
    return errs;
  }
  function stepFields(n) {
    return { 1: ["service"], 2: [], 3: ["code_postal", "ville"], 4: ["nom_complet", "telephone", "email"] }[n] || [];
  }
  function showErrors(n, errs) {
    stepFields(n).forEach(clearError);
    errs.forEach(function (e) {
      setError(e[0], e[1]);
      var key = n + ":" + e[0];
      if (!errorsPushed[key]) {
        errorsPushed[key] = true;
        push({ event: "form_error", form_id: FORM_ID, step_number: n, field: e[0] });
      }
    });
    if (errs.length) {
      if (liveEl) liveEl.textContent = errs.length > 1 ? errs.length + " champs à corriger." : "";
      focusField(errs[0][0]);
    }
  }

  /* ---------- Comptage des écrans vus (sans cookie, sans identifiant) ---------- */
  function stat(n) {
    try {
      var url = STAT_URL + n + "&loc=" + encodeURIComponent(formLocation());
      if (window.fetch) fetch(url, { cache: "no-store", credentials: "omit", keepalive: true }).catch(function () {});
      else (new Image()).src = url;
    } catch (e) {}
  }

  /* ---------- Navigation ---------- */
  var stepsPushed = {};
  function pushStep(n) {
    if (stepsPushed[n]) return;
    stepsPushed[n] = true;
    stat(n);
    push({ event: "form_step", form_id: FORM_ID, step_number: n, step_name: STEP_NAMES[n - 1] || "",
      service: services().join(",") });
  }
  function scrollToForm() {
    try {
      var r = form.getBoundingClientRect();
      if (r.top < 0 || r.top > window.innerHeight * 0.6) {
        form.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "start" });
      }
    } catch (e) {}
  }
  function goTo(n, focus) {
    n = Math.max(1, Math.min(N, n));
    if (!needsSize()) qa('input[name="surface"]').forEach(function (f) { f.checked = false; });
    if (n === 2 && !needsSize()) n = 3;
    current = n;
    if (n === 2) applyScale();
    steps.forEach(function (s, i) { s.classList.toggle("is-active", i + 1 === n); });
    var a = active();
    var pos = a.indexOf(n) + 1;
    if (bar) bar.style.width = Math.round((pos / a.length) * 100) + "%";
    if (countEl) countEl.textContent = "Étape " + pos + " sur " + a.length;
    renderRecap(n);
    backBtn.hidden = n === 1;
    // Écran taille : un clic suffit, pas de bouton Continuer (sauf au clavier).
    nextBtn.hidden = n === N;
    form.classList.toggle("is-last-step", n === N);
    if (started) pushStep(n);
    if (focus) {
      scrollToForm();
      var legend = q(".devis-legend", steps[n - 1]);
      if (legend) {
        try { legend.focus({ preventScroll: true }); } catch (e) { legend.focus(); }
      }
    }
    if (started) saveSoon();
  }
  function next() {
    var errs = validate(current);
    if (errs.length) { showErrors(current, errs); return false; }
    stepFields(current).forEach(clearError);
    goTo(nextOf(current), true);
    return true;
  }
  nextBtn.addEventListener("click", function () { start(); next(); });
  backBtn.addEventListener("click", function () { goTo(prevOf(current), true); });

  /* Écran taille : un clic ou un toucher sur une carte passe à la suite (pas au clavier). */
  var autoTimer = null;
  form.addEventListener("click", function (e) {
    var card = e.target && e.target.closest ? e.target.closest(".size-card") : null;
    if (!card || current !== 2 || !(e.detail > 0)) return;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(function () { if (current === 2) next(); }, 250);
  });
  form.addEventListener("change", function (e) {
    var t = e.target;
    if (!t || !t.name) return;
    if (t.name === "services[]") clearError("service");
    if (t.name === "pro") applyPro();
  });

  /* Entrée = Continuer (sauf au dernier écran, où elle envoie). */
  form.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" || current >= N) return;
    var t = e.target;
    if (!t || t.tagName === "TEXTAREA" || t.tagName === "BUTTON" || t.tagName === "A") return;
    e.preventDefault();
    start();
    next();
  });

  /* ---------- Premier contact : jeton + form_start ---------- */
  var started = false;
  var tokenAt = 0;
  var tokenPromise = null;
  function fetchToken() {
    if (!window.fetch) return Promise.resolve(false);
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 8000) : null;
    tokenPromise = fetch(TOKEN_URL, ctrl ? { cache: "no-store", credentials: "same-origin", signal: ctrl.signal }
      : { cache: "no-store", credentials: "same-origin" })
      .then(function (r) { if (timer) clearTimeout(timer); return r; })
      .then(function (r) { if (!r.ok) throw new Error("jeton " + r.status); return r.json(); })
      .then(function (j) {
        if (!j || !j.t || !j.h) throw new Error("jeton invalide");
        setHidden("_t", j.t);
        setHidden("_h", j.h);
        setHidden("_b", j.b || "");
        tokenAt = Date.now();
        return true;
      })
      .catch(function () { return false; });
    return tokenPromise;
  }
  function start() {
    if (started) return;
    started = true;
    fetchToken();
    push({ event: "form_start", form_id: FORM_ID, form_location: formLocation(), cta_source: lastCta() });
    pushStep(current);
  }
  ["focusin", "pointerdown", "keydown", "input"].forEach(function (type) {
    form.addEventListener(type, start, { passive: true });
  });

  /* ---------- Code postal -> commune ---------- */
  var cpInput = el("code_postal");
  var villeInput = el("ville");
  var datalist = document.getElementById("villeList");
  var cpChoices = document.getElementById("devisCpChoices");
  var zoneMsg = document.getElementById("devisZoneMsg");
  var lastCp = "";
  var villeAuto = true;
  var geoCtrl = null;

  function setVille(name) {
    if (!villeInput) return;
    villeInput.value = name;
    villeAuto = true;
    clearError("ville");
    if (cpChoices) {
      qa("button", cpChoices).forEach(function (b) { b.setAttribute("aria-pressed", b.textContent === name ? "true" : "false"); });
    }
    saveSoon();
  }
  function renderCommunes(list) {
    if (datalist) {
      datalist.innerHTML = "";
      list.forEach(function (c) {
        var o = document.createElement("option");
        o.value = c.nom;
        datalist.appendChild(o);
      });
    }
    if (!cpChoices) return;
    cpChoices.innerHTML = "";
    if (list.length < 2) { cpChoices.hidden = true; return; }
    list.forEach(function (c) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = c.nom;
      b.setAttribute("aria-pressed", villeInput && villeInput.value === c.nom ? "true" : "false");
      b.addEventListener("click", function () { setVille(c.nom); });
      cpChoices.appendChild(b);
    });
    cpChoices.hidden = false;
  }
  function zoneCheck(cp, dept) {
    if (!zoneMsg) return;
    var d = dept || (cp ? cp.slice(0, 2) : "");
    zoneMsg.hidden = !(cp && cp.length === 5 && d !== "59" && d !== "62");
  }
  function lookupCp(cp) {
    zoneCheck(cp, "");
    if (!window.fetch) return;
    try { if (geoCtrl) geoCtrl.abort(); } catch (e) {}
    var ctrl = window.AbortController ? new AbortController() : null;
    geoCtrl = ctrl;
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 3000) : null;
    fetch(GEO_URL + encodeURIComponent(cp), ctrl ? { signal: ctrl.signal } : {})
      .then(function (r) { if (!r.ok) throw new Error("geo " + r.status); return r.json(); })
      .then(function (list) {
        if (timer) clearTimeout(timer);
        if (val("code_postal") !== cp || !list || !list.length) { renderCommunes([]); return; }
        list.sort(function (a, b) { return a.nom.localeCompare(b.nom, "fr"); });
        renderCommunes(list);
        zoneCheck(cp, list[0].codeDepartement);
        if (list.length === 1 && (villeAuto || !val("ville"))) setVille(list[0].nom);
        else if (list.length > 1 && villeAuto && val("ville")) {
          var known = list.some(function (c) { return c.nom.toLowerCase() === val("ville").toLowerCase(); });
          if (!known) villeInput.value = "";
        }
      })
      .catch(function () { if (timer) clearTimeout(timer); renderCommunes([]); });
  }
  if (cpInput) {
    cpInput.addEventListener("input", function () {
      var digits = cpInput.value.replace(/\D/g, "").slice(0, 5);
      if (digits !== cpInput.value) cpInput.value = digits;
      if (digits.length >= 4) clearError("code_postal");
      if (digits.length === 5) {
        if (digits !== lastCp) { lastCp = digits; lookupCp(digits); }
      } else {
        lastCp = "";
        if (zoneMsg) zoneMsg.hidden = true;
        if (cpChoices) cpChoices.hidden = true;
      }
    });
  }
  if (villeInput) {
    villeInput.addEventListener("input", function () { villeAuto = false; if (val("ville")) clearError("ville"); });
  }

  /* ---------- Téléphone : affichage 06 12 34 56 78 ---------- */
  var telInput = el("telephone");
  if (telInput) {
    telInput.addEventListener("blur", function () {
      var e164 = phoneE164(telInput.value);
      if (e164) { telInput.value = phonePretty(e164); clearError("telephone"); }
    });
  }
  ["nom_complet", "telephone", "email"].forEach(function (name) {
    var f = el(name);
    if (f) f.addEventListener("input", function () { if (f.getAttribute("aria-invalid")) clearError(name); });
  });

  /* ---------- Brouillon (sessionStorage) ---------- */
  var SKIP = { _t: 1, _h: 1, _b: 1, _js: 1, _test: 1, website: 1, form_location: 1, option: 1 };
  var saveTimer = null;
  function save() {
    var data = { step: current, f: {} };
    qa(".devis-step input, .devis-step select").forEach(function (f) {
      if (!f.name || SKIP[f.name]) return;
      if (f.type === "radio") { if (f.checked) data.f[f.name] = f.value; }
      else if (f.type === "checkbox") {
        if (!f.checked) return;
        if (/\[\]$/.test(f.name)) (data.f[f.name] = data.f[f.name] || []).push(f.value);
        else data.f[f.name] = "on";
      } else if (f.value) data.f[f.name] = f.value;
    });
    ssSet(STORE_KEY, JSON.stringify(data));
  }
  function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 300); }
  form.addEventListener("input", saveSoon);
  form.addEventListener("change", saveSoon);

  function restore() {
    var data = null;
    try { data = JSON.parse(ssGet(STORE_KEY) || "null"); } catch (e) { data = null; }
    if (!data || !data.f) return 0;
    qa('input[name="services[]"]').forEach(function (c) { c.checked = false; });
    Object.keys(data.f).forEach(function (name) {
      if (SKIP[name]) return;
      var v = data.f[name];
      qa('[name="' + name.replace(/"/g, "") + '"]').forEach(function (f) {
        if (f.type === "checkbox") f.checked = Array.isArray(v) ? v.indexOf(f.value) !== -1 : v === "on";
        else if (f.type === "radio") f.checked = f.value === v;
        else f.value = v;
      });
    });
    if (val("ville")) villeAuto = val("ville") === (form.getAttribute("data-default-ville") || "");
    if (val("code_postal").length === 5) { lastCp = val("code_postal"); zoneCheck(lastCp, ""); }
    return parseInt(data.step, 10) || 1;
  }
  function selectTile(v) {
    var r = q('input[name="services[]"][value="' + v + '"]');
    if (r) { r.checked = true; return true; }
    return false;
  }

  var proDefault = el("pro") ? el("pro").defaultChecked : false;
  var startStep = restore();
  if (el("pro") && !proDefault) el("pro").checked = false;
  try {
    var m = /[?&]besoin=([^&#]+)/.exec(window.location.search);
    if (m) {
      var u = decodeURIComponent(m[1].replace(/\+/g, " ")).toLowerCase();
      u = ALIASES[u] || u;
      if (u === "pro" && el("pro")) el("pro").checked = true;
      else if (has(TILES, u)) {
        qa('input[name="services[]"]').forEach(function (c) { c.checked = c.value === u; });
        startStep = Math.max(startStep, 2);
      }
      if (/hydrofuge/.test(m[1]) && el("option")) el("option").value = "hydrofuge";
    }
  } catch (e) {}
  var defTile = form.getAttribute("data-default-service") || "";
  if (defTile && (has(services(), defTile) || (!services().length && selectTile(defTile)))) {
    startStep = Math.max(startStep, 2);
  }
  var defVille = form.getAttribute("data-default-ville") || "";
  if (defVille && villeInput && !val("ville")) { villeInput.value = defVille; villeAuto = true; }

  applyPro();
  if (!services().length) startStep = 1;
  goTo(startStep || 1, false);
  if (startStep > 1 && ssGet(STORE_KEY)) start();

  /* ---------- Envoi ---------- */
  var waiting = false;
  var sending = false;
  var attemptPushed = false;
  var retried = false;

  function setBusy(on) {
    if (!submitBtn) return;
    submitBtn.disabled = on;
    submitBtn.textContent = on ? "Envoi en cours…" : submitLabel;
    submitBtn.setAttribute("aria-busy", on ? "true" : "false");
  }
  function delay(ms) { return new Promise(function (res) { setTimeout(res, Math.max(0, ms)); }); }
  function resubmit() {
    waiting = false;
    setBusy(false);
    try {
      if (form.requestSubmit) form.requestSubmit(submitBtn || undefined);
      else if (submitBtn) submitBtn.click();
      else HTMLFormElement.prototype.submit.call(form);
    } catch (e) {
      HTMLFormElement.prototype.submit.call(form);
    }
  }

  form.addEventListener("submit", function (e) {
    if (sending || waiting) { e.preventDefault(); return; }
    var a = active();
    for (var i = 0; i < a.length; i++) {
      var errs = validate(a[i]);
      if (errs.length) {
        e.preventDefault();
        if (a[i] !== current) goTo(a[i], false);
        showErrors(a[i], errs);
        return;
      }
    }
    // Jeton absent / trop récent / trop vieux : on attend.
    var age = tokenAt ? Date.now() - tokenAt : -1;
    var needToken = !retried && (age < 0 || age > TOKEN_MAX_AGE);
    var tooRecent = age >= 0 && age < TOKEN_MIN_AGE;
    if (needToken || (tooRecent && !retried)) {
      e.preventDefault();
      waiting = true;
      setBusy(true);
      var p = Promise.resolve(true);
      if (needToken) {
        retried = true;
        p = (tokenPromise && age < 0 ? tokenPromise : fetchToken())
          .then(function (ok) { if (!ok && !tokenAt) return fetchToken(); return ok; });
      }
      p.then(function () {
        var ag = tokenAt ? Date.now() - tokenAt : TOKEN_MIN_AGE;
        return delay(TOKEN_MIN_AGE - ag);
      }).then(function () { retried = true; resubmit(); }, function () { retried = true; resubmit(); });
      return;
    }

    // Envoi natif.
    sending = true;
    var tel = phoneE164(val("telephone"));
    if (tel && telInput) telInput.value = phonePretty(tel);
    var cta = lastCta();
    if (cta) setHidden("cta_source", cta);
    try { setHidden("page_url", window.location.href); } catch (err) {}
    if (!attemptPushed) {
      attemptPushed = true;
      stat(5);
      push({ event: "form_submit_attempt", form_id: FORM_ID, service: services().join(",") });
    }
    ssSet(LEAD_KEY, JSON.stringify({
      ts: Date.now(),
      service: services().join(","),
      prenom: firstName(val("nom_complet")),
      email: val("email"),
      phone_e164: tel || ""
    }));
    save();
    setBusy(true);
  });

  /* Retour arrière depuis merci.html (page en cache) : bouton réactivé, nouveau jeton. */
  window.addEventListener("pageshow", function (e) {
    if (!e.persisted) return;
    sending = false;
    waiting = false;
    retried = false;
    setBusy(false);
    if (started) fetchToken();
  });
})();

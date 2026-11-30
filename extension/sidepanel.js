// Passerelle — panneau latéral
// Parcours en 3 étapes : 1. Comprendre (ANALYSE) · 2. Remplir (REMPLIR, documents → Gemini multimodal) · 3. Vérifier (VERIFIER)
// + questions libres (même session ADK = l'agent se souvient du contexte)
// + Traduire : traduit les libellés des champs directement sur la page (mode TRADUIRE)

const $ = (id) => document.getElementById(id);
const chat = $("chat");

let settings = { backendUrl: "http://localhost:8000", appName: "research_agent" };
let adkSessionId = null;
let files = []; // [{name, mimeType, data(base64)}]
let lastForm = null; // dernier formulaire extrait (pour rendre les champs cliquables)
const done = new Set();
const userId = "passerelle-user";
let isBusy = false;      // une seule requête à la fois (le clavier aussi)
let currentCtrl = null;  // pour annuler la requête en cours
const TIMEOUT_MS = 120_000;
const MAX_UPLOAD_MB = 15; // au-delà, Gemini refuse les fichiers envoyés en ligne

const THINKING = {
  ANALYSE: ["Je lis le formulaire…", "Je repère les sections…", "Je prépare une explication simple…"],
  REMPLIR: ["J'ouvre tes documents…", "Je lis ton passeport…", "Je lis ta lettre d'admission…", "J'associe les infos aux champs…"],
  VERIFIER: ["Je relis tes réponses…", "Je compare les dates…", "Je vérifie les formats…"],
  QUESTION: ["Je réfléchis…", "Je cherche sur les sites officiels…"],
  TRADUIRE: ["Je lis les champs…", "Je traduis chaque libellé…", "J'ajoute une aide sous chaque champ…"],
};

// ---------- Init ----------
init();
async function init() {
  const stored = await chrome.storage.local.get(["backendUrl", "appName", "lang"]);
  settings = { ...settings, ...Object.fromEntries(Object.entries(stored).filter(([k, v]) => v && k !== "lang")) };
  $("backendUrl").value = settings.backendUrl;
  $("appName").value = settings.appName;
  if (stored.lang) $("lang").value = stored.lang;
  goStep(1);
  welcome();
  refreshStatus();

  // Clic droit « Expliquer avec Passerelle » sur un texte sélectionné
  chrome.storage.session.onChanged.addListener((changes) => {
    const sel = changes.pendingSelection?.newValue;
    if (sel) explainSelection(sel);
  });
  const { pendingSelection } = await chrome.storage.session.get("pendingSelection");
  if (pendingSelection && Date.now() - pendingSelection.at < 10_000) explainSelection(pendingSelection);
}

// ---------- Événements ----------
$("lang").addEventListener("change", () => chrome.storage.local.set({ lang: $("lang").value }));
$("saveSettings").addEventListener("click", async () => {
  settings.backendUrl = $("backendUrl").value.replace(/\/$/, "") || settings.backendUrl;
  settings.appName = $("appName").value || settings.appName;
  await chrome.storage.local.set(settings);
  adkSessionId = null;
  refreshStatus();
});
$("reset").addEventListener("click", async () => {
  currentCtrl?.abort();
  adkSessionId = null; lastForm = null; files = []; done.clear();
  $("extra").value = "";
  renderFiles(); chat.innerHTML = ""; goStep(1); welcome(); translateWelcome(); refreshStatus();
  // Retire contours, badges et traductions ajoutés sur la page (les valeurs saisies restent)
  try {
    const tab = await activeTab();
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: clearPage });
  } catch { /* pas de page de formulaire : rien à nettoyer */ }
});

document.querySelectorAll(".step").forEach((b) => b.addEventListener("click", () => goStep(+b.dataset.step)));
$("btnAnalyse").addEventListener("click", () => run("ANALYSE", "Analyse ce formulaire et explique-le-moi.", "Explique-moi ce formulaire"));
$("btnVerify").addEventListener("click", () => run("VERIFIER", "Vérifie mes réponses avant l'envoi.", "Vérifie mes réponses avant l'envoi"));
$("btnFill").addEventListener("click", fillWithDocuments);
$("btnTranslate").addEventListener("click", translatePage);

$("form").addEventListener("submit", (e) => { e.preventDefault(); askQuestion(); });
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); askQuestion(); }
});
$("input").addEventListener("input", autoGrow);
function autoGrow() { const t = $("input"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 120) + "px"; }

// Champs cliquables dans les réponses → aller au champ dans la page
chat.addEventListener("click", (e) => {
  const b = e.target.closest(".goto");
  if (b) gotoField(b.dataset.id);
});

// ---------- Étapes ----------
function goStep(n) {
  document.querySelectorAll(".step").forEach((b) => {
    const s = +b.dataset.step;
    b.classList.toggle("active", s === n);
    b.classList.toggle("done", done.has(s));
    b.setAttribute("aria-current", s === n ? "step" : "false");
  });
  document.querySelectorAll(".bar").forEach((bar, i) => bar.classList.toggle("done", done.has(i + 1)));
  document.querySelectorAll(".panel").forEach((p) => (p.hidden = +p.dataset.panel !== n));
}
function completeStep(n) { done.add(n); goStep(Math.min(n + 1, 3)); }

// ---------- Documents (glisser-déposer + aperçus) ----------
const drop = $("drop");
drop.addEventListener("click", () => $("files").click());
drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("files").click(); } });
["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
drop.addEventListener("dragleave", (e) => { if (!drop.contains(e.relatedTarget)) drop.classList.remove("over"); });
drop.addEventListener("drop", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => { e.preventDefault(); addFiles(e.dataTransfer.files); });
$("files").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });

async function addFiles(list) {
  const all = [...list];
  const ok = all.filter((f) => f.type.startsWith("image/") || f.type === "application/pdf");
  const read = await Promise.all(ok.map(readFileAsBase64));
  for (const f of read) if (!files.some((x) => x.name === f.name)) files.push(f);
  renderFiles();
  const refused = all.length - ok.length;
  const mb = files.reduce((n, f) => n + f.data.length * 0.75, 0) / 1e6;
  if (refused) setStatus(`${refused} fichier(s) ignoré(s) : seulement des photos ou des PDF.`, "warn");
  else if (mb > MAX_UPLOAD_MB) setStatus(`Documents trop lourds (${mb.toFixed(1)} Mo) : retire-en ou prends des photos plus légères (max ${MAX_UPLOAD_MB} Mo).`, "warn");
  else if (ok.length) setStatus(`${files.length} document(s) prêt(s).`, "ok");
}
function renderFiles() {
  const box = $("fileList");
  box.innerHTML = "";
  files.forEach((f, i) => {
    const d = document.createElement("div");
    d.className = "thumb";
    const img = document.createElement("div");
    img.className = "img";
    if (f.mimeType.startsWith("image/")) img.style.backgroundImage = `url(data:${f.mimeType};base64,${f.data})`;
    else img.textContent = "📄";
    const name = document.createElement("div");
    name.className = "name"; name.textContent = f.name; name.title = f.name;
    const rm = document.createElement("button");
    rm.className = "rm"; rm.textContent = "×"; rm.title = "Retirer"; rm.type = "button";
    rm.setAttribute("aria-label", `Retirer ${f.name}`);
    rm.onclick = () => { files.splice(i, 1); renderFiles(); };
    d.append(img, name, rm);
    box.appendChild(d);
  });
}
function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ name: file.name, mimeType: file.type || "application/octet-stream", data: String(r.result).split(",")[1] });
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// ---------- Statut ----------
async function refreshStatus() {
  try {
    const r = await fetch(`${settings.backendUrl}/list-apps`);
    const apps = await r.json();
    const ok = apps.includes(settings.appName);
    setStatus(ok ? "Agent connecté · Gemini sur Vertex AI" : `App « ${settings.appName} » introuvable : ${apps.join(", ")}`, ok ? "ok" : "err");
  } catch {
    setStatus(`Agent injoignable (${settings.backendUrl}) : lance « adk api_server »`, "err");
  }
}

// ---------- Fonctions injectées dans la page (doivent être autonomes) ----------
function extractForm() {
  const clean = (s) => (s || "").replace(/\s+/g, " ").replace(/\*/g, "").trim();
  const labelOf = (el) => {
    if (el.labels && el.labels.length) return clean(el.labels[0].textContent);
    if (el.getAttribute("aria-label")) return clean(el.getAttribute("aria-label"));
    const by = el.getAttribute("aria-labelledby");
    if (by) return clean(by.split(" ").map((id) => document.getElementById(id)?.textContent).join(" "));
    if (el.placeholder) return clean(el.placeholder);
    const prev = el.closest("div,td,li,p")?.querySelector("label,span,strong");
    return clean(prev?.textContent || el.name || el.id);
  };
  const skip = ["hidden", "submit", "button", "reset", "image", "file", "password"];
  const els = [...document.querySelectorAll("input, select, textarea")].filter((e) => !skip.includes(e.type) && !e.disabled);
  const seenRadio = new Set();
  const fields = [];
  // Ids stables : on reprend après le plus grand id déjà posé (évite les collisions si la page ajoute des champs)
  let next = Math.max(-1, ...[...document.querySelectorAll("[data-passerelle-id]")].map((e) => parseInt(e.dataset.passerelleId.slice(1), 10) || 0)) + 1;
  els.forEach((el) => {
    if (!el.dataset.passerelleId) el.dataset.passerelleId = "f" + next++;
    const section = clean(el.closest("fieldset")?.querySelector("legend")?.textContent || "");
    if (el.type === "radio") {
      if (el.name && seenRadio.has(el.name)) return;
      if (el.name) seenRadio.add(el.name);
      const group = el.name ? [...document.querySelectorAll(`input[type=radio][name="${CSS.escape(el.name)}"]`)] : [el];
      group.forEach((g) => (g.dataset.passerelleId = el.dataset.passerelleId));
      const groupLabel = clean(el.closest("div")?.parentElement?.querySelector("label")?.textContent || el.name);
      fields.push({
        id: el.dataset.passerelleId, name: el.name, label: groupLabel, type: "radio", section,
        required: group.some((g) => g.required),
        options: group.map((g) => ({ value: g.value, text: clean(g.labels?.[0]?.textContent || g.value) })),
        value: group.find((g) => g.checked)?.value || "",
      });
      return;
    }
    const f = { id: el.dataset.passerelleId, name: el.name || el.id, label: labelOf(el), type: el.tagName === "SELECT" ? "select" : el.type || "text", section, required: el.required };
    if (el.tagName === "SELECT") {
      f.options = [...el.options].filter((o) => o.value).map((o) => ({ value: o.value, text: clean(o.textContent) }));
      f.value = el.value;
    } else if (el.type === "checkbox") {
      f.value = el.checked;
    } else {
      f.value = el.value;
    }
    fields.push(f);
  });
  const intro = clean(document.querySelector("main, article, form, body")?.innerText || "").slice(0, 1500);
  return { title: document.title, url: location.href, intro, fields };
}

function fillForm(fills) {
  const colors = { high: "#16a34a", low: "#d97706" };
  document.querySelectorAll(".passerelle-badge").forEach((b) => b.remove());
  const results = [];
  for (const f of fills) {
    const els = [...document.querySelectorAll(`[data-passerelle-id="${f.id}"]`)];
    if (!els.length) { results.push({ id: f.id, ok: false }); continue; }
    const el = els[0];
    let val = String(f.value ?? "").trim();
    // Champ number : on garde seulement chiffres / point (« 25 000 $ » → « 25000 »)
    if (el.type === "number") val = val.replace(/,/g, ".").replace(/[^\d.]/g, "");
    const fire = (t) => { t.dispatchEvent(new Event("input", { bubbles: true })); t.dispatchEvent(new Event("change", { bubbles: true })); };
    let ok = true;
    try {
      if (el.type === "radio") {
        const norm = (s) => s.toLowerCase().trim();
        const target = val && (els.find((r) => norm(r.value) === norm(val)) || els.find((r) => norm(r.labels?.[0]?.textContent || "").includes(norm(val))));
        if (target) { target.checked = true; fire(target); } else ok = false;
      } else if (el.type === "checkbox") {
        continue; // jamais de case cochée automatiquement (déclarations, consentements)
      } else if (el.tagName === "SELECT") {
        const norm = (s) => s.toLowerCase().trim();
        const opt = val && ([...el.options].find((o) => o.value && norm(o.value) === norm(val)) || [...el.options].find((o) => o.value && norm(o.textContent).includes(norm(val))));
        if (opt) { el.value = opt.value; fire(el); } else ok = false;
      } else {
        // Setter natif : fonctionne aussi avec les sites React/Vue
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(el, val);
        fire(el);
        // Le navigateur vide la valeur si elle est invalide (date, number…) : on le signale au lieu de dire « rempli »
        if (val && el.value === "") ok = false;
      }
    } catch { ok = false; }
    const box = el.type === "radio" ? el.closest("div") : el;
    if (ok && box) {
      const c = colors[f.confidence] || colors.low;
      box.style.outline = `3px solid ${c}`;
      box.style.outlineOffset = "2px";
      box.style.transition = "outline-color .3s";
      // Petit badge sous le champ : d'où vient l'info
      const badge = document.createElement("div");
      badge.className = "passerelle-badge";
      badge.textContent = `${f.confidence === "high" ? "✓" : "⚠"} Passerelle${f.source ? " · lu sur " + f.source : ""}${f.note ? " · " + f.note : ""}`;
      badge.style.cssText = `font:600 11px/1.3 system-ui,sans-serif;color:${c};margin-top:4px;`;
      box.insertAdjacentElement("afterend", badge);
    }
    results.push({ id: f.id, ok });
  }
  return results;
}

function flashField(id) {
  const el = document.querySelector(`[data-passerelle-id="${id}"]`);
  if (!el) return false;
  const box = el.type === "radio" ? el.closest("div") : el;
  box.scrollIntoView({ behavior: "smooth", block: "center" });
  if (el.type !== "radio") el.focus({ preventScroll: true });
  const prev = box.style.boxShadow;
  box.style.transition = "box-shadow .25s";
  let n = 0;
  const t = setInterval(() => {
    box.style.boxShadow = n % 2 ? prev : "0 0 0 6px rgba(15,118,110,.45)";
    if (++n > 5) { clearInterval(t); box.style.boxShadow = prev; }
  }, 280);
  return true;
}

// Injectée dans la page : ajoute la traduction sous chaque champ (fonction de Raph, couleurs alignées sur Passerelle)
function annotateForm(items) {
  document.querySelectorAll(".passerelle-hint").forEach((n) => n.remove());
  let n = 0;
  for (const it of items) {
    const el = document.querySelector(`[data-passerelle-id="${it.id}"]`);
    if (!el) continue;
    const anchor = el.type === "radio" ? el.closest("div") : el;
    const d = document.createElement("div");
    d.className = "passerelle-hint";
    d.dir = "auto";
    d.style.cssText = "margin-top:4px;padding:4px 8px;background:#e0f2ef;border-inline-start:3px solid #0f766e;font-size:13px;color:#0b4f4a;border-radius:4px";
    const b = document.createElement("b"); b.textContent = it.label;
    const s = document.createElement("span"); s.textContent = it.hint ? " : " + it.hint : "";
    d.append(b, s);
    anchor.insertAdjacentElement("afterend", d);
    n++;
  }
  return n;
}

function clearPage() {
  document.querySelectorAll(".passerelle-badge, .passerelle-hint").forEach((n) => n.remove());
  document.querySelectorAll("[data-passerelle-id]").forEach((el) => {
    const box = el.type === "radio" ? el.closest("div") : el;
    if (box) { box.style.outline = ""; box.style.outlineOffset = ""; box.style.boxShadow = ""; }
  });
}

// ---------- Accès à l'onglet actif ----------
async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:/.test(tab.url || "")) {
    const hint = /^file:/.test(tab?.url || "") ? " Pour la démo : lance demo/serve.bat puis ouvre http://localhost:5500/caq-demo.html" : "";
    throw new Error("Ouvre d'abord la page du formulaire (http/https) dans l'onglet actif." + hint);
  }
  return tab;
}
async function getForm() {
  const tab = await activeTab();
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractForm });
  const form = res?.result;
  if (!form?.fields?.length) throw new Error("Aucun formulaire détecté sur cette page.");
  return (lastForm = form);
}
async function gotoField(id) {
  try {
    const tab = await activeTab();
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: flashField, args: [id] });
  } catch (e) { setStatus(e.message, "err"); }
}

// ---------- Agent ADK ----------
async function ensureAdkSession() {
  if (adkSessionId) return adkSessionId;
  const id = crypto.randomUUID();
  const r = await fetch(`${settings.backendUrl}/apps/${settings.appName}/users/${userId}/sessions/${id}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  if (!r.ok) throw new Error(`Création de session ADK échouée (${r.status})` +
    (r.status === 403 ? ` : relance l'agent avec  adk api_server --allow_origins "regex:chrome-extension://.*"` : "") +
    ".");
  return (adkSessionId = id);
}

async function callAgent(text, attachments = []) {
  const ctrl = (currentCtrl = new AbortController());
  const timer = setTimeout(() => { ctrl.timedOut = true; ctrl.abort(); }, TIMEOUT_MS);
  try { return await callAgentRaw(text, attachments, ctrl.signal); }
  catch (e) { if (ctrl.timedOut) e.timedOut = true; throw e; }
  finally { clearTimeout(timer); if (currentCtrl === ctrl) currentCtrl = null; }
}
async function callAgentRaw(text, attachments, signal) {
  const sessionId = await ensureAdkSession();
  const parts = [{ text }, ...attachments.map((f) => ({ inline_data: { mime_type: f.mimeType, data: f.data } }))];
  const r = await fetch(`${settings.backendUrl}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_name: settings.appName, user_id: userId, session_id: sessionId, new_message: { role: "user", parts } }),
    signal,
  });
  if (!r.ok) { const err = new Error((await r.text()).slice(0, 300)); err.status = r.status; throw err; }
  const events = await r.json();
  let out = "";
  const web = [];
  for (const ev of events) {
    const t = (ev.content?.parts || []).map((p) => p.text || "").join("");
    if (t && (ev.author || "") !== "user") out = t;
    const gm = ev.groundingMetadata || ev.grounding_metadata;
    for (const c of gm?.groundingChunks || gm?.grounding_chunks || []) if (c.web) web.push(c.web);
  }
  return { text: out, web };
}

function buildMessage(mode, request, form) {
  return `[MODE: ${mode}]\n[LANGUE: ${$("lang").value}]\n\nFORMULAIRE (${form.title} — ${form.url}) :\n` +
    `Texte d'introduction : ${form.intro}\n\nChamps :\n${JSON.stringify(form.fields)}\n\nDEMANDE : ${request}`;
}

// ---------- Actions ----------
// Une seule action à la fois (boutons ET clavier)
function guard() {
  if (!isBusy) return false;
  setStatus("Patiente : je termine la réponse en cours (ou clique sur Annuler).", "warn");
  return true;
}

async function run(mode, request, label) {
  if (guard()) return;
  addMsg("user", label);
  const t = thinking(mode);
  busy(true);
  try {
    const form = await getForm();
    setStatus(`${form.fields.length} champs détectés`, "ok");
    const { text, web } = await callAgent(buildMessage(mode, request, form));
    render(t.done(), text, web);
    completeStep(mode === "ANALYSE" ? 1 : 3);
    refreshStatus();
  } catch (e) { showError(t.done(), e, () => run(mode, request, label)); } finally { busy(false); }
}

async function askQuestion(retryQ) {
  if (guard()) return;
  const q = retryQ || $("input").value.trim();
  if (!q) { $("input").focus(); return; }
  if (!retryQ) { $("input").value = ""; autoGrow(); }
  addMsg("user", q);
  const t = thinking("QUESTION");
  busy(true);
  try {
    let msg;
    try { msg = buildMessage("QUESTION", q, await getForm()); }
    catch { msg = `[MODE: QUESTION]\n[LANGUE: ${$("lang").value}]\n\nDEMANDE : ${q}`; }
    const { text, web } = await callAgent(msg);
    render(t.done(), text, web);
    refreshStatus();
  } catch (e) { showError(t.done(), e, () => askQuestion(q)); } finally { busy(false); }
}

async function fillWithDocuments() {
  if (guard()) return;
  const extra = $("extra").value.trim();
  if (!files.length && !extra) {
    setStatus("Ajoute au moins un document (ou des infos en texte).", "err");
    drop.classList.add("over"); setTimeout(() => drop.classList.remove("over"), 900);
    return;
  }
  addMsg("user", `Remplis avec : ${files.map((f) => f.name).join(", ") || "mes infos en texte"}`);
  const t = thinking("REMPLIR");
  busy(true);
  try {
    const form = await getForm();
    const request = "Remplis le formulaire à partir des documents joints." + (extra ? `\nInfos supplémentaires de la personne : ${extra}` : "");
    const { text } = await callAgent(buildMessage("REMPLIR", request, form), files);
    const data = parseJson(text);
    if (!data?.fills) throw new Error("Réponse inattendue de l'agent :\n" + text.slice(0, 500));

    const tab = await activeTab();
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: fillForm, args: [data.fills] });
    const results = res?.result || [];
    const okCount = results.filter((r) => r.ok).length;
    const failed = new Set(results.filter((r) => !r.ok).map((r) => r.id));

    const labelOf = (id) => form.fields.find((f) => f.id === id)?.label || id;
    const icon = (f) => (failed.has(f.id) ? "🔴" : f.confidence === "high" ? "🟢" : "🟠");
    // Les champs à vérifier d'abord : c'est ce que la personne doit regarder
    const order = (f) => (failed.has(f.id) ? 0 : f.confidence === "high" ? 2 : 1);
    const lines = [...data.fills].sort((a, b) => order(a) - order(b))
      .map((f) => `${icon(f)} **${labelOf(f.id)}** : ${f.value}${f.note ? ` (${f.note})` : ""}${failed.has(f.id) ? " ⇒ non saisi, à faire à la main" : ""}`);
    let md = `${data.summary || ""}\n\n${lines.join("\n")}`;
    const missingIds = form.fields.filter((f) => (data.missing || []).includes(f.label));
    if (data.missing?.length) md += `\n\n### À compléter toi-même\n${data.missing.map((m) => `• **${m}**`).join("\n")}`;
    const bubble = t.done();
    render(bubble, md);
    bubble.insertAdjacentHTML("beforeend",
      `<div class="legend"><span class="dot" style="background:#16a34a"></span>sûr<span class="dot" style="background:#d97706"></span>à vérifier<span class="dot" style="background:#dc2626"></span>non saisi</div>`);
    setStatus(`${okCount}/${data.fills.length} champs remplis${missingIds.length ? `, ${data.missing.length} à compléter` : ""}. Relis avant d'envoyer !`, "ok");
    completeStep(2);
  } catch (e) { showError(t.done(), e, fillWithDocuments); } finally { busy(false); }
}

async function translatePage() {
  if (guard()) return;
  // Traduire vers le français n'a pas de sens : on guide vers le choix de langue
  if ($("lang").value === "français") {
    setStatus("Choisis d'abord ta langue en haut 🌐, puis clique à nouveau sur Traduire.", "warn");
    const sel = $("lang");
    sel.focus();
    sel.parentElement.classList.add("pulse");
    setTimeout(() => sel.parentElement.classList.remove("pulse"), 1600);
    return;
  }
  addMsg("user", `Traduis les champs sur la page (${$("lang").value})`);
  const t = thinking("TRADUIRE");
  busy(true);
  try {
    const form = await getForm();
    const { text } = await callAgent(buildMessage("TRADUIRE", "Traduis chaque champ du formulaire.", form));
    const data = parseJson(text);
    if (!data?.labels) throw new Error("Réponse inattendue :\n" + text.slice(0, 400));
    const tab = await activeTab();
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: annotateForm, args: [data.labels] });
    const n = res?.result || 0;
    render(t.done(), `✓ **${n} champs traduits** directement sur la page, avec une aide sous chacun.`);
    setStatus(`${n} champs traduits`, "ok");
  } catch (e) { showError(t.done(), e, translatePage); } finally { busy(false); }
}

function explainSelection(sel) {
  chrome.storage.session.remove("pendingSelection");
  $("input").value = `Explique-moi simplement ce passage : « ${sel.text} »`;
  askQuestion();
}

function parseJson(text) {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

// ---------- UI ----------
function welcome() {
  const d = addMsg("bot", "");
  d.classList.add("welcome");
  d.innerHTML = "Bonjour 👋 Je suis <b>Passerelle</b>. Je t'aide à <b>comprendre</b>, <b>remplir</b> et <b>vérifier</b> ce formulaire, étape par étape.\n\nChoisis ta langue en haut à droite 🌐, puis commence par l'étape 1.";
}
function addMsg(role, text) {
  const d = document.createElement("div");
  d.className = `msg ${role}`;
  d.dir = "auto";
  d.textContent = text;
  chat.appendChild(d);
  scrollToMsg(d);
  return d;
}
// Réponse longue : on montre son DÉBUT (sinon on arrive à la fin de l'explication)
function scrollToMsg(el) {
  const top = el.offsetTop - chat.offsetTop - 8;
  chat.scrollTop = el.offsetHeight > chat.clientHeight ? top : chat.scrollHeight;
}
// Bulle « l'agent réfléchit » avec messages qui défilent ; done() la vide et renvoie la bulle
function thinking(mode) {
  const d = addMsg("bot", "");
  const msgs = THINKING[mode] || THINKING.QUESTION;
  d.setAttribute("aria-busy", "true");
  d.innerHTML = `<div class="thinking"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="tt"></span><button type="button" class="cancel">Annuler</button></div>`;
  d.querySelector(".cancel").onclick = () => currentCtrl?.abort();
  const tt = d.querySelector(".tt");
  let i = 0;
  tt.textContent = msgs[0];
  const timer = setInterval(() => { i = Math.min(i + 1, msgs.length - 1); tt.textContent = msgs[i]; }, 1300);
  return { done() { clearInterval(timer); d.removeAttribute("aria-busy"); d.innerHTML = ""; return d; } };
}
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
// Retrouve le champ du formulaire correspondant à un texte en gras (« Date d'expiration du passeport » → Date d'expiration)
function fieldFor(text) {
  if (!lastForm) return null;
  const norm = (s) => s.toLowerCase().replace(/&#39;|’/g, "'").replace(/\s+/g, " ").trim();
  const t = norm(text);
  if (t.length < 4) return null;
  let best = null;
  for (const f of lastForm.fields) {
    const l = norm(f.label || "");
    if (l.length < 4 || l.length > 80) continue;
    if ((t.includes(l) || l.includes(t)) && (!best || l.length > norm(best.label).length)) best = f;
  }
  return best;
}
// Mini-Markdown : titres, gras (→ champ cliquable si possible), listes, liens
function render(el, text, web = []) {
  let html = escapeHtml(text || "(réponse vide)");
  html = html
    .replace(/^#{1,4}\s*(.+)$/gm, "<h3>$1</h3>")
    .replace(/\*\*(.+?)\*\*/g, (m, inner) => {
      const f = fieldFor(inner);
      return f ? `<button class="goto" data-id="${f.id}" title="Aller au champ">${inner}</button>` : `<strong>${inner}</strong>`;
    })
    .replace(/^\s*[-*]\s+/gm, "• ")
    .replace(/(https?:\/\/[^\s)<]+?)([.,;:!?»]*)(?=[\s)<]|$)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>$2')
    .replace(/<\/h3>\n/g, "</h3>");
  if (web.length) {
    const uniq = [...new Map(web.map((w) => [w.uri, w])).values()];
    html += `<div class="sources">Sources : ${uniq.map((w) => `<a href="${escapeHtml(w.uri)}" target="_blank">${escapeHtml(w.title || w.uri)}</a>`).join(" · ")}</div>`;
  }
  el.innerHTML = html;
  scrollToMsg(el);
}
// Traduit une erreur technique en message utile + quoi faire
function friendly(e) {
  if (e.name === "AbortError") return e.timedOut
    ? { msg: "L'IA met trop de temps à répondre.", fix: "Réessaie ; avec des documents, essaie avec moins de fichiers ou des photos plus légères." }
    : { msg: "Demande annulée.", fix: "" };
  if (e instanceof TypeError && /fetch/i.test(e.message)) return { msg: "Je n'arrive pas à joindre l'agent.", fix: `Vérifie que « adk api_server » tourne (${settings.backendUrl}).` };
  if (e.status === 429) return { msg: "Trop de demandes en peu de temps (quota).", fix: "Attends quelques secondes puis réessaie." };
  if (e.status === 401 || e.status === 403) return { msg: "Accès refusé par le service d'IA.", fix: "Vérifie la clé et le projet dans le fichier .env de l'agent.", detail: e.message };
  if (e.status >= 500) return { msg: "L'IA n'a pas pu répondre.", fix: "Souvent : clé manquante dans .env, nom de modèle invalide ou quota. Regarde la console de « adk api_server ».", detail: e.message };
  return { msg: e.message || String(e), fix: "" };
}
function showError(bubble, e, retry) {
  const f = friendly(e);
  const cancelled = e.name === "AbortError" && !e.timedOut;
  bubble.classList.add(cancelled ? "muted-msg" : "err");
  bubble.textContent = "";
  const p = document.createElement("div");
  p.textContent = (cancelled ? "" : "⚠ ") + f.msg + (f.fix ? "\n" + f.fix : "");
  bubble.append(p);
  if (f.detail) {
    const det = document.createElement("details");
    det.className = "errdetail";
    const sum = document.createElement("summary"); sum.textContent = "Détails techniques";
    const code = document.createElement("code"); code.textContent = f.detail;
    det.append(sum, code); bubble.append(det);
  }
  if (retry) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "retry"; b.textContent = "↻ Réessayer";
    b.onclick = () => { b.remove(); retry(); };
    bubble.append(b);
  }
  setStatus(f.msg, cancelled ? "" : "err");
}
function setStatus(msg, state = "") {
  $("statusText").textContent = msg;
  $("status").className = `status ${state}`;
}
function busy(b) { isBusy = b; ["send", "btnAnalyse", "btnTranslate", "btnFill", "btnVerify"].forEach((id) => ($(id).disabled = b)); }

const UI = {
  "English": {
    "Ton copilote pour les démarches": "Your guide for paperwork",
    "Comprendre": "Understand", "Remplir": "Fill in", "Vérifier": "Check",
    "Je lis le formulaire ouvert et je t'explique, en mots simples, à quoi il sert, les étapes et les documents à préparer.":
      "I read the open form and explain, in simple words, what it's for, the steps and the documents to prepare.",
    "Expliquer ce formulaire": "Explain this form",
    "Traduire les champs sur la page": "Translate the fields on the page",
    "Mes documents (photos / PDF)": "My documents (photos / PDF)",
    "Remplir avec mes documents": "Fill in with my documents",
    "Vérifier avant d'envoyer": "Check before sending",
    "Pose une question sur le formulaire…": "Ask a question about the form…",
    "Infos en plus (optionnel) : courriel, téléphone, adresse…": "Extra info (optional): email, phone, address…",
    "Envoyer": "Send", "Nouvelle session": "New session", "Recommencer": "Start over",
    "Réglages": "Settings", "Langue": "Language",
  },
  "العربية (arabe)": {
    "Ton copilote pour les démarches": "رفيقك في الإجراءات الإدارية",
    "Comprendre": "فهم", "Remplir": "تعبئة", "Vérifier": "تحقق",
    "Je lis le formulaire ouvert et je t'explique, en mots simples, à quoi il sert, les étapes et les documents à préparer.":
      "أقرأ الاستمارة المفتوحة وأشرح لك بكلمات بسيطة الغرض منها والخطوات والوثائق التي يجب تحضيرها.",
    "Expliquer ce formulaire": "اشرح هذه الاستمارة",
    "Traduire les champs sur la page": "ترجم الحقول في الصفحة",
    "Mes documents (photos / PDF)": "وثائقي (صور / PDF)",
    "Remplir avec mes documents": "املأ باستخدام وثائقي",
    "Vérifier avant d'envoyer": "تحقق قبل الإرسال",
    "Pose une question sur le formulaire…": "اطرح سؤالاً عن الاستمارة…",
    "Infos en plus (optionnel) : courriel, téléphone, adresse…": "معلومات إضافية (اختياري): البريد الإلكتروني، الهاتف، العنوان…",
    "Envoyer": "إرسال", "Nouvelle session": "جلسة جديدة", "Recommencer": "إعادة البدء",
    "Réglages": "الإعدادات", "Langue": "اللغة",
  },
  "español": {
    "Ton copilote pour les démarches": "Tu copiloto para los trámites",
    "Comprendre": "Comprender", "Remplir": "Rellenar", "Vérifier": "Verificar",
    "Je lis le formulaire ouvert et je t'explique, en mots simples, à quoi il sert, les étapes et les documents à préparer.":
      "Leo el formulario abierto y te explico, con palabras sencillas, para qué sirve, los pasos y los documentos que debes preparar.",
    "Expliquer ce formulaire": "Explicar este formulario",
    "Traduire les champs sur la page": "Traducir los campos en la página",
    "Mes documents (photos / PDF)": "Mis documentos (fotos / PDF)",
    "Remplir avec mes documents": "Rellenar con mis documentos",
    "Vérifier avant d'envoyer": "Verificar antes de enviar",
    "Pose une question sur le formulaire…": "Haz una pregunta sobre el formulario…",
    "Infos en plus (optionnel) : courriel, téléphone, adresse…": "Información adicional (opcional): correo, teléfono, dirección…",
    "Envoyer": "Enviar", "Nouvelle session": "Nueva sesión", "Recommencer": "Reiniciar",
    "Réglages": "Ajustes", "Langue": "Idioma",
  },
};
const normUI = (s) => s.replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
const UI_NORM = Object.fromEntries(Object.entries(UI).map(([l, d]) =>
  [l, Object.fromEntries(Object.entries(d).map(([k, v]) => [normUI(k), v]))]));
const uiOriginals = new Map();

function translateUI() {
  const dict = UI_NORM[$("lang").value] || {};
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    const p = n.parentElement;
    if (!p || p.closest(".msg, #chat, script, style, option")) continue; // ne touche pas aux réponses de l'IA
    if (!uiOriginals.has(n)) uiOriginals.set(n, n.nodeValue);
    const orig = uiOriginals.get(n);
    const key = normUI(orig);
    if (!key) continue;
    const core = key.replace(/^[^\p{L}\d]+/u, ""); // ignore un emoji au début (🌍…)
    const tr = dict[key] || dict[core];
    n.nodeValue = tr ? orig.replace(orig.trim(), dict[key] ? tr : key.slice(0, key.length - core.length) + tr) : orig;
  }
  document.querySelectorAll("[placeholder]").forEach((el) => {
    if (!el.dataset.phFr) el.dataset.phFr = el.placeholder;
    el.placeholder = dict[normUI(el.dataset.phFr)] || el.dataset.phFr;
  });
}
$("lang").addEventListener("change", translateUI);
translateUI();

const WELCOME = {
  "English": `Hello 👋 I'm <strong>{APP}</strong>. I help you <strong>understand</strong>, <strong>fill in</strong> and <strong>check</strong> this form, step by step.<br><br>Choose your language at the top right 🌐, then start with step 1.`,
  "العربية (arabe)": `مرحباً 👋 أنا <strong>{APP}</strong>. أساعدك على <strong>فهم</strong> هذه الاستمارة و<strong>تعبئتها</strong> و<strong>التحقق</strong> منها، خطوة بخطوة.<br><br>اختر لغتك في الأعلى 🌐، ثم ابدأ بالخطوة 1.`,
  "español": `Hola 👋 Soy <strong>{APP}</strong>. Te ayudo a <strong>comprender</strong>, <strong>rellenar</strong> y <strong>verificar</strong> este formulario, paso a paso.<br><br>Elige tu idioma arriba a la derecha 🌐 y empieza por el paso 1.`,
};
let welcomeEl = null, welcomeFr = "";

function translateWelcome() {
  if (!welcomeEl || !welcomeEl.isConnected) {
    welcomeEl = [...document.querySelectorAll(".msg, #chat > *")].find((m) => m.textContent.includes("Je suis"));
    if (!welcomeEl) return;
    welcomeFr = welcomeEl.innerHTML;
  }
  const app = /PaperGuide/.test(welcomeFr) ? "PaperGuide" : "Passerelle";
  const tr = WELCOME[$("lang").value];
  welcomeEl.innerHTML = tr ? tr.replaceAll("{APP}", app) : welcomeFr;
  welcomeEl.dir = "auto";
}
$("lang").addEventListener("change", translateWelcome);
translateWelcome();

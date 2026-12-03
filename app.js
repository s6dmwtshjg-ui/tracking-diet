"use strict";
const APP_VERSION = "1.4";
/* ============================================================
   Macro : suivi calories & macros, PWA personnelle
   Données stockées uniquement sur l'appareil (localStorage).
   ============================================================ */

// ---------- Stockage ----------
const KEY = "macro_v1";
const DEFAULT = {
  profile: {
    sex: "m", age: 30, height: 175, weight: 75, bodyfat: null,
    work: "1.2", mode: "auto", goal: "fat_loss",
    targetWeight: null, targetBf: null, weeks: null, startDate: null,
    manual: { kcal: 2000, p: 150, c: 200, f: 65, addActivity: false },
    activityPct: 75, adjust: 0, typicalSteps: 7000,
  },
  settings: { geminiKey: "", model: "", models: [] },
  foods: {}, favorites: [], recent: [],
  days: {}, body: [], chat: [],
};
let S = load();
function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (raw) return deepMerge(structuredClone(DEFAULT), raw);
  } catch (e) {}
  return structuredClone(DEFAULT);
}
function deepMerge(a, b) {
  for (const k in b) {
    if (b[k] && typeof b[k] === "object" && !Array.isArray(b[k]) && a[k] && typeof a[k] === "object" && !Array.isArray(a[k])) deepMerge(a[k], b[k]);
    else a[k] = b[k];
  }
  return a;
}
function save() { localStorage.setItem(KEY, JSON.stringify(S)); }

// ---------- Utilitaires ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const r0 = (x) => Math.round(x || 0);
const r1 = (x) => Math.round((x || 0) * 10) / 10;
const fmt = (x) => r0(x).toLocaleString("fr-FR");
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
// Lit un nombre saisi en acceptant la virgule française (« 18,5 »)
const pf = (v) => parseFloat(String(v ?? "").replace(/\s/g, "").replace(",", "."));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
function dkey(d = new Date()) {
  const z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}
function parseKey(k) { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); }
function addDays(k, n) { const d = parseKey(k); d.setDate(d.getDate() + n); return dkey(d); }
function dayLabel(k) {
  const t = dkey();
  if (k === t) return "Aujourd'hui";
  if (k === addDays(t, -1)) return "Hier";
  return parseKey(k).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
}
function toast(msg, ms = 2200) {
  const t = document.createElement("div");
  t.className = "toast"; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}
function day(k) {
  if (!S.days[k]) S.days[k] = { entries: [], steps: 0, workouts: [] };
  return S.days[k];
}
const MEALS = [["breakfast", "Petit-déjeuner"], ["lunch", "Déjeuner"], ["dinner", "Dîner"], ["snack", "Collations"]];
function defaultMeal() {
  const h = new Date().getHours();
  return h < 10.5 ? "breakfast" : h < 15 ? "lunch" : h < 18 ? "snack" : "dinner";
}

// ---------- Calculs nutritionnels ----------
const NUTR = ["kcal", "p", "c", "f", "sugar", "fiber", "salt", "satfat"];
function scale(per100, g) {
  const o = {};
  for (const k of NUTR) o[k] = ((per100[k] || 0) * g) / 100;
  return o;
}
function totals(k) {
  const t = { kcal: 0, p: 0, c: 0, f: 0, sugar: 0, fiber: 0, salt: 0, satfat: 0 };
  const d = S.days[k];
  if (!d) return t;
  for (const e of d.entries) for (const n of NUTR) t[n] += e[n] || 0;
  return t;
}
function weightAt(k) {
  const list = S.body.filter((b) => b.date <= k && b.weight).sort((a, b) => a.date.localeCompare(b.date));
  return list.length ? list[list.length - 1].weight : S.profile.weight;
}
function bfAt(k) {
  const list = S.body.filter((b) => b.date <= k && b.bodyfat).sort((a, b) => a.date.localeCompare(b.date));
  return list.length ? list[list.length - 1].bodyfat : S.profile.bodyfat;
}
function bmr(w, bf) {
  const p = S.profile;
  if (bf) return 370 + 21.6 * w * (1 - bf / 100); // Katch-McArdle
  return 10 * w + 6.25 * p.height - 5 * p.age + (p.sex === "m" ? 5 : -161); // Mifflin-St Jeor
}
// Calories des pas au-delà des ~2500 pas déjà comptés dans le métabolisme de base
function stepsKcal(steps, w) { return Math.max(0, (steps || 0) - 2500) * w * 0.0005; }

const SPORTS = {
  muscu: ["Musculation", 5.0], course: ["Course à pied", 9.8], velo: ["Vélo", 7.5], natation: ["Natation", 7.0],
  marche: ["Marche rapide", 4.3], hiit: ["HIIT / Cross-training", 8.0], collectif: ["Sport collectif", 7.0],
  raquette: ["Tennis / padel", 7.0], yoga: ["Yoga / mobilité", 2.5], combat: ["Sport de combat", 9.0], autre: ["Autre", 5.0],
};
// Calories nettes (au-delà du repos) : (MET - 1) × poids × heures
function sportKcal(type, minutes, w, intensity = 1) {
  const met = (SPORTS[type] || SPORTS.autre)[1] * intensity;
  return Math.max(0, (met - 1) * w * (minutes / 60));
}
function activityKcal(k) {
  const d = S.days[k]; const w = weightAt(k);
  if (!d) return { steps: 0, sport: 0, total: 0 };
  const steps = stepsKcal(d.steps, w);
  const sport = (d.workouts || []).reduce((a, x) => a + (x.kcal || 0), 0);
  return { steps, sport, total: steps + sport };
}

const GOALS = {
  fat_loss: "Perte de graisse", weight_loss: "Perte de poids", gain: "Prise de masse",
  recomp: "Recomposition", maintain: "Maintien",
};
function plan(k = dkey()) {
  const p = S.profile;
  const w = weightAt(k), bf = bfAt(k);
  const B = bmr(w, bf);
  const base = B * parseFloat(p.work || 1.2);
  const maint = base + stepsKcal(p.typicalSteps, w) + 150; // maintenance typique (pas habituels + un peu de sport)
  const res = { bmr: B, base, maint, delta: 0, weeks: null, recWeeks: null, rate: 0, targetWeight: w, warnings: [], protKg: 1.6, fatKg: 0.8 };
  const startW = p.weight;
  let kg = 0, recRate = 0, cap = 0;
  switch (p.goal) {
    case "weight_loss":
      res.targetWeight = p.targetWeight || startW - 5;
      kg = Math.max(0, w - res.targetWeight); recRate = 0.0075 * w; cap = -0.3 * maint;
      res.protKg = 1.6; res.fatKg = 0.8; break;
    case "fat_loss":
      if (bf && p.targetBf) res.targetWeight = (w * (1 - bf / 100)) / (1 - p.targetBf / 100);
      else res.targetWeight = p.targetWeight || startW - 4;
      kg = Math.max(0, w - res.targetWeight); recRate = 0.006 * w; cap = -0.25 * maint;
      res.protKg = 2.0; res.fatKg = 0.8; break;
    case "gain":
      res.targetWeight = p.targetWeight || startW + 3;
      kg = Math.max(0, res.targetWeight - w); recRate = 0.0035 * w; cap = 0.2 * maint;
      res.protKg = 1.8; res.fatKg = 1.0; break;
    case "recomp":
      res.targetWeight = w; res.delta = -0.05 * maint; res.protKg = 2.2; res.fatKg = 0.9;
      if (bf && p.targetBf && bf > p.targetBf) {
        const fatKg = w * (bf - p.targetBf) / 100; // graisse à « échanger »
        res.recWeeks = Math.ceil(fatKg / 0.12);
      } else res.recWeeks = 16;
      res.weeks = p.weeks || res.recWeeks;
      break;
    default:
      res.protKg = 1.6; res.fatKg = 0.9;
  }
  if (["weight_loss", "fat_loss", "gain"].includes(p.goal)) {
    res.recWeeks = kg > 0 ? Math.ceil(kg / recRate) : 0;
    // Semaines restantes depuis la date de départ
    let weeks = p.weeks || res.recWeeks;
    if (p.startDate && p.weeks) {
      const elapsed = (parseKey(k) - parseKey(p.startDate)) / 864e5 / 7;
      weeks = Math.max(1, p.weeks - elapsed);
    }
    res.weeks = Math.round(weeks);
    if (kg > 0 && weeks > 0) {
      let delta = (kg * 7700) / (weeks * 7);
      if (p.goal !== "gain") delta = -delta;
      res.rate = kg / weeks;
      if ((p.goal !== "gain" && delta < cap) || (p.goal === "gain" && delta > cap)) {
        res.warnings.push(`Rythme demandé trop rapide : écart limité à ${fmt(Math.abs(cap))} kcal/j. Il faudrait environ ${res.recWeeks} semaines.`);
        delta = cap;
        res.rate = Math.abs(cap) * 7 / 7700;
      }
      res.delta = delta;
      const pct = (res.rate / w) * 100;
      if (p.goal === "gain" && pct > 0.5) res.warnings.push("Au-delà de ~0,5 %/semaine, la prise de masse est surtout de la graisse.");
      if (p.goal !== "gain" && pct > 1) res.warnings.push("Perte > 1 % du poids/semaine : risque de perte musculaire.");
    }
  }
  return res;
}
function targets(k = dkey()) {
  const p = S.profile;
  const act = activityKcal(k);
  if (p.mode === "manual") {
    const m = p.manual;
    const extra = m.addActivity ? act.total * p.activityPct / 100 : 0;
    return { kcal: m.kcal + extra, p: m.p, c: m.c + extra / 4, f: m.f, fiber: 30, salt: 5, sugar: 50, act, extra, manual: true };
  }
  const w = weightAt(k), bf = bfAt(k);
  const pl = plan(k);
  const extra = act.total * p.activityPct / 100;
  let kcal = pl.base + extra + pl.delta + (p.adjust || 0);
  const floor = Math.max(p.sex === "m" ? 1500 : 1200, pl.bmr * 0.9);
  let floored = false;
  if (kcal < floor) { kcal = floor; floored = true; }
  const lbm = bf ? w * (1 - bf / 100) : null;
  const prot = lbm ? lbm * pl.protKg * 1.15 : w * pl.protKg;
  const fat = Math.max(w * pl.fatKg, (0.2 * kcal) / 9);
  const carbs = Math.max(50, (kcal - prot * 4 - fat * 9) / 4);
  return { kcal, p: prot, c: carbs, f: fat, fiber: p.sex === "m" ? 35 : 28, salt: 5, sugar: 50, act, extra, plan: pl, floored };
}

// ---------- Alertes santé (règles locales, sans IA) ----------
function lastDays(n, end = dkey()) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(addDays(end, -i));
  return out;
}
function alerts(k = dkey()) {
  const A = [];
  const t = totals(k), T = targets(k);
  const d = S.days[k];
  if (t.salt > 5) A.push(["bad", "🧂", `Sel : ${r1(t.salt)} g aujourd'hui (OMS : max 5 g/j).`]);
  else if (t.salt > 4) A.push(["warn", "🧂", `Sel : ${r1(t.salt)} g, proche de la limite de 5 g.`]);
  if (t.sugar > 50) A.push(["warn", "🍬", `Sucres : ${r0(t.sugar)} g aujourd'hui (repère : moins de 50 g).`]);
  if (t.kcal > 400 && t.satfat * 9 > 0.12 * t.kcal) A.push(["warn", "🧈", `Graisses saturées : ${r0(t.satfat * 9 / t.kcal * 100)} % des calories (repère : < 10-12 %).`]);
  if (t.kcal > T.kcal * 1.1) A.push(["warn", "🔥", `Objectif calorique dépassé de ${fmt(t.kcal - T.kcal)} kcal.`]);
  if (d) {
    const risky = new Map();
    for (const e of d.entries) for (const a of e.additives || []) if (RISKY_ADDITIVES[a] && RISKY_ADDITIVES[a][0] >= 2) risky.set(a, e.name);
    for (const [a, name] of risky) A.push(["bad", "⚠️", `${a.toUpperCase()} (${RISKY_ADDITIVES[a][1]}) dans « ${name} » : ${RISKY_ADDITIVES[a][2]}`]);
    const ultra = d.entries.filter((e) => e.nova === 4).reduce((a, e) => a + e.kcal, 0);
    if (t.kcal > 500 && ultra / t.kcal > 0.3) A.push(["warn", "🏭", `${r0(ultra / t.kcal * 100)} % des calories viennent d'aliments ultra-transformés (NOVA 4).`]);
  }
  // Tendances 7 jours
  const ds = lastDays(7, k).filter((x) => S.days[x] && S.days[x].entries.length >= 2);
  if (ds.length >= 4) {
    const avg = (f) => ds.reduce((a, x) => a + totals(x)[f], 0) / ds.length;
    const avgT = (f) => ds.reduce((a, x) => a + targets(x)[f], 0) / ds.length;
    if (avg("p") < 0.85 * avgT("p")) A.push(["info", "🥩", `Protéines : ${r0(avg("p"))} g/j en moyenne sur 7 jours pour un objectif de ${r0(avgT("p"))} g.`]);
    if (avg("fiber") < 22) A.push(["info", "🥦", `Fibres : ${r0(avg("fiber"))} g/j en moyenne (repère : 30 g). Pense légumineuses, légumes, fruits, céréales complètes.`]);
    if (avg("salt") > 6) A.push(["warn", "🧂", `Sel : ${r1(avg("salt"))} g/j en moyenne sur 7 jours.`]);
  }
  const fishWords = /saumon|thon|sardine|maquereau|cabillaud|poisson|truite|hareng|crevette|colin|merlu|anchois|bar |dorade|moule/i;
  const d14 = lastDays(14, k).filter((x) => S.days[x] && S.days[x].entries.length);
  if (d14.length >= 7) {
    const fish = d14.filter((x) => S.days[x].entries.some((e) => fishWords.test(e.name))).length;
    if (fish < 2) A.push(["info", "🐟", `Seulement ${fish} jour(s) avec du poisson sur 2 semaines : vise 2 portions/semaine dont 1 de poisson gras (oméga-3).`]);
  }
  return A;
}

// ---------- Open Food Facts ----------
const OFF_FIELDS = "code,product_name,product_name_fr,brands,nutriments,nutriscore_grade,nova_group,additives_tags,ecoscore_grade,serving_quantity,image_front_small_url,quantity";
function offToFood(p) {
  const n = p.nutriments || {};
  let kcal = n["energy-kcal_100g"];
  if (kcal == null && n["energy_100g"] != null) kcal = n["energy_100g"] / 4.184;
  return {
    id: "off_" + p.code, code: p.code,
    name: p.product_name_fr || p.product_name || "Produit sans nom",
    brand: (p.brands || "").split(",")[0],
    per100: {
      kcal: +kcal || 0, p: +n.proteins_100g || 0, c: +n.carbohydrates_100g || 0, f: +n.fat_100g || 0,
      sugar: +n.sugars_100g || 0, fiber: +n.fiber_100g || 0, salt: +n.salt_100g || 0, satfat: +n["saturated-fat_100g"] || 0,
    },
    serving: +p.serving_quantity || null,
    nutriscore: ["a", "b", "c", "d", "e"].includes(p.nutriscore_grade) ? p.nutriscore_grade : null,
    nova: +p.nova_group || null,
    additives: (p.additives_tags || []).map((a) => a.replace("en:", "")),
    image: p.image_front_small_url || null, source: "off", quantity: p.quantity || "",
    missing: kcal == null,
  };
}
async function offProduct(code) {
  const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`);
  if (!r.ok && r.status !== 404) throw new Error("Open Food Facts indisponible (" + r.status + ")");
  const j = await r.json();
  if (j.status !== 1 || !j.product) return null;
  return offToFood({ ...j.product, code });
}
// Recherche : le moteur d'OFF renvoie une liste légère, la fiche complète est chargée au toucher
function hitToFood(h) {
  const comp = [...(h.nutriscore_data?.components?.negative || []), ...(h.nutriscore_data?.components?.positive || [])];
  const val = (id) => { const c = comp.find((x) => x.id === id); return c ? +c.value || 0 : 0; };
  const kj = val("energy");
  return {
    id: "off_" + h.code, code: h.code,
    name: h.product_name_fr || h.product_name || "Produit sans nom",
    brand: String((Array.isArray(h.brands) ? h.brands[0] : (h.brands || "").split(",")[0]) || "").replace(/^[a-z]{2}:/, ""),
    per100: { kcal: kj / 4.184, p: val("proteins"), c: 0, f: 0, sugar: val("sugars"), fiber: val("fiber"), salt: val("salt"), satfat: val("saturated_fat") },
    nutriscore: ["a", "b", "c", "d", "e"].includes(h.nutriscore_grade) ? h.nutriscore_grade : null,
    nova: +h.nova_group || null, additives: [], image: null, source: "off", partial: true,
    quantity: h.quantity || "", noKcal: !kj,
  };
}
async function offSearch(q) {
  const r = await fetch(`https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=25&langs=fr&fields=code,product_name,product_name_fr,brands,nutriscore_grade,nova_group,nutriscore_data,quantity`);
  if (!r.ok) throw new Error("Recherche Open Food Facts indisponible (" + r.status + "), réessaie plus tard.");
  const j = await r.json();
  return (j.hits || []).filter((h) => h.code && (h.product_name_fr || h.product_name)).map(hitToFood);
}
async function openFood(id) {
  const f = getFood(id);
  if (f && f.partial) {
    const b = $("#res") || $("#addBody");
    if (b) b.insertAdjacentHTML("afterbegin", `<div class="center mb" id="ldg"><span class="spinner"></span></div>`);
    try {
      const full = await offProduct(f.code);
      if (full) { S.foods[id] = full; save(); }
    } catch (e) { toast(e.message); }
    const l = $("#ldg"); if (l) l.remove();
  }
  sheetFood(id);
}
const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
function localSearch(q) {
  const n = norm(q).split(/\s+/).filter(Boolean);
  const pool = [...BASE_FOODS, ...Object.values(S.foods).filter((f) => f.source !== "base")];
  const seen = new Set();
  return pool.filter((f) => {
    if (seen.has(f.id)) return false; seen.add(f.id);
    const s = norm(f.name + " " + (f.brand || ""));
    return n.every((w) => s.includes(w));
  }).slice(0, 15);
}
function getFood(id) { return S.foods[id] || BASE_FOODS.find((f) => f.id === id); }

// ---------- Santé d'un produit (façon Yuka) ----------
function healthInfo(f) {
  const out = { score: null, items: [] };
  const p = f.per100;
  const lvl = (v, lo, hi) => (v > hi ? "bad" : v > lo ? "warn" : "ok");
  out.items.push(["Sel", r1(p.salt) + " g", lvl(p.salt, 0.3, 1.5)]);
  out.items.push(["Sucres", r1(p.sugar) + " g", lvl(p.sugar, 5, 22.5)]);
  out.items.push(["Graisses saturées", r1(p.satfat) + " g", lvl(p.satfat, 1.5, 5)]);
  out.items.push(["Fibres", r1(p.fiber) + " g", p.fiber >= 3 ? "ok" : "warn"]);
  // Score inspiré de la méthode Yuka : 60 % Nutri-Score, 30 % additifs, 10 % transformation
  if (f.nutriscore) {
    const ns = { a: 60, b: 45, c: 30, d: 15, e: 0 }[f.nutriscore];
    const worst = Math.max(0, ...(f.additives || []).map((a) => (RISKY_ADDITIVES[a] || [0])[0]));
    const add = [30, 20, 10, 0][worst];
    const nova = f.nova === 4 ? 0 : f.nova === 3 || !f.nova ? 5 : 10;
    let s = ns + add + nova;
    if (worst === 3) s = Math.min(s, 49);
    out.score = s;
  }
  out.risky = (f.additives || []).filter((a) => RISKY_ADDITIVES[a]).map((a) => [a, ...RISKY_ADDITIVES[a]]);
  return out;
}
const scoreColor = (s) => (s >= 75 ? "#038141" : s >= 50 ? "#85bb2f" : s >= 25 ? "#ee8100" : "#e63e11");
const scoreLabel = (s) => (s >= 75 ? "Excellent" : s >= 50 ? "Bon" : s >= 25 ? "Médiocre" : "Mauvais");

// ---------- IA (Google Gemini, offre gratuite) ----------
const GEM = "https://generativelanguage.googleapis.com/v1beta";
async function listModels(key) {
  // La clé passe dans l'en-tête x-goog-api-key : compatible anciennes (AIza…) et nouvelles (AQ.…) clés
  const r = await fetch(`${GEM}/models?pageSize=200`, { headers: { "x-goog-api-key": key } });
  if (!r.ok) throw new Error([400, 401, 403].includes(r.status) ? `Clé API refusée (${r.status}) : vérifie qu'elle est copiée en entier, sans espace.` : "Erreur " + r.status);
  const j = await r.json();
  const ver = (n) => parseFloat((n.match(/gemini-(\d+(?:\.\d+)?)/) || [0, 0])[1]);
  const ms = (j.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => m.name.replace("models/", ""))
    .filter((n) => /^gemini-[\d.]+-flash/.test(n) && !/image|tts|audio|live|thinking|embedding/.test(n));
  // Préférence : version la plus récente, stable plutôt que preview, flash plutôt que lite
  ms.sort((a, b) => (/preview|exp|latest/.test(a) - /preview|exp|latest/.test(b)) || ver(b) - ver(a) || (/lite/.test(a) - /lite/.test(b)));
  return ms;
}
// Un appel à un modèle, avec délai maximum. Renvoie { ok, status, msg, j }
async function callModel(model, body, key, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`${GEM}/models/${model}:generateContent`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(body), signal: ctl.signal,
    });
    let j = null; try { j = await r.json(); } catch (e) {}
    return { ok: r.ok, status: r.status, msg: j?.error?.message || "", j };
  } catch (e) {
    return { ok: false, status: e.name === "AbortError" ? "délai" : "réseau", msg: e.name === "AbortError" ? "pas de réponse à temps" : "connexion impossible" };
  } finally { clearTimeout(timer); }
}
function aiErrorText(res) {
  const st = res.status;
  if (st === 429) return "Quota gratuit atteint pour le moment : réessaie dans une minute.";
  if (st === 503 || st === 500 || st === 504) return `Les serveurs de Google sont surchargés (erreur ${st}) : réessaie dans quelques instants.`;
  if (st === "délai") return "L'IA ne répond pas (délai dépassé) : réessaie dans un moment.";
  if (st === "réseau") return "Connexion à l'IA impossible : vérifie ta connexion internet.";
  if (st === 400 || st === 401 || st === 403) return `Clé IA refusée (erreur ${st}). Vérifie ta clé dans Profil. ${res.msg ? "Détail : " + res.msg : ""}`;
  return `Erreur IA ${st}${res.msg ? " : " + res.msg : ""}`;
}
async function gemini(parts, { json = false, temp = 0.5 } = {}) {
  const key = S.settings.geminiKey;
  if (!key) throw new Error("Ajoute ta clé IA gratuite dans Profil > Coach IA.");
  if (!S.settings.models.length) {
    S.settings.models = await listModels(key);
    if (!S.settings.models.length) throw new Error("Aucun modèle Gemini disponible avec cette clé.");
    S.settings.model = S.settings.model || S.settings.models[0];
    save();
  }
  const hasImage = parts.some((p) => p.inline_data);
  const order = [S.settings.model, ...S.settings.models.filter((m) => m !== S.settings.model)].filter(Boolean).slice(0, 5);
  const body = { contents: [{ role: "user", parts }], generationConfig: { temperature: temp } };
  if (json) body.generationConfig.responseMimeType = "application/json";
  let last = null;
  for (const model of order) {
    const res = await callModel(model, body, key, hasImage ? 60000 : 40000);
    if (res.ok) {
      const txt = (res.j?.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
      if (!txt) { last = { status: "vide", msg: res.j?.candidates?.[0]?.finishReason || "réponse vide" }; continue; }
      if (S.settings.model !== model) { S.settings.model = model; save(); } // on garde le modèle qui marche
      if (!json) return txt;
      const m = txt.match(/[\[{][\s\S]*[\]}]/);
      try { return JSON.parse(m ? m[0] : txt); } catch (e) { throw new Error("Réponse IA illisible, réessaie."); }
    }
    last = res;
    if ([400, 401, 403].includes(res.status)) break; // problème de clé : inutile d'essayer d'autres modèles
  }
  throw new Error(aiErrorText(last || { status: "?" }));
}
async function aiDiagnostic() {
  const box = $("#diagRes"), key = S.settings.geminiKey;
  if (!key) return toast("Ajoute d'abord ta clé");
  box.innerHTML = `<div class="mt"><span class="spinner"></span> Test en cours…</div>`;
  const lines = [];
  try {
    const ms = await listModels(key);
    S.settings.models = ms; save();
    lines.push(`✅ Clé acceptée, ${ms.length} modèle(s) trouvé(s).`);
    for (const m of ms.slice(0, 5)) {
      const t0 = Date.now();
      const res = await callModel(m, { contents: [{ role: "user", parts: [{ text: "Réponds juste OK." }] }] }, key, 30000);
      const s = ((Date.now() - t0) / 1000).toFixed(1).replace(".", ",");
      lines.push(res.ok ? `✅ ${m} : OK (${s} s)` : `❌ ${m} : ${res.status}${res.msg ? " " + res.msg.slice(0, 120) : ""}`);
      if (res.ok && !lines.some((l) => l.startsWith("➡️"))) { S.settings.model = m; save(); lines.push(`➡️ Modèle choisi : ${m}`); }
      box.innerHTML = `<div class="alert info mt small" style="display:block">${lines.map(esc).join("<br>")}<br><span class="spinner"></span></div>`;
    }
  } catch (e) { lines.push("❌ " + e.message); }
  box.innerHTML = `<div class="alert info mt small" style="display:block">${lines.map(esc).join("<br>")}</div>`;
}
function imgToBase64(file, max = 1024) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = img.width * s; c.height = img.height * s;
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      res(c.toDataURL("image/jpeg", 0.82).split(",")[1]);
      URL.revokeObjectURL(img.src);
    };
    img.onerror = rej;
    img.src = URL.createObjectURL(file);
  });
}
function userContext(k = dkey()) {
  const p = S.profile, T = targets(k), t = totals(k);
  return `Profil : ${p.sex === "m" ? "homme" : "femme"}, ${p.age} ans, ${p.height} cm, ${r1(weightAt(k))} kg${bfAt(k) ? ", " + bfAt(k) + " % de masse grasse" : ""}. Objectif : ${GOALS[p.goal]}.
Objectifs du jour : ${r0(T.kcal)} kcal, protéines ${r0(T.p)} g, glucides ${r0(T.c)} g, lipides ${r0(T.f)} g.
Déjà consommé aujourd'hui : ${r0(t.kcal)} kcal, P ${r0(t.p)} g, G ${r0(t.c)} g, L ${r0(t.f)} g, sel ${r1(t.salt)} g, sucres ${r0(t.sugar)} g, fibres ${r0(t.fiber)} g.
Reste : ${r0(T.kcal - t.kcal)} kcal, P ${r0(T.p - t.p)} g, G ${r0(T.c - t.c)} g, L ${r0(T.f - t.f)} g.`;
}
function md(s) {
  const lines = esc(s).split("\n");
  let html = "", inList = false;
  for (let l of lines) {
    l = l.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*([^*]+)\*/g, "$1<i>$2</i>");
    if (/^\s*[-*•]\s+/.test(l)) { if (!inList) { html += "<ul>"; inList = true; } html += "<li>" + l.replace(/^\s*[-*•]\s+/, "") + "</li>"; continue; }
    if (inList) { html += "</ul>"; inList = false; }
    if (/^#{1,4}\s/.test(l)) html += "<h4>" + l.replace(/^#+\s/, "") + "</h4>";
    else if (/^\s*\d+[.)]\s/.test(l)) html += "<p>" + l + "</p>";
    else if (l.trim()) html += "<p>" + l + "</p>";
  }
  if (inList) html += "</ul>";
  return `<div class="md">${html}</div>`;
}

// ---------- Navigation ----------
let tab = "today", curDay = dkey();
let histMetric = "kcal", histRange = 7;
function go(t) {
  tab = t;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
  render(); window.scrollTo(0, 0);
}
$("#tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) go(b.dataset.tab); });
function render() {
  const v = $("#view");
  if (!S.profile.startDate && tab !== "settings") { v.innerHTML = viewWelcome(); return; }
  v.innerHTML = { today: viewToday, history: viewHistory, coach: viewCoach, body: viewBody, settings: viewSettings }[tab]();
  if (tab === "settings") bindSettings();
}

// ---------- Vue : accueil ----------
function viewWelcome() {
  return `<h1>Bienvenue 👋</h1>
  <div class="card"><p>Cette app suit tes calories et macros, scanne les codes-barres, analyse tes repas en photo et t'alerte sur les excès (sel, sucres, additifs…).</p>
  <p class="sub">Tes données restent sur ton iPhone. Commence par renseigner ton profil et ton objectif.</p>
  <button class="btn block" onclick="go('settings')">Configurer mon profil</button></div>`;
}

// ---------- Vue : Aujourd'hui ----------
function ring(cx, cy, r, w, pct, color) {
  const C = 2 * Math.PI * r, p = clamp(pct, 0, 1);
  const over = pct > 1;
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-opacity=".22" stroke-width="${w}"/>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${over ? "var(--bad)" : color}" stroke-width="${w}" stroke-linecap="round"
   stroke-dasharray="${C * p} ${C}" transform="rotate(-90 ${cx} ${cy})"/>`;
}
function viewToday() {
  const k = curDay, T = targets(k), t = totals(k), d = day(k);
  const rem = T.kcal - t.kcal;
  const A = alerts(k);
  const macro = (lbl, val, tgt, col) => `<div class="macro"><div class="row between small"><span><span class="dot" style="background:${col}"></span>${lbl}</span><span><b>${r0(val)}</b> / ${r0(tgt)} g</span></div><div class="bar"><i style="width:${clamp(val / tgt * 100, 0, 100)}%;background:${val > tgt * 1.1 ? "var(--bad)" : col}"></i></div></div>`;
  let html = `<div class="datebar"><button onclick="shiftDay(-1)">‹</button><b>${dayLabel(k)}</b><button onclick="shiftDay(1)" ${k >= dkey() ? 'style="visibility:hidden"' : ""}>›</button></div>
  <div class="card"><div class="rings">
    <svg width="130" height="130" viewBox="0 0 130 130">${ring(65, 65, 56, 13, t.kcal / T.kcal, "var(--kcal)")}${ring(65, 65, 40, 13, t.p / T.p, "var(--p)")}${ring(65, 65, 24, 13, (t.c / T.c + t.f / T.f) / 2, "var(--c)")}</svg>
    <div class="grow ring-legend">
      <div class="sub small">${rem >= 0 ? "Restant" : "Dépassement"}</div>
      <div class="big" style="color:${rem >= 0 ? "var(--txt)" : "var(--bad)"}">${fmt(Math.abs(rem))} <span class="sub" style="font-size:15px">kcal</span></div>
      <div class="small"><span style="color:var(--kcal)">●</span> Mangé ${fmt(t.kcal)}</div>
      <div class="small"><span style="color:var(--kcal);opacity:.4">●</span> Objectif ${fmt(T.kcal)}</div>
      <div class="small"><span style="color:var(--steps)">●</span> Activité +${fmt(T.extra)}</div>
    </div></div>
    ${macro("Protéines", t.p, T.p, "var(--p)")}${macro("Glucides", t.c, T.c, "var(--c)")}${macro("Lipides", t.f, T.f, "var(--f)")}
    <div class="grid3 mt small center">
      <div><div class="sub">Sel</div><b style="color:${t.salt > 5 ? "var(--bad)" : "inherit"}">${r1(t.salt)}</b> / 5 g</div>
      <div><div class="sub">Sucres</div><b style="color:${t.sugar > 50 ? "var(--warn)" : "inherit"}">${r0(t.sugar)}</b> / 50 g</div>
      <div><div class="sub">Fibres</div><b>${r0(t.fiber)}</b> / ${T.fiber} g</div>
    </div>
    ${T.floored ? `<div class="alert warn mt">Objectif relevé au minimum de sécurité (${fmt(T.kcal)} kcal).</div>` : ""}
  </div>`;
  if (A.length) html += `<div style="margin:0 16px">${A.map((a) => `<div class="alert ${a[0]}"><span>${a[1]}</span><span>${esc(a[2])}</span></div>`).join("")}</div>`;
  // Activité
  html += `<div class="card"><div class="row between"><h3>Activité</h3><span class="sub small">+${fmt(T.act.total)} kcal estimées, ${S.profile.activityPct} % comptées</span></div>
    <div class="row mt"><span style="font-size:22px">👟</span><div class="grow"><b>${fmt(d.steps || 0)}</b> pas <span class="sub small">(${fmt(T.act.steps)} kcal)</span></div>
    <button class="btn sm sec" onclick="sheetSteps()">Modifier</button></div>
    ${(d.workouts || []).map((w) => `<div class="row mt" onclick="sheetWorkout('${w.id}')" style="cursor:pointer"><span style="font-size:22px">🏋️</span><div class="grow"><b>${esc(w.name)}</b><div class="sub small">${w.minutes ? w.minutes + " min · " : ""}${fmt(w.kcal)} kcal${w.detail ? " · " + esc(w.detail).slice(0, 60) : ""}</div></div></div>`).join("")}
    <button class="btn sm sec mt" onclick="sheetWorkout()">+ Ajouter une séance</button></div>`;
  // Repas
  for (const [m, lbl] of MEALS) {
    const es = d.entries.filter((e) => e.meal === m);
    const kc = es.reduce((a, e) => a + e.kcal, 0);
    html += `<div class="card"><div class="mealhead"><h3>${lbl}</h3><span class="sub">${fmt(kc)} kcal</span></div>
    <ul class="list">${es.map((e) => `<li onclick="sheetEntry('${e.id}')"><div class="thumb">${e.image ? `<img class="thumb" src="${esc(e.image)}" loading="lazy">` : "🍽️"}</div>
      <div class="grow"><div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(e.name)}</div><div class="sub small">${r0(e.grams)} g · P ${r0(e.p)} · G ${r0(e.c)} · L ${r0(e.f)}</div></div>
      <div class="row" style="gap:4px">${e.nutriscore ? `<span class="ns ns-${e.nutriscore}">${e.nutriscore.toUpperCase()}</span>` : ""}<b>${fmt(e.kcal)}</b></div></li>`).join("")}</ul>
    <button class="link" onclick="sheetAdd('${m}')">+ Ajouter</button></div>`;
  }
  html += `<div style="height:10px"></div>`;
  return html;
}
function shiftDay(n) { const k = addDays(curDay, n); if (k > dkey()) return; curDay = k; render(); }

// ---------- Feuilles (modales) ----------
let sheetEl = null, onSheetClose = null;
function openSheet(title, inner, { right = "" } = {}) {
  closeSheet();
  sheetEl = document.createElement("div");
  sheetEl.className = "sheet-bg";
  sheetEl.innerHTML = `<div class="sheet"><div class="sheet-head"><button class="link" onclick="closeSheet()">Fermer</button><h3>${title}</h3><div style="min-width:60px;text-align:right">${right}</div></div><div id="sheetBody">${inner}</div></div>`;
  sheetEl.addEventListener("click", (e) => { if (e.target === sheetEl) closeSheet(); });
  document.body.appendChild(sheetEl);
  document.body.style.overflow = "hidden";
}
function closeSheet() {
  stopScan();
  if (onSheetClose) { try { onSheetClose(); } catch (e) {} onSheetClose = null; }
  if (sheetEl) sheetEl.remove();
  sheetEl = null; document.body.style.overflow = "";
}
function sb() { return $("#sheetBody"); }

// --- Ajouter un aliment ---
let addMeal = "breakfast", addTab = "search", searchTimer = null, lastResults = [];
function sheetAdd(meal = defaultMeal(), t = "search") {
  addMeal = meal; addTab = t;
  openSheet("Ajouter", "");
  renderAdd();
}
function renderAdd() {
  const tabs = [["search", "🔎 Rechercher"], ["scan", "▦ Scanner"], ["photo", "📷 Photo IA"], ["fav", "★ Favoris"], ["recent", "🕘 Récents"], ["manual", "✏️ Manuel"]];
  stopScan();
  sb().innerHTML = `<div style="margin:0 16px 8px"><select id="addMeal">${MEALS.map(([m, l]) => `<option value="${m}" ${m === addMeal ? "selected" : ""}>${l}</option>`).join("")}</select></div>
  <div class="chips">${tabs.map(([k, l]) => `<button class="chip ${k === addTab ? "on" : ""}" onclick="addTab='${k}';renderAdd()">${l}</button>`).join("")}</div>
  <div id="addBody" style="padding:10px 16px"></div>`;
  $("#addMeal").onchange = (e) => (addMeal = e.target.value);
  const b = $("#addBody");
  if (addTab === "search") {
    b.innerHTML = `<input type="search" id="q" placeholder="Ex. : skyr, poulet, Prince chocolat…" autocomplete="off" enterkeyhint="search">
    <div id="res" class="mt"></div>`;
    const q = $("#q");
    q.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => doSearch(q.value, false), 250); });
    q.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); q.blur(); doSearch(q.value, true); } });
    setTimeout(() => q.focus(), 300);
    $("#res").innerHTML = `<p class="sub small">Les aliments de base s'affichent tout de suite. Valide avec « Rechercher » sur le clavier pour interroger Open Food Facts (produits de marque).</p>`;
  } else if (addTab === "scan") {
    b.innerHTML = `<div class="scanbox"><video id="scanvid" playsinline muted autoplay></video></div>
    <p class="sub small center" id="scanmsg">Vise le code-barres…</p>
    <div class="row"><input type="text" inputmode="numeric" id="ean" placeholder="Ou tape le code-barres"><button class="btn" onclick="lookupCode($('#ean').value)">OK</button></div>`;
    startScan();
  } else if (addTab === "fav") {
    const fs = S.favorites.map(getFood).filter(Boolean);
    b.innerHTML = fs.length ? foodList(fs) : `<p class="sub">Aucun favori. Touche ☆ sur la fiche d'un aliment pour l'ajouter ici.</p>`;
  } else if (addTab === "recent") {
    const fs = S.recent.map(getFood).filter(Boolean).slice(0, 40);
    b.innerHTML = fs.length ? foodList(fs) : `<p class="sub">Aucun aliment récent.</p>`;
  } else if (addTab === "manual") {
    b.innerHTML = `<label class="f">Nom</label><input type="text" id="mn" placeholder="Ex. : Sandwich maison">
    <div class="row mt"><label class="sub small"><input type="radio" name="mmode" value="total" checked> Valeurs pour la portion</label><label class="sub small"><input type="radio" name="mmode" value="100"> Pour 100 g</label></div>
    <div class="grid2"><div><label class="f">Quantité (g)</label><input type="text" inputmode="decimal" id="mg" value="100"></div><div><label class="f">Calories (kcal)</label><input type="text" inputmode="decimal" id="mk"></div></div>
    <div class="grid3"><div><label class="f">Protéines</label><input type="text" inputmode="decimal" id="mp"></div><div><label class="f">Glucides</label><input type="text" inputmode="decimal" id="mc"></div><div><label class="f">Lipides</label><input type="text" inputmode="decimal" id="mf"></div></div>
    <div class="grid3"><div><label class="f">Sucres</label><input type="text" inputmode="decimal" id="ms"></div><div><label class="f">Fibres</label><input type="text" inputmode="decimal" id="mfi"></div><div><label class="f">Sel</label><input type="text" inputmode="decimal" id="msa"></div></div>
    <label class="row mt small"><input type="checkbox" id="msave" checked> Enregistrer dans mes aliments</label>
    <button class="btn block mt" onclick="addManual()">Ajouter</button>
    <button class="btn sec block mt" onclick="aiEstimateText()">✨ Estimer avec l'IA à partir du nom</button>
    <div id="aires"></div>`;
  } else if (addTab === "photo") {
    b.innerHTML = photoUI();
  }
}
function foodList(fs) {
  return `<ul class="list">${fs.map((f) => {
    const hi = healthInfo(f);
    return `<li onclick="openFood('${esc(f.id)}')"><div class="thumb">${f.image ? `<img class="thumb" src="${esc(f.image)}" loading="lazy">` : f.source === "base" ? "🥗" : "🛒"}</div>
    <div class="grow"><div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(f.name)}</div><div class="sub small">${esc(f.brand || "")}${f.noKcal ? "" : " · " + r0(f.per100.kcal) + " kcal/100 g"}</div></div>
    ${hi.score != null && !f.partial ? `<span class="ns" style="background:${scoreColor(hi.score)}">${hi.score}</span>` : ""}${f.nutriscore ? `<span class="ns ns-${f.nutriscore}">${f.nutriscore.toUpperCase()}</span>` : ""}</li>`;
  }).join("")}</ul>`;
}
async function doSearch(q, remote) {
  q = q.trim(); const res = $("#res"); if (!res) return;
  if (q.length < 2) return;
  const loc = localSearch(q);
  for (const f of loc) if (!S.foods[f.id] && f.source === "base") S.foods[f.id] = f;
  res.innerHTML = (loc.length ? `<div class="sub small">Aliments de base et mes aliments</div>${foodList(loc)}` : "") +
    (remote ? `<div class="mt center"><span class="spinner"></span> <span class="sub">Recherche Open Food Facts…</span></div>` : `<button class="btn sec block mt" onclick="doSearch($('#q').value,true)">Rechercher « ${esc(q)} » dans Open Food Facts</button>`);
  if (!remote) return;
  try {
    const r = await offSearch(q);
    lastResults = r;
    for (const f of r) if (!S.foods[f.id] || S.foods[f.id].partial) S.foods[f.id] = f;
    if (!$("#res")) return;
    $("#res").innerHTML = (loc.length ? `<div class="sub small">Aliments de base et mes aliments</div>${foodList(loc)}` : "") +
      `<div class="sub small mt">Open Food Facts</div>` + (r.length ? foodList(r) : `<p class="sub">Aucun résultat.</p>`) +
      `<button class="btn sec block mt" onclick="addTab='manual';renderAdd();setTimeout(()=>{$('#mn').value=${esc(JSON.stringify(q))};},50)">Introuvable ? Saisie manuelle ou estimation IA</button>`;
  } catch (e) {
    if ($("#res")) $("#res").insertAdjacentHTML("beforeend", `<div class="alert bad">${esc(e.message)}</div>`);
  }
}

// --- Scanner ---
let scanStream = null, scanLoop = null, zxReader = null, scanDone = false;
async function startScan() {
  scanDone = false;
  const v = $("#scanvid"), msg = $("#scanmsg");
  try {
    if ("BarcodeDetector" in window) {
      const det = new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"] });
      scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      v.srcObject = scanStream; await v.play();
      const tick = async () => {
        if (scanDone || !scanStream) return;
        try { const c = await det.detect(v); if (c.length) return onCode(c[0].rawValue); } catch (e) {}
        scanLoop = requestAnimationFrame(tick);
      };
      tick();
    } else {
      if (!window.ZXing) await loadScript("zxing.min.js");
      const hints = new Map();
      hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8, ZXing.BarcodeFormat.UPC_A, ZXing.BarcodeFormat.UPC_E, ZXing.BarcodeFormat.CODE_128]);
      zxReader = new ZXing.BrowserMultiFormatReader(hints, 300);
      await zxReader.decodeFromConstraints({ video: { facingMode: "environment" }, audio: false }, v, (result) => { if (result && !scanDone) onCode(result.getText()); });
    }
  } catch (e) {
    if (msg) msg.textContent = "Caméra indisponible : " + (e.name === "NotAllowedError" ? "autorise l'accès à la caméra dans les réglages." : e.message);
  }
}
function stopScan() {
  scanDone = true;
  if (scanLoop) cancelAnimationFrame(scanLoop);
  if (zxReader) { try { zxReader.reset(); } catch (e) {} zxReader = null; }
  if (scanStream) { scanStream.getTracks().forEach((t) => t.stop()); scanStream = null; }
}
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Lecteur de code-barres non chargé")); document.head.appendChild(s); });
}
function onCode(code) {
  if (scanDone) return;
  scanDone = true;
  if (navigator.vibrate) navigator.vibrate(60);
  stopScan();
  lookupCode(code);
}
async function lookupCode(code) {
  code = String(code || "").trim();
  if (!code) return;
  const b = $("#addBody");
  if (b) b.innerHTML = `<div class="center mt"><span class="spinner"></span><p class="sub">Recherche du produit ${esc(code)}…</p></div>`;
  try {
    const f = await offProduct(code);
    if (!f) {
      b.innerHTML = `<div class="alert warn">Produit ${esc(code)} introuvable dans Open Food Facts.</div>
      <button class="btn block" onclick="addTab='manual';renderAdd()">Saisir manuellement</button>
      <button class="btn sec block mt" onclick="renderAdd()">Scanner à nouveau</button>`;
      return;
    }
    S.foods[f.id] = f; save();
    sheetFood(f.id);
  } catch (e) {
    b.innerHTML = `<div class="alert bad">${esc(e.message)}</div><button class="btn block" onclick="renderAdd()">Réessayer</button>`;
  }
}

// --- Fiche aliment ---
function sheetFood(id, editEntry = null) {
  const f = getFood(id) || (editEntry && { ...editEntry, per100: editEntry.per100 });
  if (!f) return;
  if (!S.foods[f.id] && f.source === "base") S.foods[f.id] = f;
  stopScan();
  let grams = editEntry ? editEntry.grams : f.serving || 100;
  const hi = healthInfo(f);
  const isFav = S.favorites.includes(f.id);
  const portions = [...new Set([f.serving, 50, 100, 150, 200, 250].filter(Boolean))];
  openSheet(editEntry ? "Modifier" : "Ajouter", `<div style="padding:0 16px">
    <div class="row">${f.image ? `<img src="${esc(f.image)}" style="width:64px;height:64px;border-radius:10px;object-fit:cover">` : ""}
      <div class="grow"><h3>${esc(f.name)}</h3><div class="sub small">${esc(f.brand || "")} ${esc(f.quantity || "")}</div></div>
      <button class="star ${isFav ? "on" : ""}" id="favBtn">${isFav ? "★" : "☆"}</button></div>
    ${f.missing ? `<div class="alert warn">Valeurs nutritionnelles incomplètes pour ce produit : vérifie l'étiquette.</div>` : ""}
    <div class="card" style="margin:12px 0"><div class="row"><div class="grow"><label class="f" style="margin-top:0">Quantité (g ou ml)</label><input type="text" inputmode="decimal" id="fg" value="${r0(grams)}"></div></div>
      <div class="chips" style="padding:8px 0 0">${portions.map((p) => `<button class="chip" data-g="${p}">${p === f.serving ? "1 portion (" + p + " g)" : p + " g"}</button>`).join("")}</div>
      <label class="f">Repas</label><select id="fm">${MEALS.map(([m, l]) => `<option value="${m}" ${m === (editEntry ? editEntry.meal : addMeal) ? "selected" : ""}>${l}</option>`).join("")}</select>
      <div id="fcalc" class="mt"></div></div>
    <div class="card" style="margin:12px 0"><div class="row between"><h3>Qualité</h3>
      <div class="row" style="gap:6px">${f.nutriscore ? `<span class="ns ns-${f.nutriscore}">Nutri-Score ${f.nutriscore.toUpperCase()}</span>` : ""}${f.nova ? `<span class="nova ${f.nova === 4 ? "nova4" : ""}">NOVA ${f.nova}</span>` : ""}</div></div>
      ${hi.score != null ? `<div class="row mt"><span class="big" style="color:${scoreColor(hi.score)}">${hi.score}/100</span><span class="sub">${scoreLabel(hi.score)}</span></div><div class="sub small">Note indicative inspirée de la méthode Yuka (Nutri-Score 60 %, additifs 30 %, transformation 10 %).</div>` : ""}
      <div class="mt">${hi.items.map(([l, v, c]) => `<div class="kv"><span><span class="dot" style="background:var(--${c === "ok" ? "ok" : c === "warn" ? "warn" : "bad"})"></span>${l} /100 g</span><span>${v}</span></div>`).join("")}</div>
      ${hi.risky.length ? `<div class="mt">${hi.risky.map(([a, lv, n, d]) => `<div class="alert ${lv === 3 ? "bad" : lv === 2 ? "warn" : "info"}"><span>${lv === 3 ? "🔴" : lv === 2 ? "🟠" : "🟡"}</span><span><b>${a.toUpperCase()} ${esc(n)}</b><br>${esc(d)}</span></div>`).join("")}</div>` : (f.additives && f.additives.length ? `<div class="sub small mt">Additifs : ${f.additives.map((a) => a.toUpperCase()).join(", ")}</div>` : "")}
      ${f.source === "off" ? `<button class="btn sm sec mt" id="aiProd">✨ Avis de l'IA sur ce produit</button><div id="aiProdRes"></div>` : ""}
    </div>
    <button class="btn block" id="fadd">${editEntry ? "Enregistrer" : "Ajouter au journal"}</button>
    ${editEntry ? `<button class="btn danger block mt" id="fdel">Supprimer</button>` : ""}
  </div>`);
  const upd = () => {
    grams = pf($("#fg").value) || 0;
    const n = scale(f.per100, grams);
    $("#fcalc").innerHTML = `<div class="grid4 center small"><div><div class="mid" style="color:var(--kcal)">${r0(n.kcal)}</div>kcal</div><div><div class="mid" style="color:var(--p)">${r1(n.p)}</div>prot.</div><div><div class="mid" style="color:var(--c)">${r1(n.c)}</div>gluc.</div><div><div class="mid" style="color:var(--f)">${r1(n.f)}</div>lip.</div></div>`;
  };
  upd();
  $("#fg").addEventListener("input", upd);
  sb().querySelectorAll("[data-g]").forEach((b) => (b.onclick = () => { $("#fg").value = b.dataset.g; upd(); }));
  $("#favBtn").onclick = () => {
    const i = S.favorites.indexOf(f.id);
    if (i >= 0) S.favorites.splice(i, 1); else { S.favorites.unshift(f.id); S.foods[f.id] = f; }
    save();
    $("#favBtn").classList.toggle("on", i < 0); $("#favBtn").textContent = i < 0 ? "★" : "☆";
  };
  $("#fadd").onclick = () => {
    const meal = $("#fm").value;
    if (!grams) return toast("Indique une quantité");
    if (editEntry) {
      Object.assign(editEntry, scale(f.per100, grams), { grams, meal });
    } else {
      addEntry(f, grams, meal);
    }
    save(); closeSheet(); render(); toast(editEntry ? "Modifié" : "Ajouté ✓");
  };
  if (editEntry) $("#fdel").onclick = () => {
    const d = day(curDay); d.entries = d.entries.filter((e) => e.id !== editEntry.id);
    save(); closeSheet(); render();
  };
  const ap = $("#aiProd");
  if (ap) ap.onclick = async () => {
    ap.disabled = true; $("#aiProdRes").innerHTML = `<div class="mt"><span class="spinner"></span></div>`;
    try {
      const txt = await gemini([{ text: `Tu es un nutritionniste. Donne un avis court (max 120 mots) et factuel sur ce produit alimentaire pour la santé, en français, en citant les points forts, les points faibles, les additifs préoccupants éventuels et une alternative plus saine. ${userContext()}\nProduit : ${f.name} (${f.brand}). Pour 100 g : ${JSON.stringify(f.per100)}. Nutri-Score : ${f.nutriscore || "inconnu"}, NOVA : ${f.nova || "inconnu"}, additifs : ${(f.additives || []).join(", ") || "aucun"}.` }]);
      $("#aiProdRes").innerHTML = md(txt);
    } catch (e) { $("#aiProdRes").innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; }
    ap.disabled = false;
  };
}
function addEntry(f, grams, meal, k = curDay) {
  const e = {
    id: uid(), foodId: f.id, name: f.name, grams, meal, ...scale(f.per100, grams),
    per100: f.per100, nutriscore: f.nutriscore || null, nova: f.nova || null, additives: f.additives || [], image: f.image || null, ts: Date.now(),
  };
  day(k).entries.push(e);
  if (f.id) { S.foods[f.id] = f; S.recent = [f.id, ...S.recent.filter((x) => x !== f.id)].slice(0, 60); }
  return e;
}
function sheetEntry(id) {
  const e = day(curDay).entries.find((x) => x.id === id);
  if (!e) return;
  const f = getFood(e.foodId) || { id: e.foodId || "tmp_" + e.id, name: e.name, per100: e.per100 || scale(e, 100 / (e.grams || 100)), nutriscore: e.nutriscore, nova: e.nova, additives: e.additives || [], image: e.image };
  if (!S.foods[f.id]) S.foods[f.id] = f;
  sheetFood(f.id, e);
}
function addManual() {
  const v = (id) => pf($("#" + id).value) || 0;
  const name = $("#mn").value.trim() || "Aliment";
  const g = v("mg") || 100;
  const per = $("input[name=mmode]:checked").value === "100";
  const k = per ? 1 : 100 / g;
  const f = {
    id: "my_" + uid(), name, brand: "Mes aliments", source: "manual", serving: g,
    per100: { kcal: v("mk") * k, p: v("mp") * k, c: v("mc") * k, f: v("mf") * k, sugar: v("ms") * k, fiber: v("mfi") * k, salt: v("msa") * k, satfat: 0 },
    additives: [],
  };
  if (!v("mk")) return toast("Indique au moins les calories");
  S.foods[f.id] = f;
  addEntry(f, g, $("#addMeal").value);
  if (!$("#msave").checked) S.recent = S.recent.filter((x) => x !== f.id);
  save(); closeSheet(); render(); toast("Ajouté ✓");
}
async function aiEstimateText() {
  const name = $("#mn").value.trim();
  if (!name) return toast("Écris d'abord le nom de l'aliment ou du plat");
  const box = $("#aires");
  box.innerHTML = `<div class="mt center"><span class="spinner"></span></div>`;
  try {
    const j = await gemini([{ text: `Estime les valeurs nutritionnelles de : "${name}". Si une quantité est précisée, utilise-la, sinon une portion standard. Réponds en JSON : {"items":[{"name":str,"grams":num,"kcal":num,"p":num,"c":num,"f":num,"sugar":num,"fiber":num,"salt":num,"satfat":num}],"comment":str}. Valeurs pour la quantité indiquée (pas pour 100 g).` }], { json: true, temp: 0.2 });
    showAiItems(j, box);
  } catch (e) { box.innerHTML = `<div class="alert bad mt">${esc(e.message)}</div>`; }
}

// --- Photo IA ---
function photoUI() {
  if (!S.settings.geminiKey) return `<div class="alert info"><span>🔑</span><span>Pour analyser une photo, ajoute ta clé IA gratuite dans <b>Profil</b>.</span></div>`;
  return `<p class="sub small">Prends en photo ton assiette : l'IA identifie les aliments, estime les quantités et les macros. Tu pourras corriger avant d'ajouter.</p>
  <label class="btn block center" style="display:block">📷 Prendre / choisir une photo<input type="file" accept="image/*" capture="environment" id="pfile" class="hidden" onchange="aiPhoto(this.files[0])"></label>
  <label class="f">Précisions (facultatif)</label><input type="text" id="phint" placeholder="Ex. : cuit à l'huile d'olive, environ 200 g de riz">
  <div id="aires"></div>`;
}
async function aiPhoto(file) {
  if (!file) return;
  const box = $("#aires");
  box.innerHTML = `<div class="mt center"><span class="spinner"></span><p class="sub">Analyse du repas…</p></div>`;
  try {
    const b64 = await imgToBase64(file);
    const hint = ($("#phint") || {}).value || "";
    const j = await gemini([
      { text: `Tu es un expert en nutrition. Identifie chaque aliment visible sur cette photo de repas, estime sa quantité en grammes (en t'aidant de la taille de l'assiette et des couverts), et ses valeurs nutritionnelles pour cette quantité. Tiens compte des matières grasses de cuisson probables. ${hint ? "Précisions de l'utilisateur : " + hint : ""}
Réponds uniquement en JSON : {"items":[{"name":str (en français),"grams":num,"kcal":num,"p":num,"c":num,"f":num,"sugar":num,"fiber":num,"salt":num,"satfat":num}],"comment":str (1 phrase sur la qualité nutritionnelle du repas)}` },
      { inline_data: { mime_type: "image/jpeg", data: b64 } },
    ], { json: true, temp: 0.2 });
    showAiItems(j, box);
  } catch (e) { box.innerHTML = `<div class="alert bad mt">${esc(e.message)}</div>`; }
}
function showAiItems(j, box) {
  const items = (j.items || []).filter((x) => x && x.name);
  if (!items.length) { box.innerHTML = `<div class="alert warn mt">Aucun aliment reconnu.</div>`; return; }
  window._aiItems = items;
  box.innerHTML = `${j.comment ? `<div class="alert info mt">${esc(j.comment)}</div>` : ""}
  <div class="card" style="margin:10px 0">${items.map((it, i) => `<div class="row" style="padding:8px 0;border-top:${i ? ".5px solid var(--line)" : 0}">
    <input type="checkbox" checked data-i="${i}" class="aichk"><div class="grow"><input type="text" value="${esc(it.name)}" data-n="${i}" style="padding:6px 8px">
    <div class="sub small mt">${r0(it.kcal)} kcal · P ${r0(it.p)} · G ${r0(it.c)} · L ${r0(it.f)}</div></div>
    <div style="width:84px"><input type="text" inputmode="decimal" value="${r0(it.grams)}" data-g="${i}" style="padding:6px 8px"><div class="sub small center">g</div></div></div>`).join("")}</div>
  <button class="btn block" onclick="addAiItems()">Ajouter la sélection</button>`;
}
function addAiItems() {
  const meal = ($("#addMeal") || {}).value || defaultMeal();
  let n = 0;
  document.querySelectorAll(".aichk").forEach((c) => {
    if (!c.checked) return;
    const i = +c.dataset.i, it = window._aiItems[i];
    const g0 = it.grams || 100;
    const g = pf($(`[data-g="${i}"]`).value) || g0;
    const name = $(`[data-n="${i}"]`).value || it.name;
    const per100 = {}; for (const k of NUTR) per100[k] = ((+it[k] || 0) * 100) / g0;
    const f = { id: "ai_" + uid(), name, brand: "Estimation IA", source: "ai", per100, serving: g0, additives: [] };
    S.foods[f.id] = f;
    addEntry(f, g, meal); n++;
  });
  save(); closeSheet(); render(); toast(`${n} aliment(s) ajouté(s) ✓`);
}

// --- Pas ---
function sheetSteps() {
  const d = day(curDay);
  openSheet("Pas du jour", `<div style="padding:0 16px">
    <label class="f">Nombre de pas</label><input type="text" inputmode="numeric" id="stp" value="${d.steps || ""}" onchange="const n=stepsFromText(this.value);if(n)this.value=n">
    <button class="btn block mt" onclick="saveSteps()">Enregistrer</button>
    <div class="card" style="margin:16px 0"><h3>Depuis l'app Santé</h3>
    <p class="sub small">Une app web ne peut pas lire Apple Santé directement. Avec le raccourci « Pas vers Macro » (voir guide), tes pas sont copiés : reviens ici et touche le bouton.</p>
    <button class="btn sec block" onclick="pasteSteps()">📋 Coller les pas depuis Santé</button><div id="pasteHelp"></div></div></div>`);
}
function saveSteps() { day(curDay).steps = stepsFromText($("#stp").value); save(); closeSheet(); render(); }
function stepsFromText(txt) {
  const m = String(txt || "").match(/\d[\d\s .,]*/);
  if (!m) return 0;
  // « 8 421 », « 8,421 », « 8.421 » ou « 8421,0 » : on ignore une éventuelle partie décimale
  let t = m[0].trim().replace(/[\s ]/g, "");
  t = t.replace(/[.,]\d{1,2}$/, "").replace(/[.,]/g, "");
  return parseInt(t) || 0;
}
async function readClipboard() {
  // 1) lecture complète (gère les contenus non textuels copiés par Raccourcis)
  if (navigator.clipboard && navigator.clipboard.read) {
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) for (const type of it.types) {
        if (!/text|plain|html|json/.test(type)) continue;
        const txt = await (await it.getType(type)).text();
        if (/\d/.test(txt)) return txt.replace(/<[^>]+>/g, " ");
      }
    } catch (e) {}
  }
  // 2) lecture texte simple
  if (navigator.clipboard && navigator.clipboard.readText) {
    try { return await navigator.clipboard.readText(); } catch (e) {}
  }
  return "";
}
async function pasteSteps() {
  const n = stepsFromText(await readClipboard());
  if (n) { $("#stp").value = n; saveSteps(); toast(`${fmt(n)} pas importés ✓`); return; }
  // Secours : collage manuel, qui fonctionne toujours sur iPhone
  const i = $("#stp"); i.value = ""; i.focus();
  $("#pasteHelp").innerHTML = `<div class="alert info mt"><span>👉</span><span>Lecture automatique impossible. Touche le champ « Nombre de pas » ci-dessus, puis <b>Coller</b> dans la petite bulle, et <b>Enregistrer</b>.</span></div>`;
}
// Import via l'URL (#steps=1234) : utile si l'app est ouverte dans Safari
function importFromHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get("steps")) {
    const k = h.get("date") || dkey();
    day(k).steps = parseInt(h.get("steps")) || 0; save();
    toast(`${fmt(day(k).steps)} pas importés ✓`);
    history.replaceState(null, "", location.pathname);
  }
}

// --- Séance de sport ---
function sheetWorkout(id) {
  const d = day(curDay);
  const w = id ? d.workouts.find((x) => x.id === id) : null;
  openSheet(w ? "Séance" : "Nouvelle séance", `<div style="padding:0 16px">
    <label class="f">Sport</label><select id="wt">${Object.entries(SPORTS).map(([k, [l]]) => `<option value="${k}" ${w && w.type === k ? "selected" : ""}>${l}</option>`).join("")}</select>
    <div class="grid2"><div><label class="f">Durée (min)</label><input type="text" inputmode="numeric" id="wm" value="${w ? w.minutes || "" : 60}"></div>
    <div><label class="f">Intensité</label><select id="wi"><option value="0.8">Légère</option><option value="1" selected>Modérée</option><option value="1.2">Intense</option></select></div></div>
    <label class="f">Détail de la séance (exercices, séries × répétitions × charge, distance…)</label>
    <textarea id="wd" placeholder="Ex. : Squat 4×8 à 100 kg, Développé couché 4×10 à 70 kg, Tractions 3×8, repos 2 min">${w ? esc(w.detail || "") : ""}</textarea>
    <div class="grid2"><div><label class="f">Calories (kcal)</label><input type="text" inputmode="numeric" id="wk" value="${w ? r0(w.kcal) : ""}" placeholder="auto"></div>
    <div style="display:flex;align-items:flex-end"><button class="btn sec block" onclick="calcWorkout()">Calculer</button></div></div>
    <button class="btn sec block mt" id="waiBtn" onclick="aiWorkout()">✨ Estimer avec l'IA à partir du détail</button>
    <div id="wai"></div>
    <button class="btn block mt" onclick="saveWorkout('${id || ""}')">Enregistrer</button>
    ${w ? `<button class="btn danger block mt" onclick="delWorkout('${id}')">Supprimer</button>` : ""}
    <p class="sub small mt">Calcul : équivalent métabolique (MET) du sport × poids × durée, hors métabolisme de repos. ${S.profile.activityPct} % des calories d'activité sont ajoutées à ton objectif (réglable dans Profil).</p></div>`);
}
function countSets(txt) {
  let n = 0;
  for (const m of txt.matchAll(/(\d+)\s*[x×*]\s*(\d+)/gi)) n += +m[1];
  return n;
}
function calcWorkout() {
  const type = $("#wt").value; let min = pf($("#wm").value);
  const det = $("#wd").value;
  if (!min && type === "muscu") { const sets = countSets(det); if (sets) { min = sets * 2.5; $("#wm").value = r0(min); } }
  $("#wk").value = r0(sportKcal(type, min || 0, weightAt(curDay), pf($("#wi").value)));
}
async function aiWorkout() {
  const det = $("#wd").value.trim();
  if (!det) return toast("Décris ta séance dans le champ détail");
  $("#wai").innerHTML = `<div class="mt center"><span class="spinner"></span></div>`;
  try {
    const j = await gemini([{ text: `Estime la dépense énergétique NETTE (hors métabolisme de repos) de cette séance de sport pour une personne de ${r0(weightAt(curDay))} kg, ${S.profile.sex === "m" ? "homme" : "femme"}, ${S.profile.age} ans. Type : ${SPORTS[$("#wt").value][0]}. Durée indiquée : ${$("#wm").value || "non précisée"} min. Détail : ${det}
Tiens compte du volume (séries × répétitions × charge), des temps de repos probables et de l'intensité. Sois réaliste (la musculation dépense moins qu'on ne croit). Réponds en JSON : {"kcal":num,"minutes":num,"volume_kg":num,"summary":str (1-2 phrases)}` }], { json: true, temp: 0.2 });
    $("#wk").value = r0(j.kcal); if (j.minutes) $("#wm").value = r0(j.minutes);
    $("#wai").innerHTML = `<div class="alert info mt">${esc(j.summary || "")}${j.volume_kg ? `<br>Volume total : ${fmt(j.volume_kg)} kg` : ""}</div>`;
  } catch (e) { $("#wai").innerHTML = `<div class="alert bad mt">${esc(e.message)}</div>`; }
}
function saveWorkout(id) {
  const d = day(curDay);
  if (!$("#wk").value) calcWorkout();
  const o = { id: id || uid(), type: $("#wt").value, name: SPORTS[$("#wt").value][0], minutes: pf($("#wm").value) || 0, detail: $("#wd").value, kcal: pf($("#wk").value) || 0 };
  if (id) d.workouts = d.workouts.map((x) => (x.id === id ? o : x)); else d.workouts.push(o);
  save(); closeSheet(); render();
}
function delWorkout(id) { const d = day(curDay); d.workouts = d.workouts.filter((x) => x.id !== id); save(); closeSheet(); render(); }

// ---------- Vue : Historique ----------
const METRICS = {
  kcal: ["Calories", "kcal", "var(--kcal)"], p: ["Protéines", "g", "var(--p)"], c: ["Glucides", "g", "var(--c)"], f: ["Lipides", "g", "var(--f)"],
  steps: ["Pas", "pas", "var(--steps)"], salt: ["Sel", "g", "#8e8e93"], sugar: ["Sucres", "g", "#ff6482"], fiber: ["Fibres", "g", "var(--ok)"],
};
function metricVal(k, m) {
  if (m === "steps") return (S.days[k] || {}).steps || 0;
  return totals(k)[m];
}
function metricTarget(k, m) {
  if (m === "steps") return null;
  const T = targets(k);
  return { kcal: T.kcal, p: T.p, c: T.c, f: T.f, salt: 5, sugar: 50, fiber: T.fiber }[m];
}
function viewHistory() {
  const ks = lastDays(histRange);
  const [lbl, unit, col] = METRICS[histMetric];
  const vals = ks.map((k) => metricVal(k, histMetric));
  const logged = ks.filter((k, i) => vals[i] > 0);
  const avg = logged.length ? logged.reduce((a, k) => a + metricVal(k, histMetric), 0) / logged.length : 0;
  const tg = ks.map((k) => metricTarget(k, histMetric));
  const avgT = tg[0] != null ? tg.reduce((a, b) => a + b, 0) / tg.length : null;
  let html = `<h1>Historique</h1>
  <div class="seg">${[[7, "S"], [30, "M"], [90, "3M"], [180, "6M"]].map(([n, l]) => `<button class="${histRange === n ? "on" : ""}" onclick="histRange=${n};render()">${l}</button>`).join("")}</div>
  <div class="chips mt">${Object.entries(METRICS).map(([k, [l]]) => `<button class="chip ${k === histMetric ? "on" : ""}" onclick="histMetric='${k}';render()">${l}</button>`).join("")}</div>
  <div class="card"><div class="sub small">MOYENNE${logged.length < ks.length ? " (jours renseignés)" : ""}</div>
  <div class="big">${histMetric === "salt" ? r1(avg) : fmt(avg)} <span class="sub" style="font-size:15px">${unit}</span></div>
  ${avgT ? `<div class="sub small">Objectif moyen : ${histMetric === "salt" ? r1(avgT) : fmt(avgT)} ${unit}</div>` : ""}
  <div class="chart mt">${barChart(ks, vals, tg, col)}</div><div id="tip" class="sub small center" style="min-height:18px"></div></div>`;
  // Répartition des macros
  if (logged.length && ["kcal", "p", "c", "f"].includes(histMetric)) {
    const sum = { p: 0, c: 0, f: 0 };
    for (const k of logged) { const t = totals(k); sum.p += t.p * 4; sum.c += t.c * 4; sum.f += t.f * 9; }
    const tot = sum.p + sum.c + sum.f || 1;
    html += `<div class="card"><h3>Répartition moyenne des calories</h3><div class="bar" style="height:14px;display:flex">
      <i style="width:${sum.p / tot * 100}%;background:var(--p);border-radius:0"></i><i style="width:${sum.c / tot * 100}%;background:var(--c);border-radius:0"></i><i style="width:${sum.f / tot * 100}%;background:var(--f);border-radius:0"></i></div>
      <div class="row between small mt"><span><span class="dot" style="background:var(--p)"></span>Prot. ${r0(sum.p / tot * 100)} %</span><span><span class="dot" style="background:var(--c)"></span>Gluc. ${r0(sum.c / tot * 100)} %</span><span><span class="dot" style="background:var(--f)"></span>Lip. ${r0(sum.f / tot * 100)} %</span></div></div>`;
  }
  // Liste des jours
  html += `<h2>Jours</h2><div class="card"><ul class="list">${ks.slice().reverse().filter((k) => S.days[k] && (S.days[k].entries.length || S.days[k].steps)).slice(0, 60).map((k) => {
    const t = totals(k), T = targets(k);
    return `<li onclick="curDay='${k}';go('today')"><div class="grow"><div>${dayLabel(k)}</div><div class="sub small">P ${r0(t.p)} · G ${r0(t.c)} · L ${r0(t.f)} · ${fmt((S.days[k] || {}).steps || 0)} pas</div></div><b style="color:${t.kcal > T.kcal * 1.05 ? "var(--bad)" : "inherit"}">${fmt(t.kcal)}</b><span class="sub small">/ ${fmt(T.kcal)}</span></li>`;
  }).join("") || `<li class="sub">Aucune donnée pour cette période.</li>`}</ul></div>`;
  return html;
}
function barChart(ks, vals, tg, col) {
  const W = 340, H = 180, pl = 4, pr = 34, pt = 10, pb = 22;
  const raw = Math.max(1, ...vals, ...tg.filter((x) => x != null)) * 1.05;
  const mag = Math.pow(10, Math.floor(Math.log10(raw / 3)));
  const stepV = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((st) => st * 3 >= raw);
  const max = stepV * 3;
  const n = ks.length, bw = (W - pl - pr) / n;
  const y = (v) => pt + (H - pt - pb) * (1 - v / max);
  let s = `<svg viewBox="0 0 ${W} ${H}">`;
  for (let i = 0; i <= 3; i++) {
    const v = (max / 3) * i, yy = y(v);
    s += `<line x1="${pl}" x2="${W - pr}" y1="${yy}" y2="${yy}" stroke="var(--line)" stroke-width=".5" stroke-dasharray="${i ? "2 3" : ""}"/><text x="${W - pr + 4}" y="${yy + 3}">${v >= 1000 ? r1(v / 1000) + "k" : r0(v)}</text>`;
  }
  vals.forEach((v, i) => {
    const x = pl + i * bw + bw * 0.15, w = Math.max(1, bw * 0.7);
    const over = tg[i] != null && v > tg[i] * 1.05 && ["kcal", "salt", "sugar"].includes(histMetric);
    if (v > 0) s += `<rect x="${x}" y="${y(v)}" width="${w}" height="${H - pb - y(v)}" rx="${Math.min(3, w / 2)}" fill="${over ? "var(--bad)" : col}" onclick="tip('${ks[i]}',${v})"/>`;
    else s += `<rect x="${x}" y="${H - pb - 2}" width="${w}" height="2" fill="var(--card2)"/>`;
  });
  // ligne d'objectif
  if (tg[0] != null) {
    const pts = tg.map((v, i) => `${pl + i * bw + bw / 2},${y(v)}`).join(" ");
    s += `<polyline points="${pts}" fill="none" stroke="var(--txt)" stroke-opacity=".5" stroke-width="1.2" stroke-dasharray="4 3"/>`;
  }
  const step = Math.ceil(n / 7);
  ks.forEach((k, i) => {
    if (i % step && i !== n - 1) return;
    const d = parseKey(k);
    const l = n <= 7 ? d.toLocaleDateString("fr-FR", { weekday: "narrow" }) : `${d.getDate()}/${d.getMonth() + 1}`;
    s += `<text x="${pl + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle">${l}</text>`;
  });
  return s + "</svg>";
}
function tip(k, v) { const t = $("#tip"); if (t) t.textContent = `${dayLabel(k)} : ${histMetric === "salt" ? r1(v) : fmt(v)} ${METRICS[histMetric][1]}`; }

// ---------- Vue : Corps ----------
function regression(pts) {
  const n = pts.length; if (n < 2) return null;
  const mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n;
  let num = 0, den = 0;
  for (const [x, y] of pts) { num += (x - mx) * (y - my); den += (x - mx) ** 2; }
  return den ? num / den : 0;
}
function bodyTrend() {
  const since = addDays(dkey(), -21);
  const pts = S.body.filter((b) => b.date >= since && b.weight).map((b) => [(parseKey(b.date) - parseKey(since)) / 864e5, b.weight]).sort((a, b) => a[0] - b[0]);
  if (pts.length < 4) return null;
  const span = pts[pts.length - 1][0] - pts[0][0];
  if (span < 10) return null;
  return { slopeWeek: regression(pts) * 7, n: pts.length, span };
}
function viewBody() {
  const list = S.body.slice().sort((a, b) => a.date.localeCompare(b.date));
  const last = list[list.length - 1];
  const pl = plan();
  const tr = bodyTrend();
  let html = `<h1>Corps</h1>
  <div class="card"><div class="grid2"><div><div class="sub small">Poids actuel</div><div class="big">${last ? r1(last.weight) : r1(S.profile.weight)} <span class="sub" style="font-size:15px">kg</span></div></div>
  <div><div class="sub small">Masse grasse</div><div class="big">${bfAt(dkey()) ? r1(bfAt(dkey())) + " %" : "–"}</div></div></div>
  <button class="btn block mt" onclick="sheetBody()">+ Nouvelle mesure</button></div>`;
  // Objectif
  if (S.profile.mode === "auto") {
    html += `<div class="card"><h3>Objectif : ${GOALS[S.profile.goal]}</h3>
    ${S.profile.goal !== "maintain" && S.profile.goal !== "recomp" ? `<div class="kv"><span>Poids visé</span><b>${r1(pl.targetWeight)} kg</b></div><div class="kv"><span>Rythme prévu</span><b>${r1(pl.rate * (S.profile.goal === "gain" ? 1 : -1))} kg/sem.</b></div>` : ""}
    ${pl.weeks ? `<div class="kv"><span>Durée restante</span><b>${pl.weeks} semaines</b></div><div class="kv"><span>Fin estimée</span><b>${parseKey(addDays(dkey(), pl.weeks * 7)).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}</b></div>` : ""}
    <div class="kv"><span>Maintenance estimée</span><b>${fmt(pl.maint)} kcal</b></div>
    <div class="kv"><span>Écart calorique</span><b>${pl.delta >= 0 ? "+" : ""}${fmt(pl.delta)} kcal/j</b></div>
    ${S.profile.adjust ? `<div class="kv"><span>Ajustement selon tes résultats</span><b>${S.profile.adjust > 0 ? "+" : ""}${fmt(S.profile.adjust)} kcal/j</b></div>` : ""}
    ${pl.warnings.map((w) => `<div class="alert warn"><span>⚠️</span><span>${esc(w)}</span></div>`).join("")}</div>`;
  }
  // Tendance & ajustement
  html += `<div class="card"><h3>Ajustement de la diète</h3>`;
  if (!tr) html += `<p class="sub small">Pèse-toi au moins 4 fois sur 10 jours ou plus (idéalement le matin à jeun) pour que l'app compare ta progression réelle au plan et propose un ajustement.</p>`;
  else {
    const expected = S.profile.goal === "gain" ? pl.rate : S.profile.goal === "maintain" ? 0 : S.profile.goal === "recomp" ? -0.05 : -pl.rate;
    const diff = expected - tr.slopeWeek; // kg/sem
    const adj = clamp(Math.round((diff * 7700) / 7 / 25) * 25, -300, 300);
    html += `<div class="kv"><span>Tendance réelle (21 j)</span><b>${tr.slopeWeek >= 0 ? "+" : ""}${tr.slopeWeek.toFixed(2).replace(".", ",")} kg/sem.</b></div>
    <div class="kv"><span>Tendance prévue</span><b>${expected >= 0 ? "+" : ""}${expected.toFixed(2).replace(".", ",")} kg/sem.</b></div>`;
    if (Math.abs(adj) >= 75 && S.profile.mode === "auto") {
      html += `<div class="alert info"><span>📈</span><span>Ta progression ${(S.profile.goal === "gain") === (diff > 0) ? "est plus lente que" : "va plus vite que"} prévu. Proposition : <b>${adj > 0 ? "+" : ""}${adj} kcal/jour</b>.</span></div>
      <button class="btn block" onclick="applyAdjust(${adj})">Appliquer l'ajustement</button>`;
    } else html += `<div class="alert ok"><span>👌</span><span>Tu es dans les clous, aucun ajustement nécessaire.</span></div>`;
    if (S.profile.adjust) html += `<button class="link mt" onclick="applyAdjust(-S.profile.adjust)">Réinitialiser l'ajustement (${S.profile.adjust > 0 ? "+" : ""}${S.profile.adjust} kcal)</button>`;
  }
  html += `</div>`;
  // Graphiques
  if (list.length >= 2) {
    html += `<div class="card"><h3>Poids</h3><div class="chart">${lineChart(list.filter((b) => b.weight).map((b) => [b.date, b.weight]), "var(--acc)", pl.targetWeight)}</div></div>`;
    const bfs = list.filter((b) => b.bodyfat).map((b) => [b.date, b.bodyfat]);
    if (bfs.length >= 2) html += `<div class="card"><h3>Masse grasse (%)</h3><div class="chart">${lineChart(bfs, "var(--f)", S.profile.targetBf)}</div></div>`;
  }
  html += `<h2>Mesures</h2><div class="card"><ul class="list">${list.slice().reverse().map((b) => `<li onclick="sheetBody('${b.date}')"><div class="grow">${parseKey(b.date).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" })}</div><b>${b.weight ? r1(b.weight) + " kg" : ""}</b><span class="sub">${b.bodyfat ? r1(b.bodyfat) + " %" : ""}</span></li>`).join("") || `<li class="sub">Aucune mesure.</li>`}</ul></div>`;
  return html;
}
function applyAdjust(a) { S.profile.adjust = (S.profile.adjust || 0) + a; save(); render(); toast("Objectif ajusté ✓"); }
function lineChart(pts, col, target) {
  const W = 340, H = 170, pl = 4, pr = 34, pt = 10, pb = 22;
  const xs = pts.map((p) => parseKey(p[0]).getTime());
  const vs = pts.map((p) => p[1]).concat(target ? [target] : []);
  let mn = Math.min(...vs), mx = Math.max(...vs); const pad = Math.max(0.5, (mx - mn) * 0.1); mn -= pad; mx += pad;
  const x0 = xs[0], x1 = Math.max(xs[xs.length - 1], x0 + 864e5);
  const X = (t) => pl + ((t - x0) / (x1 - x0)) * (W - pl - pr), Y = (v) => pt + (H - pt - pb) * (1 - (v - mn) / (mx - mn));
  let s = `<svg viewBox="0 0 ${W} ${H}">`;
  for (let i = 0; i <= 3; i++) { const v = mn + ((mx - mn) / 3) * i; s += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)" stroke-width=".5" stroke-dasharray="2 3"/><text x="${W - pr + 4}" y="${Y(v) + 3}">${r1(v)}</text>`; }
  if (target) s += `<line x1="${pl}" x2="${W - pr}" y1="${Y(target)}" y2="${Y(target)}" stroke="var(--ok)" stroke-dasharray="5 4"/>`;
  // moyenne mobile 7 jours
  const ma = pts.map((p, i) => { const t = xs[i]; const w = pts.filter((q, j) => xs[j] <= t && xs[j] > t - 7 * 864e5); return [t, w.reduce((a, q) => a + q[1], 0) / w.length]; });
  s += `<polyline points="${ma.map(([t, v]) => `${X(t)},${Y(v)}`).join(" ")}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linejoin="round"/>`;
  pts.forEach((p, i) => (s += `<circle cx="${X(xs[i])}" cy="${Y(p[1])}" r="2.5" fill="${col}" fill-opacity=".45"/>`));
  [x0, x1].forEach((t, i) => { const d = new Date(t); s += `<text x="${X(t)}" y="${H - 6}" text-anchor="${i ? "end" : "start"}">${d.getDate()}/${d.getMonth() + 1}</text>`; });
  return s + "</svg>";
}
function sheetBody(date) {
  const b = date ? S.body.find((x) => x.date === date) : null;
  openSheet("Mesure", `<div style="padding:0 16px">
    <label class="f">Date</label><input type="date" id="bd" value="${date || dkey()}">
    <div class="grid2"><div><label class="f">Poids (kg)</label><input type="text" inputmode="decimal" step="0.1" id="bw" value="${b ? b.weight || "" : ""}"></div>
    <div><label class="f">Masse grasse (%)</label><input type="text" inputmode="decimal" step="0.1" id="bf" value="${b ? b.bodyfat || "" : ""}" placeholder="facultatif"></div></div>
    <button class="btn block mt" onclick="saveBody('${date || ""}')">Enregistrer</button>
    ${b ? `<button class="btn danger block mt" onclick="S.body=S.body.filter(x=>x.date!=='${date}');save();closeSheet();render()">Supprimer</button>` : ""}
    <p class="sub small mt">Conseil : pèse-toi le matin à jeun, après être passé aux toilettes. Seule la tendance compte, pas les variations d'un jour.</p></div>`);
}
function saveBody(old) {
  const date = $("#bd").value || dkey();
  const w = pf($("#bw").value) || null, bf = pf($("#bf").value) || null;
  if (!w && !bf) return toast("Indique un poids ou une masse grasse");
  S.body = S.body.filter((x) => x.date !== date && x.date !== old);
  S.body.push({ date, weight: w, bodyfat: bf });
  save(); closeSheet(); render();
}

// ---------- Vue : Coach IA ----------
function viewCoach() {
  const A = alerts();
  let html = `<h1>Coach IA</h1>`;
  if (!S.settings.geminiKey) html += `<div class="card"><p>Le coach utilise l'IA Gemini de Google, gratuite avec une clé personnelle (2 minutes à créer, aucune carte bancaire).</p><button class="btn block" onclick="go('settings')">Ajouter ma clé</button></div>`;
  html += `<div class="card"><h3>Alertes</h3>${A.length ? A.map((a) => `<div class="alert ${a[0]}"><span>${a[1]}</span><span>${esc(a[2])}</span></div>`).join("") : `<div class="alert ok"><span>✅</span><span>Rien à signaler aujourd'hui.</span></div>`}</div>
  <div class="grid2" style="margin:0 16px">
    <button class="card btn sec" style="margin:0;text-align:left" onclick="sheetAdd(defaultMeal(),'photo')"><div style="font-size:26px">📷</div><b>Photo d'un repas</b><div class="sub small">Calories et macros</div></button>
    <button class="card btn sec" style="margin:0;text-align:left" onclick="sheetFridge()"><div style="font-size:26px">🧊</div><b>Que cuisiner ?</b><div class="sub small">Avec ton frigo</div></button>
    <button class="card btn sec" style="margin:0;text-align:left" onclick="aiReview()"><div style="font-size:26px">📊</div><b>Bilan 14 jours</b><div class="sub small">Carences, excès</div></button>
    <button class="card btn sec" style="margin:0;text-align:left" onclick="sheetWorkout()"><div style="font-size:26px">🏋️</div><b>Analyser ma séance</b><div class="sub small">Calories dépensées</div></button>
  </div>
  <div id="coachOut"></div>
  <h2>Discussion</h2><div class="card" id="chat">${S.chat.slice(-20).map((m) => `<div class="bubble ${m.r}">${m.r === "ai" ? md(m.t) : esc(m.t)}</div>`).join("") || `<p class="sub small">Pose une question : « Que manger ce soir pour finir mes protéines ? », « Est-ce que je mange trop salé ? »…</p>`}</div>
  <div class="row" style="margin:0 16px"><input type="text" id="chatIn" placeholder="Ta question…" enterkeyhint="send" onkeydown="if(event.key==='Enter')chatSend()"><button class="btn" onclick="chatSend()">↑</button></div>
  ${S.chat.length ? `<div class="center"><button class="link small" onclick="S.chat=[];save();render()">Effacer la discussion</button></div>` : ""}<div style="height:20px"></div>`;
  return html;
}
function historySummary(n = 14) {
  const ks = lastDays(n).filter((k) => S.days[k] && S.days[k].entries.length);
  const foodCount = {};
  const lines = ks.map((k) => {
    const t = totals(k), T = targets(k), d = S.days[k];
    d.entries.forEach((e) => (foodCount[e.name] = (foodCount[e.name] || 0) + 1));
    const nova4 = d.entries.filter((e) => e.nova === 4).length;
    return `${k} : ${r0(t.kcal)}/${r0(T.kcal)} kcal, P ${r0(t.p)}/${r0(T.p)}, G ${r0(t.c)}, L ${r0(t.f)}, sat ${r0(t.satfat)}, sucres ${r0(t.sugar)}, fibres ${r0(t.fiber)}, sel ${r1(t.salt)} g, ${d.steps || 0} pas, sport ${r0((d.workouts || []).reduce((a, w) => a + w.kcal, 0))} kcal, ${nova4} produits NOVA 4`;
  });
  const top = Object.entries(foodCount).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([n, c]) => `${n} (×${c})`).join(", ");
  const adds = new Set(); ks.forEach((k) => S.days[k].entries.forEach((e) => (e.additives || []).forEach((a) => RISKY_ADDITIVES[a] && adds.add(a + " " + RISKY_ADDITIVES[a][1]))));
  return { ks, text: `Journal des ${ks.length} derniers jours renseignés :\n${lines.join("\n")}\nAliments les plus fréquents : ${top}\nAdditifs controversés consommés : ${[...adds].join(", ") || "aucun"}` };
}
async function aiReview() {
  const out = $("#coachOut");
  const h = historySummary(14);
  if (h.ks.length < 3) { out.innerHTML = `<div class="card"><div class="alert info">Renseigne au moins 3 jours de repas pour obtenir un bilan.</div></div>`; return; }
  out.innerHTML = `<div class="card center"><span class="spinner"></span><p class="sub">Analyse de tes 14 derniers jours…</p></div>`;
  try {
    const txt = await gemini([{ text: `Tu es un nutritionniste du sport bienveillant et précis. Analyse le journal alimentaire ci-dessous et rédige un bilan en français (300 mots max) avec :
1. **Points forts** (2-3 puces)
2. **Alertes** : excès (sel, sucres, graisses saturées, ultra-transformés, alcool, additifs) ou carences probables (protéines, fibres, oméga-3/poisson, fruits et légumes, calcium, fer…) déduites des aliments consommés. Sois concret avec les chiffres.
3. **Actions** : 3 à 5 aliments ou recettes simples à intégrer, adaptés aux habitudes observées.
Pas de diagnostic médical. ${userContext()}
${h.text}` }]);
    out.innerHTML = `<div class="card"><h3>Bilan de tes 14 derniers jours</h3>${md(txt)}</div>`;
  } catch (e) { out.innerHTML = `<div class="card"><div class="alert bad">${esc(e.message)}</div></div>`; }
}
function sheetFridge() {
  openSheet("Que cuisiner ?", `<div style="padding:0 16px">
    <p class="sub small">Indique ce que tu as à la maison (ou prends ton frigo en photo). L'IA propose des recettes qui collent à ce qu'il te reste pour la journée.</p>
    <label class="f">Ingrédients disponibles</label><textarea id="fing" placeholder="Ex. : 4 œufs, épinards, riz, thon en boîte, yaourt, tomates, feta…">${esc(localStorage.getItem("macro_fridge") || "")}</textarea>
    <label class="btn sec block center mt" style="display:block">📷 Ajouter une photo du frigo<input type="file" accept="image/*" capture="environment" id="ffile" class="hidden" onchange="$('#fphoto').textContent=this.files[0]?'Photo ajoutée ✓':''"></label><div id="fphoto" class="sub small center"></div>
    <label class="f">Repas</label><select id="fmeal">${MEALS.map(([m, l]) => `<option value="${l}" ${m === defaultMeal() ? "selected" : ""}>${l}</option>`).join("")}</select>
    <label class="f">Envie particulière (facultatif)</label><input type="text" id="fwish" placeholder="Rapide, végétarien, sucré…">
    <button class="btn block mt" onclick="aiFridge()">✨ Proposer des recettes</button>
    <div id="fres"></div></div>`);
}
async function aiFridge() {
  const ing = $("#fing").value.trim(); localStorage.setItem("macro_fridge", ing);
  const file = $("#ffile").files[0];
  if (!ing && !file) return toast("Indique tes ingrédients ou ajoute une photo");
  $("#fres").innerHTML = `<div class="mt center"><span class="spinner"></span></div>`;
  try {
    const h = historySummary(7);
    const parts = [{ text: `Tu es un coach nutrition et cuisinier. ${userContext()}
Tendances récentes de l'utilisateur (pour corriger les excès ou manques répétés) :\n${h.text.slice(0, 2500)}
Repas à préparer : ${$("#fmeal").value}. Ingrédients disponibles : ${ing || "voir la photo"}. ${$("#fwish").value ? "Envie : " + $("#fwish").value : ""}
Propose 2 ou 3 recettes réalisables principalement avec ces ingrédients (de base comme sel, poivre, huile, épices supposés disponibles) qui aident à atteindre ce qu'il reste des objectifs du jour sans les dépasser. Pour chaque recette : nom en gras, quantités en grammes pour 1 personne, étapes courtes, et une ligne « ≈ X kcal · P X g · G X g · L X g ». Termine par 1 conseil si un ingrédient manquant serait utile (ex. poisson pour les oméga-3). Format markdown simple, en français.` }];
    if (file) parts.push({ inline_data: { mime_type: "image/jpeg", data: await imgToBase64(file) } });
    const txt = await gemini(parts, { temp: 0.7 });
    $("#fres").innerHTML = `<div class="card" style="margin:12px 0">${md(txt)}</div>`;
  } catch (e) { $("#fres").innerHTML = `<div class="alert bad mt">${esc(e.message)}</div>`; }
}
async function chatSend() {
  const inp = $("#chatIn"), q = inp.value.trim();
  if (!q) return;
  S.chat.push({ r: "me", t: q }); inp.value = ""; save(); render();
  $("#chat").insertAdjacentHTML("beforeend", `<div class="bubble ai" id="typing"><span class="spinner"></span></div>`);
  $("#chatIn").scrollIntoView({ behavior: "smooth", block: "end" });
  try {
    const h = historySummary(7);
    const conv = S.chat.slice(-8).map((m) => (m.r === "me" ? "Utilisateur : " : "Coach : ") + m.t).join("\n");
    const txt = await gemini([{ text: `Tu es le coach nutrition et sport de l'utilisateur dans son app de suivi. Réponds en français, de façon concise (150 mots max sauf si une recette est demandée), concrète et bienveillante. Pas de diagnostic médical : oriente vers un professionnel si nécessaire.
${userContext()}
${h.text.slice(0, 3000)}
Conversation :\n${conv}\nCoach :` }], { temp: 0.6 });
    S.chat.push({ r: "ai", t: txt });
  } catch (e) { S.chat.push({ r: "ai", t: "⚠️ " + e.message }); }
  save(); if (tab === "coach") { render(); $("#chatIn").scrollIntoView({ block: "end" }); }
}

// ---------- Vue : Profil / réglages ----------
function viewSettings() {
  const p = S.profile, pl = p.startDate ? plan() : null, T = p.startDate ? targets() : null;
  const opt = (v, cur, l) => `<option value="${v}" ${String(v) === String(cur) ? "selected" : ""}>${l}</option>`;
  return `<h1>Profil</h1>
  <div class="card"><h3>Moi</h3>
    <div class="grid2"><div><label class="f">Sexe</label><select id="s_sex">${opt("m", p.sex, "Homme")}${opt("f", p.sex, "Femme")}</select></div>
    <div><label class="f">Âge</label><input type="text" inputmode="numeric" id="s_age" value="${p.age}"></div>
    <div><label class="f">Taille (cm)</label><input type="text" inputmode="numeric" id="s_height" value="${p.height}"></div>
    <div><label class="f">Poids (kg)</label><input type="text" inputmode="decimal" step="0.1" id="s_weight" value="${p.weight}"></div>
    <div><label class="f">Masse grasse (%)</label><input type="text" inputmode="decimal" step="0.1" id="s_bodyfat" value="${p.bodyfat || ""}" placeholder="facultatif"></div>
    <div><label class="f">Pas / jour habituels</label><input type="text" inputmode="numeric" id="s_typicalSteps" value="${p.typicalSteps}"></div></div>
    <label class="f">Activité hors sport (travail, quotidien)</label><select id="s_work">${opt("1.2", p.work, "Plutôt assis (bureau)")}${opt("1.3", p.work, "Souvent debout")}${opt("1.45", p.work, "Travail physique")}</select>
  </div>
  <div class="card"><h3>Objectifs</h3>
    <div class="seg" style="margin:6px 0 4px"><button id="m_auto" class="${p.mode === "auto" ? "on" : ""}">Plan calculé</button><button id="m_manual" class="${p.mode === "manual" ? "on" : ""}">Saisie manuelle</button></div>
    <div id="autoBox" class="${p.mode === "auto" ? "" : "hidden"}">
      <label class="f">But</label><select id="s_goal">${Object.entries(GOALS).map(([k, l]) => opt(k, p.goal, l)).join("")}</select>
      <div class="grid2"><div id="tw"><label class="f">Poids visé (kg)</label><input type="text" inputmode="decimal" step="0.1" id="s_targetWeight" value="${p.targetWeight || ""}" placeholder="auto"></div>
      <div id="tbf"><label class="f">Masse grasse visée (%)</label><input type="text" inputmode="decimal" step="0.1" id="s_targetBf" value="${p.targetBf || ""}" placeholder="facultatif"></div>
      <div><label class="f">Durée voulue (semaines)</label><input type="text" inputmode="numeric" id="s_weeks" value="${p.weeks || ""}" placeholder="${pl && pl.recWeeks ? "conseillé : " + pl.recWeeks : "auto"}"></div></div>
      ${pl ? `<div class="alert info mt"><span>📋</span><span>Durée conseillée : <b>${pl.recWeeks || "–"} semaines</b>. Métabolisme de base ${fmt(pl.bmr)} kcal, maintenance ≈ ${fmt(pl.maint)} kcal. Objectif aujourd'hui : <b>${fmt(T.kcal)} kcal</b>, P ${r0(T.p)} g, G ${r0(T.c)} g, L ${r0(T.f)} g.</span></div>${pl.warnings.map((w) => `<div class="alert warn"><span>⚠️</span><span>${esc(w)}</span></div>`).join("")}` : ""}
    </div>
    <div id="manBox" class="${p.mode === "manual" ? "" : "hidden"}">
      <div class="grid2"><div><label class="f">Calories (kcal)</label><input type="text" inputmode="numeric" id="mm_kcal" value="${p.manual.kcal}"></div>
      <div><label class="f">Protéines (g)</label><input type="text" inputmode="numeric" id="mm_p" value="${p.manual.p}"></div>
      <div><label class="f">Glucides (g)</label><input type="text" inputmode="numeric" id="mm_c" value="${p.manual.c}"></div>
      <div><label class="f">Lipides (g)</label><input type="text" inputmode="numeric" id="mm_f" value="${p.manual.f}"></div></div>
      <label class="row mt small"><input type="checkbox" id="mm_add" ${p.manual.addActivity ? "checked" : ""}> Ajouter les calories des pas et du sport</label>
    </div>
    <label class="f">Part des calories d'activité ajoutées à l'objectif : <b id="pctv">${p.activityPct} %</b></label>
    <input type="range" min="0" max="100" step="5" id="s_activityPct" value="${p.activityPct}" style="width:100%">
    <p class="sub small">Les montres et formules surestiment souvent la dépense : 50 à 75 % est un compromis prudent.</p>
    <button class="btn block mt" id="saveProfile">Enregistrer</button>
  </div>
  <div class="card"><h3>Coach IA (gratuit)</h3>
    <p class="sub small">1. Va sur <b>aistudio.google.com</b> avec un compte Google · 2. « Get API key » → « Create API key » · 3. Colle la clé ici. Aucune carte bancaire. La clé reste sur ton téléphone.</p>
    <input type="password" id="s_key" value="${esc(S.settings.geminiKey)}" placeholder="AQ.… ou AIza…" autocomplete="off">
    ${S.settings.models.length ? `<label class="f">Modèle</label><select id="s_model">${S.settings.models.map((m) => opt(m, S.settings.model, m)).join("")}</select>` : ""}
    <button class="btn sec block mt" id="testKey">Enregistrer et tester la clé</button><div id="keyRes"></div>
    <button class="btn sec block mt" onclick="aiDiagnostic()">🩺 Diagnostic IA (teste chaque modèle)</button><div id="diagRes"></div>
    <p class="sub small mt">Offre gratuite : les données envoyées (photos, journal) peuvent servir à Google pour améliorer ses modèles. Ne mets pas d'informations sensibles dans la discussion.</p>
  </div>
  <div class="card"><h3>Sauvegarde</h3><p class="sub small">Tes données sont uniquement sur ce téléphone. Exporte-les régulièrement (fichier à garder dans Fichiers / iCloud).</p>
    <div class="grid2"><button class="btn sec" onclick="exportData()">Exporter</button><label class="btn sec center">Importer<input type="file" accept="application/json,.json" class="hidden" onchange="importData(this.files[0])"></label></div>
    <button class="btn danger block mt" onclick="if(confirm('Effacer toutes les données ?')){localStorage.removeItem(KEY);location.reload()}">Tout effacer</button>
  </div>
  <p class="sub small center"><b>Version ${APP_VERSION}</b><br>Données produits : Open Food Facts (licence ODbL). Estimations indicatives, ne remplacent pas l'avis d'un professionnel de santé.</p><div style="height:20px"></div>`;
}
function bindSettings() {
  const p = S.profile;
  const setMode = (m) => { p.mode = m; $("#m_auto").classList.toggle("on", m === "auto"); $("#m_manual").classList.toggle("on", m === "manual"); $("#autoBox").classList.toggle("hidden", m !== "auto"); $("#manBox").classList.toggle("hidden", m !== "manual"); };
  $("#m_auto").onclick = () => setMode("auto");
  $("#m_manual").onclick = () => setMode("manual");
  $("#s_activityPct").oninput = (e) => ($("#pctv").textContent = e.target.value + " %");
  const goalVis = () => { const g = $("#s_goal").value; $("#tw").classList.toggle("hidden", ["maintain", "recomp"].includes(g)); };
  $("#s_goal").onchange = goalVis; goalVis();
  $("#saveProfile").onclick = () => {
    const num = (id) => { const v = pf($("#" + id).value); return isNaN(v) ? null : v; };
    const oldGoal = p.goal, oldWeeks = p.weeks, oldTw = p.targetWeight;
    p.sex = $("#s_sex").value; p.age = num("s_age") || 30; p.height = num("s_height") || 170;
    const newW = num("s_weight") || 70;
    if (newW !== p.weight) { S.body = S.body.filter((b) => b.date !== dkey()); S.body.push({ date: dkey(), weight: newW, bodyfat: num("s_bodyfat") }); }
    p.weight = newW; p.bodyfat = num("s_bodyfat"); p.typicalSteps = num("s_typicalSteps") || 7000; p.work = $("#s_work").value;
    p.goal = $("#s_goal").value; p.targetWeight = num("s_targetWeight"); p.targetBf = num("s_targetBf"); p.weeks = num("s_weeks");
    p.activityPct = +$("#s_activityPct").value;
    p.manual = { kcal: num("mm_kcal") || 2000, p: num("mm_p") || 120, c: num("mm_c") || 200, f: num("mm_f") || 65, addActivity: $("#mm_add").checked };
    if (!p.startDate || oldGoal !== p.goal || oldWeeks !== p.weeks || oldTw !== p.targetWeight) { p.startDate = dkey(); p.adjust = 0; }
    save(); toast("Profil enregistré ✓"); render();
  };
  $("#testKey").onclick = async () => {
    const k = $("#s_key").value.replace(/\s+/g, "");
    if (k !== S.settings.geminiKey) S.settings.models = [];
    S.settings.geminiKey = k;
    if ($("#s_model")) S.settings.model = $("#s_model").value;
    save();
    if (!k) return;
    $("#keyRes").innerHTML = `<div class="mt center"><span class="spinner"></span></div>`;
    try {
      const ms = await listModels(k);
      S.settings.models = ms;
      if (!ms.includes(S.settings.model)) S.settings.model = ms[0];
      save();
      await gemini([{ text: "Réponds juste OK." }]);
      render(); toast("Clé IA fonctionnelle ✓");
    } catch (e) { $("#keyRes").innerHTML = `<div class="alert bad mt">${esc(e.message)}</div>`; }
  };
}
function exportData() {
  const blob = new Blob([JSON.stringify(S)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = `macro-sauvegarde-${dkey()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
}
function importData(file) {
  if (!file) return;
  const r = new FileReader();
  r.onload = () => {
    try { const j = JSON.parse(r.result); if (!j.profile) throw 0; S = deepMerge(structuredClone(DEFAULT), j); save(); toast("Données importées ✓"); render(); }
    catch (e) { toast("Fichier invalide"); }
  };
  r.readAsText(file);
}

// ---------- Démarrage ----------
if (S.settings.modelsVer !== APP_VERSION) { S.settings.models = []; S.settings.model = ""; S.settings.modelsVer = APP_VERSION; save(); }
importFromHash();
window.addEventListener("hashchange", () => { importFromHash(); render(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden && tab === "today" && !sheetEl) { if (curDay !== dkey() && curDay === addDays(dkey(), -1)) curDay = dkey(); render(); } });
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
render();

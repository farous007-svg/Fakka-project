/* Ba2y app — real-time wallet on Firebase (Auth + Firestore).
 * Money is fake but fully tracked: every transfer is a permanent transaction record, and
 * balances update live on every device. Amounts are integer piasters (1 EGP = 100).
 * Security (no creating money, no overspending) is enforced server-side by firestore.rules.
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, collection, query, where,
  onSnapshot, writeBatch, serverTimestamp, increment,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "../firebase-config.js";

const I = window.Ba2yI18n;
const t = I.t;
const $ = (sel, root) => (root || document).querySelector(sel);
const view = $("#view");

const START = { customer: 1000, shop: 50000, charity: 0 }; // must match firestore.rules
const MAX_CHANGE = 2000; // EGP 20 per change
const MAX_TX = 100000; // EGP 1,000 per transfer
const EMAIL_DOMAIN = "@ba2y.app";

/* ---------- Firebase ---------- */
const params = new URLSearchParams(location.search);
const useEmulator = params.has("emu");
const configured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);
let auth, db;
if (configured || useEmulator) {
  const cfg = configured ? firebaseConfig : { apiKey: "demo-key", projectId: "demo-ba2y", authDomain: "demo-ba2y.firebaseapp.com", appId: "demo" };
  const app = initializeApp(cfg);
  auth = getAuth(app);
  db = getFirestore(app);
  if (useEmulator) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
  }
}

/* ---------- state ---------- */
const state = { authReady: false, user: null, profile: null, profileLoaded: false, txs: [], txLoaded: false, signingUp: false };
let unsubs = [];
let lastBalance = null;
const freshTx = new Set();

/* ---------- helpers ---------- */
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function latinDigits(s) { return String(s).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)); }
function normPhone(s) { return latinDigits(s).replace(/\D/g, "").replace(/^(?:0020|20)(?=1)/, "0"); }
const validPhone = (p) => /^01\d{9}$/.test(p);
function parseAmount(s) {
  const v = latinDigits(s).replace(/[٫,]/g, ".").trim();
  if (!/^\d+(\.\d{0,2})?$/.test(v)) return NaN;
  return Math.round(parseFloat(v) * 100);
}
const money = (p, sign) => I.money(p / 100, sign);
const plain = (p) => (p / 100).toFixed(2);
const locale = () => (I.lang === "ar" ? "ar-EG" : "en-GB");
function toDate(ts) { return ts && ts.toDate ? ts.toDate() : ts instanceof Date ? ts : new Date(); }
function fmtTime(ts, long) {
  const d = toDate(ts);
  const time = d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", ...(long ? { second: "2-digit" } : {}) });
  if (long) return d.toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short", year: "numeric" }) + " · " + time;
  return (new Date().toDateString() === d.toDateString() ? t("today") : d.toLocaleDateString(locale(), { day: "numeric", month: "short" })) + " · " + time;
}
function prettyPhone(p) { return p ? `<span dir="ltr">${esc(p.replace(/(\d{3})(\d{4})(\d{4})/, "$1 $2 $3"))}</span>` : ""; }
function initial(name) { return esc((name || "?").trim().charAt(0).toUpperCase()); }
function randomCode() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const r = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(r, (x) => A[x % A.length]).join("");
}
function appLink(hash) { return location.origin + location.pathname + location.search + "#" + hash; }
function friendlyError(e) {
  const c = (e && e.code) || "";
  if (c.includes("permission-denied")) return t("err.denied");
  if (c.includes("unavailable") || c.includes("network")) return t("err.offline");
  if (c.includes("email-already-in-use")) return t("err.exists");
  if (c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found") || c.includes("invalid-email")) return t("err.login");
  if (c.includes("too-many-requests")) return t("err.tooMany");
  if (c.includes("weak-password")) return t("err.pin");
  console.error(e);
  return t("err.generic");
}
function busy(btn, on) { if (!btn) return; btn.disabled = on; btn.dataset.label ??= btn.textContent; btn.textContent = on ? "…" : btn.dataset.label; }

/* ---------- data: listeners ---------- */
function startListeners(uid) {
  stopListeners();
  unsubs.push(onSnapshot(doc(db, "users", uid), (snap) => {
    state.profile = snap.exists() ? { uid, ...snap.data() } : null;
    state.profileLoaded = true;
    $("#live").hidden = snap.metadata.fromCache;
    render();
  }, (e) => { console.error(e); state.profileLoaded = true; render(); }));

  const q = query(collection(db, "transactions"), where("participants", "array-contains", uid));
  unsubs.push(onSnapshot(q, (snap) => {
    if (state.txLoaded) {
      snap.docChanges().forEach((ch) => {
        if (ch.type !== "added") return;
        freshTx.add(ch.doc.id);
        const d = ch.doc.data({ serverTimestamps: "estimate" });
        if (d.to === uid && d.from !== uid && !ch.doc.metadata.hasPendingWrites) {
          toast(t("toast.in", { v: money(d.amount, "+"), name: d.fromName || t("brand") }));
          if (navigator.vibrate) navigator.vibrate([60, 40, 60]);
        }
      });
    }
    state.txs = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }))
      .sort((a, b) => toDate(b.at) - toDate(a.at));
    state.txLoaded = true;
    render();
  }, (e) => console.error(e)));
}
function stopListeners() { unsubs.forEach((u) => u()); unsubs = []; }

/* ---------- data: writes ---------- */
async function lookup(phone) {
  const snap = await getDoc(doc(db, "phones", phone));
  return snap.exists() ? { phone, ...snap.data() } : null;
}

/** Move money from me to someone else. Server rules verify everything again. */
async function transfer(kind, target, amount) {
  const me = state.profile;
  const txRef = doc(collection(db, "transactions"));
  const b = writeBatch(db);
  b.set(txRef, {
    from: me.uid, to: target.uid, amount, kind, participants: [me.uid, target.uid],
    fromName: me.name, fromPhone: me.phone, toName: target.name, toPhone: target.phone, at: serverTimestamp(),
  });
  b.update(doc(db, "users", me.uid), { balance: increment(-amount), lastTx: txRef.id });
  b.update(doc(db, "users", target.uid), { balance: increment(amount), lastTx: txRef.id });
  await b.commit();
  return txRef.id;
}

async function collectClaim(code, claim) {
  const me = state.profile;
  const txRef = doc(collection(db, "transactions"));
  const b = writeBatch(db);
  b.set(txRef, {
    from: claim.shop, to: me.uid, amount: claim.amount, kind: "change", participants: [claim.shop, me.uid],
    fromName: claim.shopName, fromPhone: claim.shopPhone, toName: me.name, toPhone: me.phone, claim: code, at: serverTimestamp(),
  });
  b.update(doc(db, "users", claim.shop), { balance: increment(-claim.amount), lastTx: txRef.id });
  b.update(doc(db, "users", me.uid), { balance: increment(claim.amount), lastTx: txRef.id });
  b.update(doc(db, "claims", code), { status: "claimed", claimedBy: me.uid, claimedName: me.name, txId: txRef.id, claimedAt: serverTimestamp() });
  await b.commit();
}

/* ---------- rendering ---------- */
function render() {
  if (!configured && !useEmulator) return renderSetup();
  $("#logout").hidden = !state.user;
  if (!state.authReady) return spinner();
  if (!state.user) return renderAuth();
  if (!state.profileLoaded || (!state.profile && state.signingUp)) return spinner();
  if (!state.profile) return renderIncomplete();
  const p = state.profile;
  if (p.role === "shop") renderShop(p); else if (p.role === "charity") renderCharity(p); else renderCustomer(p);
  I.apply(view);
  const amt = $(".balance .amount", view);
  if (amt && lastBalance !== null && lastBalance !== p.balance) { amt.classList.remove("bump"); void amt.offsetWidth; amt.classList.add("bump"); }
  lastBalance = p.balance;
  handleHash();
}
function spinner() { view.innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span></div>`; }

function renderSetup() {
  view.innerHTML = `<div class="card stack setup">
    <h1 data-i18n="setup.title"></h1>
    <p data-i18n="setup.body"></p>
    <p class="muted small" data-i18n="setup.hint"></p>
  </div>`;
  I.apply(view);
}

function renderIncomplete() {
  view.innerHTML = `<div class="card stack center-text"><p data-i18n="incomplete"></p>
    <button class="btn btn-primary" id="inc-out" data-i18n="logout"></button></div>`;
  I.apply(view);
  $("#inc-out").onclick = () => signOut(auth);
}

let authTab = "signup";
function renderAuth() {
  const preRole = ["shop", "charity"].includes(params.get("role")) ? params.get("role") : "customer";
  const signup = authTab === "signup";
  view.innerHTML = `<div class="stack">
    <div class="hero"><div class="coin-mark" aria-hidden="true">ب</div>
      <h1 class="wordmark" data-i18n="tagline"></h1><p class="muted" style="margin:.3rem 0 0" data-i18n="auth.sub"></p></div>
    <div class="tabs" role="tablist">
      <button role="tab" type="button" data-tab="signup" aria-selected="${signup}" data-i18n="auth.signup"></button>
      <button role="tab" type="button" data-tab="login" aria-selected="${!signup}" data-i18n="auth.login"></button>
    </div>
    <form class="card stack" id="auth-form" novalidate>
      ${signup ? `
      <fieldset class="role-pick"><legend class="sr-only" data-i18n="auth.iam"></legend>
        <label><input type="radio" name="role" value="customer" ${preRole === "customer" ? "checked" : ""}><span class="ic">👤</span><strong data-i18n="role.customer"></strong></label>
        <label><input type="radio" name="role" value="shop" ${preRole === "shop" ? "checked" : ""}><span class="ic">🏪</span><strong data-i18n="role.shop"></strong></label>
        ${preRole === "charity" ? `<label style="grid-column:1/-1"><input type="radio" name="role" value="charity" checked><span class="ic">🤲</span><strong data-i18n="role.charity"></strong></label>` : ""}
      </fieldset>
      <div class="field"><label for="a-name" data-i18n="f.name"></label><input id="a-name" name="name" autocomplete="name" maxlength="40" required></div>` : ""}
      <div class="field"><label for="a-phone" data-i18n="f.phone"></label><input id="a-phone" class="ltr" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="01xxxxxxxxx" required></div>
      <div class="field"><label for="a-pin" data-i18n="f.pin"></label><input id="a-pin" class="ltr" name="pin" type="password" inputmode="numeric" autocomplete="${signup ? "new-password" : "current-password"}" maxlength="6" placeholder="••••••" required>
        ${signup ? `<span class="hint" data-i18n="f.pinHint"></span>` : ""}</div>
      <p class="error" id="a-err"></p>
      <button class="btn btn-primary btn-block" type="submit" data-i18n="${signup ? "auth.create" : "auth.login"}"></button>
      ${signup ? `<p class="muted small center-text" style="margin:0" data-i18n="auth.gift"></p>` : ""}
    </form></div>`;
  I.apply(view);
  view.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { authTab = b.dataset.tab; renderAuth(); }));
  $("#auth-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const err = $("#a-err");
    const phone = normPhone(f.get("phone"));
    const pin = latinDigits(f.get("pin") || "");
    if (!validPhone(phone)) return (err.textContent = t("err.phone"));
    if (!/^\d{6}$/.test(pin)) return (err.textContent = t("err.pin"));
    const btn = e.target.querySelector("button[type=submit]");
    busy(btn, true); err.textContent = "";
    try {
      if (!signup) {
        await signInWithEmailAndPassword(auth, phone + EMAIL_DOMAIN, pin);
        return;
      }
      const name = String(f.get("name") || "").trim();
      const role = f.get("role");
      if (!name) { busy(btn, false); return (err.textContent = t("err.name")); }
      state.signingUp = true;
      const cred = await createUserWithEmailAndPassword(auth, phone + EMAIL_DOMAIN, pin);
      try {
        const b = writeBatch(db);
        b.set(doc(db, "users", cred.user.uid), { name, phone, role, balance: START[role], savings: 0, createdAt: serverTimestamp() });
        b.set(doc(db, "phones", phone), { uid: cred.user.uid, name, role });
        await b.commit();
      } catch (e2) {
        await cred.user.delete().catch(() => {});
        throw e2;
      } finally { state.signingUp = false; }
      if (START[role]) toast(t(role === "shop" ? "toast.float" : "toast.gift", { v: money(START[role]) }));
      render();
    } catch (ex) {
      state.signingUp = false;
      busy(btn, false);
      err.textContent = friendlyError(ex);
    }
  };
}

function balanceCard(p, labelKey) {
  return `<div class="balance">
    <div class="label" data-i18n="${labelKey}"></div>
    <div class="amount">${money(p.balance)}</div>
    <div class="who">${esc(p.name)} · ${prettyPhone(p.phone)}</div>
    ${p.role === "customer" ? `<button class="jar" type="button" data-act="save" style="border:0;color:inherit;cursor:pointer">🫙 <span>${esc(t("c.jar", { v: money(p.savings || 0) }))}</span></button>` : ""}
  </div>`;
}

function activityHtml(uid, limit) {
  const list = state.txs.slice(0, limit || 100);
  if (!state.txLoaded) return `<div class="empty"><span class="spinner" aria-hidden="true" style="display:inline-block"></span></div>`;
  if (!list.length) return `<div class="empty">${esc(t("empty"))}</div>`;
  return `<ul class="tx-list">${list.map((x) => {
    const d = describe(x, uid);
    return `<li><button type="button" class="tx${freshTx.has(x.id) ? " new" : ""}" data-tx="${x.id}">
      <span class="ic" aria-hidden="true">${d.ic}</span>
      <span class="meta"><strong>${esc(d.label)}</strong><span>${fmtTime(x.at)}</span></span>
      <span class="amt ${d.out ? "out" : "in"}">${money(x.amount, d.out ? "−" : "+")}</span></button></li>`;
  }).join("")}</ul>`;
}

function describe(x, uid) {
  const out = x.from === uid;
  const name = out ? x.toName : x.fromName;
  const L = {
    change: ["🪙", out ? "tx.changeTo" : "tx.changeFrom"],
    pay: ["🛒", out ? "tx.paid" : "tx.payFrom"],
    send: ["💸", out ? "tx.sentTo" : "tx.from"],
    donate: ["🤲", out ? "tx.donated" : "tx.donationFrom"],
    topup: ["🏦", "tx.topup"],
  }[x.kind] || ["•", "tx.from"];
  const f = featured(out ? x.toPhone : x.fromPhone);
  const label = t(L[1], { name: f ? f[I.lang] || f.en : name });
  return { ic: f ? logoImg(f, "logo sm") : L[0], label, out: out && x.kind !== "topup" };
}

function bind(map) {
  view.querySelectorAll("[data-act]").forEach((b) => (b.onclick = () => map[b.dataset.act]()));
  view.querySelectorAll("[data-tx]").forEach((b) => (b.onclick = () => sheetTx(b.dataset.tx)));
  freshTx.clear();
}

function renderCustomer(p) {
  view.innerHTML = `<div class="stack">
    ${balanceCard(p, "c.balance")}
    <div class="actions">
      <button class="action hl" data-act="collect"><span class="ic">🪙</span><span data-i18n="a.collect"></span></button>
      <button class="action" data-act="receive"><span class="ic">📥</span><span data-i18n="a.receive"></span></button>
      <button class="action" data-act="send"><span class="ic">💸</span><span data-i18n="a.send"></span></button>
      <button class="action" data-act="pay"><span class="ic">🛒</span><span data-i18n="a.pay"></span></button>
      <button class="action pk" data-act="donate"><span class="ic">🤲</span><span data-i18n="a.donate"></span></button>
      <button class="action" data-act="save"><span class="ic">🫙</span><span data-i18n="a.save"></span></button>
    </div>
    <div class="section-title"><h2 data-i18n="activity"></h2></div>
    ${activityHtml(p.uid)}
  </div>`;
  bind({ collect: () => sheetCollect(), receive: sheetMyQr, send: () => sheetTransfer("send"), pay: () => sheetTransfer("pay"), donate: sheetDonate, save: sheetSave });
}

function renderShop(p) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const today = state.txs.filter((x) => toDate(x.at) >= start);
  const given = today.filter((x) => x.kind === "change" && x.from === p.uid);
  const got = today.filter((x) => x.kind === "pay" && x.to === p.uid);
  const sum = (a) => a.reduce((s, x) => s + x.amount, 0);
  const n = (v) => v.toLocaleString(locale());
  view.innerHTML = `<div class="stack">
    ${balanceCard(p, "s.float")}
    <button class="btn btn-primary btn-block" data-act="change">🪙 <span data-i18n="a.giveChange"></span></button>
    <div class="actions">
      <button class="action" data-act="myqr"><span class="ic">🔳</span><span data-i18n="a.shopQr"></span></button>
      <button class="action" data-act="topup"><span class="ic">🏦</span><span data-i18n="a.topup"></span></button>
      <button class="action pk" data-act="donate"><span class="ic">🤲</span><span data-i18n="a.donate"></span></button>
    </div>
    <div class="section-title"><h2 data-i18n="s.today"></h2></div>
    <div class="stats">
      <div class="stat"><strong>${money(sum(given))}</strong><span>${esc(t("s.given", { n: n(given.length) }))}</span></div>
      <div class="stat"><strong>${money(sum(got))}</strong><span>${esc(t("s.got", { n: n(got.length) }))}</span></div>
    </div>
    <div class="section-title"><h2 data-i18n="activity"></h2></div>
    ${activityHtml(p.uid)}
  </div>`;
  bind({ change: sheetGiveChange, myqr: sheetMyQr, topup: sheetTopup, donate: sheetDonate });
}

function renderCharity(p) {
  view.innerHTML = `<div class="stack">
    ${balanceCard(p, "ch.balance")}
    <button class="btn btn-pink btn-block" data-act="myqr">🔳 <span data-i18n="a.charityQr"></span></button>
    <div class="section-title"><h2 data-i18n="activity"></h2></div>
    ${activityHtml(p.uid)}
  </div>`;
  bind({ myqr: sheetMyQr });
}

/* ---------- deep links from scanned QR codes ---------- */
let pendingHash = location.hash.slice(1);
window.addEventListener("hashchange", () => { pendingHash = location.hash.slice(1); if (state.profile) handleHash(); });
function handleHash() {
  if (!pendingHash || !state.profile) return;
  const [key, raw] = pendingHash.split("=");
  pendingHash = "";
  history.replaceState(null, "", location.pathname + location.search);
  const val = decodeURIComponent(raw || "");
  const role = state.profile.role;
  if (key === "claim" && role === "customer") sheetCollect(val.toUpperCase());
  else if (key === "pay" && role === "customer") sheetTransfer("pay", val);
  else if (key === "to" && role === "customer") sheetTransfer("send", val);
  else if (key === "to" && role === "shop") sheetGiveChange(val);
  else if (key === "donate" && role !== "charity") sheetDonate(val);
  else if (key) toast(t("err.wrongRole"), true);
}

/* ---------- sheets ---------- */
let sheetCleanup = null, lastFocus = null;
function openSheet(titleKey, html, onMount) {
  closeSheet(true);
  lastFocus = document.activeElement;
  $("#sheet-title").textContent = t(titleKey);
  $("#sheet-body").innerHTML = html;
  I.apply($("#sheet-body"));
  $("#sheet").hidden = false; $("#sheet-backdrop").hidden = false;
  sheetCleanup = onMount ? onMount($("#sheet-body")) || null : null;
  const first = $("#sheet-body input:not([type=radio]), #sheet-body button");
  (first || $("#sheet-close")).focus();
}
function closeSheet(silent) {
  if (sheetCleanup) { try { sheetCleanup(); } catch (_) {} sheetCleanup = null; }
  $("#sheet").hidden = true; $("#sheet-backdrop").hidden = true; $("#sheet-body").innerHTML = "";
  if (!silent && lastFocus && lastFocus.focus) lastFocus.focus();
}
$("#sheet-close").onclick = () => closeSheet();
$("#sheet-backdrop").onclick = () => closeSheet();
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#sheet").hidden) closeSheet(); });

function success(html, txId) {
  $("#sheet-body").innerHTML = `<div class="success stack"><div class="big-ic">✅</div>
    <p style="font-weight:800;font-size:1.15rem;margin:0">${html}</p>
    ${txId ? `<button class="btn btn-ghost btn-block" type="button" id="see-tx" data-i18n="seeDetails"></button>` : ""}
    <button class="btn btn-primary btn-block" type="button" id="done" data-i18n="done"></button></div>`;
  I.apply($("#sheet-body"));
  $("#done").onclick = () => closeSheet();
  if (txId) $("#see-tx").onclick = () => sheetTx(txId);
  $("#done").focus();
}

function amountField(id, hint, chips) {
  return `<div class="field"><label for="${id}" data-i18n="f.amount"></label>
    <input id="${id}" class="ltr" inputmode="decimal" placeholder="0.00" autocomplete="off">
    ${chips ? `<div class="chips">${chips.map((v) => `<button type="button" class="chip" data-fill="${id}" data-val="${plain(v)}">${money(v)}</button>`).join("")}</div>` : ""}
    ${hint ? `<span class="hint">${esc(hint)}</span>` : ""}</div>`;
}
function phoneField(id, labelKey, value) {
  return `<div class="field"><label for="${id}" data-i18n="${labelKey}"></label>
    <input id="${id}" class="ltr" type="tel" inputmode="tel" placeholder="01xxxxxxxxx" autocomplete="off" value="${esc(value || "")}">
    <span class="hint" id="${id}-who"></span></div>`;
}
function wire(root) {
  root.querySelectorAll("[data-fill]").forEach((c) => (c.onclick = () => { $("#" + c.dataset.fill, root).value = c.dataset.val; }));
  // Show who a number belongs to as you type, so people see where money is going before sending.
  root.querySelectorAll('input[type="tel"]').forEach((inp) => {
    const out = $("#" + inp.id + "-who", root);
    const check = async () => {
      const ph = normPhone(inp.value);
      if (!out) return;
      if (!validPhone(ph)) { out.textContent = ""; return; }
      try {
        const who = await lookup(ph);
        if (normPhone(inp.value) !== ph) return;
        out.textContent = who ? "→ " + who.name + " (" + t("role." + who.role) + ")" : t("err.noUser");
      } catch (_) {}
    };
    inp.addEventListener("input", check);
    if (inp.value) check();
  });
}

const KIND = {
  send: { title: "a.send", label: "f.friendPhone", role: "customer", ok: "ok.sent", err: "err.notCustomer" },
  pay: { title: "a.pay", label: "f.shopPhone", role: "shop", ok: "ok.paid", err: "err.notShop" },
  change: { title: "a.giveChange", label: "f.customerPhone", role: "customer", ok: "ok.change", err: "err.notCustomer" },
  donate: { title: "a.donate", label: "f.charity", role: "charity", ok: "ok.donated", err: "err.notCharity" },
};

async function doTransfer(kind, phoneRaw, amount, err, btn) {
  const me = state.profile, K = KIND[kind];
  const phone = normPhone(phoneRaw);
  if (!validPhone(phone)) return (err.textContent = t("err.phone"));
  if (phone === me.phone) return (err.textContent = t("err.self"));
  if (!(amount > 0)) return (err.textContent = t("err.amount"));
  if (amount > (kind === "change" ? MAX_CHANGE : MAX_TX)) return (err.textContent = t("err.max", { v: money(kind === "change" ? MAX_CHANGE : MAX_TX) }));
  if (amount > me.balance) return (err.textContent = t(me.role === "shop" ? "err.float" : "err.balance"));
  busy(btn, true); err.textContent = "";
  try {
    const target = await lookup(phone);
    if (!target) throw { msg: t("err.noUser") };
    if (target.role !== K.role) throw { msg: t(K.err) };
    const id = await transfer(kind, target, amount);
    success(esc(t(K.ok, { v: money(amount), name: target.name })), id);
  } catch (e) {
    busy(btn, false);
    err.textContent = e.msg || friendlyError(e);
  }
}

function sheetTransfer(kind, prefill) {
  const K = KIND[kind];
  openSheet(K.title, `<form class="stack" id="tf" novalidate>
      ${phoneField("tf-phone", K.label, prefill)}
      ${amountField("tf-amt", t("hint.available", { v: money(state.profile.balance) }), kind === "pay" ? null : [100, 200, 500])}
      <p class="error" id="tf-err"></p>
      <button class="btn btn-primary btn-block" type="submit" data-i18n="${K.title}"></button>
    </form>`, (root) => {
    wire(root);
    $("#tf").onsubmit = (e) => { e.preventDefault(); doTransfer(kind, $("#tf-phone").value, parseAmount($("#tf-amt").value), $("#tf-err"), e.submitter); };
    if (prefill) $("#tf-amt").focus();
  });
}

/* Featured partner charities, shown first with their logos. Each needs a Ba2y charity
 * account with this phone number (sign up once at app/?role=charity — see SETUP.md). */
const FEATURED_CHARITIES = [
  { phone: "01000016060", en: "Egyptian Food Bank", ar: "بنك الطعام المصري", logo: "logos/food-bank.svg" },
  { phone: "01000057357", en: "57357 Children's Cancer Hospital", ar: "مستشفى سرطان الأطفال ٥٧٣٥٧", logo: "logos/57357.svg" },
];
const featured = (phone) => FEATURED_CHARITIES.find((c) => c.phone === phone);
const logoImg = (f, cls) => `<img class="${cls || "logo"}" src="${f.logo}" alt="" width="44" height="44">`;

async function sheetDonate(prefill) {
  openSheet("a.donate", `<div class="loading" style="min-height:120px"><span class="spinner"></span></div>`);
  let others = [];
  const ready = new Set();
  try {
    const [snap, ...feat] = await Promise.all([
      getDocs(query(collection(db, "phones"), where("role", "==", "charity"))),
      ...FEATURED_CHARITIES.map((c) => getDoc(doc(db, "phones", c.phone))),
    ]);
    feat.forEach((d) => { if (d.exists() && d.data().role === "charity") ready.add(d.id); });
    others = snap.docs.filter((d) => !featured(d.id)).map((d) => ({ phone: d.id, ...d.data() }));
  } catch (e) { console.error(e); }
  if ($("#sheet").hidden) return;
  const options = [
    ...FEATURED_CHARITIES.map((c) => ({ phone: c.phone, name: c[I.lang] || c.en, logo: c, ok: ready.has(c.phone) })),
    ...others.map((c) => ({ phone: c.phone, name: c.name, ok: true })),
  ];
  const firstOk = (options.find((o) => o.ok && (!prefill || o.phone === prefill)) || options.find((o) => o.ok) || {}).phone;
  const jarSpare = state.profile.balance % 100;
  $("#sheet-body").innerHTML = `<form class="stack" id="dn" novalidate>
      <div class="pick-list" role="radiogroup" aria-label="${esc(t("f.charity"))}">
        ${options.map((o) => `<label class="pick${o.ok ? "" : " off"}">
          <input type="radio" name="ch" value="${o.phone}" ${o.phone === firstOk ? "checked" : ""} ${o.ok ? "" : "disabled"}>
          ${o.logo ? logoImg(o.logo) : `<span class="logo fallback" aria-hidden="true">🤲</span>`}
          <span class="grow"><strong>${esc(o.name)}</strong><br>${o.ok ? prettyPhone(o.phone) : `<span class="small muted">${esc(t("d.notReady"))}</span>`}</span></label>`).join("")}
      </div>
      ${amountField("dn-amt", t("hint.available", { v: money(state.profile.balance) }), [...(jarSpare ? [jarSpare] : []), 100, 500])}
      <p class="error" id="dn-err"></p>
      <button class="btn btn-pink btn-block" type="submit" data-i18n="a.donate" ${firstOk ? "" : "disabled"}></button>
    </form>`;
  I.apply($("#sheet-body"));
  const form = $("#dn");
  wire(form);
  form.onsubmit = (e) => {
    e.preventDefault();
    const ch = new FormData(form).get("ch");
    if (!ch) return ($("#dn-err").textContent = t("d.pickOne"));
    doTransfer("donate", ch, parseAmount($("#dn-amt").value), $("#dn-err"), e.submitter);
  };
}

function sheetSave() {
  const p = state.profile;
  openSheet("a.save", `<form class="stack" id="sv" novalidate>
      <div class="stats"><div class="stat"><strong>${money(p.balance)}</strong><span data-i18n="sv.wallet"></span></div>
        <div class="stat"><strong>${money(p.savings || 0)}</strong><span data-i18n="sv.jar"></span></div></div>
      ${amountField("sv-amt", null, [p.balance % 100 || 100, 500])}
      <p class="error" id="sv-err"></p>
      <div class="row"><button class="btn btn-primary grow" type="submit" value="in" data-i18n="sv.in"></button>
        <button class="btn btn-ghost grow" type="submit" value="out" data-i18n="sv.out"></button></div>
    </form>`, (root) => {
    wire(root);
    $("#sv").onsubmit = async (e) => {
      e.preventDefault();
      const amount = parseAmount($("#sv-amt").value);
      const dir = e.submitter.value === "in" ? 1 : -1;
      const err = $("#sv-err");
      if (!(amount > 0)) return (err.textContent = t("err.amount"));
      if (dir > 0 && amount > p.balance) return (err.textContent = t("err.balance"));
      if (dir < 0 && amount > (p.savings || 0)) return (err.textContent = t("err.jar"));
      busy(e.submitter, true);
      try {
        const b = writeBatch(db);
        b.update(doc(db, "users", p.uid), { balance: increment(-dir * amount), savings: increment(dir * amount) });
        await b.commit();
        success(esc(t(dir > 0 ? "ok.saved" : "ok.unsaved", { v: money(amount) })));
      } catch (ex) { busy(e.submitter, false); err.textContent = friendlyError(ex); }
    };
  });
}

function sheetTopup() {
  openSheet("a.topup", `<form class="stack" id="tu" novalidate>
      <p class="muted" style="margin:0" data-i18n="tu.hint"></p>
      ${amountField("tu-amt", null, [10000, 20000, 50000])}
      <p class="error" id="tu-err"></p>
      <button class="btn btn-primary btn-block" type="submit" data-i18n="a.topup"></button>
    </form>`, (root) => {
    wire(root);
    $("#tu").onsubmit = async (e) => {
      e.preventDefault();
      const amount = parseAmount($("#tu-amt").value), err = $("#tu-err"), p = state.profile;
      if (!(amount > 0) || amount > MAX_TX) return (err.textContent = t("err.max", { v: money(MAX_TX) }));
      busy(e.submitter, true);
      try {
        const txRef = doc(collection(db, "transactions"));
        const b = writeBatch(db);
        b.set(txRef, { from: null, to: p.uid, amount, kind: "topup", participants: [p.uid], fromName: "Ba2y", toName: p.name, toPhone: p.phone, at: serverTimestamp() });
        b.update(doc(db, "users", p.uid), { balance: increment(amount), lastTx: txRef.id });
        await b.commit();
        success(esc(t("ok.topup", { v: money(amount) })), txRef.id);
      } catch (ex) { busy(e.submitter, false); err.textContent = friendlyError(ex); }
    };
  });
}

function qrImg(text) {
  if (!window.qrcode) return `<span class="muted small">${esc(t("r.qrFail"))}</span>`;
  const qr = window.qrcode(0, "M"); qr.addData(text); qr.make();
  return `<img alt="${esc(t("r.qrAlt"))}" src="${qr.createDataURL(8, 0)}">`;
}

function sheetMyQr() {
  const p = state.profile;
  const key = p.role === "shop" ? "pay" : p.role === "charity" ? "donate" : "to";
  const hint = { pay: "r.hintShop", donate: "r.hintCharity", to: "r.hint" }[key];
  openSheet(p.role === "customer" ? "a.receive" : p.role === "shop" ? "a.shopQr" : "a.charityQr", `<div class="stack center-text">
      <p class="muted" style="margin:0" data-i18n="${hint}"></p>
      <div class="qr-wrap">${qrImg(appLink(key + "=" + p.phone))}</div>
      <div><strong>${esc(p.name)}</strong></div>
      <div class="code">${prettyPhone(p.phone)}</div>
    </div>`);
}

function sheetGiveChange(prefillPhone) {
  openSheet("a.giveChange", `<form class="stack" id="gc" novalidate>
      ${amountField("gc-amt", t("hint.change", { v: money(MAX_CHANGE) }), [100, 200, 300, 500])}
      <p class="error" id="gc-err"></p>
      <button class="btn btn-primary btn-block" type="submit" value="qr">🔳 <span data-i18n="gc.qr"></span></button>
      <div class="muted small center-text" data-i18n="or"></div>
      ${phoneField("gc-phone", "f.customerPhone", prefillPhone)}
      <button class="btn btn-ghost btn-block" type="submit" value="phone" data-i18n="gc.phone"></button>
    </form>`, (root) => {
    wire(root);
    $("#gc").onsubmit = async (e) => {
      e.preventDefault();
      const amount = parseAmount($("#gc-amt").value), err = $("#gc-err"), p = state.profile;
      if (e.submitter.value === "phone") return doTransfer("change", $("#gc-phone").value, amount, err, e.submitter);
      if (!(amount > 0)) return (err.textContent = t("err.amount"));
      if (amount > MAX_CHANGE) return (err.textContent = t("err.max", { v: money(MAX_CHANGE) }));
      if (amount > p.balance) return (err.textContent = t("err.float"));
      busy(e.submitter, true);
      try {
        const code = randomCode();
        const b = writeBatch(db);
        b.set(doc(db, "claims", code), { shop: p.uid, shopName: p.name, shopPhone: p.phone, amount, status: "open", createdAt: serverTimestamp() });
        await b.commit();
        sheetClaimQr(code, amount);
      } catch (ex) { busy(e.submitter, false); err.textContent = friendlyError(ex); }
    };
    if (prefillPhone) $("#gc-amt").focus();
  });
}

/** Shop side: show the QR and wait live until a customer collects it. */
function sheetClaimQr(code, amount) {
  openSheet("a.giveChange", `<div class="stack center-text">
      <div class="big-amount">${money(amount)}</div>
      <p class="muted" style="margin:0" data-i18n="gc.scan"></p>
      <div class="qr-wrap">${qrImg(appLink("claim=" + code))}</div>
      <div class="code">${code}</div>
      <div class="status" id="cl-status"><span class="spinner" style="width:18px;height:18px;border-width:3px"></span><span data-i18n="gc.waiting"></span></div>
      <button class="btn btn-ghost btn-block" type="button" id="cl-cancel" data-i18n="gc.cancel"></button>
    </div>`, () => {
    $("#cl-cancel").onclick = async () => {
      try { const b = writeBatch(db); b.update(doc(db, "claims", code), { status: "cancelled" }); await b.commit(); } catch (_) {}
      closeSheet();
    };
    return onSnapshot(doc(db, "claims", code), (snap) => {
      const c = snap.data();
      if (c && c.status === "claimed") success(esc(t("ok.collected", { v: money(c.amount), name: c.claimedName })), c.txId);
    });
  });
}

/** Customer side: collect change from a shop's QR code. */
async function sheetCollect(code) {
  if (!code) {
    openSheet("a.collect", `<form class="stack" id="cc" novalidate>
        <p class="muted" style="margin:0" data-i18n="cc.hint"></p>
        <div class="field"><label for="cc-code" data-i18n="f.code"></label>
          <input id="cc-code" class="ltr" maxlength="6" autocapitalize="characters" autocomplete="off" placeholder="ABC123" style="letter-spacing:.2em;font-weight:800;text-transform:uppercase"></div>
        <p class="error" id="cc-err"></p>
        <button class="btn btn-primary btn-block" type="submit" data-i18n="cc.find"></button>
      </form>`, () => {
      $("#cc").onsubmit = (e) => { e.preventDefault(); const v = $("#cc-code").value.trim().toUpperCase(); if (v) sheetCollect(v); };
    });
    return;
  }
  openSheet("a.collect", `<div class="loading" style="min-height:120px"><span class="spinner"></span></div>`);
  let claim = null;
  try { const s = await getDoc(doc(db, "claims", code)); claim = s.exists() ? s.data() : null; } catch (e) { console.error(e); }
  if ($("#sheet").hidden) return;
  const body = $("#sheet-body");
  if (!claim || claim.status !== "open") {
    body.innerHTML = `<div class="stack center-text"><div style="font-size:2.5rem">🤔</div><p style="font-weight:700">${esc(t(!claim ? "cc.notFound" : claim.status === "claimed" ? "cc.taken" : "cc.cancelled"))}</p>
      <button class="btn btn-ghost btn-block" type="button" id="cc-back" data-i18n="cc.other"></button></div>`;
    I.apply(body);
    $("#cc-back").onclick = () => sheetCollect();
    return;
  }
  body.innerHTML = `<div class="stack center-text">
      <p class="muted" style="margin:0">${esc(t("cc.from", { name: claim.shopName }))}</p>
      <div class="big-amount">${money(claim.amount)}</div>
      <p class="error" id="cc-err"></p>
      <button class="btn btn-primary btn-block" type="button" id="cc-go" data-i18n="cc.collect"></button>
    </div>`;
  I.apply(body);
  $("#cc-go").onclick = async (e) => {
    busy(e.currentTarget, true);
    try {
      await collectClaim(code, claim);
      success(esc(t("ok.claimed", { v: money(claim.amount), name: claim.shopName })));
    } catch (ex) {
      busy(e.currentTarget, false);
      $("#cc-err").textContent = ex.code && ex.code.includes("permission-denied") ? t("cc.failed") : friendlyError(ex);
    }
  };
}

/** Where did the money come from, and where did it go. */
function sheetTx(id) {
  const x = state.txs.find((v) => v.id === id);
  if (!x) { closeSheet(); return; }
  const uid = state.profile.uid;
  const d = describe(x, uid);
  const party = (name, phone, isMe, roleKey) => `<div class="party${isMe ? " me" : ""}">
      ${featured(phone) ? logoImg(featured(phone), "logo av") : `<span class="av">${initial(name)}</span>`}
      <div class="grow"><small>${esc(t(roleKey))}${isMe ? " · " + esc(t("you")) : ""}</small><strong>${esc(name || "Ba2y")}</strong>${phone ? "<br>" + prettyPhone(phone) : ""}</div></div>`;
  openSheet("tx.details", `<div class="stack">
      <div class="big-amount amt ${d.out ? "out" : "in"}">${money(x.amount, d.out ? "−" : "+")}</div>
      <div class="flow">
        ${party(x.fromName, x.fromPhone, x.from === uid, "tx.fromLabel")}
        <div class="arrow" aria-hidden="true">↓</div>
        ${party(x.toName, x.toPhone, x.to === uid, "tx.toLabel")}
      </div>
      <dl class="kv card">
        <dt data-i18n="tx.type"></dt><dd>${esc(t("kind." + x.kind))}</dd>
        <dt data-i18n="tx.when"></dt><dd>${fmtTime(x.at, true)}</dd>
        ${x.claim ? `<dt data-i18n="tx.code"></dt><dd dir="ltr">${esc(x.claim)}</dd>` : ""}
        <dt data-i18n="tx.ref"></dt><dd dir="ltr">${esc(x.id)}</dd>
      </dl>
    </div>`);
}

/* ---------- toast ---------- */
let toastTimer;
function toast(msg, isErr) {
  const el = $("#toast");
  el.textContent = msg; el.className = "toast" + (isErr ? " err" : ""); el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 4000);
}

/* ---------- boot ---------- */
$("#logout").onclick = async () => { closeSheet(true); await signOut(auth); };
I.onChange(() => { render(); if (!$("#sheet").hidden) closeSheet(true); });

if (auth) {
  onAuthStateChanged(auth, (user) => {
    state.authReady = true;
    state.user = user;
    state.profile = null; state.profileLoaded = false; state.txs = []; state.txLoaded = false; lastBalance = null;
    if (user) startListeners(user.uid); else { stopListeners(); $("#live").hidden = true; }
    render();
  });
} else {
  render();
}

if ("serviceWorker" in navigator && location.protocol.startsWith("http") && !useEmulator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

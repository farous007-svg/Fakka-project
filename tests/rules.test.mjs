import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { readFileSync } from "fs";
import { setLogLevel, doc, setDoc, getDoc, writeBatch, collection, serverTimestamp, increment, query, where, getDocs } from "firebase/firestore";

setLogLevel("silent");
const env = await initializeTestEnvironment({ projectId: "demo-ba2y", firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"), host: "127.0.0.1", port: 8080 } });
const ctx = (uid, phone) => env.authenticatedContext(uid, { email: phone + "@ba2y.app" }).firestore();
let pass = 0, fail = 0;
async function check(name, p, expectOk) {
  try { await (expectOk ? assertSucceeds(p) : assertFails(p)); pass++; console.log("  ok   " + name); }
  catch (e) { fail++; console.log("  FAIL " + name + " :: " + e.message.split("\n")[0]); }
}
function signup(db, uid, name, phone, role, balance) {
  const b = writeBatch(db);
  b.set(doc(db, "users", uid), { name, phone, role, balance, savings: 0, createdAt: serverTimestamp() });
  b.set(doc(db, "phones", phone), { uid, name, role });
  return b.commit();
}
function tx(db, t, fromDelta, toDelta) {
  const ref = doc(collection(db, "transactions"));
  const b = writeBatch(db);
  b.set(ref, { ...t, at: serverTimestamp() });
  if (t.from) b.update(doc(db, "users", t.from), { balance: increment(fromDelta), lastTx: ref.id });
  if (t.to) b.update(doc(db, "users", t.to), { balance: increment(toDelta), lastTx: ref.id });
  return b.commit();
}
const A = { uid: "alice", phone: "01000000011", name: "Alice" }, B = { uid: "bob", phone: "01000000022", name: "Bob" }, S = { uid: "shop", phone: "01000000033", name: "Kiosk" };
const a = ctx(A.uid, A.phone), bdb = ctx(B.uid, B.phone), s = ctx(S.uid, S.phone), evil = ctx("mallory", "01000000099");
const send = (db, from, to, amount, kind = "send", extra = {}) => tx(db, { from: from.uid, to: to.uid, amount, kind, participants: [from.uid, to.uid], fromName: from.name, fromPhone: from.phone, toName: to.name, toPhone: to.phone, ...extra }, -amount, amount);

console.log("Sign-up");
await check("cannot start with free money", signup(evil, "mallory", "M", "01000000099", "customer", 999999), false);
await check("cannot claim someone else's phone", signup(evil, "mallory", "M", "01000000011", "customer", 1000), false);
await check("customer signs up with EGP 10", signup(a, A.uid, A.name, A.phone, "customer", 1000), true);
await check("second customer signs up", signup(bdb, B.uid, B.name, B.phone, "customer", 1000), true);
await check("shop signs up with EGP 500", signup(s, S.uid, S.name, S.phone, "shop", 50000), true);
await check("cannot re-register a taken number", setDoc(doc(evil, "phones", A.phone), { uid: "mallory", name: "x", role: "customer" }), false);

console.log("Transfers");
await check("Alice sends Bob EGP 3", send(a, A, B, 300), true);
await check("cannot overspend (EGP 50 with EGP 7)", send(a, A, B, 5000), false);
await check("cannot send from someone else's wallet", send(a, B, A, 100), false);
await check("cannot credit more than debited", tx(a, { from: A.uid, to: B.uid, amount: 100, kind: "send", participants: [A.uid, B.uid], fromName: A.name, fromPhone: A.phone, toName: B.name, toPhone: B.phone }, -100, 900), false);
await check("cannot add money to self without a transaction", (() => { const b = writeBatch(a); b.update(doc(a, "users", A.uid), { balance: increment(5000) }); return b.commit(); })(), false);
await check("cannot fake sender name", send(a, { ...A, name: "Bank of Egypt" }, B, 100), false);
await check("customer cannot top up", tx(a, { from: null, to: A.uid, amount: 100000, kind: "topup", participants: [A.uid], toName: A.name, toPhone: A.phone }, 0, 100000), false);
await check("shop tops up EGP 100", tx(s, { from: null, to: S.uid, amount: 10000, kind: "topup", participants: [S.uid], fromName: "Ba2y", toName: S.name, toPhone: S.phone }, 0, 10000), true);
await check("shop sends EGP 2 change by number", send(s, S, A, 200, "change"), true);
await check("change over EGP 20 refused", send(s, S, A, 2500, "change"), false);
await check("Bob pays shop EGP 1", send(bdb, B, S, 100, "pay"), true);
await check("cannot 'pay' a customer", send(a, A, B, 100, "pay"), false);

console.log("QR change claims");
await check("shop creates claim ABC234 for EGP 3", setDoc(doc(s, "claims", "ABC234"), { shop: S.uid, shopName: S.name, shopPhone: S.phone, amount: 300, status: "open", createdAt: serverTimestamp() }), true);
await check("customer cannot create claims", setDoc(doc(a, "claims", "ZZZ234"), { shop: A.uid, shopName: A.name, shopPhone: A.phone, amount: 300, status: "open", createdAt: serverTimestamp() }), false);
function claim(db, who, code, amount) {
  const ref = doc(collection(db, "transactions"));
  const b = writeBatch(db);
  b.set(ref, { from: S.uid, to: who.uid, amount, kind: "change", participants: [S.uid, who.uid], fromName: S.name, fromPhone: S.phone, toName: who.name, toPhone: who.phone, claim: code, at: serverTimestamp() });
  b.update(doc(db, "users", S.uid), { balance: increment(-amount), lastTx: ref.id });
  b.update(doc(db, "users", who.uid), { balance: increment(amount), lastTx: ref.id });
  b.update(doc(db, "claims", code), { status: "claimed", claimedBy: who.uid, claimedName: who.name, txId: ref.id, claimedAt: serverTimestamp() });
  return b.commit();
}
await check("cannot collect more than the claim", claim(a, A, "ABC234", 2000), false);
await check("Alice collects the claim", claim(a, A, "ABC234", 300), true);
await check("Bob cannot collect it again", claim(bdb, B, "ABC234", 300), false);
await check("cannot take from shop without a claim", send(a, S, A, 300, "change"), false);

console.log("Savings & privacy");
const move = (db, uid, d) => { const b = writeBatch(db); b.update(doc(db, "users", uid), { balance: increment(-d), savings: increment(d) }); return b.commit(); };
await check("Alice saves EGP 2", move(a, A.uid, 200), true);
await check("cannot save more than balance", move(a, A.uid, 100000), false);
await check("cannot touch Bob's savings", move(a, B.uid, 100), false);
await check("cannot read Bob's wallet", getDoc(doc(a, "users", B.uid)), false);
await check("can read own transactions", getDocs(query(collection(a, "transactions"), where("participants", "array-contains", A.uid))), true);
await check("cannot list everyone's transactions", getDocs(collection(a, "transactions")), false);
await check("waitlist accepts a sign-up without login", setDoc(doc(env.unauthenticatedContext().firestore(), "waitlist", "w1"), { contact: "01012345678", type: "customer", lang: "ar", at: serverTimestamp() }), true);
await check("waitlist is not readable", getDoc(doc(a, "waitlist", "w1")), false);

await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  const bal = async (u) => (await getDoc(doc(db, "users", u))).data();
  const [x, y, z] = [await bal(A.uid), await bal(B.uid), await bal(S.uid)];
  console.log("Final balances (piasters):", { alice: x.balance + "+" + x.savings + " saved", bob: y.balance, shop: z.balance });
  const total = x.balance + x.savings + y.balance + z.balance;
  console.log("Money conserved:", total === 1000 + 1000 + 50000 + 10000 ? "yes (" + total + ")" : "NO " + total);
});
console.log(`\n${pass} passed, ${fail} failed`);
await env.cleanup();
process.exit(fail ? 1 : 0);

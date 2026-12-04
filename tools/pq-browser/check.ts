// SPDX-License-Identifier: AGPL-3.0-only
// Tarayıcıda PQC denetimi: yerleşik ML-KEM ile noble çapraz uyumu, v3 el sıkışma, IndexedDB anahtarı. Koşturucu: run.mjs
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { createIdentity } from "../../packages/crypto/src/index.ts";
import { ControlKind, HandshakeAssembler, encodeHandshakeParts } from "../../packages/core/src/index.ts";
import { answerOfferV3, createOfferV3, finishOfferV3, createReceiverKey, issueReceiverCard, sealOneWay, openOneWay } from "../../packages/issue/src/index.ts";
import { nativeMlKem, kemDecap, kemEncap, kemKeygen } from "../../packages/issue/src/pq-kem.ts";
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
(async () => {
  const out: string[] = [];
  try {
    out.push(`native=${await nativeMlKem()}`); document.body.textContent = out.join(" | ");
    // noble anahtar -> yerleşik kapsülleme -> noble açma
    const seed = crypto.getRandomValues(new Uint8Array(64)); const nk = ml_kem768.keygen(seed);
    const e1 = await kemEncap(nk.publicKey as any);
    out.push(`native->noble=${eq(e1.ss, ml_kem768.decapsulate(e1.ct, nk.secretKey))}`); document.body.textContent = out.join(" | ");
    // yerleşik anahtar -> noble kapsülleme -> yerleşik açma
    const k = await kemKeygen();
    const e2 = ml_kem768.encapsulate(k.pub);
    out.push(`noble->native=${eq(e2.sharedSecret, await kemDecap(k.priv, e2.cipherText as any))} extractable=${k.priv.native?.extractable}`); document.body.textContent = out.join(" | ");
    // uçtan uca v3 + kart, IndexedDB'ye yaz-oku
    const caps = { v: 1 as const, transports: ["qr-v1"], maxFrameBytes: 1200, maxFps: 10, duplex: false, arq: false, resume: false };
    const [r, s] = await Promise.all([createIdentity(), createIdentity()]);
    const o = await createOfferV3(r);
    const asm = new HandshakeAssembler(ControlKind.Offer); let got: any = null;
    for (const p of encodeHandshakeParts({ kind: ControlKind.Offer, record: o.offer, capabilities: caps }, o.kem)) got = asm.add(p) ?? got;
    const a = await answerOfferV3(s, got.control.record, got.extra);
    out.push(`v3 sas-match=${(await finishOfferV3(o.pending, a.reply, a.kem)).sas === a.session.sas}`); document.body.textContent = out.join(" | ");
    const key = await createReceiverKey();
    const db: IDBDatabase = await new Promise((ok, no) => { const q = indexedDB.open("pqtest", 1); q.onupgradeneeded = () => q.result.createObjectStore("k"); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
    await new Promise((ok, no) => { const t = db.transaction("k", "readwrite"); t.objectStore("k").put(key, "rk"); t.oncomplete = ok; t.onerror = () => no(t.error); });
    const stored: any = await new Promise((ok) => { const q = db.transaction("k").objectStore("k").get("rk"); q.onsuccess = () => ok(q.result); });
    const card = await issueReceiverCard(r, stored, "tablet");
    const { wire } = await sealOneWay(s, card, { name: "a.txt", data: new TextEncoder().encode("x") }, { profile: "lab", classification: "restricted", reference: "R-1" } as any);
    out.push(`idb-key oneway=${(await openOneWay(stored, wire)).name} kemType=${stored.kem.native ? "CryptoKey" : "seed"}`); document.body.textContent = out.join(" | ");
  } catch (e) { out.push("ERROR " + (e as Error).stack); }
  document.body.textContent = out.join(" | ");
})();

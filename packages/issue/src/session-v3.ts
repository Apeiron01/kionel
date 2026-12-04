// SPDX-License-Identifier: AGPL-3.0-only
/**
 * v3 el sıkışma — kuantum sonrası hibrit (X25519 + ML-KEM-768). ÜRETİM, kameralı yol.
 *
 * Neden: v1'in kaydı yalnız X25519 ile korunur. Ekran kamerayla kaydedilebilir;
 * ileride büyük bir kuantum bilgisayar kaydedilmiş oturumu açabilir ("şimdi
 * kaydet, sonra çöz"). v3'te oturum anahtarı iki sırdan türetilir; biri
 * kırılsa da öteki ayakta kalır.
 *
 * Boyut sorunu ve çözümü: ML-KEM anahtarı 1184, şifre metni 1088 bayttır;
 * tek küçük QR'a sığmaz. İmzalı kayıt küçük kalır (202 bayt) ve yalnız bu
 * büyük parçanın SHA-256 özetini taşır. Büyük parça ayrı, parçalı karelerle
 * gelir (`@kionel/core` encodeHandshakeParts) ve özete karşı doğrulanır. Böylece
 * imza, anahtar teyidi ve SAS ML-KEM malzemesini de kapsar.
 *
 * Akış v1 ile aynı: alıcı teklif gösterir, gönderen okur ve cevap gösterir,
 * alıcı okur, iki ekranda SAS karşılaştırılır.
 *
 * Korumadıkları v1 ile aynı (THREAT-MODEL.md). Ek sınır: ML-KEM saf JS
 * (`@noble/post-quantum`, yerleşik WebCrypto yoksa), yan kanal koruması iddia etmez; hibrit tasarım
 * güvenceyi en kötü X25519 seviyesinde tutar.
 */
import { KEM_CIPHERTEXT_BYTES, KEM_PUBLIC_BYTES, kemDecap, kemEncap, kemKeygen, type KemPrivate } from "./pq-kem.ts";
import { SAS_MARK_LENGTH, concat, type Bytes, type Identity, type Session } from "@kionel/crypto";

const VERSION = 3;
const te = new TextEncoder();
const subtle = globalThis.crypto.subtle;

const OFF = { ver: 0, role: 1, ed: 2, x: 34, nonce: 66, time: 82, kem: 90, confirm: 122, sig: 138 } as const;
export const V3_HANDSHAKE_RECORD_BYTES = 202;
const Role = { Offer: 1, Reply: 2 } as const;
export const MAX_V3_RECORD_AGE_MS = 120_000;
export const V3_KEM_KEY_BYTES = KEM_PUBLIC_BYTES;
export const V3_KEM_CIPHERTEXT_BYTES = KEM_CIPHERTEXT_BYTES;

export interface PendingV3 {
  id: Identity;
  kxPriv: CryptoKey;
  /** ML-KEM çözme anahtarı; yalnız bu oturum için, bellekte (yerleşikse dışa aktarılamaz). */
  kem: KemPrivate;
  offer: Bytes;
  used: boolean;
}

/** ADIM 1 — alıcı: imzalı teklif + ayrı gösterilecek ML-KEM anahtarı. */
export async function createOfferV3(id: Identity): Promise<{ offer: Bytes; kem: Bytes; pending: PendingV3 }> {
  const kx = (await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  const kem = await kemKeygen();
  const offer = await writeRecord(Role.Offer, id, kx.publicKey, random(16), await sha256(kem.pub));
  return { offer, kem: kem.pub, pending: { id, kxPriv: kx.privateKey, kem: kem.priv, offer, used: false } };
}

/** ADIM 2 — gönderen: teklifi ve ML-KEM anahtarını doğrular, cevap + şifre metni üretir. */
export async function answerOfferV3(id: Identity, offer: Bytes, kemKey: Bytes): Promise<{ reply: Bytes; kem: Bytes; session: Session }> {
  const peer = await readRecord(offer, Role.Offer);
  if (kemKey.length !== V3_KEM_KEY_BYTES || !eq(await sha256(kemKey), peer.kem)) {
    throw new Error("ML-KEM anahtarı teklifteki özete uymuyor");
  }
  const kx = (await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  const { ct: cipherText, ss: sharedSecret } = await kemEncap(kemKey);
  const ikm = concat(new Uint8Array(await x25519(kx.privateKey, peer.xPub)) as Bytes, sharedSecret);

  const draft = await writeRecord(Role.Reply, id, kx.publicKey, offer.subarray(OFF.nonce, OFF.time), await sha256(cipherText), true);
  draft.set(await derive(ikm, transcript(offer, draft), "kionel/v3/confirm", 128), OFF.confirm);
  const reply = await sign(draft, id);
  return { reply, kem: cipherText, session: await makeSession(ikm, offer, reply, peer.edPub) };
}

/** ADIM 3 — alıcı: cevabı ve şifre metnini doğrular, aynı oturumu kurar. */
export async function finishOfferV3(pending: PendingV3, reply: Bytes, kemCt: Bytes): Promise<Session> {
  if (pending.used) throw new Error("bu teklif zaten kullanıldı");
  const peer = await readRecord(reply, Role.Reply);
  if (!eq(reply.subarray(OFF.nonce, OFF.time), pending.offer.subarray(OFF.nonce, OFF.time))) {
    throw new Error("nonce uyuşmuyor: cevap bu teklife ait değil");
  }
  if (kemCt.length !== V3_KEM_CIPHERTEXT_BYTES || !eq(await sha256(kemCt), peer.kem)) {
    throw new Error("ML-KEM şifre metni cevaptaki özete uymuyor");
  }
  const ikm = concat(
    new Uint8Array(await x25519(pending.kxPriv, peer.xPub)) as Bytes,
    await kemDecap(pending.kem, kemCt),
  );
  const expected = await derive(ikm, transcript(pending.offer, reply), "kionel/v3/confirm", 128);
  if (!eq(expected, reply.subarray(OFF.confirm, OFF.sig))) {
    throw new Error("anahtar teyidi başarısız: karşı taraf aynı anahtarı türetmedi");
  }
  pending.used = true;
  pending.kem.seed?.fill(0);
  return makeSession(ikm, pending.offer, reply, peer.edPub);
}

async function writeRecord(role: number, id: Identity, xPub: CryptoKey, nonce: Uint8Array, kemHash: Uint8Array, draft = false): Promise<Bytes> {
  const rec = new Uint8Array(V3_HANDSHAKE_RECORD_BYTES);
  rec[OFF.ver] = VERSION;
  rec[OFF.role] = role;
  rec.set(id.pub, OFF.ed);
  rec.set(new Uint8Array(await subtle.exportKey("raw", xPub)), OFF.x);
  rec.set(nonce, OFF.nonce);
  new DataView(rec.buffer).setBigUint64(OFF.time, BigInt(Date.now()));
  rec.set(kemHash, OFF.kem);
  return draft ? rec : sign(rec, id);
}

async function sign(rec: Bytes, id: Identity): Promise<Bytes> {
  rec.set(new Uint8Array(await subtle.sign({ name: "Ed25519" }, id.priv, rec.subarray(0, OFF.sig))), OFF.sig);
  return rec;
}

async function readRecord(rec: Bytes, role: number): Promise<{ edPub: Bytes; xPub: Bytes; kem: Bytes }> {
  if (rec.length !== V3_HANDSHAKE_RECORD_BYTES || rec[OFF.ver] !== VERSION) throw new Error("geçersiz v3 el sıkışma kaydı");
  if (rec[OFF.role] !== role) throw new Error("rol uyuşmuyor: kayıt yansıtılmış olabilir");
  const age = Date.now() - Number(new DataView(rec.buffer, rec.byteOffset).getBigUint64(OFF.time));
  if (Math.abs(age) > MAX_V3_RECORD_AGE_MS) throw new Error("kayıt süresi dolmuş veya saatler uyuşmuyor");
  const edPub = rec.subarray(OFF.ed, OFF.x);
  const key = await subtle.importKey("raw", edPub, { name: "Ed25519" }, true, ["verify"]);
  if (!(await subtle.verify({ name: "Ed25519" }, key, rec.subarray(OFF.sig), rec.subarray(0, OFF.sig)))) {
    throw new Error("imza doğrulanmadı");
  }
  return { edPub: new Uint8Array(edPub), xPub: rec.subarray(OFF.x, OFF.nonce), kem: rec.subarray(OFF.kem, OFF.confirm) };
}

async function x25519(priv: CryptoKey, peerXPub: Bytes): Promise<ArrayBuffer> {
  const pub = await subtle.importKey("raw", peerXPub, { name: "X25519" }, false, []);
  return subtle.deriveBits({ name: "X25519", public: pub }, priv, 256);
}

/** İmzasız gövdeler; ML-KEM özetleri dahil. */
const transcript = (offer: Bytes, reply: Bytes): Bytes => concat(offer.subarray(0, OFF.confirm), reply.subarray(0, OFF.confirm));

/** IKM = X25519 sırrı ‖ ML-KEM sırrı. */
async function derive(ikm: Bytes, salt: Bytes, label: string, bits: number): Promise<Bytes> {
  const hk = await subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: te.encode(label) }, hk, bits));
}

async function makeSession(ikm: Bytes, offer: Bytes, reply: Bytes, peer: Bytes): Promise<Session> {
  const salt = concat(offer, reply);
  const key = await subtle.importKey("raw", await derive(ikm, salt, "kionel/v3/content", 256), "AES-GCM", false, ["encrypt", "decrypt"]);
  const digits = await derive(ikm, salt, "kionel/v3/sas-digits", 32);
  const symbols = await derive(ikm, salt, "kionel/v3/sas-symbols", 64);
  const id = await derive(ikm, salt, "kionel/v3/session-id", 32);
  const aad = te.encode("KIONEL-V3-CONTENT");
  return {
    sas: String(new DataView(digits.buffer).getUint32(0) % 1_000_000).padStart(6, "0"),
    sasMarks: Array.from(symbols.subarray(0, SAS_MARK_LENGTH), (b) => b & 31),
    peer,
    sessionId: new DataView(id.buffer).getUint32(0),
    async seal(plain) {
      const iv = random(12);
      return concat(iv, new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, plain)));
    },
    async open(sealed) {
      if (sealed.length < 28) throw new Error("mühürlü içerik çok kısa");
      return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: sealed.subarray(0, 12), additionalData: aad }, key, sealed.subarray(12)));
    },
  };
}

const random = (n: number): Bytes => globalThis.crypto.getRandomValues(new Uint8Array(n));
const sha256 = async (b: Uint8Array): Promise<Bytes> => new Uint8Array(await subtle.digest("SHA-256", b as BufferSource));

function eq(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

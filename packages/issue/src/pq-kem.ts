// SPDX-License-Identifier: AGPL-3.0-only
/**
 * ML-KEM-768 (FIPS 203): tarayıcıda yerleşik WebCrypto varsa o, yoksa saf JS.
 *
 * Yerleşik yol (ölçüldü: Chrome 158): özel anahtar DIŞA AKTARILAMAZ CryptoKey
 * olarak üretilir ve IndexedDB'ye öyle yazılır; sayfa kodu bile ham baytını
 * okuyamaz. Saf JS yolu (`@noble/post-quantum`, Firefox/Safari/Node 22):
 * 64 baytlık tohum ham bayt olarak tutulur ve yan kanal koruması iddia edilmez.
 * İki yol aynı standart biçimi üretir; biri mühürler, öteki açar (tarayıcı testi).
 */
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import type { Bytes } from "@kionel/crypto";

const ALG = { name: "ML-KEM-768" };
const USAGES = ["encapsulateBits", "decapsulateBits"] as unknown as KeyUsage[];
type ModernSubtle = SubtleCrypto & {
  encapsulateBits?(alg: Algorithm, key: CryptoKey): Promise<{ sharedKey: ArrayBuffer; ciphertext: ArrayBuffer }>;
  decapsulateBits?(alg: Algorithm, key: CryptoKey, ciphertext: BufferSource): Promise<ArrayBuffer>;
};
const subtle = globalThis.crypto.subtle as ModernSubtle;

/** Özel ML-KEM anahtarı: yerleşikse `native`, değilse `seed`. */
export interface KemPrivate {
  native?: CryptoKey;
  seed?: Bytes;
}

let native: Promise<boolean> | undefined;
/** Bu çalışma zamanında yerleşik ML-KEM-768 var mı? (Bir kez ölçülür.) */
export const nativeMlKem = (): Promise<boolean> => native ??= (async () => {
  if (typeof subtle.encapsulateBits !== "function" || typeof subtle.decapsulateBits !== "function") return false;
  try {
    await subtle.generateKey(ALG, false, USAGES);
    return true;
  } catch {
    return false;
  }
})();

export async function kemKeygen(): Promise<{ pub: Bytes; priv: KemPrivate }> {
  if (await nativeMlKem()) {
    const pair = (await subtle.generateKey(ALG, false, USAGES)) as CryptoKeyPair;
    return { pub: new Uint8Array(await subtle.exportKey("raw-public" as "raw", pair.publicKey)), priv: { native: pair.privateKey } };
  }
  const seed = globalThis.crypto.getRandomValues(new Uint8Array(64));
  return { pub: ml_kem768.keygen(seed).publicKey as Bytes, priv: { seed } };
}

export async function kemEncap(pub: Bytes): Promise<{ ct: Bytes; ss: Bytes }> {
  if (await nativeMlKem()) {
    const key = await subtle.importKey("raw-public" as "raw", pub as BufferSource, ALG, false, ["encapsulateBits" as unknown as KeyUsage]);
    const r = await subtle.encapsulateBits!(ALG, key);
    return { ct: new Uint8Array(r.ciphertext), ss: new Uint8Array(r.sharedKey) };
  }
  const r = ml_kem768.encapsulate(pub);
  return { ct: r.cipherText as Bytes, ss: r.sharedSecret as Bytes };
}

/** Yanlış şifre metninde hata atmaz, rastgele sır döner (FIPS 203 örtük ret): üst katmanda anahtar teyidi düşer. */
export async function kemDecap(priv: KemPrivate, ct: Bytes): Promise<Bytes> {
  if (priv.native) return new Uint8Array(await subtle.decapsulateBits!(ALG, priv.native, ct as BufferSource));
  if (!(priv.seed instanceof Uint8Array) || priv.seed.length !== 64) throw new Error("ML-KEM private key missing");
  return ml_kem768.decapsulate(ct, ml_kem768.keygen(priv.seed).secretKey) as Bytes;
}

export const isKemPrivate = (p: unknown): p is KemPrivate => {
  const k = p as KemPrivate | undefined;
  return !!k && ((k.native instanceof CryptoKey && k.native.type === "private") || (k.seed instanceof Uint8Array && k.seed.length === 64));
};

export const KEM_PUBLIC_BYTES = ml_kem768.lengths.publicKey!;
export const KEM_CIPHERTEXT_BYTES = ml_kem768.lengths.cipherText!;

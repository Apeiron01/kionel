// SPDX-License-Identifier: Apache-2.0
// Kalıcı olarak Apache-2.0: kanıtı doğrulama yeteneği Kionel'e bağlı olamaz. Bkz. LICENSING-MAP.md
/**
 * ML-DSA-65 (FIPS 204, "pure", boş bağlam): yerleşik WebCrypto varsa o, yoksa saf JS.
 *
 * Yerleşik yol (ölçüldü: Chrome 158, Node 24.23): özel anahtar dışa aktarılamaz
 * CryptoKey. Saf JS yolu (`@noble/post-quantum`; Firefox/Safari/Node 22): 32 baytlık
 * tohum bellekte tutulur, yan kanal koruması iddia edilmez. İki yol aynı standart
 * imzayı üretir ve birbirinin imzasını doğrular (test edilir).
 */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

export const ML_DSA_65_PUBLIC_BYTES = 1952;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;

const ALG = { name: "ML-DSA-65" };
const subtle = globalThis.crypto.subtle;
type Bytes = Uint8Array<ArrayBuffer>;

/** Kuantum sonrası imzalayıcı: kimliğin klasik anahtarının yanında durur. */
export interface PostQuantumSigner {
  algorithm: "ML-DSA-65";
  publicKey: Uint8Array;
  sign(data: Uint8Array): Promise<Uint8Array>;
}

let native: Promise<boolean> | undefined;
/** Bu çalışma zamanında yerleşik ML-DSA-65 var mı? (Bir kez ölçülür.) */
export const nativeMlDsa = (): Promise<boolean> => native ??= (async () => {
  try {
    await subtle.generateKey(ALG as Algorithm, false, ["sign", "verify"]);
    return true;
  } catch {
    return false;
  }
})();

/** Yeni ML-DSA-65 imzalayıcı. Yerleşik yolda özel anahtar dışa aktarılamaz (IndexedDB'ye CryptoKey olarak yazılabilir). */
export async function createMlDsaSigner(): Promise<PostQuantumSigner & { privateKey?: CryptoKey }> {
  if (await nativeMlDsa()) {
    const pair = (await subtle.generateKey(ALG as Algorithm, false, ["sign", "verify"])) as CryptoKeyPair;
    const publicKey = new Uint8Array(await subtle.exportKey("raw-public" as "raw", pair.publicKey));
    return {
      algorithm: "ML-DSA-65", publicKey, privateKey: pair.privateKey,
      async sign(data) { return new Uint8Array(await subtle.sign(ALG as Algorithm, pair.privateKey, data as BufferSource)) },
    };
  }
  const keys = ml_dsa65.keygen(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  return {
    algorithm: "ML-DSA-65", publicKey: keys.publicKey,
    async sign(data) { return ml_dsa65.sign(data, keys.secretKey) },
  };
}

/** Saf JS imzalayıcı (yerleşik olsa da): çapraz uyum testi için. */
export function nobleMlDsaSigner(): PostQuantumSigner {
  const keys = ml_dsa65.keygen(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  return { algorithm: "ML-DSA-65", publicKey: keys.publicKey, async sign(data) { return ml_dsa65.sign(data, keys.secretKey) } };
}

/** Biçim hatası, yanlış anahtar ya da imza: false (hata atmaz). */
export async function verifyMlDsa65(publicKey: Uint8Array, signature: Uint8Array, data: Uint8Array): Promise<boolean> {
  if (publicKey.length !== ML_DSA_65_PUBLIC_BYTES || signature.length !== ML_DSA_65_SIGNATURE_BYTES) return false;
  try {
    if (await nativeMlDsa()) {
      const key = await subtle.importKey("raw-public" as "raw", publicKey as Bytes, ALG as Algorithm, false, ["verify"]);
      return await subtle.verify(ALG as Algorithm, key, signature as Bytes, data as Bytes);
    }
    return ml_dsa65.verify(signature, data, publicKey);
  } catch {
    return false;
  }
}

/** Saf JS doğrulama (yerleşik olsa da): çapraz uyum testi için. */
export function nobleVerifyMlDsa65(publicKey: Uint8Array, signature: Uint8Array, data: Uint8Array): boolean {
  try { return ml_dsa65.verify(signature, data, publicKey) } catch { return false }
}

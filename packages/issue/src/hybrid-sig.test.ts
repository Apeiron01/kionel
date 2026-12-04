// SPDX-License-Identifier: AGPL-3.0-only
/** Hibrit v2 imzalar: ES256 + ML-DSA-65 (FIPS 204). İkisi de geçmeli; ML-DSA anahtarı kid'e bağlı. */
import { describe, expect, it } from "vitest";
import type { PlatformSigningIdentity } from "@kionel/platform-keys";
import {
  b64, createMlDsaSigner, nativeMlDsa, nobleMlDsaSigner, nobleVerifyMlDsa65, p256KeyReference,
  p256KeyReferenceFromPublicKey, receiptV2Bytes, unb64, verifyDispatchV2, verifyMlDsa65, verifyReceiptV2,
  type DispatchV2, type ReceiptV2,
} from "@kionel/crypto";
import { issueDispatchV2, issueReceiptV2 } from "./index.ts";

const content = new TextEncoder().encode("ISO 17025 ölçüm sonucu") as Uint8Array<ArrayBuffer>;

async function identity(hybrid: boolean): Promise<PlatformSigningIdentity> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]) as CryptoKeyPair;
  return {
    providerId: "test-webcrypto", keyId: "test", algorithm: "ecdsa-p256-sha256",
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
    securityLevel: "software-protected", persistence: "session", attestation: { status: "not-available" },
    async sign(data) {
      return new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new Uint8Array(data)));
    },
    ...(hybrid ? { postQuantum: await createMlDsaSigner() } : {}),
  };
}

async function hybridPair(): Promise<{ dispatch: DispatchV2; receipt: ReceiptV2 }> {
  const [sender, receiver] = await Promise.all([identity(true), identity(true)]);
  const dispatch = await issueDispatchV2(sender, { session: 42, content });
  const receipt = await issueReceiptV2(receiver, { session: 42, content, sender: dispatch.sender, dispatch });
  return { dispatch, receipt };
}

describe("hibrit v2 imza (ES256 + ML-DSA-65)", () => {
  it("hibrit sevk ve makbuz doğrulanır; kid iki açık anahtarı kapsar", async () => {
    const { dispatch, receipt } = await hybridPair();
    expect(dispatch.sender.alg).toBe("ES256+ML-DSA-65");
    expect(unb64(dispatch.pqsig!)).toHaveLength(3309);
    expect(dispatch.sender.kid).not.toBe((await p256KeyReferenceFromPublicKey(unb64(dispatch.sender.key))).kid);
    const verdict = await verifyReceiptV2(receipt, content);
    expect(verdict).toMatchObject({ ok: true, signers: ["alıcı", "gönderen"] });
    expect(verdict.reason).toContain("hibrit ES256 + ML-DSA-65");
  });

  it("ML-DSA imzası eksik, bozuk ya da başka anahtardan ise reddedilir (ES256 tek başına yetmez)", async () => {
    const { dispatch, receipt } = await hybridPair();
    const { pqsig: _dropped, ...withoutPq } = dispatch;
    expect((await verifyDispatchV2(withoutPq, content)).ok).toBe(false);

    const flipped = unb64(dispatch.pqsig!);
    flipped[100] ^= 1;
    expect((await verifyDispatchV2({ ...dispatch, pqsig: b64(flipped) }, content)).ok).toBe(false);

    // Saldırgan ES256'yı kırabilse bile: kendi ML-DSA imzası, kid'deki anahtara uymaz.
    const foreign = await createMlDsaSigner();
    const { sig: _s, pqsig: _p, ...body } = receipt;
    const forged = { ...receipt, pqsig: b64(new Uint8Array(await foreign.sign(receiptV2Bytes(body)))) };
    expect((await verifyReceiptV2(forged, content)).ok).toBe(false);
  });

  it("ML-DSA anahtarını kimlikten çıkarmak veya değiştirmek kid'i bozar (sürüm düşürme yok)", async () => {
    const { dispatch } = await hybridPair();
    const { pq: _pq, ...classicalRef } = dispatch.sender;
    expect((await verifyDispatchV2({ ...dispatch, sender: { ...classicalRef, alg: "ES256" }, pqsig: undefined }, content)).ok).toBe(false);
    const other = await createMlDsaSigner();
    expect((await verifyDispatchV2({ ...dispatch, sender: { ...dispatch.sender, pq: b64(new Uint8Array(other.publicKey)) } }, content)).ok).toBe(false);
    // Klasik anahtara ML-DSA imzası eklenemez.
    const classical = await issueDispatchV2(await identity(false), { session: 1, content });
    expect((await verifyDispatchV2({ ...classical, pqsig: dispatch.pqsig }, content)).ok).toBe(false);
  });

  it("klasik kimlik değişmeden klasik kalır", async () => {
    const id = await identity(false);
    const dispatch = await issueDispatchV2(id, { session: 7, content });
    expect(dispatch.sender).toEqual(await p256KeyReference(id));
    expect(dispatch.sender.alg).toBe("ES256");
    expect(dispatch).not.toHaveProperty("pqsig");
    expect((await verifyDispatchV2(dispatch, content)).reason).not.toContain("hibrit");
  });

  it("yerleşik WebCrypto ML-DSA ile saf JS birbirinin imzasını doğrular (yerleşik yoksa atlanır)", async (context) => {
    if (!(await nativeMlDsa())) context.skip();
    const data = new TextEncoder().encode("interop");
    const nativeSigner = await createMlDsaSigner();
    expect(nobleVerifyMlDsa65(nativeSigner.publicKey, await nativeSigner.sign(data), data)).toBe(true);
    const noble = nobleMlDsaSigner();
    expect(await verifyMlDsa65(noble.publicKey, await noble.sign(data), data)).toBe(true);
  });
});

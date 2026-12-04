// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { createIdentity, type Bytes } from "@kionel/crypto";
import { ControlKind, HandshakeAssembler, encodeHandshakeParts, type SessionCapabilities } from "@kionel/core";
import { answerOfferV3, createOfferV3, finishOfferV3 } from "./session-v3.ts";

// Kütüphane nesnesi dondurulmuş: tek testte ML-KEM sırrını bozabilmek için sarmalanır.
vi.mock("@noble/post-quantum/ml-kem.js", async (original) => {
  const real = (await original<typeof import("@noble/post-quantum/ml-kem.js")>()).ml_kem768;
  return { ml_kem768: { ...real, decapsulate: vi.fn(real.decapsulate) } };
});

const flip = (b: Uint8Array, at: number) => { const c = b.slice(); c[at] ^= 1; return c; };
const text = (s: string) => new TextEncoder().encode(s);

async function pair() {
  const [receiver, sender] = await Promise.all([createIdentity(), createIdentity()]);
  const o = await createOfferV3(receiver);
  const a = await answerOfferV3(sender, o.offer, o.kem);
  return { receiver, sender, o, a };
}

describe("v3 hibrit el sıkışma (X25519 + ML-KEM-768)", () => {
  it("iki uç aynı SAS ve oturumu kurar; içerik bir yönde mühürlenip öteki yönde açılır", async () => {
    const { o, a, sender } = await pair();
    const session = await finishOfferV3(o.pending, a.reply, a.kem);
    expect(session.sas).toBe(a.session.sas);
    expect(session.sasMarks).toEqual(a.session.sasMarks);
    expect(session.sessionId).toBe(a.session.sessionId);
    expect(session.peer).toEqual(sender.pub);
    const sealed = await a.session.seal(text("numune A-1: 0.8"));
    expect(new TextDecoder().decode(await session.open(sealed))).toBe("numune A-1: 0.8");
    await expect(session.open(flip(sealed, sealed.length - 1))).rejects.toThrow();
    // Tek kullanımlık teklif.
    await expect(finishOfferV3(o.pending, a.reply, a.kem)).rejects.toThrow(/zaten kullanıldı/);
  });

  it("ML-KEM anahtarı ve şifre metni imzalı özete bağlı: değiştirilen veya başka teklifin malzemesi reddedilir", async () => {
    const [receiver, sender] = await Promise.all([createIdentity(), createIdentity()]);
    const o = await createOfferV3(receiver);
    const other = await createOfferV3(receiver);
    await expect(answerOfferV3(sender, o.offer, flip(o.kem, 100))).rejects.toThrow(/özete uymuyor/);
    await expect(answerOfferV3(sender, o.offer, other.kem)).rejects.toThrow(/özete uymuyor/);
    await expect(answerOfferV3(sender, o.offer, o.kem.slice(1))).rejects.toThrow(/özete uymuyor/);
    // Özeti kayıtta değiştirmek imzayı bozar.
    await expect(answerOfferV3(sender, flip(o.offer, 100), o.kem)).rejects.toThrow(/imza/);

    const a = await answerOfferV3(sender, o.offer, o.kem);
    await expect(finishOfferV3(o.pending, a.reply, flip(a.kem, 7))).rejects.toThrow(/özete uymuyor/);
    await expect(finishOfferV3(o.pending, flip(a.reply, 95), a.kem)).rejects.toThrow(/imza/);
  });

  it("ML-KEM sırrı anahtara gerçekten girer: X25519 doğru, KEM sırrı yanlışsa anahtar teyidi düşer", async () => {
    const { o, a } = await pair();
    vi.mocked(ml_kem768.decapsulate).mockImplementationOnce(() => new Uint8Array(32));
    await expect(finishOfferV3(o.pending, a.reply, a.kem)).rejects.toThrow(/anahtar teyidi/);
  });

  it("X25519 sırrı da anahtara girer: KEM doğru, X25519 sırrı yanlışsa anahtar teyidi düşer", async () => {
    const { o, a } = await pair();
    const spy = vi.spyOn(globalThis.crypto.subtle, "deriveBits").mockResolvedValueOnce(new ArrayBuffer(32));
    try {
      await expect(finishOfferV3(o.pending, a.reply, a.kem)).rejects.toThrow(/anahtar teyidi/);
      expect((spy.mock.calls[0][0] as Algorithm).name).toBe("X25519");
    } finally { spy.mockRestore(); }
  });

  it("rol yansıtma ve süresi geçmiş kayıt reddedilir", async () => {
    const { o, a, sender } = await pair();
    await expect(answerOfferV3(sender, a.reply, a.kem)).rejects.toThrow(/rol/);
    const now = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(now + 10 * 60_000);
    try {
      await expect(answerOfferV3(sender, o.offer, o.kem)).rejects.toThrow(/süresi/);
    } finally { spy.mockRestore(); }
  });
});

describe("parçalı el sıkışma kareleri", () => {
  const caps: SessionCapabilities = { v: 1, transports: ["qr"], maxFrameBytes: 1200, maxFps: 10, duplex: false, arq: false, resume: false };

  it("teklif + ML-KEM anahtarı küçük karelere bölünür, karışık sırada ve tekrarla birleşir, uçtan uca oturum kurulur", async () => {
    const [receiver, sender] = await Promise.all([createIdentity(), createIdentity()]);
    const o = await createOfferV3(receiver);
    const parts = encodeHandshakeParts({ kind: ControlKind.Offer, record: o.offer, capabilities: caps }, o.kem);
    expect(parts.length).toBe(8);
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(208); // v10 QR'a sığar

    const offers = new HandshakeAssembler(ControlKind.Offer);
    // Başka bir teklifin kareleri ve cevap kareleri araya karışır; yok sayılır ya da ayrı tutulur.
    const noise = encodeHandshakeParts({ kind: ControlKind.Reply, record: o.offer, capabilities: caps }, o.kem);
    let got: ReturnType<HandshakeAssembler["add"]> = null;
    for (const p of [...parts.slice(4), noise[0], ...parts.slice(0, 3), parts[5], parts[3]]) got = offers.add(p) ?? got;
    expect(got).not.toBeNull();
    expect(got!.control.record).toEqual(o.offer);
    expect(got!.control.capabilities).toEqual(caps);

    const a = await answerOfferV3(sender, got!.control.record as Bytes, got!.extra as Bytes);
    const replies = new HandshakeAssembler(ControlKind.Reply);
    let back: ReturnType<HandshakeAssembler["add"]> = null;
    for (const p of encodeHandshakeParts({ kind: ControlKind.Reply, record: a.reply, capabilities: caps }, a.kem).reverse()) back = replies.add(p) ?? back;
    const session = await finishOfferV3(o.pending, back!.control.record as Bytes, back!.extra as Bytes);
    expect(session.sas).toBe(a.session.sas);
  });

  it("eksik parça tamamlanmaz; bozuk başlık yok sayılır; ilerleme raporlanır", () => {
    const parts = encodeHandshakeParts({ kind: ControlKind.Offer, record: new Uint8Array(202), capabilities: caps }, new Uint8Array(1184));
    const asm = new HandshakeAssembler(ControlKind.Offer);
    for (const p of parts.slice(1)) expect(asm.add(p)).toBeNull();
    expect(asm.progress()).toEqual({ have: parts.length - 1, total: parts.length });
    const bad = parts[0].slice(); bad[2] = 200; // sıra >= toplam
    expect(asm.add(bad)).toBeNull();
    expect(asm.add(new Uint8Array([2, 1, 0]))).toBeNull();
    expect(asm.add(parts[0])).not.toBeNull();
  });
});

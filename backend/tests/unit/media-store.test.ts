import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cloudField, providerOf, providerOfUploadId, ticketsFor, transient, uploadWithFallback, mp4RenditionUrl, type Uploaders } from "../../lib/media/store";
import { browserUpload, imagekitConfig, uploadToken } from "../../lib/media/imagekit";

const CLD = { CLOUDINARY_CLOUD_NAME: "c", CLOUDINARY_API_KEY: "k", CLOUDINARY_API_SECRET: "s" };
const IK = { IMAGEKIT_URL_ENDPOINT: "https://ik.imagekit.io/x/", IMAGEKIT_PUBLIC_KEY: "public_k", IMAGEKIT_PRIVATE_KEY: "private_k" };
const asset = (publicId: string) => ({ publicId, url: `https://cdn/${publicId}`, resourceType: "video" as const, bytes: 3, meta: {} });
const file = new Blob([new Uint8Array([1, 2, 3])]);
const quiet = () => {};

function fakes(cloud: () => Promise<unknown>, ik: () => Promise<unknown>) {
  const calls: string[] = [];
  const u: Uploaders = {
    cloudinary: async (_f, o) => (calls.push(`cld ${o.publicId}`), (await cloud(), asset(o.publicId))),
    imagekit: async (_f, o) => (calls.push(`ik ${o.path}`), (await ik(), asset("aaaaaaaaaaaaaaaaaaaaaaaa"))),
  };
  return { u, calls };
}

describe("uploadWithFallback", () => {
  const o = { resourceType: "video" as const, base: "necro/posts/u1/abc", contentType: "video/quicktime" };
  it("uses Cloudinary when it works", async () => {
    const { u, calls } = fakes(async () => {}, async () => {});
    const a = await uploadWithFallback(file, o, { ...CLD, ...IK }, u, quiet);
    expect(a.provider).toBe("cloudinary");
    expect(calls).toEqual(["cld necro/posts/u1/abc"]);
  });
  it("falls back to ImageKit (with the right extension) when Cloudinary refuses, without retrying a refusal", async () => {
    const { u, calls } = fakes(async () => { throw new Error("Cloudinary video/upload: File size too large"); }, async () => {});
    const a = await uploadWithFallback(file, o, { ...CLD, ...IK }, u, quiet);
    expect(a.provider).toBe("imagekit");
    expect(calls).toEqual(["cld necro/posts/u1/abc", "ik necro/posts/u1/abc.mov"]);
  });
  it("retries Cloudinary once on network trouble before falling back", async () => {
    let n = 0;
    const { u, calls } = fakes(async () => { if (n++ === 0) throw new Error("fetch failed"); }, async () => {});
    const a = await uploadWithFallback(file, o, { ...CLD, ...IK }, u, quiet);
    expect(a.provider).toBe("cloudinary");
    expect(calls).toHaveLength(2);
  });
  it("uses ImageKit alone when only ImageKit is set up, and names both errors when both fail", async () => {
    const ok = fakes(async () => {}, async () => {});
    expect((await uploadWithFallback(file, o, IK, ok.u, quiet)).provider).toBe("imagekit");
    const bad = fakes(async () => { throw new Error("quota"); }, async () => { throw new Error("nope"); });
    await expect(uploadWithFallback(file, o, { ...CLD, ...IK }, bad.u, quiet)).rejects.toThrow(/Cloudinary: quota.*ImageKit: nope/);
  });
});

describe("tickets", () => {
  it("Cloudinary ticket with an ImageKit fallback whose token signs exactly its fields", async () => {
    const t = (await ticketsFor({ userId: "u1", resourceType: "video", contentType: "video/mp4" }, { ...CLD, ...IK }))!;
    expect(t.provider).toBe("cloudinary");
    expect(t.publicId).toMatch(/^necro\/posts\/u1\/[a-f0-9]{20}$/);
    const fb = t.fallback!;
    expect(fb.publicId).toBe(`${t.publicId}.mp4`);
    expect(fb.url).toBe("https://upload.imagekit.io/api/v2/files/upload");
    const [h, p, sig] = fb.fields.token.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "HS256", typ: "JWT", kid: "public_k" });
    expect(sig).toBe(createHmac("sha256", "private_k").update(`${h}.${p}`).digest("base64url"));
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(payload).toMatchObject({ fileName: fb.publicId.split("/").pop(), folder: "/necro/posts/u1", useUniqueFileName: "false", overwriteFile: "false" });
    expect(payload.exp - payload.iat).toBe(3600);
  });
  it("no Cloudinary: the ImageKit ticket is the main one; no store: null", async () => {
    expect((await ticketsFor({ userId: "u1", resourceType: "image" }, IK))?.provider).toBe("imagekit");
    expect(await ticketsFor({ userId: "u1", resourceType: "image" }, {})).toBeNull();
  });
  it("ImageKit tokens are deterministic for a given time", async () => {
    const cfg = imagekitConfig(IK)!;
    expect(cfg.urlEndpoint).toBe("https://ik.imagekit.io/x");
    expect(await uploadToken(cfg, { a: "1" }, 100)).toBe(await uploadToken(cfg, { a: "1" }, 100));
    expect((await browserUpload(cfg, { path: "necro/posts/u/x.mp4" })).fields.folder).toBe("/necro/posts/u");
  });
});

describe("routing", () => {
  it("knows which store holds a file", () => {
    expect(providerOfUploadId("necro/posts/u/abc")).toBe("cloudinary");
    expect(providerOfUploadId("necro/posts/u/abc.mp4")).toBe("imagekit");
    expect(providerOf(undefined)).toBe("cloudinary");
    expect(providerOf({ provider: "imagekit" })).toBe("imagekit");
    expect(cloudField({ ...asset("x"), provider: "cloudinary" })).not.toHaveProperty("provider");
    expect(cloudField({ ...asset("x"), provider: "imagekit" }).provider).toBe("imagekit");
  });
  it("only network trouble is worth a retry", () => {
    expect(transient(new Error("fetch failed"))).toBe(true);
    expect(transient(new Error("ImageKit upload: HTTP 502"))).toBe(true);
    expect(transient(new Error("Cloudinary: File size too large"))).toBe(false);
  });
  it("WebM to MP4 renditions on both stores", () => {
    expect(mp4RenditionUrl("https://res.cloudinary.com/c/video/upload/v1/a.webm")).toContain("f_mp4");
    expect(mp4RenditionUrl("https://ik.imagekit.io/x/a.webm?tr=orig-true")).toBe("https://ik.imagekit.io/x/a.webm?tr=f-mp4");
  });
});

import { isTikTokUnaudited, TIKTOK_UNAUDITED } from "../../lib/social/providers";
describe("TikTok unaudited refusal", () => {
  it("recognises TikTok's message and explains it plainly", () => {
    expect(isTikTokUnaudited("Please review our integration guidelines at https://developers.tiktok.com/doc/content-sharing-guidelines/")).toBe(true);
    expect(isTikTokUnaudited("unaudited_client_can_only_post_to_private_accounts")).toBe(true);
    expect(isTikTokUnaudited("access_token_invalid")).toBe(false);
    expect(TIKTOK_UNAUDITED).toMatch(/Only me/);
  });
});

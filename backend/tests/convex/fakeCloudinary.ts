// A stand-in for Cloudinary's REST API (upload, destroy) and its CDN (GET, with byte ranges), for tests that stub
// global fetch. Every signed call is checked exactly like Cloudinary does, with the test's API secret.
import { sign } from "../../lib/media/cloudinary";

export const CLOUD = { CLOUDINARY_CLOUD_NAME: "necro-test", CLOUDINARY_API_KEY: "123456789012345", CLOUDINARY_API_SECRET: "test-secret-0123456789abcdef" };
const CDN = "https://res.cloudinary.test/necro-test/";

export type FakeCloudinary = {
  assets: Map<string, { bytes: Uint8Array<ArrayBuffer>; type: "image" | "video" }>;
  calls: string[];
  failUploads: boolean;
  /** Answers a request if it is Cloudinary's; null otherwise (so the test's own handler can answer it). */
  handle: (url: string, init?: RequestInit) => Promise<Response | null>;
};

export function fakeCloudinary(): FakeCloudinary {
  const fake: FakeCloudinary = {
    assets: new Map(),
    calls: [],
    failUploads: false,
    handle: async (url, init) => {
      const api = url.match(/^https:\/\/api\.cloudinary\.com\/v1_1\/([^/]+)\/(image|video)\/(upload|destroy)$/);
      if (api) {
        const [, cloud, type, op] = api;
        fake.calls.push(`${op} ${type}`);
        const form = init?.body as FormData;
        const params: Record<string, string> = {};
        let file: Blob | null = null;
        form.forEach((v, k) => {
          if (k === "file" && v instanceof File && v.name) file = v; // like Cloudinary: a part without a file name is not a file
          else if (k !== "api_key" && k !== "signature") params[k] = String(v);
        });
        if (cloud !== CLOUD.CLOUDINARY_CLOUD_NAME || form.get("api_key") !== CLOUD.CLOUDINARY_API_KEY) return Response.json({ error: { message: "Unknown API key" } }, { status: 401 });
        if (form.get("signature") !== (await sign(params, CLOUD.CLOUDINARY_API_SECRET))) return Response.json({ error: { message: "Invalid Signature" } }, { status: 401 });
        const publicId = params.public_id;
        if (op === "destroy") return Response.json({ result: fake.assets.delete(publicId) ? "ok" : "not found" });
        if (fake.failUploads) return Response.json({ error: { message: "Service unavailable" } }, { status: 503 });
        const bytes = new Uint8Array(await (file as Blob | null)!.arrayBuffer());
        fake.assets.set(publicId, { bytes, type: type as "image" | "video" });
        return Response.json({ public_id: publicId, secure_url: `${CDN}${type}/upload/v1/${publicId}`, bytes: bytes.length, resource_type: type });
      }
      if (url.startsWith(CDN)) {
        fake.calls.push("get");
        const publicId = url.replace(/^.*\/upload\/v1\//, "");
        const a = fake.assets.get(publicId);
        if (!a) return new Response("not found", { status: 404 });
        const range = new Headers(init?.headers).get("range")?.match(/^bytes=(\d+)-(\d+)$/);
        if (range) return new Response(a.bytes.slice(Number(range[1]), Number(range[2]) + 1), { status: 206 });
        return new Response(a.bytes, { status: 200 });
      }
      return null;
    },
  };
  return fake;
}

/** Global fetch for a test: Cloudinary first, then `other` (default: refuse). */
export function cloudFetch(fake: FakeCloudinary, other?: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return (await fake.handle(url, init)) ?? (other ? await other(url, init) : new Response("unexpected request in test", { status: 500 }));
  };
}

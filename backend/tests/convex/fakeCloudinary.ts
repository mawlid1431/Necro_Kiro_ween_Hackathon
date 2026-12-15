// A stand-in for Cloudinary's REST API (upload, chunked upload, destroy, Admin API resource and listing) and its CDN
// (GET, with byte ranges), for tests that stub global fetch. Every call is checked like Cloudinary does: signatures
// with the test's API secret, Basic auth on the Admin API.
import { sign } from "../../lib/media/cloudinary";

export const CLOUD = { CLOUDINARY_CLOUD_NAME: "necro-test", CLOUDINARY_API_KEY: "123456789012345", CLOUDINARY_API_SECRET: "test-secret-0123456789abcdef" };
const CDN = "https://res.cloudinary.test/necro-test/";
const API = `https://api.cloudinary.com/v1_1/${CLOUD.CLOUDINARY_CLOUD_NAME}/`;

type Asset = { bytes: Uint8Array<ArrayBuffer>; type: "image" | "video" };

export type FakeCloudinary = {
  assets: Map<string, Asset>;
  calls: string[];
  failUploads: boolean;
  failDestroys: number; // the next N destroys answer 500
  /** Answers a request if it is Cloudinary's; null otherwise (so the test's own handler can answer it). */
  handle: (url: string, init?: RequestInit) => Promise<Response | null>;
};

/** What Cloudinary reports as the format, from the file's first bytes. */
function formatOf(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50) return "png";
  if (b[0] === 0xff && b[1] === 0xd8) return "jpg";
  if (b[0] === 0x1a && b[1] === 0x45) return "webm";
  if (String.fromCharCode(...b.slice(4, 8)) === "ftyp") return String.fromCharCode(...b.slice(8, 10)) === "qt" ? "mov" : "mp4";
  return "bin";
}

function describe(publicId: string, a: Asset) {
  return {
    public_id: publicId,
    resource_type: a.type,
    secure_url: `${CDN}${a.type}/upload/v1/${publicId}`,
    bytes: a.bytes.length,
    format: formatOf(a.bytes),
    etag: `etag-${a.bytes.length}`,
  };
}

export function fakeCloudinary(): FakeCloudinary {
  const pending = new Map<string, Uint8Array[]>(); // chunked uploads by X-Unique-Upload-Id
  const fake: FakeCloudinary = {
    assets: new Map(),
    calls: [],
    failUploads: false,
    failDestroys: 0,
    handle: async (url, init) => {
      const admin = url.match(/^https:\/\/api\.cloudinary\.com\/v1_1\/([^/]+)\/resources\/(image|video)\/upload(?:\/(.+?))?(?:\?(.*))?$/);
      if (admin) {
        const [, , type, id, query] = admin;
        const auth = new Headers(init?.headers).get("authorization");
        if (auth !== `Basic ${btoa(`${CLOUD.CLOUDINARY_API_KEY}:${CLOUD.CLOUDINARY_API_SECRET}`)}`) return Response.json({ error: { message: "Invalid credentials" } }, { status: 401 });
        if (id) {
          fake.calls.push(`resource ${type}`);
          const publicId = id.split("/").map(decodeURIComponent).join("/");
          const a = fake.assets.get(publicId);
          return a && a.type === type ? Response.json(describe(publicId, a)) : Response.json({ error: { message: "Resource not found" } }, { status: 404 });
        }
        fake.calls.push(`list ${type}`);
        const prefix = new URLSearchParams(query).get("prefix") ?? "";
        const resources = [...fake.assets].filter(([p, a]) => a.type === type && p.startsWith(prefix)).map(([p, a]) => describe(p, a));
        return Response.json({ resources });
      }
      const api = url.match(/^https:\/\/api\.cloudinary\.com\/v1_1\/([^/]+)\/(image|video)\/(upload|destroy)$/);
      if (api) {
        const [, cloud, type, op] = api;
        fake.calls.push(`${op} ${type}`);
        const form = init?.body as FormData;
        const params: Record<string, string> = {};
        let file: Blob | null = null;
        form.forEach((v, k) => {
          if (k === "file" && v instanceof File && v.name) file = v; // like Cloudinary: a part without a file name is not a file
          else if (k !== "api_key" && k !== "signature" && k !== "file") params[k] = String(v);
        });
        if (cloud !== CLOUD.CLOUDINARY_CLOUD_NAME || form.get("api_key") !== CLOUD.CLOUDINARY_API_KEY) return Response.json({ error: { message: "Unknown API key" } }, { status: 401 });
        if (form.get("signature") !== (await sign(params, CLOUD.CLOUDINARY_API_SECRET))) return Response.json({ error: { message: "Invalid Signature" } }, { status: 401 });
        const publicId = params.public_id;
        if (op === "destroy") {
          if (fake.failDestroys > 0) {
            fake.failDestroys--;
            return Response.json({ error: { message: "Internal error" } }, { status: 500 });
          }
          return Response.json({ result: fake.assets.delete(publicId) ? "ok" : "not found" });
        }
        if (fake.failUploads) return Response.json({ error: { message: "Service unavailable" } }, { status: 503 });
        if (!file) return Response.json({ error: { message: "Missing required parameter - file" } }, { status: 400 });
        const piece = new Uint8Array(await (file as Blob).arrayBuffer());
        const headers = new Headers(init?.headers);
        const uploadId = headers.get("x-unique-upload-id");
        const range = headers.get("content-range")?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        let bytes: Uint8Array<ArrayBuffer> = piece;
        if (uploadId && range) {
          const parts = [...(pending.get(uploadId) ?? []), piece];
          pending.set(uploadId, parts);
          if (Number(range[2]) + 1 < Number(range[3])) return Response.json({ done: false, bytes: piece.length });
          pending.delete(uploadId);
          bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
          let at = 0;
          for (const p of parts) {
            bytes.set(p, at);
            at += p.length;
          }
        }
        const asset = { bytes, type: type as "image" | "video" };
        fake.assets.set(publicId, asset);
        return Response.json(describe(publicId, asset));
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

/** What a browser does with an upload ticket: a multipart POST of the signed fields and the file. */
export async function browserPost(fake: FakeCloudinary, ticket: { url: string; fields: Record<string, string> }, file: File): Promise<Response> {
  const form = new FormData();
  for (const [k, v] of Object.entries(ticket.fields)) form.append(k, v);
  form.append("file", file);
  return (await fake.handle(ticket.url, { method: "POST", body: form }))!;
}

export { API as CLOUD_API };

/** Global fetch for a test: Cloudinary first, then `other` (default: refuse). */
export function cloudFetch(fake: FakeCloudinary, other?: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return (await fake.handle(url, init)) ?? (other ? await other(url, init) : new Response("unexpected request in test", { status: 500 }));
  };
}

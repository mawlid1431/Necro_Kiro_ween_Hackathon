// A stand-in for ImageKit (v1 server upload, v2 JWT browser upload, file list/details/metadata/delete, and the CDN
// with ?tr=orig-true and byte ranges), for tests that stub global fetch. Checked like ImageKit does it: Basic auth with
// the private key, and a v2 token whose payload must match the form fields exactly (live-tested on 2026-12-19).
import { createHmac } from "node:crypto";

export const IK = {
  IMAGEKIT_URL_ENDPOINT: "https://ik.imagekit.test/necro",
  IMAGEKIT_PUBLIC_KEY: "public_test_key",
  IMAGEKIT_PRIVATE_KEY: "private_test_key_0123456789",
};

type File_ = { fileId: string; filePath: string; bytes: Uint8Array<ArrayBuffer> };

export type FakeImageKit = {
  files: Map<string, File_>; // by fileId
  calls: string[];
  failUploads: boolean;
  failDeletes: number;
  handle: (url: string, init?: RequestInit) => Promise<Response | null>;
};

const b64url = (b: Buffer) => b.toString("base64url");
let seq = 0;
const newId = () => (++seq).toString(16).padStart(24, "a");

function describe(f: File_) {
  const isVideo = /\.(mp4|mov|webm)$/i.test(f.filePath);
  return {
    type: "file",
    fileId: f.fileId,
    name: f.filePath.split("/").pop(),
    filePath: f.filePath,
    url: `${IK.IMAGEKIT_URL_ENDPOINT}${f.filePath}`,
    size: f.bytes.length,
    fileType: isVideo ? "non-image" : "image",
    ...(isVideo ? { width: 720, height: 1280, duration: 2, audioCodec: "aac", videoCodec: "h264" } : { width: 10, height: 10 }),
  };
}

export function fakeImageKit(): FakeImageKit {
  const basicOk = (init?: RequestInit) => new Headers(init?.headers).get("authorization") === `Basic ${btoa(`${IK.IMAGEKIT_PRIVATE_KEY}:`)}`;
  const byPath = (path: string) => [...fake.files.values()].find((f) => f.filePath === path);
  const store = async (form: FormData): Promise<Response> => {
    const file = form.get("file");
    if (!(file instanceof Blob)) return Response.json({ message: "Missing file parameter for upload" }, { status: 400 });
    const folder = String(form.get("folder") ?? "/").replace(/\/+$/, "");
    const path = `${folder}/${String(form.get("fileName"))}`;
    const same = byPath(path);
    if (same && form.get("overwriteFile") === "false") return Response.json({ message: "A file with the same name already exists" }, { status: 409 });
    const f = { fileId: same?.fileId ?? newId(), filePath: path, bytes: new Uint8Array(await file.arrayBuffer()) };
    fake.files.set(f.fileId, f);
    return Response.json(describe(f));
  };
  const fake: FakeImageKit = {
    files: new Map(),
    calls: [],
    failUploads: false,
    failDeletes: 0,
    handle: async (url, init) => {
      if (url === "https://upload.imagekit.io/api/v1/files/upload") {
        fake.calls.push("upload v1");
        if (!basicOk(init)) return Response.json({ message: "Your account cannot be authenticated." }, { status: 401 });
        if (fake.failUploads) return Response.json({ message: "Service Unavailable" }, { status: 503 });
        return await store(init?.body as FormData);
      }
      if (url === "https://upload.imagekit.io/api/v2/files/upload") {
        fake.calls.push("upload v2");
        const form = init?.body as FormData;
        const [h, p, sig] = String(form.get("token") ?? "").split(".");
        const header = JSON.parse(Buffer.from(h ?? "", "base64url").toString() || "{}");
        if (header.kid !== IK.IMAGEKIT_PUBLIC_KEY || sig !== b64url(createHmac("sha256", IK.IMAGEKIT_PRIVATE_KEY).update(`${h}.${p}`).digest())) {
          return Response.json({ message: "Invalid token" }, { status: 401 });
        }
        const payload = JSON.parse(Buffer.from(p, "base64url").toString()) as Record<string, unknown>;
        if (Number(payload.exp) < Date.now() / 1000) return Response.json({ message: "Token expired" }, { status: 401 });
        const sent: Record<string, string> = {};
        form.forEach((v, k) => k !== "file" && k !== "token" && (sent[k] = String(v)));
        const signed = Object.fromEntries(Object.entries(payload).filter(([k]) => k !== "iat" && k !== "exp"));
        if (JSON.stringify(Object.entries(sent).sort()) !== JSON.stringify(Object.entries(signed).map(([k, v]) => [k, String(v)]).sort())) {
          return Response.json({ message: "Your request contains invalid payload. It does not match with the payload used to generate token." }, { status: 400 });
        }
        if (fake.failUploads) return Response.json({ message: "Service Unavailable" }, { status: 503 });
        return await store(form);
      }
      const api = url.match(/^https:\/\/api\.imagekit\.io\/v1\/files(?:\/([^/?]+)(?:\/(details|metadata))?)?(?:\?(.*))?$/);
      if (api) {
        if (!basicOk(init)) return Response.json({ message: "Your account cannot be authenticated." }, { status: 401 });
        const [, id, sub, query] = api;
        if (!id) {
          fake.calls.push("list");
          const q = new URLSearchParams(query);
          const folder = (q.get("path") ?? "/").replace(/\/+$/, "");
          const name = q.get("searchQuery")?.match(/name = "(.+)"/)?.[1];
          const list = [...fake.files.values()].filter((f) => f.filePath.startsWith(`${folder}/`) && (!name || f.filePath === `${folder}/${name}`));
          return Response.json(list.map(describe));
        }
        const f = fake.files.get(decodeURIComponent(id));
        if (init?.method === "DELETE") {
          fake.calls.push("delete");
          if (fake.failDeletes > 0) {
            fake.failDeletes--;
            return Response.json({ message: "Internal error" }, { status: 500 });
          }
          if (!f) return Response.json({ message: "The requested file does not exist." }, { status: 404 });
          fake.files.delete(f.fileId);
          return new Response(null, { status: 204 });
        }
        fake.calls.push(sub ?? "get");
        if (!f) return Response.json({ message: "The requested file does not exist." }, { status: 404 });
        if (sub === "metadata") return Response.json({ ...describe(f), format: f.filePath.split(".").pop() });
        return Response.json(describe(f));
      }
      if (url.startsWith(IK.IMAGEKIT_URL_ENDPOINT)) {
        fake.calls.push("cdn");
        const u = new URL(url);
        const f = byPath(u.pathname.replace(new URL(IK.IMAGEKIT_URL_ENDPOINT).pathname, ""));
        if (!f) return new Response("not found", { status: 404 });
        // Like ImageKit: without tr=orig-true the delivered bytes may be re-encoded.
        const body = u.searchParams.get("tr") === "orig-true" ? f.bytes : f.bytes.slice(0, Math.max(1, f.bytes.length - 7));
        const range = new Headers(init?.headers).get("range")?.match(/^bytes=(\d+)-(\d+)$/);
        if (range) return new Response(body.slice(Number(range[1]), Number(range[2]) + 1), { status: 206 });
        return new Response(body, { status: 200 });
      }
      return null;
    },
  };
  return fake;
}

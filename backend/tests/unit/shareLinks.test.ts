import { describe, expect, it } from "vitest";
import { directDownloadUrl, shareHostOf } from "../../lib/media/shareLinks";

describe("directDownloadUrl", () => {
  it("turns Google Drive file share links into Drive's direct download (past the big-file virus-scan page)", () => {
    const r = directDownloadUrl("https://drive.google.com/file/d/abc123XYZ/view?usp=sharing");
    expect(r).toMatchObject({
      url: "https://drive.usercontent.google.com/download?id=abc123XYZ&export=download&confirm=t",
      note: expect.stringMatching(/Anyone with the link/),
    });
  });

  it("converts Drive open?id= and uc?id= links", () => {
    expect(directDownloadUrl("https://drive.google.com/open?id=file99")).toMatchObject({ url: "https://drive.usercontent.google.com/download?id=file99&export=download&confirm=t" });
    expect(directDownloadUrl("https://drive.google.com/uc?export=download&id=f2")).toMatchObject({ url: expect.stringContaining("id=f2") });
  });

  it("asks Dropbox for the file itself (dl=1), old and new share links", () => {
    const old = directDownloadUrl("https://www.dropbox.com/s/abc/video.mp4?dl=0");
    expect("url" in old && old.url).toBe("https://www.dropbox.com/s/abc/video.mp4?dl=1");
    const scl = directDownloadUrl("https://www.dropbox.com/scl/fi/xyz/clip.mp4?rlkey=k1&dl=0");
    expect("url" in scl && scl.url).toBe("https://www.dropbox.com/scl/fi/xyz/clip.mp4?rlkey=k1&dl=1");
  });

  it("passes through ordinary https URLs and names the share service", () => {
    expect(directDownloadUrl("https://cdn.example.com/a.mp4")).toEqual({ url: "https://cdn.example.com/a.mp4" });
    expect(shareHostOf("https://drive.google.com/file/d/x/view")).toBe("Google Drive");
    expect(shareHostOf("https://www.dropbox.com/s/a/b.mp4")).toBe("Dropbox");
    expect(shareHostOf("https://cdn.example.com/a.mp4")).toBeNull();
  });

  it("rejects non-https, bad URLs and folders", () => {
    expect(directDownloadUrl("http://cdn.example.com/a.mp4")).toEqual({ error: "videoUrl must be an https:// link." });
    expect(directDownloadUrl("not a url")).toEqual({ error: "videoUrl is not a valid URL." });
    expect(directDownloadUrl("https://drive.google.com/drive/folders/xyz")).toMatchObject({ error: expect.stringMatching(/not a single file/) });
  });
});

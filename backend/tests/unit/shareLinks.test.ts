import { describe, expect, it } from "vitest";
import { directDownloadUrl } from "../../lib/media/shareLinks";

describe("directDownloadUrl", () => {
  it("converts Google Drive file share links", () => {
    const r = directDownloadUrl("https://drive.google.com/file/d/abc123XYZ/view?usp=sharing");
    expect(r).toMatchObject({
      url: "https://drive.google.com/uc?export=download&id=abc123XYZ",
      note: expect.stringMatching(/Anyone with the link/),
    });
  });

  it("converts Drive open?id= links", () => {
    const r = directDownloadUrl("https://drive.google.com/open?id=file99");
    expect(r).toEqual(expect.objectContaining({ url: "https://drive.google.com/uc?export=download&id=file99" }));
  });

  it("converts Dropbox share links to dl=1 on content host", () => {
    const r = directDownloadUrl("https://www.dropbox.com/s/abc/video.mp4?dl=0");
    expect("url" in r && r.url).toMatch(/^https:\/\/dl\.dropboxusercontent\.com\/s\/abc\/video\.mp4/);
    expect("url" in r && r.url).toMatch(/dl=1/);
  });

  it("passes through ordinary https URLs", () => {
    expect(directDownloadUrl("https://cdn.example.com/a.mp4")).toEqual({ url: "https://cdn.example.com/a.mp4" });
  });

  it("rejects non-https and bad URLs", () => {
    expect(directDownloadUrl("http://cdn.example.com/a.mp4")).toEqual({ error: "videoUrl must be an https:// link." });
    expect(directDownloadUrl("not a url")).toEqual({ error: "videoUrl is not a valid URL." });
    expect(directDownloadUrl("https://drive.google.com/drive/folders/xyz")).toMatchObject({ error: expect.stringMatching(/file share/) });
  });
});

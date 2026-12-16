import { describe, expect, it } from "vitest";
import { parseRecipe, sceneSvg, MAX_RENDER_SEC } from "../../lib/media/videoRecipe";

describe("parseRecipe", () => {
  it("accepts a minimal title→end recipe", () => {
    const r = parseRecipe({
      scenes: [
        { id: "1", durationSec: 2, template: "title", texts: [{ text: "Hello", role: "title" }] },
        { id: "2", durationSec: 1.5, template: "end", texts: [{ text: "Bye", role: "title" }] },
      ],
      brand: { handle: "necro", primary: "#0B1020", secondary: "#5EEAD4" },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.durationSec).toBe(3.5);
    expect(r.recipe.width).toBe(1080);
    expect(r.recipe.height).toBe(1920);
  });

  it("rejects overlong totals and bad captions", () => {
    expect(parseRecipe({ scenes: [{ id: "1", durationSec: MAX_RENDER_SEC + 1, template: "title", texts: [{ text: "x" }] }] }).ok).toBe(false);
    expect(
      parseRecipe({
        scenes: [{ id: "1", durationSec: 2, template: "title", texts: [{ text: "x" }] }],
        captions: [{ text: "late", startSec: 99 }],
      }).ok,
    ).toBe(false);
  });
});

describe("sceneSvg", () => {
  it("escapes text and draws title scenes", () => {
    const svg = sceneSvg(
      { id: "1", durationSec: 2, template: "title", texts: [{ text: 'A & B <C>', role: "title" }] },
      { handle: "necro" },
      1080,
      1920,
    );
    expect(svg).toContain("A &amp; B &lt;C&gt;");
    expect(svg).toContain("@necro");
    expect(svg).toContain('width="1080"');
  });
});

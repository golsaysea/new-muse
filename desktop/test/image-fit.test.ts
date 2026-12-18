import { describe, expect, it } from "vitest";
import { fitImage, fittedName, isShrinkableImage, type FitCodec } from "../src/shared/imageFit";
import { choosePath, jobNeeds, pathSupports } from "../src/shared/pathCapability";

const MIB = 1024 * 1024;
/** Size model: JPEG ≈ pixels × quality factor, PNG ≈ pixels × 3. */
const codec = (w: number, h: number, hasAlpha = false): FitCodec & { calls: string[] } => {
  const calls: string[] = [];
  return {
    width: w,
    height: h,
    hasAlpha,
    calls,
    encode(format, scale, quality) {
      calls.push(`${format}@${scale}/${quality}`);
      const px = Math.round(w * scale) * Math.round(h * scale);
      return new Uint8Array(Math.round(format === "png" ? px * 3 : px * (quality / 100)));
    },
  };
};

describe("issue #27 — a large reference image is fitted to the direct channel", () => {
  it("keeps full size when a high-quality JPEG already fits", () => {
    const c = codec(1000, 1000);
    const r = fitImage(c, 2 * MIB)!;
    expect(r.mime).toBe("image/jpeg");
    expect(r.scale).toBe(1);
    expect(c.calls).toEqual(["jpeg@1/92"]);
  });
  it("lowers quality before it makes the picture smaller", () => {
    const r = fitImage(codec(1600, 1600), 2 * MIB)!; // 2.56 MP: 92 → 2.36 MB, 85 → 2.18 MB, 75 → 1.92 MB
    expect(r.scale).toBe(1);
    expect(r.bytes.length).toBeLessThanOrEqual(2 * MIB);
  });
  it("scales down only as far as needed and never returns more than the limit", () => {
    const r = fitImage(codec(8192, 8192), 2 * MIB)!;
    expect(r.scale).toBeLessThan(1);
    expect(r.bytes.length).toBeLessThanOrEqual(2 * MIB);
    expect(fitImage(codec(8192, 8192), 2 * MIB)!.scale).toBe(0.18);
  });
  it("keeps a transparent image as PNG", () => {
    const r = fitImage(codec(2000, 2000, true), 2 * MIB)!;
    expect(r.mime).toBe("image/png");
    expect(r.bytes.length).toBeLessThanOrEqual(2 * MIB);
  });
  it("gives up rather than send something over the limit", () => {
    expect(fitImage(codec(4000, 4000), 10)).toBeNull();
    expect(fitImage(codec(0, 0), 2 * MIB)).toBeNull();
  });
  it("renames the file to the format actually sent", () => {
    expect(fittedName("photo.png", "image/jpeg")).toBe("photo.jpg");
    expect(fittedName("photo.JPEG", "image/jpeg")).toBe("photo.JPEG");
    expect(fittedName("photo", "image/png")).toBe("photo.png");
  });
  it("only PNG and JPEG are re-encoded", () => {
    expect(isShrinkableImage("image/png")).toBe(true);
    expect(isShrinkableImage("image/jpeg")).toBe(true);
    expect(isShrinkableImage("image/webp")).toBe(false);
  });
});

describe("issue #27 — path choice for video from a 5 MB image", () => {
  const big = { kind: "image" as const, bytes: 5 * MIB };
  it("goes to HTTP when the image can be fitted (was: UI page only)", () => {
    const needs = jobNeeds({ kind: "video", mode: "reference", attachments: [{ ...big, shrinkable: true }] });
    expect(pathSupports("http", needs)).toBe(true);
    expect(choosePath({ mode: "http", httpUsable: true, uiSlotFree: true, needs })).toBe("http");
    expect(choosePath({ mode: "auto", httpUsable: true, uiSlotFree: true, needs })).toBe("http");
  });
  it("still keeps an image that cannot be fitted (WEBP) off HTTP", () => {
    const needs = jobNeeds({ kind: "video", mode: "reference", attachments: [big] });
    expect(pathSupports("http", needs)).toBe(false);
    expect(choosePath({ mode: "auto", httpUsable: true, uiSlotFree: true, needs })).toBe("ui");
  });
  it("a big video is unaffected by the flag", () => {
    const needs = jobNeeds({ kind: "video", mode: "reference", attachments: [{ kind: "video", bytes: 30 * MIB, shrinkable: true }] });
    expect(pathSupports("http", needs)).toBe(false);
  });
});

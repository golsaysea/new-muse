// Issue #27 — a reference image bigger than one inline request allows used to push the whole job to the UI page.
// Muse's direct channel takes images inline only, so the image is re-encoded (and, when needed, scaled down) to fit.
// Pure: the codec (Electron's nativeImage in the app, a fake in tests) is passed in.

export interface FitCodec {
  width: number;
  height: number;
  /** Any pixel that is not fully opaque: such an image stays PNG, because JPEG has no transparency. */
  hasAlpha: boolean;
  encode(format: "jpeg" | "png", scale: number, quality: number): Uint8Array;
}

export interface FittedImage {
  bytes: Uint8Array;
  mime: "image/jpeg" | "image/png";
  scale: number;
}

/** MIME types the app can decode and re-encode itself (WEBP is not among them on every platform). */
export const SHRINKABLE_IMAGE_MIMES = ["image/png", "image/jpeg"] as const;
export const isShrinkableImage = (mime: string): boolean => (SHRINKABLE_IMAGE_MIMES as readonly string[]).includes(mime);

const JPEG_QUALITIES = [92, 85, 75];
const SCALES = [1, 0.85, 0.7, 0.55, 0.45, 0.35, 0.25, 0.18, 0.12];

/** Largest version of the image that fits `maxBytes`: full size at high quality first, then lower quality, then smaller. */
export function fitImage(codec: FitCodec, maxBytes: number): FittedImage | null {
  if (!(codec.width > 0 && codec.height > 0)) return null;
  for (const scale of SCALES) {
    if (Math.round(codec.width * scale) < 16 || Math.round(codec.height * scale) < 16) break;
    if (codec.hasAlpha) {
      const bytes = codec.encode("png", scale, 100);
      if (bytes.length > 0 && bytes.length <= maxBytes) return { bytes, mime: "image/png", scale };
      continue;
    }
    for (const q of JPEG_QUALITIES) {
      const bytes = codec.encode("jpeg", scale, q);
      if (bytes.length > 0 && bytes.length <= maxBytes) return { bytes, mime: "image/jpeg", scale };
    }
  }
  return null;
}

/** File name sent to Muse after a change of format (`photo.png` → `photo.jpg`). */
export function fittedName(name: string, mime: FittedImage["mime"]): string {
  const ext = mime === "image/jpeg" ? "jpg" : "png";
  const cur = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase();
  if (cur === ext || (ext === "jpg" && cur === "jpeg")) return name;
  return (cur ? name.slice(0, -(cur.length + 1)) : name) + "." + ext;
}

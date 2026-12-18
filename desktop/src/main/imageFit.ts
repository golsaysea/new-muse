import { nativeImage } from "electron";
import { fitImage, type FitCodec, type FittedImage } from "../shared/imageFit";

/** Electron binding of `fitImage` (no native module: nativeImage ships with Electron). Null = could not be decoded. */
export function shrinkImage(bytes: Uint8Array, maxBytes: number): FittedImage | null {
  const img = nativeImage.createFromBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (img.isEmpty()) return null;
  const { width, height } = img.getSize();
  // Transparency is looked for on a small copy: scanning every pixel of an 8192 px image would hold ~270 MB.
  const probe = img.resize({ width: Math.min(width, 256), quality: "good" }).toBitmap();
  let hasAlpha = false;
  for (let i = 3; i < probe.length; i += 4) if (probe[i] !== 255) { hasAlpha = true; break; }
  const codec: FitCodec = {
    width,
    height,
    hasAlpha,
    encode(format, scale, quality) {
      const sized = scale === 1 ? img : img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: "best" });
      return format === "jpeg" ? sized.toJPEG(quality) : sized.toPNG();
    },
  };
  return fitImage(codec, maxBytes);
}

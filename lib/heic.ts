// heic-to is imported lazily inside convertHeicToJpeg so its (large) WASM
// decoder is never downloaded while someone is just browsing meals.

const HEIC_TYPE_RE = /^image\/hei[cf]/i
const HEIC_EXT_RE = /\.(heic|heif)$/i

/** True when a file looks like a HEIC/HEIF image (by MIME type or extension). */
export function isHeicFile(file: File): boolean {
  return HEIC_TYPE_RE.test(file.type || "") || HEIC_EXT_RE.test(file.name)
}

/** File-picker accept list. HEIC is converted to JPEG as soon as it is picked. */
export const IMAGE_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,.heic,.heif"

/**
 * Convert a HEIC/HEIF file to a JPEG File in the browser, so preview, upload,
 * storage, and analysis all deal with a format every browser can render.
 *
 * Uses heic-to (a current libheif WASM build) rather than heic2any 0.0.4,
 * which cannot decode HEICs produced by recent iPhones
 * ("ERR_LIBHEIF format not supported").
 */
export async function convertHeicToJpeg(file: File): Promise<File> {
  const { heicTo } = await import("heic-to")
  const blob = await heicTo({
    blob: file,
    type: "image/jpeg",
    quality: 0.9,
  })
  const baseName = file.name.replace(/\.(heic|heif)$/i, "")
  return new File([blob], `${baseName || "photo"}.jpg`, { type: "image/jpeg" })
}

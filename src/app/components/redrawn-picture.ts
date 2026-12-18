import type { PictureType } from "@/lib/pictures/picture";

/**
 * A picture drawn again on a canvas in the browser, at most `side` pixels on its longest side: upright as the camera
 * meant it, and without the location and the rest of what the camera wrote. A PNG keeps its see-through parts; a JPEG
 * is drawn on white. Null when the browser can't draw it. The server checks whatever is sent again.
 */
export async function redrawn(file: Blob, side: number, as: PictureType): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    if (as === "jpeg") { ctx.fillStyle = "white"; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, as === "png" ? "image/png" : "image/jpeg", 0.85));
  } catch {
    return null;
  }
}

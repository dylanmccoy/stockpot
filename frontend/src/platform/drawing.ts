/** Lets the browser open an image, whatever its format. Its size is known before it is drawn. */
export const openImage = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The browser cannot open this."));
    image.src = url;
  });

/**
 * Draws a picture of this size, and gives it as a JPEG of the quality asked for. It is drawn anew,
 * so nothing of a file comes along: no place, time or preview. Null if nothing was drawn, or if it
 * is more than this browser can draw.
 */
export function drawJpeg(
  width: number,
  height: number,
  draw: (pen: CanvasRenderingContext2D) => void,
) {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width, height });
  const pen = canvas.getContext("2d");
  if (!pen) return () => null;
  pen.imageSmoothingQuality = "high";
  draw(pen);
  // Under what is transparent, which a JPEG would show in black.
  pen.resetTransform();
  pen.globalCompositeOperation = "destination-over";
  pen.fillStyle = "white";
  pen.fillRect(0, 0, width, height);
  return (quality: number) => {
    // Not with `toBlob`: Chromium encodes that when it is idle, which can take seven seconds.
    const [type, data] = canvas.toDataURL("image/jpeg", quality).split(",");
    if (type !== "data:image/jpeg;base64" || !data) return null;
    const filler = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    const size = (data.length / 4) * 3 - filler;
    return {
      size,
      /** Tens of megabytes take a second each, so ask only for what is kept. */
      bytes() {
        const text = atob(data);
        const bytes = new Uint8Array(size);
        for (let at = 0; at < size; at++) bytes[at] = text.charCodeAt(at);
        return bytes;
      },
    };
  };
}

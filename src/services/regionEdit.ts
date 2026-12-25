/**
 * Region edits in the cloud: the model gets the picture and a copy with the painted area in red.
 * Only the painted area of its answer is used, so the rest of the picture cannot change.
 */

/** How far the edit may reach past the painted area, and how soft its edge is, as a share of the picture's width. */
const GROW = 0.012;
const SOFT = 0.006;

export function load(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('The picture could not be read'));
    img.src = dataUrl.startsWith('data:') ? dataUrl : `data:image/png;base64,${dataUrl}`;
  });
}

export function sheet(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('The picture could not be prepared');
  return [canvas, ctx];
}

/** The mask as a stencil: painted (white) becomes solid, the rest becomes see-through. */
function stencil(mask: HTMLImageElement, width: number, height: number): HTMLCanvasElement {
  const [canvas, ctx] = sheet(width, height);
  ctx.drawImage(mask, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < pixels.data.length; i += 4) pixels.data[i + 3] = pixels.data[i] > 127 ? 255 : 0;
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

/** A copy of the picture with the painted area tinted red. */
export async function markRegion(imageData: string, maskData: string): Promise<string> {
  const [image, mask] = await Promise.all([load(imageData), load(maskData)]);
  const { naturalWidth: width, naturalHeight: height } = image;
  const [red, redCtx] = sheet(width, height);
  redCtx.drawImage(stencil(mask, width, height), 0, 0);
  redCtx.globalCompositeOperation = 'source-in';
  redCtx.fillStyle = '#ff0000';
  redCtx.fillRect(0, 0, width, height);

  const [canvas, ctx] = sheet(width, height);
  ctx.drawImage(image, 0, 0);
  ctx.globalAlpha = 0.6;
  ctx.drawImage(red, 0, 0);
  return canvas.toDataURL('image/png');
}

/** The original picture with only the painted area taken from the edited one. */
export async function keepOutside(imageData: string, editedData: string, maskData: string): Promise<string> {
  const [image, edited, mask] = await Promise.all([load(imageData), load(editedData), load(maskData)]);
  const { naturalWidth: width, naturalHeight: height } = image;
  const shape = stencil(mask, width, height);
  const grow = width * GROW;

  const [patch, patchCtx] = sheet(width, height);
  patchCtx.filter = `blur(${width * SOFT}px)`;
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2;
    patchCtx.drawImage(shape, Math.cos(angle) * grow, Math.sin(angle) * grow);
  }
  patchCtx.drawImage(shape, 0, 0);
  patchCtx.filter = 'none';
  patchCtx.globalCompositeOperation = 'source-in';
  patchCtx.drawImage(edited, 0, 0, width, height);

  const [canvas, ctx] = sheet(width, height);
  ctx.drawImage(image, 0, 0);
  ctx.drawImage(patch, 0, 0);
  return canvas.toDataURL('image/png');
}

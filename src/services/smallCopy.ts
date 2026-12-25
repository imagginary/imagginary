import { load, sheet } from './regionEdit';

/**
 * The model for best quality charges for every picture it is shown. It first scales each one to 1024 pixels on its long
 * side and then counts squares of 32 pixels, so a smaller copy saves nothing: only the shape does. A 16:9 picture costs
 * $0.0046 and a square one $0.0082.
 */
const LONG = 1024;
const SHORT = 576;

/** The same picture in a shape that costs no more than 16:9: a squarer one gets white margins. */
export async function smallCopy(picture: string): Promise<string> {
  const image = await load(picture);
  const { naturalWidth, naturalHeight } = image;
  const lying = naturalWidth >= naturalHeight;
  const scale = Math.min((lying ? LONG : SHORT) / naturalWidth, (lying ? SHORT : LONG) / naturalHeight);
  const width = Math.round(naturalWidth * scale), height = Math.round(naturalHeight * scale);
  const [canvas, ctx] = sheet(lying ? LONG : width, lying ? height : LONG);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, Math.round((canvas.width - width) / 2), Math.round((canvas.height - height) / 2), width, height);
  return canvas.toDataURL('image/jpeg', 0.92);
}

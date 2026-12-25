import { load, sheet } from './regionEdit';

/** The picture models leave a blue coat or a brown tint in "black and white" pictures, however they are asked. */
export function wantsGrey(styleWords: string): boolean {
  return /\bblack[- ]and[- ]white\b/i.test(styleWords);
}

/** The same picture without any colour. If it cannot be read, it stays as it is. */
export async function toGrey(picture: string): Promise<string> {
  try {
    const image = await load(picture);
    const [canvas, ctx] = sheet(image.naturalWidth, image.naturalHeight);
    ctx.filter = 'grayscale(1)';
    ctx.drawImage(image, 0, 0);
    return canvas.toDataURL('image/png');
  } catch (err) {
    console.warn('[style] the picture kept its colours:', err);
    return picture;
  }
}

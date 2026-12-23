/**
 * Length in seconds of a WAV, MP4 or MOV file, or null if it cannot be read.
 * Measured on the server because the price depends on it.
 */
export function mediaSeconds(b: Uint8Array): number | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (o: number) => (o + 4 <= b.length ? String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]) : '');
  const ok = (s: number) => (Number.isFinite(s) && s > 0 ? s : null);

  if (tag(0) === 'RIFF' && tag(8) === 'WAVE') {
    let byteRate = 0;
    for (let o = 12; o + 8 <= b.length;) {
      const id = tag(o);
      const size = v.getUint32(o + 4, true);
      if (id === 'fmt ' && o + 20 <= b.length) byteRate = v.getUint32(o + 16, true);
      // Streamed files carry a wrong data size, so never trust more than is present.
      if (id === 'data') return byteRate ? ok(Math.min(size, b.length - o - 8) / byteRate) : null;
      o += 8 + size + (size % 2);
    }
    return null;
  }

  // MP4 / MOV: walk the top-level boxes to moov, then find mvhd inside it.
  const box = (o: number, end: number) => {
    if (o + 8 > end) return null;
    let size = v.getUint32(o);
    let head = 8;
    if (size === 1 && o + 16 <= end) { size = Number(v.getBigUint64(o + 8)); head = 16; }
    if (size === 0) size = end - o;
    return size < head ? null : { type: tag(o + 4), start: o + head, end: Math.min(o + size, end), next: o + size };
  };
  const find = (type: string, from: number, end: number) => {
    for (let o = from; o < end;) {
      const x = box(o, end);
      if (!x) return null;
      if (x.type === type) return x;
      o = x.next;
    }
    return null;
  };
  const moov = find('moov', 0, b.length);
  const mvhd = moov && find('mvhd', moov.start, moov.end);
  if (!mvhd) return null;
  const long = b[mvhd.start] === 1;
  const at = mvhd.start + (long ? 20 : 12);
  if (at + (long ? 12 : 8) > b.length) return null;
  const scale = v.getUint32(at);
  const duration = long ? Number(v.getBigUint64(at + 4)) : v.getUint32(at + 4);
  return scale ? ok(duration / scale) : null;
}

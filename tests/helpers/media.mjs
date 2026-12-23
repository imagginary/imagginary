/** A mono 16-bit WAV file with a quiet tone. */
export function wav(seconds, rate = 8000) {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin((i / rate) * 2 * Math.PI * 220)), 44 + i * 2);
  return b;
}

/** The parts of an MP4 file that hold its length. */
export function mp4Header(seconds, { long = false, scale = 600 } = {}) {
  const box = (type, body) => { const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4); return Buffer.concat([h, body]); };
  const mvhd = Buffer.alloc(long ? 112 : 100);
  if (long) { mvhd[0] = 1; mvhd.writeUInt32BE(scale, 20); mvhd.writeBigUInt64BE(BigInt(Math.round(seconds * scale)), 24); }
  else { mvhd.writeUInt32BE(scale, 12); mvhd.writeUInt32BE(Math.round(seconds * scale), 16); }
  return Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('mdat', Buffer.alloc(64)), box('moov', box('mvhd', mvhd))]);
}

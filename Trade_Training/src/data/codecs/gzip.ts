import type { Bar } from '../schema';

import { qualityFlags } from '../quality';

export function decodeWire(wire: unknown): Bar[] {
  if (!Array.isArray(wire)) throw new Error('Invalid data payload');
  let previous = -Infinity;
  return wire.map((row) => {
    if (!Array.isArray(row) || row.length !== 14) throw new Error('Invalid wire row');
    const [, , , opened, closed, o, h, l, c, , , , count, names] = row;
    if (
      ![opened, closed, o, h, l, c, count].every(Number.isFinite) ||
      !Number.isSafeInteger(opened) ||
      !Number.isSafeInteger(closed) ||
      opened % 1000 !== 0 ||
      closed % 1000 !== 0 ||
      opened <= previous ||
      closed <= opened ||
      h < Math.max(o, c, l) ||
      l > Math.min(o, c) ||
      !Array.isArray(names)
    ) {
      throw new Error('Invalid wire bar');
    }
    previous = opened;
    return {
      t: opened / 1000,
      end: closed / 1000,
      o,
      h,
      l,
      c,
      count,
      flags: qualityFlags.reduce((mask, flag, bit) => mask | (names.includes(flag) ? 1 << bit : 0), 0),
    };
  });
}

export async function sha256(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, '0')).join('');
}

export async function unpack(
  bytes: ArrayBuffer,
  compressedHash: string,
  jsonHash: string,
): Promise<unknown> {
  if (bytes.byteLength > 24 * 1024 * 1024) throw new Error('Chunk exceeds encoding limit');
  const prefix = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  let json = bytes;
  if (prefix[0] === 0x1f && prefix[1] === 0x8b) {
    if ((await sha256(bytes)) !== compressedHash) throw new Error('Chunk checksum mismatch');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const reader = stream.getReader();
    const blocks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > 24 * 1024 * 1024) {
        await reader.cancel();
        throw new Error('Chunk exceeds decoding limit');
      }
      blocks.push(new Uint8Array(next.value));
    }
    json = await new Blob(blocks).arrayBuffer();
  }
  if ((await sha256(json)) !== jsonHash) throw new Error('Chunk JSON checksum mismatch');
  return JSON.parse(new TextDecoder().decode(json)) as unknown;
}

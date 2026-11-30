/**
 * L3: ancho y alto leídos de la cabecera, ANTES de decodificar con WASM (bomba de descompresión).
 * Devuelve null si la cabecera no se puede leer (el upload responde 415).
 */
import type { ImageFormat } from '../images';

export interface Dimensions {
  width: number;
  height: number;
}

const u16be = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;
const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) >>> 0) + ((b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!);
const u16le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const u24le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

const valid = (d: Dimensions | null): Dimensions | null => (d && d.width > 0 && d.height > 0 ? d : null);

function png(b: Uint8Array): Dimensions | null {
  if (b.length < 24 || ascii(b, 12, 4) !== 'IHDR') return null;
  return { width: u32be(b, 16), height: u32be(b, 20) };
}

/** Recorre los segmentos hasta el primer SOFn (C0-CF salvo C4 DHT, C8 JPG, CC DAC). */
function jpeg(b: Uint8Array): Dimensions | null {
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1]!;
    if (m === 0xff) {
      i++; // relleno
      continue;
    }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) {
      i += 2; // marcadores sin longitud
      continue;
    }
    if (m === 0xd9 || m === 0xda) return null; // fin o datos antes de un SOF
    const len = u16be(b, i + 2);
    if (len < 2) return null;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (i + 9 > b.length) return null;
      return { height: u16be(b, i + 5), width: u16be(b, i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

function webp(b: Uint8Array): Dimensions | null {
  if (b.length < 30) return null;
  const chunk = ascii(b, 12, 4);
  if (chunk === 'VP8 ') {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const b0 = b[21]!, b1 = b[22]!, b2 = b[23]!, b3 = b[24]!;
    return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
  }
  if (chunk === 'VP8X') return { width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) };
  return null;
}

/**
 * AVIF: propiedades `ispe` (ImageSpatialExtents) del `meta`. Si hay varias (grid, alpha, miniaturas)
 * se toma la de mayor área. Se busca en el primer MiB (el `meta` va al principio en la práctica).
 */
function avif(b: Uint8Array): Dimensions | null {
  let best: Dimensions | null = null;
  const end = Math.min(b.length, 1024 * 1024) - 20;
  for (let i = 4; i <= end; i++) {
    if (b[i] !== 0x69 || b[i + 1] !== 0x73 || b[i + 2] !== 0x70 || b[i + 3] !== 0x65) continue; // 'ispe'
    if (u32be(b, i - 4) !== 20) continue; // size del box: 4+4+4(version/flags)+4+4
    const d = { width: u32be(b, i + 8), height: u32be(b, i + 12) };
    if (!best || d.width * d.height > best.width * best.height) best = d;
  }
  return best;
}

export function readImageDimensions(bytes: Uint8Array, format: ImageFormat): Dimensions | null {
  switch (format) {
    case 'png':
      return valid(png(bytes));
    case 'jpeg':
      return valid(jpeg(bytes));
    case 'webp':
      return valid(webp(bytes));
    case 'avif':
      return valid(avif(bytes));
  }
}

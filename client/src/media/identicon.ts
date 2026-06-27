/* eslint-disable no-bitwise -- identicon color/pattern derivation uses bit manipulation */
/**
 * Deterministic local visuals (Tier 0) — pure functions, zero network.
 *
 * An identicon is derived entirely from a seed (e.g. a pubkey) by hashing it: same seed →
 * same avatar, everywhere, with no avatar image to host or fetch. A banner derives a few
 * colors from a seed (e.g. a post id) to give each post a unique abstract header.
 */
import {sha256Hex} from '../util/hash';
import {utf8Encode} from '../util/utf8';

function seedBytes(seed: string): number[] {
  const hex = sha256Hex(utf8Encode(seed || 'anon'));
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    bytes.push(parseInt(hex.slice(i, i + 2), 16));
  }
  return bytes;
}

function hslToHex(h: number, s: number, l: number): string {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const to = (v: number): string =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

export interface Identicon {
  /** Row-major booleans (size*size), horizontally mirrored. */
  cells: boolean[];
  size: number;
  color: string;
  background: string;
}

/** Build a mirrored identicon pattern + colors from a seed. Deterministic. */
export function buildIdenticon(seed: string, size = 5): Identicon {
  const bytes = seedBytes(seed);
  const hue = ((bytes[0] ?? 0) / 256) * 360;
  const color = hslToHex(hue, 62, 56);
  const background = hslToHex((hue + 18) % 360, 24, 16);

  const cells = new Array<boolean>(size * size).fill(false);
  const half = Math.ceil(size / 2);
  let bi = 3;
  for (let x = 0; x < half; x++) {
    for (let y = 0; y < size; y++) {
      const on = ((bytes[bi++ % bytes.length] ?? 0) & 1) === 1;
      cells[y * size + x] = on;
      cells[y * size + (size - 1 - x)] = on; // mirror horizontally
    }
  }
  return {cells, size, color, background};
}

/** Derive `n` abstract banner colors from a seed (e.g. a post id). Deterministic. */
export function bannerColors(seed: string, n = 5): string[] {
  const bytes = seedBytes(seed);
  const baseHue = ((bytes[1] ?? 0) / 256) * 360;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const hue = (baseHue + i * (18 + ((bytes[(i + 2) % bytes.length] ?? 0) % 24))) % 360;
    const light = 30 + ((bytes[(i + 5) % bytes.length] ?? 0) % 35);
    out.push(hslToHex(hue, 48, light));
  }
  return out;
}

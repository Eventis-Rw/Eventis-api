/**
 * INFRASTRUCTURE LAYER — Safe Event Banner Loader & Pixel Color Sampler.
 *
 * Fetches an event's cover banner over HTTPS, decodes real pixel samples for
 * banner-adopted ticket branding colors, and prepares embeddable PDF image data
 * (native JPEG `/DCTDecode` or zlib-packed PNG `/FlateDecode`) with zero native deps.
 */

import { deflateSync, inflateSync } from "node:zlib";

import { Injectable, Logger } from "@nestjs/common";

import {
  derivePaletteFromSamples,
  fallbackEventPalette,
  type EventTicketPalette,
  type RgbColor,
} from "../domain/ticket-palette.js";
import type { PdfEmbeddedImage } from "../domain/ticket-pdf.js";

export interface EventBannerTheme {
  readonly palette: EventTicketPalette;
  readonly embeddedImage: PdfEmbeddedImage | null;
  /** Pre-blurred low-res banner image for the frosted details backdrop in PDFs. */
  readonly blurredImage: PdfEmbeddedImage | null;
}

/** Fast 2-pass separable box blur producing a silky frosted-glass banner texture. */
export function buildBlurredBannerPdfImage(
  width: number,
  height: number,
  rgb: Buffer,
  radius = 4,
): PdfEmbeddedImage {
  // Downsample to ~96px wide first so a small blur radius looks ultra-smooth and stays <6 KB
  const tw = Math.min(96, Math.max(16, width));
  const th = Math.max(16, Math.round((height / Math.max(1, width)) * tw));
  const small = Buffer.alloc(tw * th * 3);
  for (let y = 0; y < th; y++) {
    const sy = Math.min(height - 1, Math.floor((y / th) * height));
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(width - 1, Math.floor((x / tw) * width));
      const si = (sy * width + sx) * 3;
      const di = (y * tw + x) * 3;
      small[di] = rgb[si]!;
      small[di + 1] = rgb[si + 1]!;
      small[di + 2] = rgb[si + 2]!;
    }
  }

  let cur = small;
  let tmp = Buffer.alloc(tw * th * 3);
  for (let pass = 0; pass < 2; pass++) {
    // Horizontal pass
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        let r = 0, g = 0, b = 0, count = 0;
        const x0 = Math.max(0, x - radius);
        const x1 = Math.min(tw - 1, x + radius);
        for (let k = x0; k <= x1; k++) {
          const i = (y * tw + k) * 3;
          r += cur[i]!;
          g += cur[i + 1]!;
          b += cur[i + 2]!;
          count++;
        }
        const di = (y * tw + x) * 3;
        tmp[di] = Math.round(r / count);
        tmp[di + 1] = Math.round(g / count);
        tmp[di + 2] = Math.round(b / count);
      }
    }
    // Vertical pass
    for (let y = 0; y < th; y++) {
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(th - 1, y + radius);
      for (let x = 0; x < tw; x++) {
        let r = 0, g = 0, b = 0, count = 0;
        for (let k = y0; k <= y1; k++) {
          const i = (k * tw + x) * 3;
          r += tmp[i]!;
          g += tmp[i + 1]!;
          b += tmp[i + 2]!;
          count++;
        }
        const di = (y * tw + x) * 3;
        cur[di] = Math.round(r / count);
        cur[di + 1] = Math.round(g / count);
        cur[di + 2] = Math.round(b / count);
      }
    }
  }

  return {
    kind: "rgb-flate",
    width: tw,
    height: th,
    data: deflateSync(cur),
  };
}

const MAX_BANNER_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 4_000;
const PALETTE_CACHE_TTL_MS = 30 * 60 * 1000;
const PALETTE_CACHE_MAX_ENTRIES = 250;

function isSafeBannerUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    const host = url.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      host.startsWith("169.254.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Parses JPEG SOF marker dimensions so raw JPEG bytes can be embedded directly in PDF `/DCTDecode`. */
function parseJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;
    const marker = buf[offset]!;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 7) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) return { width, height };
    }
    offset += segLen;
  }
  return null;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decodes standard 8-bit PNG (RGB, RGBA, Grayscale, Palette) into 24-bit RGB pixels + samples. */
function decodePngToRgb(
  buf: Buffer,
): { width: number; height: number; rgb: Buffer; samples: RgbColor[] } | null {
  if (
    buf.length < 33 ||
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47
  ) {
    return null;
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Buffer | null = null;
  const idatChunks: Buffer[] = [];

  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;

    if (type === "IHDR" && length >= 13) {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8]!;
      colorType = buf[dataStart + 9]!;
      interlace = buf[dataStart + 12]!;
    } else if (type === "PLTE") {
      palette = buf.subarray(dataStart, dataEnd);
    } else if (type === "IDAT") {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (
    width <= 0 ||
    height <= 0 ||
    width * height > 16_000_000 ||
    bitDepth !== 8 ||
    interlace !== 0 ||
    idatChunks.length === 0
  ) {
    return null;
  }

  const bpp =
    colorType === 2
      ? 3
      : colorType === 6
        ? 4
        : colorType === 0 || colorType === 3
          ? 1
          : colorType === 4
            ? 2
            : 0;
  if (bpp === 0) return null;

  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(idatChunks));
  } catch {
    return null;
  }

  const stride = width * bpp;
  if (inflated.length < height * (stride + 1)) return null;

  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)]!;
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = inflated[rowIn + x]!;
      const a = x >= bpp ? raw[rowOut + x - bpp]! : 0;
      const b = y > 0 ? raw[rowOut - stride + x]! : 0;
      const c = x >= bpp && y > 0 ? raw[rowOut - stride + x - bpp]! : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      raw[rowOut + x] = recon;
    }
  }

  const rgb = Buffer.alloc(width * height * 3);
  const samples: RgbColor[] = [];
  const stepX = Math.max(1, Math.floor(width / 32));
  const stepY = Math.max(1, Math.floor(height / 32));

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const srcIdx = y * stride + x * bpp;
      const dstIdx = (y * width + x) * 3;
      let r = 0;
      let g = 0;
      let b = 0;
      if (colorType === 2) {
        r = raw[srcIdx]!;
        g = raw[srcIdx + 1]!;
        b = raw[srcIdx + 2]!;
      } else if (colorType === 6) {
        const a = raw[srcIdx + 3]! / 255;
        r = Math.round(raw[srcIdx]! * a + 16 * (1 - a));
        g = Math.round(raw[srcIdx + 1]! * a + 16 * (1 - a));
        b = Math.round(raw[srcIdx + 2]! * a + 16 * (1 - a));
      } else if (colorType === 3 && palette) {
        const pIdx = raw[srcIdx]! * 3;
        r = palette[pIdx] ?? 0;
        g = palette[pIdx + 1] ?? 0;
        b = palette[pIdx + 2] ?? 0;
      } else {
        r = g = b = raw[srcIdx]!;
      }
      rgb[dstIdx] = r;
      rgb[dstIdx + 1] = g;
      rgb[dstIdx + 2] = b;

      if (x % stepX === 0 && y % stepY === 0) {
        samples.push({ r, g, b });
      }
    }
  }

  return { width, height, rgb, samples };
}

/**
 * If the event cover banner is hosted on Cloudinary (Eventis's default upload host),
 * derives a tiny 40x40 PNG color probe URL for accurate pixel-based palette extraction
 * and a JPEG URL for crisp PDF embedding even when the original is WebP.
 */
function buildCloudinaryVariants(
  url: string,
): { probePngUrl: string; pdfJpegUrl: string } | null {
  const match = url.match(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(.+)$/i);
  if (!match) return null;
  const prefix = match[1]!;
  const tail = match[2]!;
  return {
    probePngUrl: `${prefix}w_48,h_48,c_fill,f_png/${tail}`,
    pdfJpegUrl: `${prefix}w_720,c_limit,q_85,f_jpg/${tail}`,
  };
}

@Injectable()
export class BannerThemeService {
  private readonly logger = new Logger(BannerThemeService.name);
  private readonly paletteCache = new Map<
    string,
    { palette: EventTicketPalette; expiresAt: number }
  >();

  private readCachedPalette(key: string): EventTicketPalette | null {
    const hit = this.paletteCache.get(key);
    if (!hit) return null;
    if (hit.expiresAt < Date.now()) {
      this.paletteCache.delete(key);
      return null;
    }
    return hit.palette;
  }

  private writeCachedPalette(key: string, palette: EventTicketPalette): void {
    if (this.paletteCache.size >= PALETTE_CACHE_MAX_ENTRIES) {
      const oldestKey = this.paletteCache.keys().next().value;
      if (oldestKey !== undefined) this.paletteCache.delete(oldestKey);
    }
    this.paletteCache.set(key, {
      palette,
      expiresAt: Date.now() + PALETTE_CACHE_TTL_MS,
    });
  }

  /**
   * Fast cached palette lookup for API responses (mobile/web digital pass theming).
   * On Cloudinary URLs only fetches the tiny ~1.5 KB 48x48 PNG color probe on cache miss.
   */
  async resolvePaletteForEvent(input: {
    eventId: string;
    coverImage: string | null;
  }): Promise<EventTicketPalette> {
    const url = input.coverImage?.trim();
    const cacheKey = url || `event:${input.eventId}`;
    const cached = this.readCachedPalette(cacheKey);
    if (cached) return cached;

    const fallback = fallbackEventPalette(url ?? input.eventId);
    if (!url || !isSafeBannerUrl(url)) {
      this.writeCachedPalette(cacheKey, fallback);
      return fallback;
    }

    try {
      const cloudinary = buildCloudinaryVariants(url);
      if (cloudinary) {
        const probeBytes = await this.fetchBytes(cloudinary.probePngUrl);
        const decodedProbe = probeBytes ? decodePngToRgb(probeBytes) : null;
        const palette =
          decodedProbe && decodedProbe.samples.length > 0
            ? derivePaletteFromSamples(decodedProbe.samples)
            : fallback;
        this.writeCachedPalette(cacheKey, palette);
        return palette;
      }

      const bytes = await this.fetchBytes(url);
      const png = bytes ? decodePngToRgb(bytes) : null;
      const palette =
        png && png.samples.length > 0
          ? derivePaletteFromSamples(png.samples)
          : fallback;
      this.writeCachedPalette(cacheKey, palette);
      return palette;
    } catch {
      return fallback;
    }
  }

  private async fetchBytes(url: string): Promise<Buffer | null> {
    if (!isSafeBannerUrl(url)) return null;
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { Accept: "image/jpeg,image/png,image/*;q=0.8" },
      });
      if (!response.ok) return null;
      const contentLen = Number(response.headers.get("content-length") ?? "0");
      if (contentLen > MAX_BANNER_BYTES) return null;
      const arrayBuf = await response.arrayBuffer();
      if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_BANNER_BYTES) {
        return null;
      }
      return Buffer.from(arrayBuf);
    } catch {
      return null;
    }
  }

  /**
   * Resolves both the banner-adopted EventTicketPalette and an embeddable PDF banner
   * image for an event. Never throws so ticket generation stays 100% reliable even
   * when an external image host is temporarily slow or unreachable.
   */
  async resolveForEvent(input: {
    eventId: string;
    coverImage: string | null;
  }): Promise<EventBannerTheme> {
    const fallback = fallbackEventPalette(input.coverImage ?? input.eventId);
    const url = input.coverImage?.trim();
    if (!url || !isSafeBannerUrl(url)) {
      return { palette: fallback, embeddedImage: null, blurredImage: null };
    }

    try {
      const cloudinary = buildCloudinaryVariants(url);
      if (cloudinary) {
        const [probeBytes, jpegBytes] = await Promise.all([
          this.fetchBytes(cloudinary.probePngUrl),
          this.fetchBytes(cloudinary.pdfJpegUrl),
        ]);
        const decodedProbe = probeBytes ? decodePngToRgb(probeBytes) : null;
        const palette =
          decodedProbe && decodedProbe.samples.length > 0
            ? derivePaletteFromSamples(decodedProbe.samples)
            : fallback;
        this.writeCachedPalette(url, palette);
        const blurredImage = decodedProbe
          ? buildBlurredBannerPdfImage(
              decodedProbe.width,
              decodedProbe.height,
              decodedProbe.rgb,
              3,
            )
          : null;
        const jpegDims = jpegBytes ? parseJpegDimensions(jpegBytes) : null;
        const embeddedImage: PdfEmbeddedImage | null =
          jpegBytes && jpegDims
            ? {
                kind: "jpeg",
                width: jpegDims.width,
                height: jpegDims.height,
                data: jpegBytes,
              }
            : null;
        return { palette, embeddedImage, blurredImage };
      }

      // Generic HTTPS cover image (PNG or JPEG)
      const bytes = await this.fetchBytes(url);
      if (!bytes) return { palette: fallback, embeddedImage: null, blurredImage: null };

      const png = decodePngToRgb(bytes);
      if (png) {
        const palette =
          png.samples.length > 0 ? derivePaletteFromSamples(png.samples) : fallback;
        this.writeCachedPalette(url, palette);
        const blurredImage = buildBlurredBannerPdfImage(png.width, png.height, png.rgb, 5);
        // Only embed full-res PNG if reasonable pixel footprint (<1.5M px)
        const embeddedImage: PdfEmbeddedImage | null =
          png.width * png.height <= 1_500_000
            ? {
                kind: "rgb-flate",
                width: png.width,
                height: png.height,
                data: deflateSync(png.rgb),
              }
            : null;
        return { palette, embeddedImage, blurredImage };
      }

      const jpegDims = parseJpegDimensions(bytes);
      if (jpegDims) {
        return {
          palette: fallback,
          embeddedImage: {
            kind: "jpeg",
            width: jpegDims.width,
            height: jpegDims.height,
            data: bytes,
          },
          blurredImage: null,
        };
      }
    } catch (err) {
      this.logger.debug({ err, eventId: input.eventId }, "Banner theme fetch fell back");
    }

    return { palette: fallback, embeddedImage: null, blurredImage: null };
  }
}

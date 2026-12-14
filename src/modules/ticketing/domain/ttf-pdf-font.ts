/**
 * DOMAIN LAYER — Pure TypeScript TrueType (.ttf) PDF 1.4 Font Embedder.
 *
 * Parses standard TrueType tables (`head`, `hhea`, `cmap` format 4, `hmtx`) and
 * embeds real Nunito fonts directly into PDF tickets via `/Subtype /TrueType`
 * + `/FontFile2` (`/FlateDecode`) with exact glyph advance widths (zero npm deps).
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

export interface ParsedTrueTypeFont {
  readonly postScriptName: string;
  readonly ttfBytes: Buffer;
  readonly deflatedBytes: Buffer;
  readonly unitsPerEm: number;
  readonly ascent: number;
  readonly descent: number;
  readonly capHeight: number;
  readonly bbox: readonly [number, number, number, number];
  /** Advance widths in 1000-unit PDF glyph space for ASCII 32..126. */
  readonly asciiWidths: readonly number[];
  readonly missingWidth: number;
}

const FIRST_CHAR = 32;
const LAST_CHAR = 126;

function findTables(buf: Buffer): Map<string, { offset: number; length: number }> {
  const tables = new Map<string, { offset: number; length: number }>();
  if (buf.length < 12) return tables;
  const numTables = buf.readUInt16BE(4);
  for (let i = 0; i < numTables; i++) {
    const entry = 12 + i * 16;
    if (entry + 16 > buf.length) break;
    const tag = buf.subarray(entry, entry + 4).toString("ascii");
    const offset = buf.readUInt32BE(entry + 8);
    const length = buf.readUInt32BE(entry + 12);
    tables.set(tag, { offset, length });
  }
  return tables;
}

function parseCmapFormat4(buf: Buffer, cmapOffset: number): Map<number, number> {
  const map = new Map<number, number>();
  const numSubtables = buf.readUInt16BE(cmapOffset + 2);
  let subOffset = -1;
  for (let i = 0; i < numSubtables; i++) {
    const rec = cmapOffset + 4 + i * 8;
    const platformId = buf.readUInt16BE(rec);
    const encodingId = buf.readUInt16BE(rec + 2);
    const rel = buf.readUInt32BE(rec + 4);
    const abs = cmapOffset + rel;
    if (buf.readUInt16BE(abs) === 4) {
      if ((platformId === 3 && encodingId === 1) || platformId === 0) {
        subOffset = abs;
        break;
      }
      if (subOffset === -1) subOffset = abs;
    }
  }
  if (subOffset === -1) return map;

  const segCountX2 = buf.readUInt16BE(subOffset + 6);
  const segCount = segCountX2 / 2;
  const endCodesStart = subOffset + 14;
  const startCodesStart = endCodesStart + segCountX2 + 2;
  const idDeltasStart = startCodesStart + segCountX2;
  const idRangeOffsetsStart = idDeltasStart + segCountX2;

  for (let s = 0; s < segCount; s++) {
    const endCode = buf.readUInt16BE(endCodesStart + s * 2);
    const startCode = buf.readUInt16BE(startCodesStart + s * 2);
    if (startCode > LAST_CHAR || endCode < FIRST_CHAR) continue;
    const idDelta = buf.readInt16BE(idDeltasStart + s * 2);
    const rangeOffsetPos = idRangeOffsetsStart + s * 2;
    const idRangeOffset = buf.readUInt16BE(rangeOffsetPos);

    const lo = Math.max(FIRST_CHAR, startCode);
    const hi = Math.min(LAST_CHAR, endCode);
    for (let cp = lo; cp <= hi; cp++) {
      let gid = 0;
      if (idRangeOffset === 0) {
        gid = (cp + idDelta) & 0xffff;
      } else {
        const glyphIdxPos = rangeOffsetPos + idRangeOffset + (cp - startCode) * 2;
        if (glyphIdxPos + 2 <= buf.length) {
          const rawGid = buf.readUInt16BE(glyphIdxPos);
          gid = rawGid === 0 ? 0 : (rawGid + idDelta) & 0xffff;
        }
      }
      map.set(cp, gid);
    }
  }
  return map;
}

export function parseTrueTypeFont(
  ttfBytes: Buffer,
  postScriptName: string,
): ParsedTrueTypeFont | null {
  const tables = findTables(ttfBytes);
  const head = tables.get("head");
  const hhea = tables.get("hhea");
  const cmap = tables.get("cmap");
  const hmtx = tables.get("hmtx");
  if (!head || !hhea || !cmap || !hmtx) return null;

  const unitsPerEm = ttfBytes.readUInt16BE(head.offset + 18) || 1000;
  const toPdfUnits = (v: number) => Math.round((v * 1000) / unitsPerEm);

  const xMin = toPdfUnits(ttfBytes.readInt16BE(head.offset + 36));
  const yMin = toPdfUnits(ttfBytes.readInt16BE(head.offset + 38));
  const xMax = toPdfUnits(ttfBytes.readInt16BE(head.offset + 40));
  const yMax = toPdfUnits(ttfBytes.readInt16BE(head.offset + 42));

  const ascent = toPdfUnits(ttfBytes.readInt16BE(hhea.offset + 4));
  const descent = toPdfUnits(ttfBytes.readInt16BE(hhea.offset + 6));
  const numberOfHMetrics = ttfBytes.readUInt16BE(hhea.offset + 34);

  const glyphAdvance = (gid: number): number => {
    const idx = Math.min(gid, Math.max(0, numberOfHMetrics - 1));
    const pos = hmtx.offset + idx * 4;
    if (pos + 2 > ttfBytes.length) return 500;
    return toPdfUnits(ttfBytes.readUInt16BE(pos));
  };

  const charToGid = parseCmapFormat4(ttfBytes, cmap.offset);
  const missingWidth = glyphAdvance(0);
  const asciiWidths: number[] = [];
  for (let cp = FIRST_CHAR; cp <= LAST_CHAR; cp++) {
    const gid = charToGid.get(cp) ?? 0;
    asciiWidths.push(glyphAdvance(gid));
  }

  return {
    postScriptName,
    ttfBytes,
    deflatedBytes: deflateSync(ttfBytes),
    unitsPerEm,
    ascent,
    descent,
    capHeight: Math.round(ascent * 0.72),
    bbox: [xMin, yMin, xMax, yMax],
    asciiWidths,
    missingWidth,
  };
}

/** Exact width of ASCII string in PDF points using real TrueType glyph metrics. */
export function measureTrueTypeWidth(
  font: ParsedTrueTypeFont,
  text: string,
  fontSize: number,
): number {
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i);
    if (cp >= FIRST_CHAR && cp <= LAST_CHAR) {
      total += font.asciiWidths[cp - FIRST_CHAR] ?? font.missingWidth;
    } else {
      total += font.missingWidth;
    }
  }
  return (total / 1000) * fontSize;
}

const fontCache = new Map<string, ParsedTrueTypeFont | null>();

function resolveFontFilePath(filename: string): string | null {
  const candidates = [
    resolve(process.cwd(), "assets", "fonts", filename),
    resolve(
      fileURLToPath(new URL("../../../../assets/fonts/", import.meta.url)),
      filename,
    ),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function loadEventisNunitoFonts(): {
  semiBold: ParsedTrueTypeFont | null;
  extraBold: ParsedTrueTypeFont | null;
} {
  const loadOne = (filename: string, psName: string): ParsedTrueTypeFont | null => {
    if (fontCache.has(filename)) return fontCache.get(filename) ?? null;
    const filePath = resolveFontFilePath(filename);
    if (!filePath) {
      fontCache.set(filename, null);
      return null;
    }
    try {
      const parsed = parseTrueTypeFont(readFileSync(filePath), psName);
      fontCache.set(filename, parsed);
      return parsed;
    } catch {
      fontCache.set(filename, null);
      return null;
    }
  };

  return {
    semiBold: loadOne("Nunito_600SemiBold.ttf", "Nunito-SemiBold"),
    extraBold: loadOne("Nunito_800ExtraBold.ttf", "Nunito-ExtraBold"),
  };
}

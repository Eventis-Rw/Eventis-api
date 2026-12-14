/**
 * DOMAIN LAYER — Event Banner Color Palette Derivation for Tickets & Emails.
 *
 * Adopts the dominant brand colors directly from each event's cover banner so
 * every ticket (both paid and free) carries the exact visual identity of its event.
 */

export interface RgbColor {
  readonly r: number; // 0..255
  readonly g: number; // 0..255
  readonly b: number; // 0..255
}

export interface EventTicketPalette {
  /** Deep rich background adopted from the banner's dominant tone. */
  readonly bgDeep: string;
  /** Subtle elevated surface derived from the same hue. */
  readonly bgPanel: string;
  /** Primary vibrant accent (Date pill, highlight, VIP badge). */
  readonly accentPrimary: string;
  /** Secondary bold banner accent (Time pill, standard/free badge). */
  readonly accentSecondary: string;
  /** High-contrast ink on `accentPrimary`. */
  readonly textOnPrimary: string;
  /** High-contrast ink on `accentSecondary`. */
  readonly textOnSecondary: string;
}

const DEFAULT_EVENTIS_PALETTE: EventTicketPalette = {
  bgDeep: "#14110B",
  bgPanel: "#221C11",
  accentPrimary: "#F5B82E",
  accentSecondary: "#B45309",
  textOnPrimary: "#141108",
  textOnSecondary: "#FFFFFF",
};

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex({ r, g, b }: RgbColor): string {
  return (
    "#" +
    [clampByte(r), clampByte(g), clampByte(b)]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

export function hexToRgb(hex: string): RgbColor {
  const clean = hex.replace(/^#/, "").trim();
  if (clean.length !== 6) return { r: 20, g: 17, b: 11 };
  const num = Number.parseInt(clean, 16);
  if (Number.isNaN(num)) return { r: 20, g: 17, b: 11 };
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function rgbToHsl({ r, g, b }: RgbColor): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return { h: h * 360, s, l };
}

function hslToRgb(h: number, s: number, l: number): RgbColor {
  const hn = ((h % 360) + 360) % 360 / 360;
  if (s === 0) {
    const v = clampByte(l * 255);
    return { r: v, g: v, b: v };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  return {
    r: clampByte(hue2rgb(hn + 1 / 3) * 255),
    g: clampByte(hue2rgb(hn) * 255),
    b: clampByte(hue2rgb(hn - 1 / 3) * 255),
  };
}

function relativeLuminance({ r, g, b }: RgbColor): number {
  const linear = [r, g, b].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function contrastInk(rgb: RgbColor): string {
  return relativeLuminance(rgb) > 0.42 ? "#111111" : "#FFFFFF";
}

/**
 * Extracts a cohesive dark-rich + vibrant-accent ticket palette from raw banner pixels.
 * Keeps contrast WCAG-clean on every ticket whether the banner is bright, dark, or monochrome.
 */
export function derivePaletteFromSamples(
  samples: readonly RgbColor[],
): EventTicketPalette {
  if (samples.length === 0) {
    return DEFAULT_EVENTIS_PALETTE;
  }

  // Bucket into 12 hue sectors (30 deg each) weighted by saturation & mid-luminance
  interface Bucket {
    weight: number;
    rSum: number;
    gSum: number;
    bSum: number;
    count: number;
    hueCenter: number;
  }
  const buckets: Bucket[] = Array.from({ length: 12 }, (_, idx) => ({
    weight: 0,
    rSum: 0,
    gSum: 0,
    bSum: 0,
    count: 0,
    hueCenter: idx * 30 + 15,
  }));

  let avgR = 0;
  let avgG = 0;
  let avgB = 0;

  for (const px of samples) {
    avgR += px.r;
    avgG += px.g;
    avgB += px.b;
    const { h, s, l } = rgbToHsl(px);
    // Ignore near-black, near-white, and grey pixels when picking vibrant brand hues
    if (s < 0.16 || l < 0.08 || l > 0.92) continue;
    const idx = Math.floor(((h % 360) + 360) % 360 / 30) % 12;
    const vibrancy = s * (1 - Math.abs(l - 0.5) * 1.3);
    const b = buckets[idx]!;
    b.weight += Math.max(0.05, vibrancy);
    b.rSum += px.r;
    b.gSum += px.g;
    b.bSum += px.b;
    b.count += 1;
  }

  const ranked = [...buckets]
    .filter((b) => b.count > 0)
    .sort((a, b) => b.weight - a.weight);

  if (ranked.length === 0) {
    // Monochrome / neutral banner: tint deeply from average tone + Eventis Gold accent
    const avgRgb: RgbColor = {
      r: avgR / samples.length,
      g: avgG / samples.length,
      b: avgB / samples.length,
    };
    const avgHsl = rgbToHsl(avgRgb);
    const bgDeepRgb = hslToRgb(avgHsl.h, Math.min(0.25, avgHsl.s), 0.1);
    const bgPanelRgb = hslToRgb(avgHsl.h, Math.min(0.25, avgHsl.s), 0.16);
    return {
      bgDeep: rgbToHex(bgDeepRgb),
      bgPanel: rgbToHex(bgPanelRgb),
      accentPrimary: DEFAULT_EVENTIS_PALETTE.accentPrimary,
      accentSecondary: DEFAULT_EVENTIS_PALETTE.accentSecondary,
      textOnPrimary: DEFAULT_EVENTIS_PALETTE.textOnPrimary,
      textOnSecondary: DEFAULT_EVENTIS_PALETTE.textOnSecondary,
    };
  }

  const dominant = ranked[0]!;
  const domRgb: RgbColor = {
    r: dominant.rSum / dominant.count,
    g: dominant.gSum / dominant.count,
    b: dominant.bSum / dominant.count,
  };
  const domHsl = rgbToHsl(domRgb);

  // Pick a second distinct vibrant hue (at least 35 degrees apart) when present in the banner
  const secondaryBucket = ranked.find((b) => {
    const diff = Math.abs(b.hueCenter - dominant.hueCenter);
    const circular = Math.min(diff, 360 - diff);
    return circular >= 35 && b.weight >= dominant.weight * 0.18;
  });

  const secHsl = secondaryBucket
    ? rgbToHsl({
        r: secondaryBucket.rSum / secondaryBucket.count,
        g: secondaryBucket.gSum / secondaryBucket.count,
        b: secondaryBucket.bSum / secondaryBucket.count,
      })
    : { h: (domHsl.h + 34) % 360, s: Math.max(0.7, domHsl.s), l: 0.56 };

  // Deep rich canvas adopts the banner's dominant hue so the whole ticket feels born from the poster
  const bgDeepRgb = hslToRgb(domHsl.h, Math.min(0.68, Math.max(0.32, domHsl.s * 0.85)), 0.11);
  const bgPanelRgb = hslToRgb(domHsl.h, Math.min(0.62, Math.max(0.28, domHsl.s * 0.78)), 0.17);

  // Bright primary accent (Date pill & VIP badge) — prefer the brighter/warmer of the two banner hues
  const primaryHue = secondaryBucket ? secHsl.h : (domHsl.h + 36) % 360;
  const accentPrimaryRgb = hslToRgb(
    primaryHue,
    Math.min(0.92, Math.max(0.68, secHsl.s)),
    0.58,
  );

  // Bold secondary accent (Time pill & Standard/Free badge) — anchored to dominant banner hue
  const accentSecondaryRgb = hslToRgb(
    domHsl.h,
    Math.min(0.88, Math.max(0.6, domHsl.s)),
    0.42,
  );

  return {
    bgDeep: rgbToHex(bgDeepRgb),
    bgPanel: rgbToHex(bgPanelRgb),
    accentPrimary: rgbToHex(accentPrimaryRgb),
    accentSecondary: rgbToHex(accentSecondaryRgb),
    textOnPrimary: contrastInk(accentPrimaryRgb),
    textOnSecondary: contrastInk(accentSecondaryRgb),
  };
}

/** Deterministic tasteful fallback palette when an event has no cover image or image is offline. */
export function fallbackEventPalette(seed: string): EventTicketPalette {
  if (!seed.trim()) return DEFAULT_EVENTIS_PALETTE;
  const presets: readonly EventTicketPalette[] = [
    DEFAULT_EVENTIS_PALETTE,
    {
      bgDeep: "#25090B",
      bgPanel: "#361013",
      accentPrimary: "#F5B82E",
      accentSecondary: "#DC2626",
      textOnPrimary: "#141108",
      textOnSecondary: "#FFFFFF",
    },
    {
      bgDeep: "#0B162C",
      bgPanel: "#122345",
      accentPrimary: "#38BDF8",
      accentSecondary: "#2563EB",
      textOnPrimary: "#0A1424",
      textOnSecondary: "#FFFFFF",
    },
    {
      bgDeep: "#0B2019",
      bgPanel: "#123228",
      accentPrimary: "#34D399",
      accentSecondary: "#059669",
      textOnPrimary: "#061A12",
      textOnSecondary: "#FFFFFF",
    },
    {
      bgDeep: "#1E102B",
      bgPanel: "#2E1942",
      accentPrimary: "#F5B82E",
      accentSecondary: "#9333EA",
      textOnPrimary: "#141108",
      textOnSecondary: "#FFFFFF",
    },
  ];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return presets[hash % presets.length] ?? DEFAULT_EVENTIS_PALETTE;
}

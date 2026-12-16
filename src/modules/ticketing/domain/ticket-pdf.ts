/**
 * DOMAIN LAYER — Event-Branded Boarding-Pass PDF Ticket Generator (Pure PDF 1.4).
 *
 * Generates a high-impact horizontal event ticket stub PDF (680 x 270 pt per pass)
 * adopting the event banner's exact brand colors for BOTH paid and free tickets:
 *  - Scalloped perforated left/right edges + clean tear-off stub divider
 *  - Embedded event cover banner + bold event title, venue, attendee & table info
 *  - Crisp framed center card with Date pill, Time pill & vector scannable QR code
 *  - Iconic circular Tier / Price (or FREE RSVP) badge with white accent arcs
 *  - Crisp white vertical "TICKET" tear-off stub on the right
 *
 * Zero external native or npm PDF dependencies.
 */

import { deflateSync } from "node:zlib";

import { renderEventisLogoPdfImage } from "./eventis-logo-mark.js";
import { generateQrMatrix } from "./qr-matrix.js";
import { hexToRgb, type EventTicketPalette } from "./ticket-palette.js";
import {
  loadEventisNunitoFonts,
  measureTrueTypeWidth,
  type ParsedTrueTypeFont,
} from "./ttf-pdf-font.js";

export interface PdfEmbeddedImage {
  readonly kind: "jpeg" | "rgb-flate";
  readonly width: number;
  readonly height: number;
  /** Raw JPEG bytes for `"jpeg"`, or zlib-deflated 24-bit RGB bytes for `"rgb-flate"`. */
  readonly data: Buffer;
}

export interface TicketPdfPassInput {
  readonly eventTitle: string;
  readonly eventDate: Date;
  readonly eventTime: string;
  readonly eventEndTime?: string | null;
  readonly eventLocation: string;
  readonly attendeeName: string;
  readonly ticketCode: string;
  readonly qrPayload: string;
  readonly tierName: string;
  readonly tableLabel?: string | null;
  readonly entranceLabel?: string | null;
  readonly unitPriceMinor: bigint;
  readonly currency: string;
  readonly orderCode: string;
  readonly isFree: boolean;
}

export interface BuildTicketPdfInput {
  readonly passes: readonly TicketPdfPassInput[];
  readonly palette: EventTicketPalette;
  readonly bannerImage: PdfEmbeddedImage | null;
  readonly blurredBannerImage?: PdfEmbeddedImage | null;
}

const PAGE_W = 680;
const PAGE_H = 270;
const STUB_X = 548; // Vertical perforation boundary between dark ticket body and white stub

function pdfColor(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  return `${(r / 255).toFixed(4)} ${(g / 255).toFixed(4)} ${(b / 255).toFixed(4)}`;
}

/** Sanitizes text into WinAnsi/Latin-1 printable ASCII for PDF Type1 Helvetica strings. */
function pdfText(raw: string): string {
  const clean = raw
    .replaceAll("–", "-")
    .replaceAll("—", "-")
    .replaceAll("·", " - ")
    .replaceAll("’", "'")
    .replaceAll("“", '"')
    .replaceAll("”", '"')
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

function wrapText(raw: string, maxChars: number, maxLines: number): string[] {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (lines.length >= maxLines) break;
      current = word.length > maxChars ? `${word.slice(0, maxChars - 1)}.` : word;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

/** Draws a circle path using 4 cubic Bezier curves. */
function circlePath(cx: number, cy: number, r: number): string {
  const k = r * 0.55228475;
  return [
    `${(cx + r).toFixed(2)} ${cy.toFixed(2)} m`,
    `${(cx + r).toFixed(2)} ${(cy + k).toFixed(2)} ${(cx + k).toFixed(2)} ${(cy + r).toFixed(2)} ${cx.toFixed(2)} ${(cy + r).toFixed(2)} c`,
    `${(cx - k).toFixed(2)} ${(cy + r).toFixed(2)} ${(cx - r).toFixed(2)} ${(cy + k).toFixed(2)} ${(cx - r).toFixed(2)} ${cy.toFixed(2)} c`,
    `${(cx - r).toFixed(2)} ${(cy - k).toFixed(2)} ${(cx - k).toFixed(2)} ${(cy - r).toFixed(2)} ${cx.toFixed(2)} ${(cy - r).toFixed(2)} c`,
    `${(cx + k).toFixed(2)} ${(cy - r).toFixed(2)} ${(cx + r).toFixed(2)} ${(cy - k).toFixed(2)} ${(cx + r).toFixed(2)} ${cy.toFixed(2)} c`,
  ].join("\n");
}

/** Draws a rounded rectangle path. */
function roundedRectPath(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, w / 2, h / 2);
  const k = rr * 0.55228475;
  const x2 = x + w;
  const y2 = y + h;
  return [
    `${(x + rr).toFixed(2)} ${y.toFixed(2)} m`,
    `${(x2 - rr).toFixed(2)} ${y.toFixed(2)} l`,
    `${(x2 - rr + k).toFixed(2)} ${y.toFixed(2)} ${x2.toFixed(2)} ${(y + rr - k).toFixed(2)} ${x2.toFixed(2)} ${(y + rr).toFixed(2)} c`,
    `${x2.toFixed(2)} ${(y2 - rr).toFixed(2)} l`,
    `${x2.toFixed(2)} ${(y2 - rr + k).toFixed(2)} ${(x2 - rr + k).toFixed(2)} ${y2.toFixed(2)} ${(x2 - rr).toFixed(2)} ${y2.toFixed(2)} c`,
    `${(x + rr).toFixed(2)} ${y2.toFixed(2)} l`,
    `${(x + rr - k).toFixed(2)} ${y2.toFixed(2)} ${x.toFixed(2)} ${(y2 - rr + k).toFixed(2)} ${x.toFixed(2)} ${(y2 - rr).toFixed(2)} c`,
    `${x.toFixed(2)} ${(y + rr).toFixed(2)} l`,
    `${x.toFixed(2)} ${(y + rr - k).toFixed(2)} ${(x + rr - k).toFixed(2)} ${y.toFixed(2)} ${(x + rr).toFixed(2)} ${y.toFixed(2)} c`,
    "h",
  ].join("\n");
}

interface ActiveFonts {
  readonly f1: ParsedTrueTypeFont | null;
  readonly f2: ParsedTrueTypeFont | null;
}

function estimateTextWidth(
  safe: string,
  fontKey: "F1" | "F2" | "F3",
  fontSize: number,
  fonts?: ActiveFonts,
): number {
  const realFont = fontKey === "F1" ? fonts?.f1 : fontKey === "F2" ? fonts?.f2 : fonts?.f1;
  if (realFont) {
    return measureTrueTypeWidth(realFont, safe, fontSize);
  }
  if (fontKey === "F3") return safe.length * fontSize * 0.6;
  const boldBoost = fontKey === "F2" ? 1.04 : 1.0;
  let units = 0;
  for (let i = 0; i < safe.length; i++) {
    const ch = safe[i]!;
    if ("ilI1.,:;|!' ".includes(ch)) units += 0.30;
    else if ("MW@#%".includes(ch)) units += 0.88;
    else if (ch >= "A" && ch <= "Z") units += 0.66;
    else if (ch >= "0" && ch <= "9") units += 0.56;
    else units += 0.50;
  }
  return units * fontSize * boldBoost;
}

function drawCenteredText(
  text: string,
  centerX: number,
  baselineY: number,
  fontKey: "F1" | "F2" | "F3",
  fontSize: number,
  colorHex: string,
  fonts?: ActiveFonts,
): string {
  const safe = pdfText(text);
  const estWidth = estimateTextWidth(safe, fontKey, fontSize, fonts);
  const x = Math.max(8, centerX - estWidth / 2);
  return [
    "BT",
    `/${fontKey} ${fontSize.toFixed(1)} Tf`,
    `${pdfColor(colorHex)} rg`,
    `${x.toFixed(2)} ${baselineY.toFixed(2)} Td`,
    `(${safe}) Tj`,
    "ET",
  ].join("\n");
}

function drawLeftText(
  text: string,
  x: number,
  baselineY: number,
  fontKey: "F1" | "F2" | "F3",
  fontSize: number,
  colorHex: string,
): string {
  const safe = pdfText(text);
  return [
    "BT",
    `/${fontKey} ${fontSize.toFixed(1)} Tf`,
    `${pdfColor(colorHex)} rg`,
    `${x.toFixed(2)} ${baselineY.toFixed(2)} Td`,
    `(${safe}) Tj`,
    "ET",
  ].join("\n");
}

function formatDateBanner(date: Date): string {
  const days = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
  const months = [
    "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
    "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
  ];
  const d = days[date.getUTCDay()] ?? "DAY";
  const dayNum = String(date.getUTCDate()).padStart(2, "0");
  const mon = months[date.getUTCMonth()] ?? "MON";
  const yr = date.getUTCFullYear();
  return `${d} ${dayNum} ${mon} ${yr}`;
}

function formatShortTierTag(tierName: string, hasTable: boolean): string {
  const upper = tierName.trim().toUpperCase();
  if (upper.includes("VVIP")) return "VVIP:";
  if (upper.includes("VIP")) return "VIP:";
  if (upper.includes("EARLY")) return "EARLY:";
  if (upper.includes("GENERAL") || upper === "GA" || upper.startsWith("GEN ")) return "GEN:";
  if (upper.includes("REGULAR") || upper === "REG") return "REG:";
  if (upper.includes("STUDENT")) return "STUD:";
  if (upper.includes("STANDARD")) return "STD:";
  if (upper.includes("GROUP")) return "GROUP:";
  if (upper.includes("BACKSTAGE")) return "STAGE:";
  if (upper.includes("TABLE") || upper.includes("BOOTH") || hasTable) return "TABLE:";
  const firstWord = upper.split(/\s+/)[0]?.replace(/[^A-Z0-9]/g, "") ?? "";
  if (firstWord.length > 0 && firstWord.length <= 5) return `${firstWord}:`;
  return "PASS:";
}

function formatPriceBadge(pass: TicketPdfPassInput): { top: string; main: string; isVip: boolean } {
  const upperTier = pass.tierName.toUpperCase();
  const isVip =
    upperTier.includes("VIP") ||
    upperTier.includes("TABLE") ||
    upperTier.includes("BOOTH") ||
    upperTier.includes("BACKSTAGE") ||
    Boolean(pass.tableLabel);

  if (pass.isFree || pass.unitPriceMinor === 0n) {
    return { top: "FREE", main: "RSVP", isVip: false };
  }
  const amountNum = Number(pass.unitPriceMinor);
  const formattedAmt = Number.isSafeInteger(amountNum)
    ? amountNum.toLocaleString("en-US")
    : pass.unitPriceMinor.toString(10);
  return {
    top: formatShortTierTag(pass.tierName, Boolean(pass.tableLabel)),
    main: pass.currency === "USD" ? `$${formattedAmt}` : `${formattedAmt}`,
    isVip,
  };
}

function buildTicketPageStream(
  pass: TicketPdfPassInput,
  palette: EventTicketPalette,
  hasBannerImg: boolean,
  hasBlurredImg: boolean,
  bannerAspect: number,
  fonts: ActiveFonts,
): string {
  const ops: string[] = [];

  // 1. Full white outer canvas (reveals clean white scalloped edges on left/right!)
  ops.push(`1 1 1 rg 0 0 ${PAGE_W} ${PAGE_H} re f`);

  // 2. Left dark event-branded ticket body (0 .. STUB_X)
  ops.push(`${pdfColor(palette.bgDeep)} rg 0 0 ${STUB_X} ${PAGE_H} re f`);

  // 3. Full-bleed Left Poster Card (16..280 x 16..254):
  //    Clean unobstructed event banner fills the card and fades seamlessly into
  //    the blurred frosted details zone at the bottom (no hard seam).
  const posterX = 16;
  const posterY = 16;
  const posterW = 264;
  const posterH = PAGE_H - 32; // 238 pt

  // Base fallback fill
  ops.push(`${pdfColor(palette.bgPanel)} rg`);
  ops.push(roundedRectPath(posterX, posterY, posterW, posterH, 14));
  ops.push("f");

  const drawCoverFitImage = (imgName: string) => {
    ops.push("q");
    ops.push(roundedRectPath(posterX, posterY, posterW, posterH, 14));
    ops.push("W n");
    const boxAspect = posterW / posterH;
    let drawW = posterW;
    let drawH = posterH;
    let drawX = posterX;
    let drawY = posterY;
    if (bannerAspect > boxAspect) {
      drawH = posterH;
      drawW = posterH * bannerAspect;
      drawX = posterX - (drawW - posterW) / 2;
    } else {
      drawW = posterW;
      drawH = posterW / Math.max(0.2, bannerAspect);
      drawY = posterY - (drawH - posterH) / 2;
    }
    ops.push(`${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${drawX.toFixed(2)} ${drawY.toFixed(2)} cm`);
    ops.push(`/${imgName} Do`);
    ops.push("Q");
  };

  if (hasBannerImg) {
    // Crisp, completely unobstructed event banner filling the entire left poster card
    drawCoverFitImage("ImBanner");
  } else {
    ops.push(`${pdfColor(palette.accentSecondary)} rg`);
    ops.push(roundedRectPath(posterX, posterY, posterW, posterH, 14));
    ops.push("f");
  }

  // Seamless progressive blur + soft-masked frosted fade (banner melts smoothly into details)
  if (hasBlurredImg) {
    drawCoverFitImage("ImBannerBlur");
  }
  ops.push("q");
  ops.push(roundedRectPath(posterX, posterY, posterW, posterH, 14));
  ops.push("W n");
  ops.push(`${posterW.toFixed(2)} 0 0 ${posterH.toFixed(2)} ${posterX.toFixed(2)} ${posterY.toFixed(2)} cm`);
  ops.push("/ImFadeVeil Do");
  ops.push("Q");

  // Crisp subtle accent outline around the full-bleed left poster card
  ops.push(`${pdfColor(palette.accentPrimary)} RG 1 w`);
  ops.push(roundedRectPath(posterX, posterY, posterW, posterH, 14));
  ops.push("S");

  // 4. Event Title, Venue & Attendee Name inside the smoothly faded frosted details area
  const titleLines = wrapText(pass.eventTitle.toUpperCase(), 21, 2);
  let cursorY = posterY + 104;
  for (const line of titleLines) {
    ops.push(drawLeftText(line, 28, cursorY, "F2", 14.5, "#FFFFFF"));
    cursorY -= 17;
  }

  const venueLine = wrapText(pass.eventLocation, 34, 1)[0] ?? pass.eventLocation;
  ops.push(drawLeftText(venueLine.toUpperCase(), 28, cursorY - 2, "F1", 8.5, palette.accentPrimary));

  // Subtle translucent hairline divider
  ops.push("q /GSLine gs 0.5 w 1 1 1 RG");
  ops.push(`28 ${(cursorY - 11).toFixed(2)} m 268 ${(cursorY - 11).toFixed(2)} l S Q`);

  // Attendee & Table / Tier info
  ops.push(drawLeftText("ATTENDEE", 28, 54, "F1", 7, "#D1D5DB"));
  ops.push(
    drawLeftText(
      wrapText(pass.attendeeName.toUpperCase(), 26, 1)[0] ?? "EVENTIS GUEST",
      28,
      42,
      "F2",
      10,
      "#FFFFFF",
    ),
  );
  const cleanTier = pass.tierName.trim();
  const cleanTable = pass.tableLabel?.trim() ?? "";
  const cleanEntrance = pass.entranceLabel?.trim() ?? "";
  const baseSlotLabel = cleanTable
    ? cleanTier && !cleanTable.toLowerCase().includes(cleanTier.toLowerCase())
      ? `${cleanTier} - ${cleanTable}`
      : `TABLE: ${cleanTable}`
    : `TIER: ${cleanTier || (pass.isFree ? "FREE RSVP" : "GENERAL")}`;
  const slotLabel = cleanEntrance
    ? `${baseSlotLabel}  |  GATE: ${cleanEntrance}`
    : baseSlotLabel;
  ops.push(
    drawLeftText(
      wrapText(slotLabel.toUpperCase(), 38, 1)[0] ?? slotLabel,
      28,
      26,
      "F2",
      8.2,
      palette.accentPrimary,
    ),
  );

  // 5. Center Framed QR Card (294 .. 444) — signature layout from reference ticket!
  const cardX = 294;
  const cardY = 24;
  const cardW = 148;
  const cardH = 222;
  ops.push(`${pdfColor(palette.bgDeep)} rg`);
  ops.push(roundedRectPath(cardX, cardY, cardW, cardH, 16));
  ops.push("f");
  ops.push("1.5 w 1 1 1 RG");
  ops.push(roundedRectPath(cardX, cardY, cardW, cardH, 16));
  ops.push("S");

  // Date Pill (top inside center frame)
  const pillX = cardX + 12;
  const pillW = cardW - 24;
  ops.push(`${pdfColor(palette.accentPrimary)} rg`);
  ops.push(roundedRectPath(pillX, cardY + cardH - 34, pillW, 20, 5));
  ops.push("f");
  ops.push(
    drawCenteredText(
      formatDateBanner(pass.eventDate),
      cardX + cardW / 2,
      cardY + cardH - 27.5,
      "F2",
      9.5,
      palette.textOnPrimary,
      fonts,
    ),
  );

  // Time Pill (second pill inside center frame)
  const timeText = pass.eventEndTime
    ? `TIME: ${pass.eventTime} - ${pass.eventEndTime}`
    : `TIME: ${pass.eventTime}`;
  const timeDisplay = timeText.toUpperCase().slice(0, 26);
  const timeFontSize = timeDisplay.length > 18 ? 7.8 : 9;
  ops.push(`${pdfColor(palette.accentSecondary)} rg`);
  ops.push(roundedRectPath(pillX, cardY + cardH - 58, pillW, 19, 5));
  ops.push("f");
  ops.push(
    drawCenteredText(
      timeDisplay,
      cardX + cardW / 2,
      cardY + cardH - 51.5,
      "F2",
      timeFontSize,
      palette.textOnSecondary,
      fonts,
    ),
  );

  // Vector QR Code inside pure white quiet-zone square
  const qrBoxSize = 116;
  const qrBoxX = cardX + (cardW - qrBoxSize) / 2;
  const qrBoxY = cardY + 34;
  ops.push("1 1 1 rg");
  ops.push(roundedRectPath(qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 6));
  ops.push("f");

  const matrix = generateQrMatrix(pass.qrPayload || pass.ticketCode);
  const mSize = matrix.length;
  const quiet = 6;
  const drawArea = qrBoxSize - quiet * 2;
  const cell = drawArea / mSize;
  ops.push("0 0 0 rg");
  for (let r = 0; r < mSize; r++) {
    const row = matrix[r]!;
    for (let c = 0; c < mSize; c++) {
      if (!row[c]) continue;
      const mx = qrBoxX + quiet + c * cell;
      // PDF Y increases upward, so row 0 is at top of QR box
      const my = qrBoxY + quiet + (mSize - 1 - r) * cell;
      ops.push(`${mx.toFixed(2)} ${my.toFixed(2)} ${(cell + 0.08).toFixed(2)} ${(cell + 0.08).toFixed(2)} re f`);
    }
  }

  // Ticket code & order ref below QR frame
  ops.push(
    drawCenteredText(
      pass.ticketCode,
      cardX + cardW / 2,
      cardY + 18,
      "F2",
      8.8,
      "#FFFFFF",
      fonts,
    ),
  );
  ops.push(
    drawCenteredText(
      `ORDER ${pass.orderCode}`,
      cardX + cardW / 2,
      cardY + 8,
      "F1",
      6.6,
      "#B5B5BD",
      fonts,
    ),
  );

  // 6. Iconic Circular Tier / Price Badge (452 .. 536)
  const badgeCx = 494;
  const badgeCy = 135;
  const badgeR = 37;
  const badge = formatPriceBadge(pass);
  const badgeFill = badge.isVip ? palette.accentPrimary : palette.accentSecondary;
  const badgeInk = badge.isVip ? palette.textOnPrimary : palette.textOnSecondary;

  // Delicate outer white ring (inspired by reference image)
  ops.push("1.1 w 1 1 1 RG");
  ops.push(circlePath(badgeCx, badgeCy, badgeR + 5));
  ops.push("S");

  ops.push(`${pdfColor(badgeFill)} rg`);
  ops.push(circlePath(badgeCx, badgeCy, badgeR));
  ops.push("f");

  ops.push(drawCenteredText(badge.top, badgeCx, badgeCy + 11, "F2", 10, badgeInk, fonts));
  const priceFontSize = badge.main.length > 7 ? 10.5 : badge.main.length > 5 ? 12.5 : 15;
  ops.push(drawCenteredText(badge.main, badgeCx, badgeCy - 6, "F2", priceFontSize, badgeInk, fonts));
  if (!pass.isFree && pass.unitPriceMinor > 0n && pass.currency !== "USD") {
    ops.push(drawCenteredText(pass.currency, badgeCx, badgeCy - 20, "F2", 8.5, badgeInk, fonts));
  } else if (pass.isFree || pass.unitPriceMinor === 0n) {
    ops.push(drawCenteredText("PASS", badgeCx, badgeCy - 20, "F2", 8, badgeInk, fonts));
  }

  // 7. Right-Side Crisp White Tear-Off Stub (STUB_X .. PAGE_W)
  ops.push(`1 1 1 rg ${STUB_X} 0 ${PAGE_W - STUB_X} ${PAGE_H} re f`);

  // Inner dark rounded stub border (exact signature visual from reference!)
  const stubFrameX = STUB_X + 18;
  const stubFrameY = 18;
  const stubFrameW = PAGE_W - STUB_X - 38;
  const stubFrameH = PAGE_H - 36;
  ops.push(`2 w ${pdfColor(palette.bgDeep)} RG`);
  ops.push(roundedRectPath(stubFrameX, stubFrameY, stubFrameW, stubFrameH, 14));
  ops.push("S");

  // Clean Eventis Gold `e` logo + EVENTIS text directly on the crisp white stub (no background pill)
  const stubCx = stubFrameX + stubFrameW / 2;
  const logoSize = 14;
  const logoGap = 3.5;
  const brandWordW = estimateTextWidth("EVENTIS", "F2", 8.6, fonts);
  const brandTotalW = logoSize + logoGap + brandWordW;
  const brandStartX = stubCx - brandTotalW / 2;
  const brandY = stubFrameY + stubFrameH - 26;
  ops.push("q");
  ops.push(`${logoSize} 0 0 ${logoSize} ${brandStartX.toFixed(2)} ${brandY.toFixed(2)} cm`);
  ops.push("/ImLogoLight Do");
  ops.push("Q");
  ops.push(
    drawLeftText(
      "EVENTIS",
      brandStartX + logoSize + logoGap,
      brandY + 3.8,
      "F2",
      8.6,
      palette.bgDeep,
    ),
  );

  // Rotated vertical "TICKET" text (90 degrees CCW) centered inside white stub below logo lockup
  const ticketWordWidth = estimateTextWidth("TICKET", "F2", 25, fonts);
  const stubTextCenterY = stubFrameY + (stubFrameH - 38) / 2;
  ops.push("q");
  ops.push(`0 1 -1 0 ${(stubCx + 9).toFixed(2)} ${(stubTextCenterY - ticketWordWidth / 2).toFixed(2)} cm`);
  ops.push(`BT /F2 25 Tf ${pdfColor(palette.bgDeep)} rg 0 0 Td (TICKET) Tj ET`);
  ops.push("Q");

  // Subtle rotated Eventis code on the inner right edge of stub
  const stubCodeWidth = estimateTextWidth(pdfText(pass.ticketCode), "F1", 7.8, fonts);
  ops.push("q");
  ops.push(`0 1 -1 0 ${(stubFrameX + stubFrameW - 8).toFixed(2)} ${(stubTextCenterY - stubCodeWidth / 2).toFixed(2)} cm`);
  ops.push(`BT /F1 7.8 Tf ${pdfColor(palette.accentSecondary)} rg 0 0 Td (${pdfText(pass.ticketCode)}) Tj ET`);
  ops.push("Q");

  // 8. Scalloped Circular Perforations (left edge, right edge, and tear divider!)
  const notchCount = 11;
  const notchSpacing = PAGE_H / (notchCount + 1);
  // Left edge white punch-outs
  ops.push("1 1 1 rg");
  for (let i = 1; i <= notchCount; i++) {
    const ny = i * notchSpacing;
    ops.push(circlePath(0, ny, 7.5));
    ops.push("f");
  }
  // Right edge dark punch-outs (so scalloped edge shows clearly even on white PDF viewers)
  ops.push(`${pdfColor(palette.bgDeep)} rg`);
  for (let i = 1; i <= notchCount; i++) {
    const ny = i * notchSpacing;
    ops.push(circlePath(PAGE_W, ny, 6.5));
    ops.push("f");
  }
  // Center tear-off perforation scallops along STUB_X
  ops.push("1 1 1 rg");
  for (let i = 1; i <= notchCount; i++) {
    const ny = i * notchSpacing;
    ops.push(circlePath(STUB_X, ny, 5.2));
    ops.push("f");
  }

  return ops.join("\n");
}

/**
 * Serializes a valid multi-page PDF 1.4 Buffer containing one boarding-pass ticket
 * per guest pass in `input.passes`.
 */
export function buildEventTicketPdf(input: BuildTicketPdfInput): Buffer {
  const passes = input.passes.length > 0 ? input.passes : [];
  if (passes.length === 0) {
    throw new Error("At least one pass is required to generate a PDF ticket");
  }

  // Object allocation plan:
  // 1: Catalog
  // 2: Pages
  // 3: Font F1 (Helvetica)
  // 4: Font F2 (Helvetica-Bold)
  // 5: Font F3 (Courier-Bold)
  // 6: (optional) Image XObject /ImBanner
  // Then for each pass: [ContentStreamObj, PageObj]
  const objects: Buffer[] = [];
  const addObj = (body: string | Buffer): number => {
    const id = objects.length + 1;
    objects.push(typeof body === "string" ? Buffer.from(body, "latin1") : body);
    return id;
  };

  // Reserve slots 1 & 2 (patched once page IDs are known)
  addObj(""); // 1: Catalog
  addObj(""); // 2: Pages

  const nunito = loadEventisNunitoFonts();
  const activeFonts: ActiveFonts = {
    f1: nunito.semiBold,
    f2: nunito.extraBold ?? nunito.semiBold,
  };

  const addTrueTypeFontObj = (
    font: ParsedTrueTypeFont | null,
    fallbackBaseFont: string,
    stemV: number,
  ): number => {
    if (!font) {
      return addObj(`<< /Type /Font /Subtype /Type1 /BaseFont /${fallbackBaseFont} >>`);
    }
    const fontFileHeader = Buffer.from(
      `<< /Filter /FlateDecode /Length ${font.deflatedBytes.length} /Length1 ${font.ttfBytes.length} >>\nstream\n`,
      "latin1",
    );
    const fontFileFooter = Buffer.from("\nendstream", "latin1");
    const fontFileId = addObj(
      Buffer.concat([fontFileHeader, font.deflatedBytes, fontFileFooter]),
    );
    const [xMin, yMin, xMax, yMax] = font.bbox;
    const descriptorId = addObj(
      `<< /Type /FontDescriptor /FontName /${font.postScriptName} /Flags 32 /FontBBox [${xMin} ${yMin} ${xMax} ${yMax}] /ItalicAngle 0 /Ascent ${font.ascent} /Descent ${font.descent} /CapHeight ${font.capHeight} /StemV ${stemV} /FontFile2 ${fontFileId} 0 R >>`,
    );
    return addObj(
      `<< /Type /Font /Subtype /TrueType /BaseFont /${font.postScriptName} /FirstChar 32 /LastChar 126 /Widths [${font.asciiWidths.join(" ")}] /Encoding /WinAnsiEncoding /FontDescriptor ${descriptorId} 0 R >>`,
    );
  };

  const f1Id = addTrueTypeFontObj(activeFonts.f1, "Helvetica", 92);
  const f2Id = addTrueTypeFontObj(activeFonts.f2, "Helvetica-Bold", 140);
  const f3Id = f1Id;

  const addGrayMaskObj = (width: number, height: number, alphaBytes: Buffer): number => {
    const deflated = deflateSync(alphaBytes);
    const header = Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Interpolate true /Filter /FlateDecode /Length ${deflated.length} >>\nstream\n`,
      "latin1",
    );
    const footer = Buffer.from("\nendstream", "latin1");
    return addObj(Buffer.concat([header, deflated, footer]));
  };

  const addImageObj = (img: PdfEmbeddedImage, smaskId?: number, interpolate = false): number => {
    const filter = img.kind === "jpeg" ? "/DCTDecode" : "/FlateDecode";
    const extras = [
      ...(interpolate ? ["/Interpolate true"] : []),
      ...(smaskId !== undefined ? [`/SMask ${smaskId} 0 R`] : []),
    ].join(" ");
    const header = Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ${filter} ${extras} /Length ${img.data.length} >>\nstream\n`,
      "latin1",
    );
    const footer = Buffer.from("\nendstream", "latin1");
    return addObj(Buffer.concat([header, img.data, footer]));
  };

  const smoothstep = (edge0: number, edge1: number, x: number): number => {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };

  // Embed official Eventis Gold `e` company logo directly on crisp white stub (no box background)
  const logoLightId = addImageObj(renderEventisLogoPdfImage("#FFFFFF", "#F5B82E"));

  let bannerImgId: number | null = null;
  let blurredImgId: number | null = null;
  let bannerAspect = 16 / 9;
  if (input.bannerImage) {
    bannerAspect = input.bannerImage.width / Math.max(1, input.bannerImage.height);
    bannerImgId = addImageObj(input.bannerImage);
  }

  // Smoothstep vertical fade soft masks so the crisp banner melts seamlessly into the blurred details
  const posterY = 16;
  const posterW = 264;
  const posterH = PAGE_H - 32;
  const boxAspect = posterW / posterH;
  const coverDrawH = bannerAspect > boxAspect ? posterH : posterW / Math.max(0.2, bannerAspect);
  const coverDrawY = posterY - (coverDrawH - posterH) / 2;

  if (input.blurredBannerImage) {
    const blurMaskRows = 128;
    const blurAlpha = Buffer.alloc(blurMaskRows);
    for (let i = 0; i < blurMaskRows; i++) {
      const pageY = coverDrawY + coverDrawH * (1 - i / (blurMaskRows - 1));
      const fracFromBottom = (pageY - posterY) / posterH;
      // 0 at top crisp zone (>=0.72), smoothly reaches 255 by lower details zone (<=0.46)
      const amount = 1 - smoothstep(0.46, 0.72, fracFromBottom);
      blurAlpha[i] = Math.round(amount * 255);
    }
    const blurSmaskId = addGrayMaskObj(1, blurMaskRows, blurAlpha);
    blurredImgId = addImageObj(input.blurredBannerImage, blurSmaskId, true);
  }

  // Soft-masked frosted deep banner veil (0% opacity on crisp top -> smooth dissolve -> 86% behind text)
  const veilRows = 128;
  const veilRgb = Buffer.alloc(veilRows * 3);
  const veilAlpha = Buffer.alloc(veilRows);
  const deepRgb = hexToRgb(input.palette.bgDeep);
  for (let i = 0; i < veilRows; i++) {
    const fracFromBottom = 1 - i / (veilRows - 1);
    veilRgb[i * 3] = deepRgb.r;
    veilRgb[i * 3 + 1] = deepRgb.g;
    veilRgb[i * 3 + 2] = deepRgb.b;
    const primaryFade = 1 - smoothstep(0.40, 0.74, fracFromBottom);
    const lowerDepth = 1 - smoothstep(0.0, 0.42, fracFromBottom);
    const opacity = primaryFade * 0.78 + lowerDepth * 0.10;
    veilAlpha[i] = Math.round(Math.min(0.88, opacity) * 255);
  }
  const veilSmaskId = addGrayMaskObj(1, veilRows, veilAlpha);
  const fadeVeilId = addImageObj(
    { kind: "rgb-flate", width: 1, height: veilRows, data: deflateSync(veilRgb) },
    veilSmaskId,
    true,
  );

  // Translucent ExtGState for delicate hairline divider
  const gsLineId = addObj("<< /Type /ExtGState /ca 0.28 /CA 0.28 >>");

  const xObjectEntries = [
    `/ImLogoLight ${logoLightId} 0 R`,
    `/ImFadeVeil ${fadeVeilId} 0 R`,
    ...(bannerImgId ? [`/ImBanner ${bannerImgId} 0 R`] : []),
    ...(blurredImgId ? [`/ImBannerBlur ${blurredImgId} 0 R`] : []),
  ];
  const resources = `<< /Font << /F1 ${f1Id} 0 R /F2 ${f2Id} 0 R /F3 ${f3Id} 0 R >> /ExtGState << /GSLine ${gsLineId} 0 R >> /XObject << ${xObjectEntries.join(" ")} >> >>`;

  const pageIds: number[] = [];
  for (const pass of passes) {
    const streamStr = buildTicketPageStream(
      pass,
      input.palette,
      bannerImgId !== null,
      blurredImgId !== null,
      bannerAspect,
      activeFonts,
    );
    const streamBuf = Buffer.from(streamStr, "latin1");
    const contentId = addObj(
      Buffer.concat([
        Buffer.from(`<< /Length ${streamBuf.length} >>\nstream\n`, "latin1"),
        streamBuf,
        Buffer.from("\nendstream", "latin1"),
      ]),
    );
    const pageId = addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources ${resources} /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[0] = Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1");
  objects[1] = Buffer.from(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
    "latin1",
  );

  // Assemble PDF 1.4 with byte-accurate xref table
  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  const offsets: number[] = [0];
  let bytePos = chunks[0]!.length;

  for (let i = 0; i < objects.length; i++) {
    offsets.push(bytePos);
    const prefix = Buffer.from(`${i + 1} 0 obj\n`, "latin1");
    const body = objects[i]!;
    const suffix = Buffer.from("\nendobj\n", "latin1");
    chunks.push(prefix, body, suffix);
    bytePos += prefix.length + body.length + suffix.length;
  }

  const xrefOffset = bytePos;
  const xrefLines = [
    "xref",
    `0 ${objects.length + 1}`,
    "0000000000 65535 f ",
    ...offsets.slice(1).map((off) => `${String(off).padStart(10, "0")} 00000 n `),
    "trailer",
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  ];
  chunks.push(Buffer.from(xrefLines.join("\n"), "latin1"));

  return Buffer.concat(chunks);
}

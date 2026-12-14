/**
 * DOMAIN LAYER — Official Eventis Company Logo Mark (64x64 anti-aliased alpha mask).
 *
 * Composites the exact official Eventis `e` mark onto any solid ticket surface
 * color (dark banner canvas or crisp white tear-off stub) for native PDF `/FlateDecode`
 * embedding with zero external asset or network dependencies.
 */

import { deflateSync, inflateSync } from "node:zlib";

import { hexToRgb } from "./ticket-palette.js";
import type { PdfEmbeddedImage } from "./ticket-pdf.js";

const LOGO_SIZE = 64;
const EVENTIS_LOGO_ALPHA_B64 =
  "eNpjYBgFwx9U9VxYX29Grm67J//BYBIzWdqd//yHguXkaGf68B8OgsnQX4nQ/n8dGfo7kPT/ZSJd/wEk/f9ZkPxFpP5FyPphglbT/v90IU5/M5L2VxAh20MgTi1x+m2R9NeBBLhXg9m78HiAmY2Hg4mJEcLZAtf+hpWBgcn1PZi9H1diMm46D1X+usMNrGgvlP/bloGBaRaEfRi7dqbyE8jB9f9nowgDA1PzNxB7mRgDg+JBiPh9AWy6GdPf/McA7SB/ahf4s4Dc/g/qEV1s2jn2/8cG3jvBFKz9CxH554BNu/3f/zhAIVhe7zKMH4pNu8N/3GARAwODH5w3HVvY2f/Co///LtYdcPYBbBGv/xtZ+Zc1k1d/RjHgC5x1FpvtTDcRSs+nQVQw55zD5hQTbJ7vQ6SxEITzWDIwtXtg024Nlz4kiyJh/hBN+1JGbPrnwaRPostoowbrMaypVhieXLkw5DyQtX8UxKq/ASafgEVyH5J+O+xZDhbODzGjhoUlHaG9B7t2dpj8/LC82oaGhobmltb+rTe+/kELu0M4Sozc/8QBbhwlRgNRuv+54SqwphClfzpxJTwucAR3cXmWGP2muEvbPXAvQshfP3++fnbjwqmDOzYsnTdjcl9XR1sLvspiIkw/OwMTOTV0I8z6UvLaF/kw+/eQp58THkhOWGQtuImvos/xYMjZ/Pp/ryEEf8unBncSt4UUg3+WlbDjaeJ8hRvwxB7FhEZEnTAFjwOKkRLKEkeYY1lrbyDVQiJ49DMeQk5q37sbahsamvYii/11whsCkoQyXxiBlOXwF5/2P+UE49D+H27tf+OIaGY6X8Gl/bMjUcmQeQN27XtZiU3I5gcxde+3ISUr2DS9R/b3uyZrknOTSk1z75bzl3ZOaq5XZWIYBcMbAADGf4/N";

let cachedAlpha: Buffer | null = null;

function getLogoAlpha(): Buffer {
  if (!cachedAlpha) {
    cachedAlpha = inflateSync(Buffer.from(EVENTIS_LOGO_ALPHA_B64, "base64"));
  }
  return cachedAlpha;
}

/**
 * Renders the official Eventis `e` mark in `fgHex` (default Eventis Gold `#F5B82E`)
 * anti-aliased onto `bgHex` as a 64x64 24-bit RGB PDF `/FlateDecode` image.
 */
export function renderEventisLogoPdfImage(
  bgHex: string,
  fgHex = "#F5B82E",
): PdfEmbeddedImage {
  const alpha = getLogoAlpha();
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  const rgb = Buffer.alloc(LOGO_SIZE * LOGO_SIZE * 3);

  for (let i = 0; i < LOGO_SIZE * LOGO_SIZE; i++) {
    const a = (alpha[i] ?? 0) / 255;
    const inv = 1 - a;
    const di = i * 3;
    rgb[di] = Math.round(fg.r * a + bg.r * inv);
    rgb[di + 1] = Math.round(fg.g * a + bg.g * inv);
    rgb[di + 2] = Math.round(fg.b * a + bg.b * inv);
  }

  return {
    kind: "rgb-flate",
    width: LOGO_SIZE,
    height: LOGO_SIZE,
    data: deflateSync(rgb),
  };
}

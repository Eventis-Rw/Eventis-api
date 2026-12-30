import type { AssistantPlatform, PlatformKnowledge } from "../assistant.js";

import { EVENTIS_KNOWLEDGE } from "./eventis.js";
import { FINDLOVE_KNOWLEDGE } from "./findlove.js";

export const KNOWLEDGE: Readonly<Record<AssistantPlatform, PlatformKnowledge>> =
  { EVENTIS: EVENTIS_KNOWLEDGE, FINDLOVE: FINDLOVE_KNOWLEDGE };

export function otherPlatformName(platform: AssistantPlatform): string {
  return KNOWLEDGE[platform === "EVENTIS" ? "FINDLOVE" : "EVENTIS"].name;
}

import { Inject, Injectable, Logger } from "@nestjs/common";

import { ENV, type Env } from "../../../config/env.js";

export interface TelegramUpdate {
  readonly update_id: number;
  readonly message?: {
    readonly message_id: number;
    readonly text?: string;
    readonly chat: {
      readonly id: number;
      readonly type?: string;
    };
    readonly from?: {
      readonly id: number;
      readonly username?: string;
      readonly first_name?: string;
    };
  };
}

export interface TelegramBotCommandSpec {
  readonly command: string;
  readonly description: string;
}

const TELEGRAM_API_BASE = "https://api.telegram.org";
const MAX_MESSAGE_LENGTH = 3900;
const REQUEST_TIMEOUT_MS = 10_000;

@Injectable()
export class TelegramClient {
  private readonly logger = new Logger(TelegramClient.name);

  constructor(@Inject(ENV) private readonly env: Env) {}

  isConfigured(): boolean {
    return Boolean(
      this.env.MONITORING_ENABLED &&
        this.env.TELEGRAM_BOT_TOKEN &&
        this.env.TELEGRAM_CHAT_ID,
    );
  }

  hasBotToken(): boolean {
    return Boolean(this.env.MONITORING_ENABLED && this.env.TELEGRAM_BOT_TOKEN);
  }

  getDefaultChatId(): string | undefined {
    return this.env.TELEGRAM_CHAT_ID;
  }

  getAllowedChatIds(): Set<string> {
    const ids = new Set<string>();
    if (this.env.TELEGRAM_CHAT_ID) {
      ids.add(this.env.TELEGRAM_CHAT_ID.trim());
    }
    if (this.env.TELEGRAM_ALLOWED_CHAT_IDS) {
      for (const raw of this.env.TELEGRAM_ALLOWED_CHAT_IDS.split(",")) {
        const trimmed = raw.trim();
        if (trimmed) ids.add(trimmed);
      }
    }
    return ids;
  }

  isAuthorizedChat(chatId: string | number): boolean {
    const allowed = this.getAllowedChatIds();
    if (allowed.size === 0) return false;
    return allowed.has(String(chatId));
  }

  verifyWebhookSecret(headerValue: string | undefined): boolean {
    const expected = this.env.TELEGRAM_WEBHOOK_SECRET;
    if (!expected) return true;
    return Boolean(headerValue && headerValue === expected);
  }

  /**
   * Sends a formatted message to Telegram. Automatically chunks long reports
   * below Telegram's 4096-char limit and never throws into callers.
   */
  async sendMessage(
    text: string,
    options?: { readonly chatId?: string; readonly disableNotification?: boolean },
  ): Promise<boolean> {
    const token = this.env.TELEGRAM_BOT_TOKEN;
    const chatId = options?.chatId ?? this.env.TELEGRAM_CHAT_ID;
    if (!this.env.MONITORING_ENABLED || !token || !chatId) {
      return false;
    }

    const chunks = splitTelegramText(text, MAX_MESSAGE_LENGTH);
    let allSent = true;

    for (const chunk of chunks) {
      const sent = await this.sendSingleChunk(token, chatId, chunk, options?.disableNotification);
      if (!sent) allSent = false;
    }

    return allSent;
  }

  async registerCommands(
    commands: readonly TelegramBotCommandSpec[],
  ): Promise<boolean> {
    const token = this.env.TELEGRAM_BOT_TOKEN;
    if (!this.env.MONITORING_ENABLED || !token) return false;

    try {
      const res = await fetch(`${TELEGRAM_API_BASE}/bot${token}/setMyCommands`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commands }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.warn(`Telegram setMyCommands returned HTTP ${res.status}`);
        return false;
      }
      return true;
    } catch (error) {
      this.logger.warn(
        `Telegram setMyCommands failed: ${error instanceof Error ? error.message : "unknown"}`,
      );
      return false;
    }
  }

  async getUpdates(offset?: number, timeoutSeconds = 20): Promise<TelegramUpdate[]> {
    const token = this.env.TELEGRAM_BOT_TOKEN;
    if (!this.env.MONITORING_ENABLED || !token) return [];

    try {
      const params = new URLSearchParams({
        timeout: String(timeoutSeconds),
        allowed_updates: JSON.stringify(["message"]),
      });
      if (offset !== undefined) {
        params.set("offset", String(offset));
      }
      const res = await fetch(
        `${TELEGRAM_API_BASE}/bot${token}/getUpdates?${params.toString()}`,
        {
          method: "GET",
          signal: AbortSignal.timeout((timeoutSeconds + 10) * 1000),
        },
      );
      if (!res.ok) {
        this.logger.warn(`Telegram getUpdates returned HTTP ${res.status}`);
        return [];
      }
      const payload = (await res.json()) as {
        ok?: boolean;
        result?: TelegramUpdate[];
      };
      return payload.ok && Array.isArray(payload.result) ? payload.result : [];
    } catch (error) {
      this.logger.warn(
        `Telegram getUpdates failed: ${error instanceof Error ? error.message : "unknown"}`,
      );
      return [];
    }
  }

  private async sendSingleChunk(
    token: string,
    chatId: string,
    text: string,
    disableNotification = false,
  ): Promise<boolean> {
    try {
      const res = await fetch(`${TELEGRAM_API_BASE}/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
          disable_notification: disableNotification,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (res.ok) return true;

      // Retry without HTML parse_mode in case an error message contained malformed tags.
      if (res.status === 400) {
        const plain = text.replace(/<[^>]+>/g, "");
        const retryRes = await fetch(
          `${TELEGRAM_API_BASE}/bot${token}/sendMessage`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: chatId,
              text: plain,
              disable_web_page_preview: true,
              disable_notification: disableNotification,
            }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          },
        );
        if (retryRes.ok) return true;
      }

      this.logger.warn(`Telegram sendMessage failed with HTTP ${res.status}`);
      return false;
    } catch (error) {
      this.logger.warn(
        `Telegram sendMessage error: ${error instanceof Error ? error.message : "unknown"}`,
      );
      return false;
    }
  }
}

export function splitTelegramText(text: string, maxLen = MAX_MESSAGE_LENGTH): string[] {
  if (text.length <= maxLen) return [text];

  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf("\n", maxLen);
    if (splitAt < Math.floor(maxLen * 0.4)) {
      splitAt = maxLen;
    }
    chunks.push(remaining.slice(0, splitAt).trimEnd());
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

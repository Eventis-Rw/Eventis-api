import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error.js";
import { ENV, type Env } from "../../config/env.js";

import type { EmailProvider, SendEmailInput } from "./email-provider.js";

@Injectable()
export class BrevoEmailProvider implements EmailProvider {
  /** Brevo must answer within this window or the request fails fast. A real round trip to
   * Brevo normally completes in 1-3s even on a slow connection; keeping this short (rather
   * than e.g. 8s) lets callers spend the same total time budget on more, shorter attempts
   * instead of fewer, longer ones — important on a flaky connection where any single attempt
   * can stall. Kept well under the client's request timeout even across retried attempts
   * (see EmailService.sendWithRetry). */
  private static readonly REQUEST_TIMEOUT_MS = 5_000;
  private static readonly ENDPOINT = "https://api.brevo.com/v3/smtp/email";

  private readonly logger = new Logger(BrevoEmailProvider.name);

  constructor(@Inject(ENV) private readonly env: Env) {}

  async send(input: SendEmailInput): Promise<void> {
    const apiKey = this.env.BREVO_API_KEY;
    const senderEmail = input.fromEmail ?? this.env.BREVO_SENDER_EMAIL;
    const senderName = input.fromName ?? this.env.BREVO_SENDER_NAME;
    if (!apiKey || !senderEmail) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Email is not configured", 500, {
        internal: { reason: "missing Brevo credentials" },
      });
    }

    const timeoutMs =
      input.attachments && input.attachments.length > 0
        ? 12_000
        : BrevoEmailProvider.REQUEST_TIMEOUT_MS;

    let response: Response;
    try {
      response = await fetch(BrevoEmailProvider.ENDPOINT, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "api-key": apiKey,
        },
        body: JSON.stringify({
          sender: {
            email: senderEmail,
            ...(senderName ? { name: senderName } : {}),
          },
          to: [{ email: input.to }],
          subject: input.subject,
          htmlContent: input.html,
          ...(input.text ? { textContent: input.text } : {}),
          ...(input.attachments && input.attachments.length > 0
            ? {
                attachment: input.attachments.map((att) => ({
                  name: att.name,
                  content: att.contentBase64,
                })),
              }
            : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      const timedOut = cause instanceof Error && cause.name === "TimeoutError";
      this.logger.error({ err: cause, to: input.to, timedOut }, "Brevo request failed");
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to send email", 502, {
        cause,
        internal: { provider: "brevo" },
      });
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      this.logger.warn({ status: response.status, to: input.to, body }, "Brevo rejected email");
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to send email", 502, {
        internal: { status: response.status },
      });
    }
  }
}

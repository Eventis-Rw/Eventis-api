import { ERROR_CODES, maskPhone } from "@eventis/contracts";
import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../../config/env.js";

import { AfricasTalkingSmsProvider } from "./africas-talking.provider.js";
import type { SendSmsInput, SmsProvider } from "./sms-provider.js";

function normalizeWhatsAppRecipient(phone: string): string {
  return phone.replace(/\D/g, "");
}

function extractOtpCode(input: SendSmsInput): string | null {
  if (input.otpCode && /^\d{4,10}$/.test(input.otpCode.trim())) {
    return input.otpCode.trim();
  }
  const match = input.message.match(/\b(\d{6})\b/);
  return match?.[1] ?? null;
}

@Injectable()
export class MetaWhatsAppOtpProvider implements SmsProvider {
  private static readonly REQUEST_TIMEOUT_MS = 10_000;

  private readonly logger = new Logger(MetaWhatsAppOtpProvider.name);

  constructor(@Inject(ENV) private readonly env: Env) {}

  async send(input: SendSmsInput): Promise<void> {
    const token = this.env.META_WHATSAPP_TOKEN;
    const phoneNumberId = this.env.META_WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) {
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        "WhatsApp OTP is not configured",
        500,
        { internal: { reason: "missing Meta WhatsApp credentials" } },
      );
    }

    const recipient = normalizeWhatsAppRecipient(input.to);
    if (recipient.length < 8) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Enter a valid phone number",
        400,
      );
    }

    const code = extractOtpCode(input);
    if (!code) {
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        "Unable to send verification code",
        500,
        { internal: { reason: "missing OTP code for WhatsApp template" } },
      );
    }

    const apiVersion = this.env.META_WHATSAPP_API_VERSION || "v21.0";
    const templateName = this.env.META_WHATSAPP_TEMPLATE_NAME || "eventis_otp_code";
    const templateLang = this.env.META_WHATSAPP_TEMPLATE_LANG || "en_US";
    const endpoint = `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/messages`;

    const payload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: recipient,
      type: "template",
      template: {
        name: templateName,
        language: { code: templateLang },
        components: [
          {
            type: "body",
            parameters: [{ type: "text", text: code }],
          },
          {
            type: "button",
            sub_type: "url",
            index: "0",
            parameters: [{ type: "text", text: code }],
          },
        ],
      },
    };

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(MetaWhatsAppOtpProvider.REQUEST_TIMEOUT_MS),
      });
    } catch (cause) {
      const timedOut = cause instanceof Error && cause.name === "TimeoutError";
      this.logger.error(
        { err: cause, to: maskPhone(input.to), timedOut },
        "Meta WhatsApp Cloud API request failed",
      );
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        "Unable to send verification code",
        502,
        { cause, internal: { provider: "whatsapp_meta" } },
      );
    }

    const responseText = await response.text();
    let parsed: {
      messages?: Array<{ id?: string; message_status?: string }>;
      error?: {
        message?: string;
        type?: string;
        code?: number;
        error_subcode?: number;
      };
    } | null = null;
    try {
      parsed = JSON.parse(responseText) as typeof parsed;
    } catch {
      parsed = null;
    }

    if (!response.ok || parsed?.error) {
      this.logger.warn(
        {
          status: response.status,
          to: maskPhone(input.to),
          metaCode: parsed?.error?.code,
          metaSubcode: parsed?.error?.error_subcode,
          metaType: parsed?.error?.type,
        },
        "Meta WhatsApp Cloud API rejected OTP message",
      );
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        "Unable to send verification code",
        502,
        {
          internal: {
            provider: "whatsapp_meta",
            status: response.status,
            metaCode: parsed?.error?.code,
          },
        },
      );
    }

    const messageId = parsed?.messages?.[0]?.id;
    if (!messageId) {
      this.logger.warn(
        { to: maskPhone(input.to) },
        "Meta WhatsApp Cloud API returned no message id",
      );
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        "Unable to send verification code",
        502,
        { internal: { provider: "whatsapp_meta", reason: "missing message id" } },
      );
    }

    this.logger.log(
      `WhatsApp OTP accepted by Meta for ${maskPhone(input.to)}`,
    );
  }
}

@Injectable()
export class WhatsAppWithSmsFallbackProvider implements SmsProvider {
  private readonly logger = new Logger(WhatsAppWithSmsFallbackProvider.name);

  constructor(
    private readonly whatsapp: MetaWhatsAppOtpProvider,
    private readonly sms: AfricasTalkingSmsProvider,
  ) {}

  async send(input: SendSmsInput): Promise<void> {
    try {
      await this.whatsapp.send(input);
    } catch (error) {
      this.logger.warn(
        { err: error, to: maskPhone(input.to) },
        "Meta WhatsApp OTP failed; falling back to Africa's Talking SMS",
      );
      await this.sms.send(input);
    }
  }
}

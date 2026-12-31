import { afterEach, describe, expect, it, spyOn } from "bun:test";

import { AppError } from "../../../../common/errors/app-error.js";
import { loadEnv } from "../../../../config/env.js";

import { AfricasTalkingSmsProvider } from "./africas-talking.provider.js";
import {
  MetaWhatsAppOtpProvider,
  WhatsAppWithSmsFallbackProvider,
} from "./meta-whatsapp.provider.js";

const baseEnv = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://localhost:5432/eventis",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "a".repeat(32),
  JWT_REFRESH_SECRET: "b".repeat(32),
  TICKET_SIGNING_PRIVATE_KEY: "private",
  TICKET_SIGNING_PUBLIC_KEY: "public",
  STORAGE_ENDPOINT: "http://localhost:9000",
  STORAGE_BUCKET: "eventis-test",
  STORAGE_ACCESS_KEY_ID: "key",
  STORAGE_SECRET_ACCESS_KEY: "secret",
};

const env = loadEnv({
  ...baseEnv,
  SMS_PROVIDER: "whatsapp_meta",
  META_WHATSAPP_TOKEN: "EAA_test_token",
  META_WHATSAPP_PHONE_NUMBER_ID: "1029384756",
  META_WHATSAPP_TEMPLATE_NAME: "eventis_otp_code",
  META_WHATSAPP_TEMPLATE_LANG: "en_US",
});

let restoreFetch: (() => void) | undefined;

afterEach(() => {
  restoreFetch?.();
  restoreFetch = undefined;
});

describe("MetaWhatsAppOtpProvider", () => {
  it("posts the Meta Authentication template with Copy Code button and E.164 digits", async () => {
    let calledUrl = "";
    let calledHeaders: Record<string, string> = {};
    let calledBody: any = null;

    const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
      async (url, init) => {
        calledUrl = String(url);
        calledHeaders = (init?.headers ?? {}) as Record<string, string>;
        calledBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({ messages: [{ id: "wamid.HBgLMjUwNzg=" }] }),
          { status: 200 },
        );
      },
    );
    restoreFetch = () => fetchMock.mockRestore();

    const provider = new MetaWhatsAppOtpProvider(env);
    await provider.send({
      to: "+250789922141",
      message: "Your verification code is 482910. This code expires in 5 minutes.",
      otpCode: "482910",
    });

    expect(calledUrl).toBe(
      "https://graph.facebook.com/v21.0/1029384756/messages",
    );
    expect(calledHeaders.Authorization).toBe("Bearer EAA_test_token");
    expect(calledBody).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "250789922141",
      type: "template",
      template: {
        name: "eventis_otp_code",
        language: { code: "en_US" },
        components: [
          { type: "body", parameters: [{ type: "text", text: "482910" }] },
          {
            type: "button",
            sub_type: "url",
            index: "0",
            parameters: [{ type: "text", text: "482910" }],
          },
        ],
      },
    });
  });

  it("extracts a 6-digit OTP from message text when otpCode is omitted", async () => {
    let calledBody: any = null;
    const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
      async (_url, init) => {
        calledBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({ messages: [{ id: "wamid.extracted" }] }),
          { status: 200 },
        );
      },
    );
    restoreFetch = () => fetchMock.mockRestore();

    const provider = new MetaWhatsAppOtpProvider(env);
    await provider.send({
      to: "+250788112233",
      message: "Your Eventis verification code is 654321. It expires in 10 minutes.",
    });

    expect(calledBody.template.components[0].parameters[0].text).toBe("654321");
    expect(calledBody.template.components[1].parameters[0].text).toBe("654321");
  });

  it("throws AppError when Meta rejects the message (e.g. recipient not on WhatsApp)", async () => {
    const fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            message: "Message undeliverable",
            type: "OAuthException",
            code: 131026,
          },
        }),
        { status: 400 },
      ),
    );
    restoreFetch = () => fetchMock.mockRestore();

    const provider = new MetaWhatsAppOtpProvider(env);
    await expect(
      provider.send({
        to: "+250789922141",
        message: "Code 112233",
        otpCode: "112233",
      }),
    ).rejects.toBeInstanceOf(AppError);
  });
});

describe("WhatsAppWithSmsFallbackProvider", () => {
  it("falls back to Africa's Talking SMS when Meta WhatsApp fails", async () => {
    const calls: string[] = [];
    const fallbackEnv = loadEnv({
      ...baseEnv,
      SMS_PROVIDER: "whatsapp_with_sms_fallback",
      META_WHATSAPP_TOKEN: "EAA_test_token",
      META_WHATSAPP_PHONE_NUMBER_ID: "1029384756",
      AT_USERNAME: "sandbox",
      AT_API_KEY: "atsk_test",
    });

    const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
      async (url) => {
        const href = String(url);
        calls.push(href);
        if (href.includes("graph.facebook.com")) {
          return new Response(
            JSON.stringify({ error: { code: 131026, message: "Undeliverable" } }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            SMSMessageData: {
              Recipients: [{ statusCode: 102, status: "Queued" }],
            },
          }),
          { status: 200 },
        );
      },
    );
    restoreFetch = () => fetchMock.mockRestore();

    const provider = new WhatsAppWithSmsFallbackProvider(
      new MetaWhatsAppOtpProvider(fallbackEnv),
      new AfricasTalkingSmsProvider(fallbackEnv),
    );

    await provider.send({
      to: "+250789922141",
      message: "Your verification code is 998877.",
      otpCode: "998877",
    });

    expect(calls.length).toBe(2);
    expect(calls[0]).toContain("graph.facebook.com");
    expect(calls[1]).toContain("africastalking.com");
  });
});

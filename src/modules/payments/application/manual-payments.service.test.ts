import { describe, expect, it } from "bun:test";

import { AppError } from "../../../common/errors/app-error.js";
import type { PaymentModeService } from "../../payment-mode/index.js";
import type { ManualPaymentRepository } from "../infrastructure/manual-payment.repository.js";

import { ManualPaymentsService } from "./manual-payments.service.js";

function setup(mode: "MANUAL" | "AUTOMATIC") {
  const calls = { findOpen: 0 };
  const repo = {
    findOpenSubmissionForUser: () => {
      calls.findOpen += 1;
      return Promise.resolve(null);
    },
    // Stops the flow right after the mode gate so the test doesn't need the rest wired up.
    findReceiptUpload: () => Promise.resolve(null),
  } as unknown as ManualPaymentRepository;
  const paymentModes = { getMode: () => Promise.resolve(mode) } as unknown as PaymentModeService;
  const service = new ManualPaymentsService(
    repo,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    paymentModes,
  );
  return { service, calls };
}

const input = {
  platform: "FINDLOVE" as const,
  installmentPlanId: "plan-1",
  paymentMethodId: "method-1",
  receiptUploadId: "upload-1",
};

describe("ManualPaymentsService.submit payment-mode gate", () => {
  it("refuses a screenshot submission once the platform is Automatic", async () => {
    const { service, calls } = setup("AUTOMATIC");
    const error = await service.submit("user-1", input).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(422);
    expect(calls.findOpen).toBe(0);
  });

  it("lets a Manual-mode submission through to the normal checks", async () => {
    const { service, calls } = setup("MANUAL");
    // Still rejected, but later: by the receipt check this stub leaves unsatisfied.
    await service.submit("user-1", input).catch(() => undefined);
    expect(calls.findOpen).toBe(1);
  });
});

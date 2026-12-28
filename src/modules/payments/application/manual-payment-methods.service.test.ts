import { describe, expect, it } from "bun:test";

import { AppError } from "../../../common/errors/app-error.js";
import type { ManualPaymentMethod } from "../domain/manual-payment.js";
import type { ManualPaymentRepository } from "../infrastructure/manual-payment.repository.js";

import { ManualPaymentMethodsService } from "./manual-payment-methods.service.js";

function methodRow(overrides: Partial<ManualPaymentMethod> = {}): ManualPaymentMethod {
  return {
    id: "method-1",
    provider: "MTN_MOMO",
    platform: "ORGANISER",
    accountName: "Travelis Rwanda Ltd",
    momoCode: "0202565",
    phoneNumber: "0788123456",
    instructions: null,
    currency: "RWF",
    isActive: true,
    displayOrder: 0,
    createdAt: new Date("2026-12-27T10:00:00.000Z"),
    updatedAt: new Date("2026-12-27T10:00:00.000Z"),
    ...overrides,
  };
}

describe("ManualPaymentMethodsService", () => {
  it("coalesces and caches active method reads and invalidates immediately when toggled", async () => {
    let listCalls = 0;
    let activeList: ManualPaymentMethod[] = [
      methodRow({ id: "mtn", provider: "MTN_MOMO" }),
      methodRow({ id: "airtel", provider: "AIRTEL_MONEY", momoCode: "33918481" }),
    ];

    const repo = {
      listMethods: async () => {
        listCalls += 1;
        return activeList;
      },
      updateMethod: async (id: string, patch: Partial<ManualPaymentMethod>) => {
        if (patch.isActive === false) {
          activeList = activeList.filter((item) => item.id !== id);
        }
        return methodRow({ id, isActive: patch.isActive ?? true });
      },
    } as unknown as ManualPaymentRepository;

    const service = new ManualPaymentMethodsService(repo);

    const [first, second] = await Promise.all([
      service.listActive("ORGANISER"),
      service.listActive("ORGANISER"),
    ]);
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    expect(listCalls).toBe(1);

    // Disable MTN — Airtel must remain active and cache must invalidate immediately.
    await service.setActive("mtn", false, "admin-1");
    const afterToggle = await service.listActive("ORGANISER");
    expect(afterToggle.map((m) => m.provider)).toEqual(["AIRTEL_MONEY"]);
    expect(listCalls).toBe(2);
  });

  it("requires either a MoMo code or a phone number when creating a method", async () => {
    const service = new ManualPaymentMethodsService({} as ManualPaymentRepository);
    const error = await service
      .create({
        provider: "MTN_MOMO",
        platform: "ORGANISER",
        accountName: "Travelis Rwanda Ltd",
        momoCode: null,
        phoneNumber: null,
        instructions: null,
        currency: "RWF",
        isActive: true,
        displayOrder: 0,
      })
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(422);
  });
});

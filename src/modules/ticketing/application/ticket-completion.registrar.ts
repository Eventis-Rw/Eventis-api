import { Injectable, OnModuleInit } from "@nestjs/common";

import { PaymentCompletionRegistry } from "../../payments/index.js";

import { TicketCheckoutService } from "./ticket-checkout.service.js";

/**
 * Registers the EVENT_TICKET completion handler with the payments module's
 * registry once TicketingModule initializes. Dependency points one way
 * (ticketing → payments), matching EventInstallmentsModule with zero cycles.
 */
@Injectable()
export class TicketCompletionRegistrar implements OnModuleInit {
  constructor(
    private readonly registry: PaymentCompletionRegistry,
    private readonly checkout: TicketCheckoutService,
  ) {}

  onModuleInit(): void {
    this.registry.register("EVENT_TICKET", {
      onPaymentSucceeded: async (context) => {
        await this.checkout.handlePaymentSucceeded({
          paymentIntentId: context.payment.id,
          referenceId: context.payment.referenceId,
          paidAt: context.payment.paidAt,
          now: context.now,
        });
      },
    });
  }
}

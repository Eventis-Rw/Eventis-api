import { Module } from "@nestjs/common";

import { ConfigModule } from "../../config/config.module.js";
import { ENV, type Env } from "../../config/env.js";
import { EmailModule } from "../../infrastructure/email/email.module.js";
import { PaypackSubscriptionsModule } from "../../infrastructure/payment-gateways/paypack-subscriptions/index.js";
import { IdentityModule } from "../identity/index.js";
import { OrganisationsService } from "../organisations/application/organisations.service.js";
import { OrganisationsModule } from "../organisations/index.js";
import { PaymentModeModule } from "../payment-mode/index.js";
import { PlatformModule } from "../platform/index.js";

import { FindLoveAccountController } from "./api/account-subscription.controller.js";
import { AdminPaymentSettingsController } from "./api/admin-payment-settings.controller.js";
import {
  AdminInstallmentsController,
  InstallmentsController,
} from "./api/installments.controller.js";
import { AdminManualPaymentMethodsController } from "./api/manual-payment-methods.controller.js";
import {
  AdminManualPaymentsController,
  ManualPaymentsController,
} from "./api/manual-payments.controller.js";
import { OrganiserApplicationsController } from "./api/organiser-applications.controller.js";
import {
  AdminPaymentsController,
  PaymentsController,
} from "./api/payments.controller.js";
import { PaypackSubscriptionsWebhookController } from "./api/paypack-webhook.controller.js";
import { AccountSubscriptionService } from "./application/account-subscription.service.js";
import { InstallmentPlansService } from "./application/installment-plans.service.js";
import { ManualPaymentMethodsService } from "./application/manual-payment-methods.service.js";
import { ManualPaymentsService } from "./application/manual-payments.service.js";
import { OrganiserApplicationsService } from "./application/organiser-applications.service.js";
import { PaymentActivationService } from "./application/payment-activation.service.js";
import { PaymentCollectionsService } from "./application/payment-collections.service.js";
import {
  PaymentCompletionHandler,
  PaymentCompletionRegistry,
} from "./application/payment-completion.registry.js";
import { PaymentReconciliationService } from "./application/payment-reconciliation.service.js";
import { PaymentWebhookService } from "./application/payment-webhook.service.js";
import { PaymentsService } from "./application/payments.service.js";
import { PaypackSubscriptionsStatusService } from "./application/paypack-subscriptions-status.service.js";
import { PaypackSubscriptionsWebhookService } from "./application/paypack-subscriptions-webhook.service.js";
import { ManualPaymentRepository } from "./infrastructure/manual-payment.repository.js";
import { PaymentRepository } from "./infrastructure/payment.repository.js";
import { AggregatorPaymentProvider } from "./infrastructure/providers/aggregator-payment.provider.js";
import { FakePaymentProvider } from "./infrastructure/providers/fake-payment.provider.js";
import { ManualOnlyPaymentProvider } from "./infrastructure/providers/manual-only-payment.provider.js";
import {
  PAYMENT_GATEWAY,
  type PaymentProvider,
} from "./infrastructure/providers/payment-provider.js";

const FINDLOVE_COMPLETION_HANDLER = Symbol("FINDLOVE_COMPLETION_HANDLER");
const ORGANISER_COMPLETION_HANDLER = Symbol("ORGANISER_COMPLETION_HANDLER");

@Module({
  imports: [
    ConfigModule,
    PlatformModule,
    IdentityModule,
    OrganisationsModule,
    EmailModule,
    PaymentModeModule,
    PaypackSubscriptionsModule,
  ],
  controllers: [
    InstallmentsController,
    AdminInstallmentsController,
    PaymentsController,
    AdminPaymentsController,
    FindLoveAccountController,
    ManualPaymentsController,
    AdminManualPaymentsController,
    AdminManualPaymentMethodsController,
    OrganiserApplicationsController,
    PaypackSubscriptionsWebhookController,
    AdminPaymentSettingsController,
  ],
  providers: [
    PaymentRepository,
    PaymentActivationService,
    PaymentCompletionRegistry,
    PaymentReconciliationService,
    PaymentCollectionsService,
    InstallmentPlansService,
    PaymentsService,
    PaymentWebhookService,
    AccountSubscriptionService,
    ManualPaymentRepository,
    ManualPaymentMethodsService,
    ManualPaymentsService,
    OrganiserApplicationsService,
    FakePaymentProvider,
    ManualOnlyPaymentProvider,
    AggregatorPaymentProvider,
    PaypackSubscriptionsWebhookService,
    PaypackSubscriptionsStatusService,
    {
      provide: FINDLOVE_COMPLETION_HANDLER,
      inject: [PaymentCompletionRegistry, PaymentActivationService],
      useFactory: (
        registry: PaymentCompletionRegistry,
        activation: PaymentActivationService,
      ): PaymentCompletionRegistry => {
        registry.register("FINDLOVE", {
          onPaymentSucceeded: async (ctx) => {
            if (!ctx.payment.plan) {
              throw new Error(
                `FINDLOVE payment ${ctx.payment.reference} has no installment plan`,
              );
            }
            await activation.activate(ctx.payment, ctx.payment.plan, ctx.now);
          },
          onPaymentFailed: async (ctx) => {
            await activation.notifyFailed(ctx.payment);
          },
        } satisfies PaymentCompletionHandler);
        return registry;
      },
    },
    {
      provide: ORGANISER_COMPLETION_HANDLER,
      inject: [PaymentCompletionRegistry, OrganisationsService],
      useFactory: (
        registry: PaymentCompletionRegistry,
        organisations: OrganisationsService,
      ): PaymentCompletionRegistry => {
        registry.register("ORGANISER_PLAN", {
          onPaymentSucceeded: async (ctx) => {
            if (!ctx.payment.referenceId) {
              throw new Error(
                `ORGANISER_PLAN payment ${ctx.payment.reference} has no subscription reference`,
              );
            }
            await organisations.activateSubscriptionForPayment(
              ctx.payment.referenceId,
              ctx.now,
            );
          },
          onPaymentFailed: async (ctx) => {
            if (!ctx.payment.referenceId) return;
            await organisations.notifySubscriptionFailed(
              ctx.payment.referenceId,
              ctx.payment.failureReason,
            );
          },
        } satisfies PaymentCompletionHandler);
        return registry;
      },
    },
    {
      provide: PAYMENT_GATEWAY,
      inject: [
        ENV,
        FakePaymentProvider,
        AggregatorPaymentProvider,
        ManualOnlyPaymentProvider,
      ],
      useFactory: (
        env: Env,
        fake: FakePaymentProvider,
        aggregator: AggregatorPaymentProvider,
        manual: ManualOnlyPaymentProvider,
      ): PaymentProvider =>
        env.PAYMENT_PROVIDER === "manual"
          ? manual
          : env.PAYMENT_PROVIDER === "aggregator"
            ? aggregator
            : fake,
    },
  ],
  exports: [PaymentCompletionRegistry, PaymentCollectionsService],
})
export class PaymentsModule {}

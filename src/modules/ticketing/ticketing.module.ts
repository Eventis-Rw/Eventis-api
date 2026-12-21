import { Module } from "@nestjs/common";

import { EmailModule } from "../../infrastructure/email/email.module.js";
import { PushModule } from "../../infrastructure/push/push.module.js";
import { EventsModule } from "../events/index.js";
import { PaymentsModule } from "../payments/index.js";
import { PlatformModule } from "../platform/index.js";

import { GateCheckInController } from "./api/gate-checkin.controller.js";
import { ScannerStaffController } from "./api/scanner-staff.controller.js";
import { TicketingController } from "./api/ticketing.controller.js";
import { GateCheckInService } from "./application/gate-checkin.service.js";
import { ScannerStaffService } from "./application/scanner-staff.service.js";
import { TableHoldService } from "./application/table-hold.service.js";
import { TicketCheckInService } from "./application/ticket-checkin.service.js";
import { TicketCheckoutService } from "./application/ticket-checkout.service.js";
import { TicketCompletionRegistrar } from "./application/ticket-completion.registrar.js";
import { TicketEmailService } from "./application/ticket-email.service.js";
import { TicketEventChangeRegistrar } from "./application/ticket-event-change.registrar.js";
import { TicketNotificationService } from "./application/ticket-notification.service.js";
import { TicketPdfService } from "./application/ticket-pdf.service.js";
import { TicketingConfigService } from "./application/ticketing-config.service.js";
import { VenueLayoutService } from "./application/venue-layout.service.js";
import { BannerThemeService } from "./infrastructure/banner-theme.service.js";
import { GateCheckInRepository } from "./infrastructure/gate-checkin.repository.js";
import { ScannerStaffRepository } from "./infrastructure/scanner-staff.repository.js";
import { TicketingRepository } from "./infrastructure/ticketing.repository.js";
import { VenueRealtimeGateway } from "./infrastructure/venue-realtime.gateway.js";

@Module({
  // The payments module owns provider gateways & webhooks; ticketing never talks
  // to a payment provider directly and registers completion via PaymentCompletionRegistry.
  // EventsModule owns event updates; ticketing subscribes one-way via EventChangeRegistry.
  imports: [PaymentsModule, PlatformModule, EventsModule, EmailModule, PushModule],
  controllers: [TicketingController, GateCheckInController, ScannerStaffController],
  providers: [
    TicketingRepository,
    GateCheckInRepository,
    ScannerStaffRepository,
    VenueRealtimeGateway,
    BannerThemeService,
    TicketingConfigService,
    VenueLayoutService,
    TableHoldService,
    TicketPdfService,
    TicketEmailService,
    TicketNotificationService,
    TicketCheckoutService,
    TicketCheckInService,
    GateCheckInService,
    ScannerStaffService,
    TicketCompletionRegistrar,
    TicketEventChangeRegistrar,
  ],
  exports: [
    TicketingConfigService,
    VenueLayoutService,
    TableHoldService,
    TicketCheckoutService,
    TicketCheckInService,
    GateCheckInService,
    ScannerStaffService,
    TicketPdfService,
    VenueRealtimeGateway,
  ],
})
export class TicketingModule {}

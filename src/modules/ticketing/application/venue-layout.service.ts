import { Injectable, Optional } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import {
  summarizeVenueLayout,
  validateVenueItemInvariants,
  type SavedVenueTemplate,
  type SavedVenueTemplateItem,
  type VenueLayout,
  type VenueLayoutItem,
  type VenueLayoutSummary,
  type VenueTemplateCategory,
  type VenueTemplateId,
} from "../domain/venue-layout.js";
import {
  TicketingRepository,
  type UpsertVenueItemInput,
} from "../infrastructure/ticketing.repository.js";
import { VenueRealtimeGateway } from "../infrastructure/venue-realtime.gateway.js";

import {
  assertEventManager,
  isAdminActor,
  type TicketingActor,
} from "./event-access.helper.js";

export interface VenueLayoutWithAvailability {
  readonly layout: VenueLayout;
  readonly activeHoldsByItemId: ReadonlyMap<string, number>;
  readonly pendingPaymentByItemId: ReadonlyMap<string, number>;
  readonly heldSeatIds: ReadonlySet<string>;
  readonly pendingPaymentSeatIds: ReadonlySet<string>;
  readonly summary: VenueLayoutSummary;
}

@Injectable()
export class VenueLayoutService {
  constructor(
    private readonly repo: TicketingRepository,
    private readonly clock: Clock,
    @Optional() private readonly realtime?: VenueRealtimeGateway,
  ) {}

  async getForEvent(eventId: string): Promise<VenueLayoutWithAvailability | null> {
    const event = await this.repo.findEventForTicketing(eventId);
    if (!event) {
      throw AppError.notFound("Event");
    }

    const layout = await this.repo.getVenueLayout(eventId);
    if (!layout) return null;

    return this.attachAvailability(eventId, layout);
  }

  async saveForEvent(
    actor: TicketingActor,
    eventId: string,
    input: {
      name: string;
      templateId: VenueTemplateId;
      aspectRatio: number;
      layoutMeta?: Record<string, unknown> | undefined;
      items: readonly UpsertVenueItemInput[];
    },
  ): Promise<VenueLayoutWithAvailability> {
    await assertEventManager(this.repo, eventId, actor);

    const itemErrors: string[] = [];
    for (let i = 0; i < input.items.length; i += 1) {
      const errs = validateVenueItemInvariants(input.items[i]!);
      for (const e of errs) {
        itemErrors.push(`items[${i}]: ${e}`);
      }
    }
    if (itemErrors.length > 0) {
      throw AppError.validation({ items: itemErrors });
    }

    const layout = await this.repo.upsertVenueLayout(eventId, input);
    this.realtime?.emitAvailabilityUpdated({
      eventId,
      reason: "layout_updated",
      version: layout.version,
    });
    return this.attachAvailability(eventId, layout);
  }

  async deleteForEvent(actor: TicketingActor, eventId: string): Promise<void> {
    await assertEventManager(this.repo, eventId, actor);
    await this.repo.deleteVenueLayout(eventId);
    this.realtime?.emitAvailabilityUpdated({
      eventId,
      reason: "layout_updated",
    });
  }

  async listTemplates(
    actor: TicketingActor,
    opts?:
      | string
      | null
      | {
          organisationId?: string | null | undefined;
          category?: VenueTemplateCategory | undefined;
          search?: string | undefined;
        },
  ): Promise<SavedVenueTemplate[]> {
    const normalized =
      typeof opts === "string" || opts === null
        ? { organisationId: opts }
        : opts;
    return this.repo.listSavedVenueTemplates(actor.userId, normalized);
  }

  async saveTemplate(
    actor: TicketingActor,
    input: {
      organisationId?: string | null | undefined;
      name: string;
      category?: VenueTemplateCategory | undefined;
      description?: string | null | undefined;
      templateId: VenueTemplateId;
      aspectRatio: number;
      items: readonly SavedVenueTemplateItem[];
      layoutMeta?: Record<string, unknown> | undefined;
    },
  ): Promise<SavedVenueTemplate> {
    if (input.organisationId) {
      const isMember = await this.repo.isOrganisationMember(
        actor.userId,
        input.organisationId,
      );
      if (!isMember) {
        throw AppError.forbidden(
          "You can only save templates to an organisation you belong to",
        );
      }
    }

    this.validateItems(input.items);

    return this.repo.createSavedVenueTemplate({
      ownerId: actor.userId,
      organisationId: input.organisationId ?? null,
      name: input.name,
      category: input.category ?? "general",
      description: input.description ?? null,
      templateId: input.templateId,
      aspectRatio: input.aspectRatio,
      items: input.items,
      ...(input.layoutMeta ? { layoutMeta: input.layoutMeta } : {}),
    });
  }

  async updateTemplate(
    actor: TicketingActor,
    templateId: string,
    patch: {
      name?: string | undefined;
      category?: VenueTemplateCategory | undefined;
      description?: string | null | undefined;
      templateId?: VenueTemplateId | undefined;
      aspectRatio?: number | undefined;
      items?: readonly SavedVenueTemplateItem[] | undefined;
      layoutMeta?: Record<string, unknown> | undefined;
    },
  ): Promise<SavedVenueTemplate> {
    await this.assertTemplateOwner(actor, templateId);
    if (patch.items) {
      this.validateItems(patch.items);
    }
    return this.repo.updateSavedVenueTemplate(templateId, patch);
  }

  async duplicateTemplate(
    actor: TicketingActor,
    templateId: string,
    name?: string | undefined,
  ): Promise<SavedVenueTemplate> {
    const existing = await this.assertTemplateOwner(actor, templateId);
    return this.repo.createSavedVenueTemplate({
      ownerId: actor.userId,
      organisationId: existing.organisationId,
      name: name?.trim() || `${existing.name} (Copy)`,
      category: existing.category,
      description: existing.description,
      templateId: existing.templateId,
      aspectRatio: existing.aspectRatio,
      items: existing.items.map((item) => ({ ...item, meta: { ...(item.meta ?? {}) } })),
      layoutMeta: { ...existing.layoutMeta },
    });
  }

  async deleteTemplate(actor: TicketingActor, templateId: string): Promise<void> {
    await this.assertTemplateOwner(actor, templateId);
    await this.repo.deleteSavedVenueTemplate(templateId);
  }

  async importTemplateToEvent(
    actor: TicketingActor,
    eventId: string,
    input: {
      savedTemplateId: string;
      name?: string | undefined;
    },
  ): Promise<VenueLayoutWithAvailability> {
    await assertEventManager(this.repo, eventId, actor);
    const template = await this.assertTemplateOwner(actor, input.savedTemplateId);

    const items: UpsertVenueItemInput[] = template.items.map((item, idx) => ({
      clientKey: item.clientKey ?? `tpl-${idx + 1}`,
      objectCode: item.objectCode ?? null,
      sectionName: item.sectionName ?? null,
      kind: item.kind,
      shape: item.shape,
      label: item.label,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      rotation: item.rotation,
      elevation: item.elevation,
      bookable: item.bookable,
      bookMode: item.bookMode,
      seats: item.seats,
      minSeats: item.minSeats ?? 1,
      priceMinor: item.priceMinor,
      currency: item.currency,
      perk: item.perk ?? null,
      description: item.description ?? null,
      isLocked: item.isLocked ?? false,
      layerIndex: item.layerIndex ?? 0,
      groupId: item.groupId ?? null,
      meta: { ...(item.meta ?? {}) },
    }));

    const layout = await this.repo.upsertVenueLayout(eventId, {
      name: input.name?.trim() || template.name,
      templateId: template.templateId,
      aspectRatio: template.aspectRatio,
      layoutMeta: { ...template.layoutMeta, importedFromTemplateId: template.id },
      items,
    });
    this.realtime?.emitAvailabilityUpdated({
      eventId,
      reason: "layout_updated",
      version: layout.version,
    });
    return this.attachAvailability(eventId, layout);
  }

  async toggleBlock(
    actor: TicketingActor,
    eventId: string,
    itemId: string,
    input: {
      isBlocked: boolean;
      seatIds?: readonly string[] | undefined;
      reason?: string | undefined;
    },
  ): Promise<VenueLayoutItem> {
    await assertEventManager(this.repo, eventId, actor);
    const updated = await this.repo.toggleVenueBlockAtomic({
      eventId,
      itemId,
      isBlocked: input.isBlocked,
      seatIds: input.seatIds,
      actorUserId: actor.userId,
      reason: input.reason,
    });
    this.realtime?.emitAvailabilityUpdated({
      eventId,
      reason: "block_updated",
      venueItemId: updated.id,
      seatIds: input.seatIds,
      status: input.isBlocked ? "blocked" : "available",
    });
    return updated;
  }

  async getDashboard(
    actor: TicketingActor,
    eventId: string,
    filters: {
      category?: string | undefined;
      section?: string | undefined;
      bookingStatus?: string | undefined;
      paymentStatus?: string | undefined;
    },
  ) {
    await assertEventManager(this.repo, eventId, actor);
    return this.repo.getVenueDashboardStats(eventId, filters, this.clock.now());
  }

  private async attachAvailability(
    eventId: string,
    layout: VenueLayout,
  ): Promise<VenueLayoutWithAvailability> {
    const now = this.clock.now();
    const meta = await this.repo.getActiveVenueAvailabilityMeta(eventId, now);
    const summary = summarizeVenueLayout(layout.items, meta.heldByItemId);
    return {
      layout,
      activeHoldsByItemId: meta.heldByItemId,
      pendingPaymentByItemId: meta.pendingPaymentByItemId,
      heldSeatIds: meta.heldSeatIds,
      pendingPaymentSeatIds: meta.pendingPaymentSeatIds,
      summary,
    };
  }

  private validateItems(items: readonly SavedVenueTemplateItem[]): void {
    const itemErrors: string[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const errs = validateVenueItemInvariants(items[i]!);
      for (const e of errs) {
        itemErrors.push(`items[${i}]: ${e}`);
      }
    }
    if (itemErrors.length > 0) {
      throw AppError.validation({ items: itemErrors });
    }
  }

  private async assertTemplateOwner(
    actor: TicketingActor,
    templateId: string,
  ): Promise<SavedVenueTemplate> {
    const template = await this.repo.findSavedVenueTemplateById(templateId);
    if (!template) {
      throw AppError.notFound("Saved venue template");
    }
    if (template.ownerId === actor.userId || isAdminActor(actor)) {
      return template;
    }
    if (
      template.organisationId &&
      (await this.repo.isOrganisationMember(actor.userId, template.organisationId))
    ) {
      return template;
    }
    throw AppError.forbidden("You do not have permission to access this venue template");
  }
}

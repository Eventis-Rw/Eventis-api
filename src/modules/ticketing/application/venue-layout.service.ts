import { Injectable } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import {
  summarizeVenueLayout,
  validateVenueItemInvariants,
  type SavedVenueTemplate,
  type SavedVenueTemplateItem,
  type VenueLayout,
  type VenueLayoutSummary,
  type VenueTemplateId,
} from "../domain/venue-layout.js";
import {
  TicketingRepository,
  type UpsertVenueItemInput,
} from "../infrastructure/ticketing.repository.js";

import { assertEventManager, type TicketingActor } from "./event-access.helper.js";

export interface VenueLayoutWithAvailability {
  readonly layout: VenueLayout;
  readonly activeHoldsByItemId: ReadonlyMap<string, number>;
  readonly summary: VenueLayoutSummary;
}

@Injectable()
export class VenueLayoutService {
  constructor(
    private readonly repo: TicketingRepository,
    private readonly clock: Clock,
  ) {}

  async getForEvent(eventId: string): Promise<VenueLayoutWithAvailability | null> {
    const event = await this.repo.findEventForTicketing(eventId);
    if (!event) {
      throw AppError.notFound("Event");
    }

    const layout = await this.repo.getVenueLayout(eventId);
    if (!layout) return null;

    const activeHoldsByItemId = await this.repo.getActiveHoldsByVenueItem(
      eventId,
      this.clock.now(),
    );
    const summary = summarizeVenueLayout(layout.items, activeHoldsByItemId);

    return { layout, activeHoldsByItemId, summary };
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
    const activeHoldsByItemId = await this.repo.getActiveHoldsByVenueItem(
      eventId,
      this.clock.now(),
    );
    const summary = summarizeVenueLayout(layout.items, activeHoldsByItemId);

    return { layout, activeHoldsByItemId, summary };
  }

  async listTemplates(
    actor: TicketingActor,
    organisationId?: string | null,
  ): Promise<SavedVenueTemplate[]> {
    return this.repo.listSavedVenueTemplates(actor.userId, organisationId);
  }

  async saveTemplate(
    actor: TicketingActor,
    input: {
      organisationId?: string | null | undefined;
      name: string;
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

    return this.repo.createSavedVenueTemplate({
      ownerId: actor.userId,
      organisationId: input.organisationId ?? null,
      name: input.name,
      templateId: input.templateId,
      aspectRatio: input.aspectRatio,
      items: input.items,
      ...(input.layoutMeta ? { layoutMeta: input.layoutMeta } : {}),
    });
  }
}

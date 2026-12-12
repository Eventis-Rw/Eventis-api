import { AppError } from "../../../common/errors/app-error.js";
import type {
  TicketingEventSnapshot,
  TicketingRepository,
} from "../infrastructure/ticketing.repository.js";

export interface TicketingActor {
  readonly userId: string;
  readonly role?: string | undefined;
  readonly roles?: readonly string[] | undefined;
}

export function isAdminActor(actor: TicketingActor): boolean {
  if (actor.role === "admin") return true;
  return Boolean(actor.roles?.includes("admin"));
}

export async function assertEventManager(
  repo: TicketingRepository,
  eventId: string,
  actor: TicketingActor,
): Promise<TicketingEventSnapshot> {
  const event = await repo.findEventForTicketing(eventId);
  if (!event) {
    throw AppError.notFound("Event");
  }
  if (isAdminActor(actor) || event.posterId === actor.userId) {
    return event;
  }
  if (
    event.organisationId &&
    (await repo.isOrganisationMember(actor.userId, event.organisationId))
  ) {
    return event;
  }
  throw AppError.forbidden("Only the event organizer can manage ticketing for this event");
}

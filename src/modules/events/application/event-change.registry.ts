import { Injectable, Logger } from "@nestjs/common";

import type { Event } from "../domain/event.js";

export interface EventUpdatedContext {
  readonly previous: Event;
  readonly updated: Event;
}

export interface EventChangeHandler {
  onEventUpdated(context: EventUpdatedContext): Promise<void>;
}

/**
 * One-way registry allowing downstream modules (such as ticketing) to react to
 * committed event updates without creating circular dependencies from events
 * into those modules.
 */
@Injectable()
export class EventChangeRegistry {
  private readonly logger = new Logger(EventChangeRegistry.name);
  private readonly handlers = new Map<string, EventChangeHandler>();

  register(name: string, handler: EventChangeHandler): void {
    if (this.handlers.has(name)) {
      throw new Error(`An event change handler is already registered for ${name}`);
    }
    this.handlers.set(name, handler);
  }

  async dispatchUpdated(context: EventUpdatedContext): Promise<void> {
    for (const [name, handler] of this.handlers.entries()) {
      try {
        await handler.onEventUpdated(context);
      } catch (err) {
        // Best-effort: notification/listener failure must never roll back an event update.
        this.logger.warn(
          { err, handler: name, eventId: context.updated.eventId },
          "Event change handler failed",
        );
      }
    }
  }
}

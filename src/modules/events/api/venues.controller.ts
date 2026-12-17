import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { z } from "zod";

import { Roles } from "../../../common/decorators/roles.decorator.js";
import { AuthGuard } from "../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../common/pipes/zod-validation.pipe.js";
import { VenueSearchService } from "../application/venue-search.service.js";

const venueSearchQuery = z.object({
  q: z.string().trim().min(3).max(120),
  limit: z.coerce.number().int().min(1).max(10).default(6),
});

@Controller({ path: "venues", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
export class VenuesController {
  constructor(private readonly venues: VenueSearchService) {}

  @Get("search")
  @Roles("organizer_owner")
  search(@Query(zodPipe(venueSearchQuery)) query: z.infer<typeof venueSearchQuery>) {
    return this.venues.search(query.q, query.limit);
  }
}

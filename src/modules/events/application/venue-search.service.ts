import { Injectable, Logger } from "@nestjs/common";

export interface VenueSuggestion {
  id: string;
  label: string;
  secondaryLabel: string;
  category?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
}

interface PhotonFeature {
  properties?: {
    osm_id?: number;
    osm_type?: string;
    osm_value?: string;
    type?: string;
    name?: string;
    housenumber?: string;
    street?: string;
    city?: string;
    state?: string;
    country?: string;
  };
  geometry?: { coordinates?: [number, number] };
}

@Injectable()
export class VenueSearchService {
  private readonly logger = new Logger(VenueSearchService.name);

  async search(query: string, limit: number): Promise<{ items: VenueSuggestion[] }> {
    const url = new URL("https://photon.komoot.io/api/");
    url.searchParams.set("q", query);
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("lang", "en");

    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      this.logger.warn(
        `Venue search provider unavailable: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return { items: [] };
    }

    if (!response.ok) {
      this.logger.warn(`Venue search provider returned HTTP ${response.status}`);
      return { items: [] };
    }

    const body = (await response.json()) as { features?: PhotonFeature[] };
    const items = (body.features ?? [])
      .map((feature, index) => toSuggestion(feature, index))
      .filter((item): item is VenueSuggestion => item !== null);
    return { items };
  }
}

function toSuggestion(feature: PhotonFeature, index: number): VenueSuggestion | null {
  const properties = feature.properties ?? {};
  const coordinates = feature.geometry?.coordinates;
  const streetLine =
    properties.street && properties.housenumber
      ? `${properties.street} ${properties.housenumber}`
      : properties.street;
  const parts = [streetLine, properties.city, properties.state, properties.country].filter(
    (part): part is string => Boolean(part),
  );
  const label = properties.name || parts[0];
  if (!label) return null;

  const suggestion: VenueSuggestion = {
    id: `${properties.osm_type ?? "place"}-${properties.osm_id ?? index}`,
    label,
    secondaryLabel: parts.filter((part) => part !== label).join(", "),
  };
  const category = properties.osm_value || properties.type;
  if (category) suggestion.category = category;
  if (properties.city) suggestion.city = properties.city;
  if (Array.isArray(coordinates)) {
    suggestion.latitude = coordinates[1];
    suggestion.longitude = coordinates[0];
  }
  return suggestion;
}

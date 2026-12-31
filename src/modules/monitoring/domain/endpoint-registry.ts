import type {
  EndpointCategory,
  RegisteredEndpoint,
} from "./monitoring.types.js";

/**
 * Canonical catalog of critical Eventis API endpoints monitored across live
 * traffic and periodic synthetic probes.
 */
export const REGISTERED_ENDPOINTS: readonly RegisteredEndpoint[] = [
  // Platform & Health
  {
    method: "GET",
    path: "/healthz",
    key: "GET /healthz",
    label: "API Liveness Probe",
    category: "platform",
    critical: true,
    syntheticProbePath: "/healthz",
  },
  {
    method: "GET",
    path: "/readyz",
    key: "GET /readyz",
    label: "API Readiness Probe",
    category: "platform",
    critical: true,
    syntheticProbePath: "/readyz",
  },

  // Authentication & Registration
  {
    method: "POST",
    path: "/api/v1/auth/signup",
    key: "POST /api/v1/auth/signup",
    label: "User Signup (OTP)",
    category: "auth",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/auth/register",
    key: "POST /api/v1/auth/register",
    label: "User Registration",
    category: "auth",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/auth/login",
    key: "POST /api/v1/auth/login",
    label: "User Login",
    category: "auth",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/auth/otp/request",
    key: "POST /api/v1/auth/otp/request",
    label: "OTP Request",
    category: "auth",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/auth/otp/verify",
    key: "POST /api/v1/auth/otp/verify",
    label: "OTP Verification",
    category: "auth",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/auth/email/request",
    key: "POST /api/v1/auth/email/request",
    label: "Email Sign-In Code Request",
    category: "auth",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/auth/email/verify",
    key: "POST /api/v1/auth/email/verify",
    label: "Email Sign-In Verification",
    category: "auth",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/auth/google",
    key: "POST /api/v1/auth/google",
    label: "Google OAuth Sign-In",
    category: "auth",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/auth/apple",
    key: "POST /api/v1/auth/apple",
    label: "Apple OAuth Sign-In",
    category: "auth",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/auth/refresh",
    key: "POST /api/v1/auth/refresh",
    label: "Session Token Refresh",
    category: "auth",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/auth/admin/login",
    key: "POST /api/v1/auth/admin/login",
    label: "Admin Console Login",
    category: "auth",
    critical: true,
  },

  // Events & Discovery
  {
    method: "GET",
    path: "/api/v1/events",
    key: "GET /api/v1/events",
    label: "Public Events Feed",
    category: "events",
    critical: true,
    syntheticProbePath: "/api/v1/events?limit=1",
  },
  {
    method: "GET",
    path: "/api/v1/events/:id",
    key: "GET /api/v1/events/:id",
    label: "Event Details",
    category: "events",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/events",
    key: "POST /api/v1/events",
    label: "Create Event",
    category: "events",
    critical: true,
  },
  {
    method: "GET",
    path: "/api/v1/categories",
    key: "GET /api/v1/categories",
    label: "Event Categories",
    category: "events",
    critical: false,
    syntheticProbePath: "/api/v1/categories",
  },

  // Payments & Webhooks
  {
    method: "POST",
    path: "/api/v1/payments",
    key: "POST /api/v1/payments",
    label: "Initiate Mobile Money Payment",
    category: "payments",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/payments/intents",
    key: "POST /api/v1/payments/intents",
    label: "Create Payment Intent",
    category: "payments",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/payments/webhook",
    key: "POST /api/v1/payments/webhook",
    label: "Payment Webhook",
    category: "payments",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/payments/webhook/paypack",
    key: "POST /api/v1/payments/webhook/paypack",
    label: "Paypack Subscription Webhook",
    category: "payments",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/payments/manual/submissions",
    key: "POST /api/v1/payments/manual/submissions",
    label: "Manual Payment Submission",
    category: "payments",
    critical: true,
  },
  {
    method: "GET",
    path: "/api/v1/payments/mode",
    key: "GET /api/v1/payments/mode",
    label: "Payment Mode Config",
    category: "payments",
    critical: true,
  },

  // Ticketing, Bookings & 3D Venue Layouts
  {
    method: "GET",
    path: "/api/v1/events/:id/ticketing",
    key: "GET /api/v1/events/:id/ticketing",
    label: "Event Ticketing Config",
    category: "ticketing",
    critical: true,
  },
  {
    method: "GET",
    path: "/api/v1/events/:id/venue-layout",
    key: "GET /api/v1/events/:id/venue-layout",
    label: "Event 3D Venue Layout",
    category: "ticketing",
    critical: true,
  },
  {
    method: "PUT",
    path: "/api/v1/events/:id/venue-layout",
    key: "PUT /api/v1/events/:id/venue-layout",
    label: "Save 3D Venue Layout",
    category: "ticketing",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/events/:id/table-holds",
    key: "POST /api/v1/events/:id/table-holds",
    label: "Seat / Table Hold",
    category: "ticketing",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/events/:id/orders",
    key: "POST /api/v1/events/:id/orders",
    label: "Ticket Checkout Order",
    category: "ticketing",
    critical: true,
  },
  {
    method: "GET",
    path: "/api/v1/tickets/me",
    key: "GET /api/v1/tickets/me",
    label: "My Tickets",
    category: "ticketing",
    critical: true,
  },

  // User Management & Settings
  {
    method: "GET",
    path: "/api/v1/me",
    key: "GET /api/v1/me",
    label: "Current User Profile",
    category: "users",
    critical: true,
  },
  {
    method: "PATCH",
    path: "/api/v1/me",
    key: "PATCH /api/v1/me",
    label: "Update User Profile",
    category: "users",
    critical: false,
  },
  {
    method: "GET",
    path: "/api/v1/notifications",
    key: "GET /api/v1/notifications",
    label: "User Notifications",
    category: "users",
    critical: false,
  },

  // Organiser & Subscriptions
  {
    method: "GET",
    path: "/api/v1/organisations",
    key: "GET /api/v1/organisations",
    label: "Organisations",
    category: "organiser",
    critical: false,
  },
  {
    method: "POST",
    path: "/api/v1/organiser/applications",
    key: "POST /api/v1/organiser/applications",
    label: "Organiser Application",
    category: "organiser",
    critical: true,
  },

  // Chat & Calls
  {
    method: "GET",
    path: "/api/v1/chat/conversations",
    key: "GET /api/v1/chat/conversations",
    label: "Chat Conversations",
    category: "chat",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/chat/conversations/:id/messages",
    key: "POST /api/v1/chat/conversations/:id/messages",
    label: "Send Chat Message",
    category: "chat",
    critical: true,
  },

  // Live Streaming & Coins
  {
    method: "GET",
    path: "/api/v1/live/rooms",
    key: "GET /api/v1/live/rooms",
    label: "Live Rooms Directory",
    category: "live",
    critical: false,
  },
  {
    method: "POST",
    path: "/api/v1/live/coins/purchases",
    key: "POST /api/v1/live/coins/purchases",
    label: "Live Coin Purchase",
    category: "payments",
    critical: true,
  },
  {
    method: "POST",
    path: "/api/v1/live/coins/webhook/paypack",
    key: "POST /api/v1/live/coins/webhook/paypack",
    label: "Live Coins Paypack Webhook",
    category: "payments",
    critical: true,
  },

  // FindLove
  {
    method: "GET",
    path: "/api/v1/findlove/discover",
    key: "GET /api/v1/findlove/discover",
    label: "FindLove Discovery Feed",
    category: "findlove",
    critical: false,
  },
  {
    method: "GET",
    path: "/api/v1/findlove/profile",
    key: "GET /api/v1/findlove/profile",
    label: "FindLove Profile",
    category: "findlove",
    critical: false,
  },

  // Evie Assistant
  {
    method: "GET",
    path: "/api/v1/assistant/config",
    key: "GET /api/v1/assistant/config",
    label: "Evie Assistant Config",
    category: "assistant",
    critical: false,
    syntheticProbePath: "/api/v1/assistant/config?platform=EVENTIS",
  },
  {
    method: "POST",
    path: "/api/v1/assistant/messages",
    key: "POST /api/v1/assistant/messages",
    label: "Evie Assistant Chat",
    category: "assistant",
    critical: false,
  },

  // Admin Console
  {
    method: "GET",
    path: "/api/v1/admin/overview",
    key: "GET /api/v1/admin/overview",
    label: "Admin Overview",
    category: "admin",
    critical: true,
  },
];

const REGISTERED_BY_KEY = new Map<string, RegisteredEndpoint>(
  REGISTERED_ENDPOINTS.map((ep) => [ep.key, ep]),
);

const UUID_SEGMENT_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT_RE = /^\d+$/;
const LONG_TOKEN_SEGMENT_RE = /^[A-Za-z0-9_-]{24,}$/;

/**
 * Strips query parameters and collapses dynamic path segments (UUIDs, numeric IDs,
 * opaque tokens) into `:id` so endpoint metrics stay bounded and cleanly grouped.
 */
export function normalizeEndpointPath(rawUrl: string): string {
  const withoutQuery = (rawUrl.split("?")[0] ?? "/").trim() || "/";
  const collapsed = withoutQuery.replace(/\/+/g, "/");
  const trimmed =
    collapsed.length > 1 && collapsed.endsWith("/")
      ? collapsed.slice(0, -1)
      : collapsed;

  const segments = trimmed.split("/").map((seg, idx) => {
    if (idx === 0 || !seg) return seg;
    if (
      UUID_SEGMENT_RE.test(seg) ||
      NUMERIC_SEGMENT_RE.test(seg) ||
      LONG_TOKEN_SEGMENT_RE.test(seg)
    ) {
      return ":id";
    }
    return seg;
  });

  return segments.join("/") || "/";
}

export function buildEndpointKey(method: string, normalizedPath: string): string {
  return `${method.toUpperCase()} ${normalizedPath}`;
}

export function classifyEndpoint(
  method: string,
  normalizedPath: string,
): {
  readonly key: string;
  readonly category: EndpointCategory;
  readonly critical: boolean;
  readonly label: string;
} {
  const key = buildEndpointKey(method, normalizedPath);
  const registered = REGISTERED_BY_KEY.get(key);
  if (registered) {
    return {
      key: registered.key,
      category: registered.category,
      critical: registered.critical,
      label: registered.label,
    };
  }

  const lower = normalizedPath.toLowerCase();
  if (lower === "/healthz" || lower === "/readyz") {
    return { key, category: "platform", critical: true, label: key };
  }
  if (lower.includes("/auth")) {
    return { key, category: "auth", critical: true, label: key };
  }
  if (
    lower.includes("/payment") ||
    lower.includes("/paypack") ||
    lower.includes("/coins/purchase") ||
    lower.includes("/withdrawal")
  ) {
    return { key, category: "payments", critical: true, label: key };
  }
  if (
    lower.includes("/ticket") ||
    lower.includes("/venue-layout") ||
    lower.includes("/table-holds") ||
    lower.includes("/orders") ||
    lower.includes("/bookings")
  ) {
    return { key, category: "ticketing", critical: true, label: key };
  }
  if (lower.includes("/events") || lower.includes("/categories")) {
    return { key, category: "events", critical: true, label: key };
  }
  if (lower.includes("/organis")) {
    return { key, category: "organiser", critical: false, label: key };
  }
  if (lower.includes("/chat")) {
    return { key, category: "chat", critical: false, label: key };
  }
  if (lower.includes("/live")) {
    return { key, category: "live", critical: false, label: key };
  }
  if (lower.includes("/findlove")) {
    return { key, category: "findlove", critical: false, label: key };
  }
  if (lower.includes("/assistant")) {
    return { key, category: "assistant", critical: false, label: key };
  }
  if (lower.includes("/admin")) {
    return { key, category: "admin", critical: true, label: key };
  }
  if (
    lower.includes("/users") ||
    lower.includes("/me") ||
    lower.includes("/settings") ||
    lower.includes("/notifications")
  ) {
    return { key, category: "users", critical: false, label: key };
  }

  return { key, category: "other", critical: false, label: key };
}

export function getSyntheticProbeEndpoints(): readonly RegisteredEndpoint[] {
  return REGISTERED_ENDPOINTS.filter((ep) => Boolean(ep.syntheticProbePath));
}

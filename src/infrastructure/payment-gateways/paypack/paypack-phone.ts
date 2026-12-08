/**
 * Paypack's docs show the local `07xxxxxxx` shape for the cashin `number` field, but its
 * testing-mode phone whitelist matches against the `2507xxxxxxxx` shape shown in the
 * merchant dashboard's "Testing Numbers" list — sending the local form gets a real
 * `"number not found for testing mode"` rejection even for a listed number (confirmed by
 * testing both forms directly against Paypack). Send `2507xxxxxxxx` to match the dashboard.
 * The rest of this codebase normalizes phones to `+250XXXXXXXXX`
 * (see src/modules/identity/domain/phone.ts), so convert only at the Paypack boundary.
 */
export function toPaypackPhone(normalizedE164: string): string {
  if (!normalizedE164.startsWith("+250") || normalizedE164.length !== 13) {
    throw new Error(
      `Expected a normalized Rwanda phone number (+250XXXXXXXXX), got: ${normalizedE164}`,
    );
  }
  return normalizedE164.slice(1);
}

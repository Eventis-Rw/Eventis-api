export const EMAIL_PROVIDER = Symbol("EMAIL_PROVIDER");

export interface EmailAttachment {
  /** Attachment filename shown in email clients (e.g. "eventis-ticket-EVT-1234.pdf"). */
  name: string;
  /** Base64-encoded file bytes. */
  contentBase64: string;
}

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text?: string;
  /** Overrides the configured sender for this send only (e.g. a dedicated auth sender). */
  fromEmail?: string;
  fromName?: string;
  /** Optional binary attachments (e.g. PDF tickets, .ics calendar invites). */
  attachments?: readonly EmailAttachment[];
}

export interface EmailProvider {
  send(input: SendEmailInput): Promise<void>;
}

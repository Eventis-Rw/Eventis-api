import type { PlatformKnowledge } from "../assistant.js";

/** Checked against the mobile app, this API and the published policies on 2026-12-30.
 * Change these facts in the same PR as the feature they describe. */
export const EVENTIS_KNOWLEDGE: PlatformKnowledge = {
  name: "Eventis",
  suggestions: [
    "How do I book a ticket?",
    "Where are my tickets?",
    "How do refunds work?",
    "How do I publish an event?",
  ],
  links: {
    help: { label: "Help Center", url: "https://eventis.today/help" },
    contact: { label: "Contact us", url: "https://eventis.today/contact" },
    refunds: {
      label: "Cancellation & Refund Policy",
      url: "https://eventis.today/legal/refunds",
    },
    terms: {
      label: "Terms & Conditions",
      url: "https://eventis.today/legal/terms",
    },
    privacy: {
      label: "Privacy Policy",
      url: "https://eventis.today/legal/privacy",
    },
    guidelines: {
      label: "Community Guidelines",
      url: "https://eventis.today/legal/guidelines",
    },
    organiser: {
      label: "Organiser Agreement",
      url: "https://eventis.today/legal/organiser",
    },
  },
  facts: `About
- Eventis is a platform for discovering, booking and publishing events. It also has chat, calls and Eventis Live (live video and audio rooms).
- The full experience is in the iOS and Android apps. The website is still in development.
- Events are run by their organisers, not by Eventis. The organiser is responsible for the event.

Accounts
- You can browse events without an account. Create one to book, save events, chat or organise.
- Sign up or sign in with your email address, with Google, or with Apple on iPhone. With email, we send a 6-digit code that expires after 5 minutes.
- If the code doesn't arrive: check the spam folder and the address you typed, wait a minute, then request a new code. Only the newest code works.
- Edit your details in Settings, Edit profile. Email, phone, password and account deletion are in Settings, Privacy & security.
- Deleting your account needs a one-time code and typing DELETE. The account is permanently deleted after 30 days. Signing back in before then cancels the deletion.

Finding events
- Home shows events; use search and categories to narrow them. Set favourite categories and location in Settings, Categories & location.
- Evie cannot see current events, prices or remaining seats. Those are on each event's page.

Booking and tickets
- Open the event, choose to book, pick your ticket type and quantity, then confirm. Some events limit how many tickets one order can have.
- Free events need no payment. A free RSVP may be limited to one pass per person.
- For paid events there are two cases. Either you pay in the app with MTN MoMo or Airtel Money and approve the prompt on your phone, or the event sends you to the organiser's own website to pay. The event page shows which one applies.
- While you pay in the app, your tickets are held for about 10 minutes. If the payment isn't completed in that time, book again.
- Some events have a seat map in 2D and 3D. Open it from the event, look around the venue, and tap an available seat or table to choose it. Events without a seat map use general admission.
- Your ticket is in My Tickets, from your profile. It has a QR code and a ticket code, and can be downloaded as a PDF. Show the QR code on your phone or on paper at the entrance.
- Each pass can be checked in once. A cancelled pass can't be used.
- To cancel a booking, open the ticket and choose Cancel registration. This is possible before the event and before check-in. It deactivates the pass and does not by itself mean a refund.

Payments
- Never share a mobile money PIN or one-time code. Eventis never asks for them.
- If money was taken but there is no ticket: check My Tickets again after a few minutes, don't pay twice, keep the payment message, and contact support with the event name, date, amount and payment reference.
- If a payment failed: check your balance, the phone number and the network you chose, then try again.

Refunds and cancellations
- The organiser is normally responsible for refunds, under the terms shown when you booked. Some tickets are non-refundable. Contact the organiser first, using the details on the event or ticket.
- If you paid the organiser directly or on their website, Eventis did not receive the money and cannot reverse it.
- If you paid through Eventis or its payment partner, Eventis may help process a refund that is due. Contact support.
- If an event is cancelled, postponed or changed, the organiser must tell customers about refunds or alternatives.
- If the organiser doesn't respond or you suspect fraud, report it to Eventis and contact your mobile money provider or bank quickly.
- Refund times vary, so no fixed time can be promised.
- Fees paid to Eventis for promotions are not refunded once the campaign has started, unless a verified platform error caused the cancellation.

Organisers
- To publish events you need organiser access: submit your organiser details, choose a subscription plan and pay, then wait for the Eventis team to approve you. Plan prices are shown in the app.
- Once approved, tap Create to make an event, add its details and ticket types, and publish it. A draft made while waiting stays on that device.
- The organiser portal has Overview, Events, Insights and Organisation. Use it to manage events and see how they perform.
- Organisers can build a venue seating plan with sections, tables and seats, starting from a template, and preview it in 3D.
- For entry, add door staff in Settings, Door scanning staff. Staff open Settings, Door scanner, and join with the staff code or QR, then scan guests' QR codes. A ticket for another event, a cancelled ticket or an already used ticket is refused.

Technical help
- Try these first: check your connection, close and reopen the app, update it, then sign out and in.
- For camera, photo, location or notification problems, check the app's permissions in the phone's settings.
- If it continues, go to Settings, Help & legal, Report a problem. Say what happened and when; you can add a screenshot. This needs you to be signed in.

Safety and privacy
- In an Eventis chat, open the contact's details to block or report them.
- For privacy or data requests, email info@eventis.today.
- Chats are not end-to-end encrypted. Authorised staff may review messages when investigating reports.

Support
- Contact support with the Contact us form or at info@eventis.today. No reply time is promised.`,
};

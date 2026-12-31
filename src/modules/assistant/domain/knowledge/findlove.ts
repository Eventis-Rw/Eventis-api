import type { PlatformKnowledge } from "../assistant.js";

/** Checked against the mobile app, this API and the published policies on 2026-12-30.
 * Change these facts in the same PR as the feature they describe. */
export const FINDLOVE_KNOWLEDGE: PlatformKnowledge = {
  name: "FindLove",
  suggestions: [
    "How does FindLove work?",
    "Why do you need my ID?",
    "How do I connect with someone?",
    "How do I stay safe?",
  ],
  links: {
    help: { label: "Help Center", url: "https://eventis.today/help" },
    contact: { label: "Contact us", url: "https://eventis.today/contact" },
    terms: {
      label: "FindLove Terms",
      url: "https://eventis.today/legal/findloveTerms",
    },
    guidelines: {
      label: "FindLove Guidelines",
      url: "https://eventis.today/legal/findloveGuidelines",
    },
    privacy: {
      label: "FindLove Privacy Notice",
      url: "https://eventis.today/legal/findlovePrivacy",
    },
    refunds: {
      label: "Cancellation & Refund Policy",
      url: "https://eventis.today/legal/refunds",
    },
  },
  facts: `About
- FindLove is the dating and connections part of the Eventis app. It is only for adults aged 18 or older.
- You use it with your own Eventis account, and each person may have one profile.
- Its tabs are Home, Connect, Inbox, Eventis and Me.

Getting started
- Open the FindLove tab while signed in to Eventis, create your profile and verify your age.
- Age check: enter your date of birth and send photos of an official ID. The Eventis team reviews them. While you wait you can browse profiles; connecting and messaging unlock after approval. No review time is promised.
- If the check is rejected, open Me, Verification, to see the status and send clear, readable photos again.
- ID photos are private, never shown on your profile, and seen only by authorised staff who review age checks.

Your profile
- Add a profile picture and a background picture, plus up to two optional extra pictures. Use recent, real photos of yourself.
- Other members see your username, photos, age, city and neighbourhood, bio, interests and relationship goal. Your phone number, email and exact location are never shown.
- Edit your profile and photos from Me.

Discovering and connecting
- Browse profiles on Home and use filters to narrow them. Send a connection request to someone you like, with an optional note.
- The other person chooses whether to accept. You can cancel a request you sent while it is pending.
- While a request is pending, each side can send only one message: the note and one reply. Full chat opens once the request is accepted.
- Requests and connections are in Connect, and chats are in Inbox. Either person can remove a connection at any time.
- There is no guarantee of matches. Evie cannot see profiles or explain why a specific person did or didn't respond.

Membership and payment
- Some features need a paid membership. There are two tiers.
- Public: discover and connect with Public members, basic filters, text and photo chat.
- Private VIP: hidden from Public accounts, discover everyone, advanced filters, voice and video calls, and a passcode lock.
- Prices and billing periods are shown in the app before you pay. Pay with mobile money by following the steps on the membership screen. If it asks for a payment screenshot, membership starts after the team confirms the payment.
- Memberships don't renew automatically. A started period isn't refunded, except where the law requires it or the payment was taken by mistake.
- For a payment problem, check Me, Payments. Then contact support with your username, payment date, amount and reference. Never share your mobile money PIN or one-time codes.

Privacy and security
- Private VIP members can set a passcode lock in Me. If you forget the passcode, reset it with a code sent to your Eventis email.
- Logging out of FindLove keeps you signed in to Eventis.
- Messages are not end-to-end encrypted. Authorised staff may review them when investigating a report or protecting members.
- FindLove information is not sold, not shown outside FindLove, and not used for advertising.
- Deleting your Eventis account also removes your FindLove profile from view. To get, correct or delete data, email info@eventis.today.

Safety, reporting and blocking
- FindLove has no block or report button at the moment. Remove the connection to stop the chat, and email info@eventis.today with the person's username and what happened. Reports are confidential.
- Never send money, gifts, passwords or codes to someone you meet. If someone asks for money, stop and report them.
- Meet in a public place, arrange your own transport, tell someone you trust, and leave if you feel unsafe.
- An approved age check doesn't prove who someone is. Eventis doesn't run background checks.
- In immediate danger, contact local police or emergency services first. Eventis is not an emergency service.

Community rules
- Be honest about who you are. No fake profiles, harassment, threats, hate speech or pressure.
- No nudity in profile photos, no unwanted sexual messages, and no selling, advertising or recruiting.
- A declined or removed connection means no. Don't contact the person again another way.
- Breaking the rules can lead to hidden photos, a removed profile or a suspended account. You can appeal by contacting support.

Technical help
- Check your connection, reopen and update the app, and check camera and photo permissions for uploads.
- If it continues, contact support with your phone model and what happened.`,
};

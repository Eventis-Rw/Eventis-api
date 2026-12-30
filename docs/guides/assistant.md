# Evie, the support assistant

One service with two separate knowledge bases: Eventis and FindLove. The client says which
platform the user is on, and only that platform's facts reach the model.

## Endpoints

All under `/api/v1`. The first two work signed out; send the bearer token when there is one.

| Route | Purpose |
| --- | --- |
| `GET /assistant/config?platform=EVENTIS` | `welcome`, `suggestions`, and `available` (false when no key is set) |
| `POST /assistant/messages` | Ask a question |
| `GET /admin/assistant/summary?days=7` | Messages, average latency and cost by platform and outcome |
| `GET /admin/assistant/unresolved?platform=FINDLOVE&page=1&limit=20` | Questions Evie could not settle |

The admin routes need the `reports:manage` console permission.

```json
{ "platform": "EVENTIS", "message": "How do refunds work?", "conversationId": "<from the last reply, optional>" }
```

```json
{
  "conversationId": "…",
  "messageId": "…",
  "reply": "The organiser normally handles refunds…",
  "outcome": "ANSWERED",
  "actions": [{ "type": "link", "label": "Cancellation & Refund Policy", "url": "https://eventis.today/legal/refunds" }]
}
```

`platform` is `EVENTIS` or `FINDLOVE`. Messages are 1 to 1000 characters.

| `outcome` | Meaning |
| --- | --- |
| `ANSWERED` | The knowledge base covered it |
| `UNANSWERED` | Evie did not know |
| `NEEDS_SUPPORT` | A person has to act |
| `UNAVAILABLE` | No AI reply: no key, provider down, or daily limit reached |

Every outcome except `ANSWERED` includes a `contact_support` action. Signed-in users should go to
the report form (`POST /support-reports`) and guests to the contact form (`POST /contact-messages`).

For clients:

- Always use the returned `conversationId`. An expired or unknown one starts a new conversation.
- Allow at least 30 seconds for a reply. The server gives up on the AI after 25.
- A `429` includes `retryAfterSeconds`.
- Show `reply` as plain text.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | none | Server only. Without it Evie only offers support contacts |
| `ASSISTANT_MODEL` | `anthropic/claude-sonnet-5.6` | |
| `ASSISTANT_FALLBACK_MODEL` | `anthropic/claude-haiku-5.5` | Used when the main model is down |
| `ASSISTANT_DAILY_MESSAGE_LIMIT` | `2000` | AI replies in any 24 hours, across all users |

Requests only go to zero-data-retention endpoints that support structured output. A replacement
model must have one, or every request fails.

## Changing what Evie knows

Edit `src/modules/assistant/domain/knowledge/eventis.ts` or `findlove.ts` in the same PR as the
feature. State only what users can do today. Links are chosen by key from the same file, so Evie
cannot send anyone to a made-up address.

## Privacy and abuse

- Emails, phone and card numbers, PINs and codes are removed before a message is stored or sent.
  This is pattern matching: it does not catch names or other personal details in free text.
- Evie has no access to accounts, bookings, payments or profiles.
- The worker deletes messages after 30 days. Deleting an account deletes its conversations.
- Message text is never written to the server logs.
- Limits per 10 minutes: 10 messages for a guest (by IP address), 30 for a signed-in user. They are
  held in memory, so they reset on restart and apply per API instance. The daily limit does not.

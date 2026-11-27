# Feature: Telegram bot (quick changes from a chat)

Behavior reference. **Status: implemented** in `integrations/telegram-bot/`. The bot is a client of the
documented HTTP API. It owns no household data: every change goes through the endpoints that
[quick changes](quick-changes.md) already uses, and the owning features' rules still apply
([meals-recipes](meals-recipes.md), [calendar](calendar.md),
[daily-messages](daily-messages.md)).

[Quick changes](quick-changes.md) needs the admin page open on a phone, the PIN and four or five
taps. Most changes are one sentence long: "mañana cena pizza", "Ana tiene dentista el jueves a
las cinco". The bot lets a parent send that sentence, typed or spoken, to a private Telegram chat
and get the change saved.

## User workflows

### User Story 1 — Make a change with one message

A parent writes or dictates a message in their private chat with the bot. The bot works out
which change it is and saves it straight away:

- **Meal**: a date, a slot (breakfast, lunch, snack, dinner) and free text. It is saved like the
  page saves it: a one-off entry that goes **instead of** the planned meal in that slot unless
  the message says "as well" ("además", "también").
- **Appointment**: a date, a title, an optional time and the members it is for. With a time it
  lasts an hour; without one it is an all-day event.
- **Note for someone**: a member, a date and a short text for that member's briefing. It
  replaces any note the member already has for that date.

The reply states what was saved, with the date written out ("jueves 3 de diciembre"), and has an
**Undo** button. One message may hold several changes ("mañana cena pizza y Leo lleva el
chándal"); they are saved together and undone together.

When the date is missing the bot uses tomorrow, as the page does. When a required field is
missing or ambiguous (no slot, a member name it does not know, a date in the past), it asks one
short question and saves nothing until the answer comes back.

### User Story 2 — Ask what a day holds

"¿Qué hay mañana?" or "¿qué hay el viernes?" gets the day's events with their time and people,
its menu and its notes, in the order the page lists them. The answer is built from the API
response by the bot itself; the day's contents are never sent to the language model.

### User Story 3 — Undo the last change

The Undo button on a reply, or a message such as "deshaz lo último", reverts the most recent
message's changes made by that parent through the bot:

- a meal: the one-off entry is deleted and the planned meals it skipped are put back;
- an appointment: the event is deleted;
- a note: the previous note is restored, or the note is deleted if there was none.

The bot reverts only what it can still recognise. If someone changed or removed the item in the
meantime (the note text is different, the event is gone), it leaves that item alone and says so.
A change undone once cannot be undone again.

### User Story 4 — Speak instead of typing

A Telegram voice note is transcribed and then handled exactly like a typed message. The reply
starts with the transcription in italics, so a misheard word is visible before anyone relies on
the change.

### User Story 5 — View, regenerate and print the daily briefings on A4

`/resumenes` (or "enséñame los resúmenes") lists the members with the daily briefing switched on.
Each has **View**, **Regenerate** and **Print** buttons; two more regenerate or print everyone's,
and one switches between today and tomorrow. The household has an ordinary A4 printer and no
thermal one, so everything is on A4, laid out exactly as Admin → Briefings → "Print on A4" does:
the stored slip cut between blocks into two to four columns on one side of the page (the bot
imports the same `a4Layout.ts`).

- **View** sends the A4 sheet as an image, with Print, PDF and Regenerate buttons under it.
- **PDF** sends the sheet as a PDF, to print from the phone (Share → Print, AirPrint) or keep.
- **Print** sends the sheet straight to the household's network printer over IPP, as a PWG
  Raster page (the format IPP Everywhere and AirPrint printers accept; the Canon TS6500i at home
  takes no PDF), and follows the job: it reports when the page is out, when the printer stops
  (paper, jam), when the job is cancelled or aborted, or when it is still there after three
  minutes, and mentions low ink. Without a configured printer, Print sends the PDF instead.

### User Story 6 — Get the day every morning

At a configured household time (the home deployment uses 09:30), everyone listed gets today's
agenda, menu and notes, as `/hoy` shows them, with a button that opens the briefings menu.

## Requirements

- **FR-001**: The bot MUST answer only Telegram users listed in its configuration and only in
  private chats. Anyone else MUST get no reply and cause no API call or model call.
- **FR-002**: The bot MUST reach Marplanner only through its HTTP API, with its own device key
  obtained from `POST /api/auth/provision` with the bootstrap key and the label
  `Telegram bot`. It MUST store the device cookie in its own volume, provision again once when a
  request returns 401 (unknown key) or 403 `credential_invalid` (revoked or expired key), and stop trying after that failure (no retry loop against the backoff).
- **FR-003**: Changes MUST use the same calls as the quick-changes page: a meal is
  `POST /api/meal-entries` with `kind: "oneoff"`, plus `PUT /api/meal-entries/:id/skips/:date`
  for each planned meal it replaces; an appointment is `POST /api/calendar/events`, then
  `PUT /api/calendar/events/:id/assignments` when it has members; a note is
  `PUT /api/daily-messages`.
- **FR-004**: Dates MUST be household-local (timezone and language from `/api/settings`). A date
  in the past MUST be refused. Every reply that saves something MUST spell out the absolute date.
- **FR-005**: The language model MUST only turn the message into structured actions (meal,
  appointment, note, day query, undo) or a clarifying question. Its input MUST be limited to the
  message text (and the earlier turns of a pending question), the dates and weekdays of the next
  two weeks, the active members' display names and the meal slots. Calendar contents, menus and
  notes MUST NOT be sent to it.
- **FR-006**: The bot MUST check every action the model returns before calling the API: known
  action type, a member name that matches exactly one active member (ignoring case and accents),
  a valid slot, a valid date and time. An action that fails the check MUST become a question,
  never a guess.
- **FR-007**: A message's actions MUST be saved as one batch. If any call fails, the calls
  already made for that message MUST be reverted, and the reply MUST say nothing was saved.
- **FR-008**: Meal actions MUST be refused, with a reply saying why, while the Meals plugin is
  inactive; note actions likewise while Daily messages is inactive (`/api/plugins`).
- **FR-009**: The bot MUST keep, per Telegram user, the last saved batch with what is needed to
  revert it (created ids, skipped planned meals, the previous note text). It MUST persist across
  restarts. Undo MUST check each item's current state before reverting it, as User Story 3
  describes.
- **FR-010**: Voice notes MUST be transcribed by the configured speech-to-text model and the
  transcription MUST be shown in the reply. Voice notes longer than two minutes MUST be refused.
- **FR-011**: When Marplanner, Telegram or the model provider is unreachable or rate-limited,
  the bot MUST reply with a short error that says which part failed, and MUST NOT save part of
  a batch.
- **FR-012**: Logs MUST NOT contain message text, transcriptions, the bot token, the provider
  key, the bootstrap key or cookies. They record the action type, the outcome and the Telegram
  user id.
- **FR-013**: Replies MUST be in the household language (Spanish or English).
- **FR-014**: The briefing buttons MUST use `GET /api/daily-briefing/opt-in` for the list,
  `POST /api/daily-briefing/generate` and `generate-all` to regenerate, and
  `GET /api/daily-briefing/{memberId}/{date}/preview.png` (retried while it answers 202) for the
  stored slip. The A4 sheet MUST be laid out by `src/client/daily-briefing/admin/a4Layout.ts`,
  so it matches the browser's "Print on A4". They MUST NOT call the language model, and MUST
  NOT use Marplanner's thermal print queue.
- **FR-015**: Print MUST send one IPP Print-Job per member (`image/pwg-raster`, `sgray_8` at
  600 dpi, `iso_a4_210x297mm`, monochrome, one-sided) to `PRINTER_URL`, then follow it with
  Get-Job-Attributes for up to three minutes beside the update loop, and report completed,
  canceled or aborted (with `job-state-reasons`), a stopped printer (once), or still waiting. An
  unreachable printer MUST be reported as such.
- **FR-016**: The morning summary MUST be sent at most once per household date, only within three
  hours after the configured time (a summary missed for longer is skipped), and a parent who
  cannot be messaged MUST NOT stop the others from getting it. Without `MORNING_SUMMARY_TIME` it
  is off.

## Design

### Deployment

- A separate container, `telegram-bot`, added by an optional compose overlay
  (`infra/docker/telegram/compose.telegram.yaml`), next to the LAN overlay. The core
  `compose.yaml` is unchanged.
- It uses Telegram long polling (`getUpdates`), so it needs outbound HTTPS only, to
  `api.telegram.org` and the model provider, and no published port. It reaches Marplanner on the
  compose network (`http://marplanner:3000` plus `BASE_PATH`).
- Its state (device cookie, last batch per user, last processed update id) lives in a small
  named volume.
- Code: TypeScript in `integrations/telegram-bot/`, with its own `package.json`, Dockerfile and
  tests, and no dependencies: Node 24 runs the sources directly. It stays out of `src/`, so the
  core build, coverage policy and cohort fixture are not affected; the root `npm run typecheck`,
  lint and Prettier still cover it. Its date helpers use `Intl` instead of importing
  `src/shared/`.
- A clarifying question waits ten minutes for its answer; the question and answer then go to the
  model together with the first message. This short history lives in memory only.

### Model provider

Any OpenAI-compatible endpoint, chosen with environment variables. The default is Groq's free
tier: one key covers both the chat model (with tool calling) and Whisper transcription, and Groq
states that it does not use API data for training. The Gemini free tier is not used: its terms
allow human review and use of the data for product improvement.

The default chat model is `openai/gpt-oss-120b` and the default transcription model
`whisper-large-v3-turbo`; Groq retires models, so check its model list when changing them. The
model gets a single `plan` tool whose argument is a list of actions (`add_meal`,
`add_appointment`, `set_note`, `show_day`, `undo`), because gpt-oss on Groq returns only one tool
call per reply. It must either call `plan` or ask one question. The prompt is short and asks for
replies in the household language.

The free tier's per-minute token limit belongs to the Groq account, so other apps using the same
account share it. A rate-limited request waits and retries once when Groq asks for 10 seconds or
less; otherwise the parent gets the rate-limit reply (FR-011).

### Configuration

| Variable                                   | Meaning                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `TELEGRAM_BOT_TOKEN`                       | Token from @BotFather                                                                            |
| `TELEGRAM_ALLOWED_USERS`                   | Comma-separated Telegram user ids                                                                |
| `MARPLANNER_URL`                           | Default `http://marplanner:3000`                                                                 |
| `MP_BOOTSTRAP_KEY`                         | The server's bootstrap key, used once to obtain the device key                                   |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | OpenAI-compatible chat endpoint (default: Groq)                                                  |
| `STT_BASE_URL`, `STT_API_KEY`, `STT_MODEL` | Speech-to-text endpoint; defaults to the `LLM_*` values and Whisper                              |
| `PRINTER_URL`                              | IPP address of the A4 printer, e.g. `ipp://192.168.1.50:631/ipp/print`; unset sends PDFs instead |
| `MORNING_SUMMARY_TIME`                     | Household time (HH:MM) of the morning summary; unset turns it off                                |

Secrets live in `infra/docker/.env.local`, never in the repository.

### Running it

1. Create the bot with @BotFather and copy its token; get each parent's numeric Telegram id (for
   example from @userinfobot); create a key at console.groq.com.
2. Add `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_USERS` and `LLM_API_KEY` to
   `infra/docker/.env.local` (see `infra/docker/.env.example`).
3. Start it with the other compose files plus `-f infra/docker/telegram/compose.telegram.yaml`.
   On its first request it provisions itself; Admin → Access keys then lists `Telegram bot`.
4. Each parent opens the bot in Telegram and sends `/start`.

Tests: `npm test` inside `integrations/telegram-bot/` (Node's test runner, with in-memory fakes
for Marplanner and Telegram).

## Security and privacy

- The device key has full household trust (`*`, ADR-058). Anyone who controls the container, or
  a listed Telegram account, can make any change the API allows. The bot only exposes its own
  actions (quick changes, day view, undo, and viewing, regenerating and printing briefings), and
  the key can be revoked with the `devices` CLI.
- Message text and voice notes pass through Telegram (bot chats are not end-to-end encrypted)
  and the model provider. The model provider sees what the parent wrote and the members' first
  names, and nothing else from the household (FR-005).
- Briefing images (names, agenda, notes as they print) also pass through Telegram when a parent
  views them. They are never sent to the model provider.
- The printer is reached over plain IPP on the home network, without authentication; the job
  name (member and date) shows on the printer's queue. A container cannot resolve `.local`
  names, so `PRINTER_URL` uses the printer's IP, which should be reserved in the router.
- Telegram user ids are checked on every update, not only at the start of a conversation.

## Out of scope

- Group chats, and children using the bot.
- Changing the weekly meal plan, recurring events, reminders or chores.
- Editing or deleting events other than the bot's own last batch.
- Messages sent by the bot on its own other than the morning summary (alerts, reminders).
- Thermal printing from the bot: it prints on A4 only. Marplanner's automatic print trigger
  is unchanged.

## Edge Cases

- A name that matches two members, or none: the bot asks which member.
- "Mañana" sent just after midnight means the household's next calendar day, computed in the
  household timezone, not the container's.
- A meal "as well" in a slot that has no planned meal is saved like any other meal.
- A second message arrives while the first is still being processed: messages from one user are
  handled one at a time, in order.
- The bot restarts between a change and its undo: the batch is read back from the volume.
- The bootstrap key changes: the stored cookie keeps working until its device key is revoked;
  after a 401 the bot provisions again with the new key.

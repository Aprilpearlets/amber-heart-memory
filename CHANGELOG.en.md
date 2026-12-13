# Changelog

English | [中文](CHANGELOG.md)

What changed in each version. To upgrade, see [Upgrading](README.en.md#upgrading) in the README: run `git pull` in the install directory, then `./install.sh`; configuration and data are kept.

## v0.8.0 · 2026-12-12

- **Recall sentinel (switch it on or off yourself)**: before looking for memories, it reads the last two rounds of the conversation and fills in what your message leaves out, then searches with that. Even a short reply like “Never mind, she doesn't drink it anyway” can now find the right memories.
  - Off by default. Turn it on in “Settings → Optional features”, then pick a sentinel model in “Model configuration → Background models”. Each chat round makes one extra call to that model.
  - You can fill in a nickname list, matching nicknames and shorthand to the person or thing they mean.
  - Which models work well is in the memory manual. The chat history page shows the sentence actually used to search for memories each round.
- **Add a memory from chat**: tick a few rounds on the history page to have a memory card written for them right away, outside the daily limit.
- **Export memories**: one-click export to Markdown (which can be imported back) or JSON.
- **Jump to a date in chat history**: the calendar button at the top right of the history page picks a day and jumps straight to that day's chat, and you can keep scrolling either way from there.
- **Topic summaries**
  - If recall hits only one card inside a summary, that original card is used; only when several are hit does the summary step in, with the two most relevant original cards attached. At most two summaries per round.
  - Fix: previously, if any topic had more than 30 cards in a month, no topic got summarized at all. Oversized months are now split by time into several summaries of at most 30 cards each. Summaries that never appeared because of this are filled in automatically after upgrading.
  - The health topic is now written as a brief medical history.
  - When a summary fails, the overview says why; after fixing it you can tap “Retry” right away instead of waiting a month.
- **Import**
  - Failed items now say why, with a “Go to model configuration” link when it is something you can fix.
  - Configuration problems such as a wrong key or no balance pause the import the first time they appear; fix them and continue. The import also pauses if the first 3 files all fail for the same reason.
  - Fixed Kelivo backups (ZIP64 format) failing to import.
- **Recall**
  - The graph starting-point threshold is now calibrated per embedding model. With Gemini Embedding 2 it previously had no effect.
  - The standard for the AI marking which memories it used is looser: if it drew on a memory, that counts.
  - The total recall time limit goes from 8 to 25 seconds.
- **Original chat messages, same-day summaries and diaries** are kept indefinitely by default. In **Settings → Memories → Retention**, choose 30 days, 90 days or 1 year for each. Upgrading changes the old 30-day chat retention to indefinite and preserves other values. Summaries and diaries start with indefinite retention. Previously deleted records can't be recovered.
- The switches in Settings now live on one page, “Settings → Optional features”: auto approval, recall sentinel and period tracking, shown as slide switches. Nicknames for the sentinel are filled in from the recall sentinel row.
- The getting-started guide now includes writing the persona. Notices use small dots instead of whole red paragraphs, and many messages are written in plainer words.

After upgrading, old default values in your configuration (the 8-second recall limit) are updated automatically; nothing to change by hand.

## v0.7.0 · 2026-11-29

- Models are now configured in the admin page, with no `.env` editing and no restart. “Settings → Model configuration” has three tabs:
  - **Providers**: add several providers (official ones or third-party relays, as long as they speak the OpenAI format), test the connection, change the key and pick a default provider. Keys are stored encrypted and only their last four characters are shown. A trailing `/chat/completions` in the address is removed automatically.
  - **Chat models**: fetch each provider's model list and tick the ones you want, or type a model name. This is the list your chat app sees when it fetches models, named “provider/model”, and each chat is forwarded to that provider. Model names without a provider prefix still go to the default provider, so chat apps you already connected keep working unchanged.
  - **Background models**: summaries, diary, memory cards (card extraction and topic summaries), bookmark tidying, usage check, image description, keyword extraction and second-stage rerank each get a dropdown for provider and model, effective immediately. Backup models for summaries, diary and image description can sit on another provider.
- On upgrade, the providers and per-job models in `.env` move into the admin page, which is the source of truth from then on; after upgrading, `./install.sh` lists the `.env` variables that no longer take effect and can be deleted. Embedding, first-stage rerank and same-day summary timing are still configured in `.env`.
- When a recall step keeps failing for a reason you can fix (no model configured, wrong key, out of balance, wrong model name or address), the overview shows a reminder and the job is marked with a red dot in model configuration; an occasional timeout does not trigger it.
- In chat records, turns where recall didn't find everything now say which step failed and why, followed by a link to model configuration.
- The Settings home is grouped into “Connection / You two / Memory”; “User guide” is renamed “Memory handbook” (记忆说明书). The overview's getting-started card has a “change models” entry.
- Dialogs are more compact.
- The README notes that image description needs a model that can read images itself.

## v0.6.1 · 2026-11-28

- Redesigned Settings: anniversary, participants, access key, MCP connection, persona, import, auto-approval, memory bookmarks and user guide each get one row and open on their own page. The old "How memory works" is replaced by a fuller user guide, organized by topic: what each kind of memory is, where it comes from and when your companion sees it.
- The "Recall" page is renamed "Chat records". Under each reply it shows summary progress (Summary: x/28 messages): a check mark once summarized, a red exclamation mark on failure that you can tap to regenerate, and a divider above the part already folded into a summary. Each turn also shows token usage and cache hits.
- Instant summaries can be edited by hand.
- Instant summaries now note exact times only at key moments (meals, going to sleep and waking up, feeling unwell and taking medicine, agreed times) instead of timestamping every line.
- Claude models get cache breakpoints automatically, so repeated parts are billed at the cache rate (where the platform supports it, e.g. OpenRouter).
- Fixed: after a memory tool call, the following turns almost never hit the cache.
- Past tool records now go into a 【系统记录】 (system record) prefix on the next user message, so models no longer imitate them by writing fake tool calls in their replies; when a tool result can't be parsed, the record still shows what was called.
- Fixed: after changing configuration, review drafts and imports got stuck; failed import cards could not be retried.
- Fixed: interrupting a tool call and sending a new message left the turn stuck in "waiting for tools"; it now ends on its own and can be deleted.
- Temporary 502/503/504 errors from the upstream during import are retried after a pause instead of failing the whole batch.
- Fixed: on a plain http address (no HTTPS), the add and copy buttons in the admin page did nothing; editing core memory and bookmarks made the page jump.
- DeepSeek and Operit imports no longer check the export format version, so files exported by newer app versions import too.
- Fixed: upgrading after restoring a database backup failed with an installation structure mismatch.
- The Operit connection guide adds a step: turn on "Disable user.md".
- Saving participants now shows "Saved ✓".
- The README now says Windows and Mac must install with Docker Desktop.
- Update notices no longer depend on the version number; the author decides which releases are announced. Takes effect once you have upgraded to this version.
- The overview no longer shows the "Recall records: x timed out · x failed · x degraded" line. On the Chat records page each turn's recall status is worded more plainly, and a timed-out turn that still found some memories no longer says nothing was injected.
- Fixed: when running directly on Chinese-language Windows without Docker, recall's keyword cleanup failed with an encoding error on every turn.
- When recall's final memory selection fails, the specific reason (e.g. model not configured, wrong key, timeout) is now recorded for troubleshooting.

## v0.6.0 · 2026-11-22

- New Operit import for both chat history and the memory library. Chats are grouped by character card for selection and use the reply version you picked in Operit; thinking and tool-call content is skipped, and images and files show as placeholder text. Only plain-text memory entries are imported, and they start unticked in the preview. Upload one JSON, both JSON files together, or a ZIP. See the [import guide](docs/import/operit.en.md).
- Chat turns can now be deleted: tap "Delete" in the top right, tick the rounds and confirm. Your companion no longer sees deleted rounds, and affected instant summaries are rewritten from the remaining chat. Memory cards or diary entries already made from them are not removed; check Review or Memories for those. You can keep chatting in your app afterwards as usual.
- Operit's background requests are no longer stored as chat: its own memory extraction and categorization, conversation summaries, MCP toolkit descriptions, translation and AI character-card generation are forwarded untouched, without memory and without being recorded. Before, if Operit's "auto-save memory" was left on, these requests ended up in the context of every later round.
- The connection guides and memory explanation now say that starting a new chat in your app does not clear the chats Amber Heart has stored; your companion still remembers what you talked about recently.
- Kelivo memory import dates: manually added and merged entries are now dated "unspecified" instead of using their creation date as the date things happened.
- Fix: with "Remember this device" ticked, opening the admin site from a home-screen icon or another app still asked for the password every time. Log in once more after upgrading.

## v0.5.0 · 2026-11-22

- New-version notice: when a feature release comes out, opening the admin overview pops up its release notes once, and a "New version" button stays in the top-right corner until you upgrade. Small fixes aren't announced. If the server can't reach GitHub nothing is shown; set `MEMORY_UPDATE_CHECK=false` in `.env` to turn the check off. The bottom of the Settings page shows the current version.
- New connection guides for Kelivo and Operit under "Settings → Access keys", written step by step against the real app screens, with your address and key already filled in for copying; also available [as documents](docs/connect/kelivo.en.md).
- New memory explanation: paged cards explaining what core memory, memory bookmarks, diaries, instant summaries and memory cards are, where each comes from and when the companion sees it. It pops up once the first time you open the admin web app and can be reopened from the bottom of the Settings page.
- The persona box now says that anything entered there replaces the chat app's system prompt (including character cards and lorebooks), and this one wins if both are filled.
- Fix: with Operit's "OpenAI Generic" provider and a DeepSeek chat model in thinking mode, any memory tool call failed with 400. Amber Heart now restores the thinking content Operit doesn't send back (kept briefly in memory only, never stored in the database).
- Operit's automatic title requests are no longer recorded as chat, same as Kelivo's.
- The background-jobs status on the overview now shows the daily time when the previous day's chats are processed.
- Daily extraction now gives the persona to the model as background, to help it understand the people and relationships in the chat; things already mentioned in the persona or core memory are still extracted as cards when the chat brings something new worth keeping.

## v0.4.1 · 2026-11-20

- Chat apps resend the whole conversation each time. Amber Heart never used those older messages, and now no longer checks their content types either, so a video or file in an old message no longer makes the whole request fail. If the current turn contains an unsupported content type, the error names that type.
- The import description in Settings no longer lists every source.

## v0.4.0 · 2026-11-20

- New: hook integration. If you run your own frontend and backend, you can keep your own context assembly and use Amber Heart only for memory: fetch core memory, memory bookmarks, recent diaries and instant summaries at session start, fetch recalled cards before each model call, and send the finished turn back to be recorded, after which card extraction, diaries and summaries run as usual. Regenerating a turn replaces the previous reply; your own frontend can also attach images. See the [hook guide](docs/hooks.en.md).
- Claude Code can connect directly by pasting a snippet into its settings, whether you use it on your computer or behind your own frontend with `claude -p`.
- Hook integration requires the nightly receipt judge role; without it, automatic archiving pauses.

## v0.3.3 · 2026-11-20

- Fix: a single piece of text that looked like a password, key, ID or card number (for example a pasted `sk-` API key, or a long order number) made the whole import fail with `credential_content_blocked`, and could make a whole day's card extraction fail. Imports and extraction no longer run this check, so chat history imports as usual.

## v0.3.2 · 2026-11-19

- When importing memories you organized yourself, the date no longer has to be an exact day: write `## 2025-03` or `## 2025` if you only remember the month or the year, or `## 未注明` ("not given") if you don't remember. Cards keep the date as written, never filled in to a day or replaced by the import date; when filtering by date, a month or year counts as the whole period. See the [memory file import guide](docs/import/memory-file.en.md).

## v0.3.1 · 2026-11-19

- The "Period" (月经周期) section of memory bookmarks can be turned off (Settings → Memory bookmarks). When off, the section is hidden, left out of chats and secretary tidying, and removed from the AI's bookmark tool; anything already saved is kept and comes back when you turn it on again.
- Added this changelog.

## v0.3.0 · 2026-11-18

- Import chat history from DeepSeek's official export (format version 3). Only the selected branch of each conversation is imported; account data, reasoning, search steps and attachments are skipped.
- Every import source accepts the whole export ZIP. The browser picks out the chat data and uploads only that, so images and account files stay on the device.
- Completed imports fold into "Import history". Unconfirmed imports can be discarded, and paused imports can be finished while keeping the cards already made.
- "Daddy" is no longer a reserved address term in the lover template, so new spaces can use it as an alias.
- The README's import section now only lists the sources with a link to each import guide; the steps moved to `docs/import/`.

## v0.2.0 · 2026-11-18

- Import chats and memory entries from Kelivo backups, grouped by assistant so only the chosen assistants are imported.
- Card extraction no longer fails when a quoted line differs slightly from the source text (e.g. a dropped line break). This used to affect the nightly extraction as well as all imports.
- Cards from the same day are structured concurrently, and database connections are released while waiting for the model.
- Import progress shows how many cards have been structured.
- Admin page: aliases are optional; the getting-started card returns after a reinstall.

## v0.1.1 · 2026-11-17

- The code in `memory_core` and `memory_web` is organized into subpackages by function. No behavior changes.
- The README now describes the repository layout.

## v0.1.0 · 2026-11-17

- First public release.

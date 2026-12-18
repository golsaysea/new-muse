# Main process — rules

## Muse continuation
- A video made on the channel keeps a `gw:` Muse source owned by its account (owner mark `gw:<accountId>`, no page identity), and each extend step runs only on the path that made its source (`extendSource` → `muse.extend.http` / `muse.extend`) after the session history proves the source is its newest video; that path rule is one shared function (`museExtendPathReason`) used by the Library button, the Extend sheet, the API view and the start check, because neither path can address the other's conversation and the channel has no page identity to compare.
- An HTTP extend result is the one new MP4 of the turn after dropping the source locator, earlier-turn files and byte copies of the source, because Muse re-attaches the unchanged source next to the cumulative video (live 03/11).
- Muse continuation is disabled until its main-only output locator, ordered turn attribution and live app PoC pass; blob URLs and guessed attachment attributes are not durable source IDs.
- Muse source extraction reads message-bound presentation metadata and a validated workspace locator, not playback URLs; version-sensitive page internals fail closed when absent because reload can replace blobs without replacing source files.
- New Muse source ownership requires a freshly verified execution identity, never a cached identity after an unavailable check; unresolved sends retain their conversation reservation to prevent duplicate continuation.
- Agents address a Muse conversation only by an app-issued opaque handle resolved to its saved current head; ownership is checked on that head's asset, unknown and foreign handles get the same 404, and Muse thread IDs and locators never leave the main process.
- "Auto" assignment puts accounts whose channel is degraded/down last for HTTP work, and a fresh send waits at most `PRE_SEND_CONNECT_BUDGET_MS` for the channel before going back to the queue unsent, because the wake + reconnect ladder can take many minutes while healthy accounts sit idle.
- A run moves its job out of `queued` synchronously, before any await, and the scheduler skips jobs with a live run, because a job still queued during an async pre-check gets leased to a second account and sent twice.
- A proxy change holds an exclusive `proxy` lease for its whole wait and, after the 60 s wait, while the user is asked “Dừng chờ” (lapsing after 2 minutes); it then drops the direct channel, because nothing may be sent between the old and new proxy and the channel socket was opened through the old one.

## Sending
- Remembered-account re-login consumes one attempt before dispatch, holds an abortable check lease and verifies the session before ready; manual login, takeover, removal or shutdown invalidate it, because navigation can lose a click reply and a late recovery must never control a user's page.
- One account's sends are spaced by a turn (`ExecutionManager.paced` → `SendTurn`) that the sender ends at the moment it hands the message over (`sent()`), or gives back unsent (`cancel()`), on the channel and on the page path alike, because a gap measured between the ends of two waits shrank by whatever the first sender still did before sending (weekly audit 16/11, public issue #12).

## Muse quota
- The account's stored Usage snapshot (weekly part + additional part, read time, failure count, block source) is the only quota truth: reads run under the account's `quota` lease, never during a page (UI/Vibes) turn but alongside live HTTP turns, reasons (b)(c) at most once per 10 minutes, a failed read keeps the previous numbers, and status/REST/MCP only display it, because a read from any other path could race a send or fake fresh numbers while concurrent HTTP turns would otherwise starve or flood reads.
- Quota changes the order of "auto" Muse assignment and may block an account only when the snapshot says nothing is left; an unread or unreadable part never blocks, and a limit Muse reported is lifted only by its time, because the provider's own refusal stays the safety net.
- "Sent since the last read" is counted from stored jobs (`submit_intent_at` after `readAt`, indexed), never kept in memory, so restarts do not reset the read schedule.

## Windows UI
- Notification IDs are at most 16 alphanumeric characters and stay referenced until clicked or closed, because Electron uses the ID as toast tag and Windows Server 2016 rejects longer tags.
- Notification clicks route through a validated route in the toast launch argument via Electron's toast COM activator (fixed CLSID on the Start Menu link, presenter created at startup), because Action Center or post-restart clicks have no live Notification object.
- Toasts never cover an open overlay's controls: overlays register (modal or side panel), the toast stack moves beneath a modal's scrim or away from a side panel, and only the top focus trap owns Tab.

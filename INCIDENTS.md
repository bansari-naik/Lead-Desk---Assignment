# Lead Desk incidents

## 1. Daily summary used the host's timezone

I traced the scheduler route to the SQL date filter and ran a summary with a fixed 9 AM IST clock and a Honolulu host timezone. The code calculated yesterday's date in IST, then parsed the start of that date in the host's timezone. The end already used an explicit IST offset. The test showed a valid lead at the start of yesterday disappearing from the summary. The reported late-night omission itself did not reproduce locally. A lead just before IST midnight was included in the old query in this test, and a lead at or after midnight belongs to the following day's summary under the README's schedule.

Both boundaries now come from the same IST day calculation. The query includes the start of yesterday and excludes the start of today. The regression checks the millisecond before and at each boundary on a host outside IST.

## 2. The dashboard counter lived in each API instance

`/api/stats` read a variable initialized to zero when Express started. Only enquiries handled by that instance incremented it, and the midnight reset ran only on writes. Lambda can route consecutive polls to different instances and start a fresh instance at any time.

The dashboard now counts persisted leads within the current IST day using an indexed timestamp range. A test starts two app instances over the same data and checks that both return the stored count and roll over at midnight without a write.

## 3. The leads list made queries for each row

I counted prepared statements on a request for 301 leads. The handler issued 304 statements, including the user lookup, the list query, one note count per lead, and a separate lookup for the assigned owner. The roughly 10 ms round trip in the production notes accounts for several seconds at that query count.

The list query now joins owners and counts notes using an index on `notes.lead_id` in the same SQL statement. The regression requires two statements including the user lookup and checks owner names, missing owners, and note counts.

## 4. Managers inherited admin scope

The role policy gave managers access to their own team's leads, but its implementation returned the same unrestricted filter for managers and admins. I checked the detail and note routes and found that both looked up leads by ID alone.

Managers now use a team filter, and all three routes apply the same role policy. Direct requests for inaccessible leads return 404. The regression exercises list, detail, and note writes for admins, managers, and members, including access to unassigned leads and denial of cross-team access.

## 5. Migration 003 skipped the notes that needed backfilling

I applied migrations 001 and 002, added a note, then applied 003. The new `content` column started as NULL, but 003 copied `body` only where `content IS NOT NULL`. The detail endpoint read that NULL value and rendered an empty note. The seed script also wrote only `body` after applying migrations.

Migration 004 copies `body` into NULL content on databases that already ran 003. The seed script now writes both fields, as the note endpoint already did. The upgrade test verifies the stored backfill, checks that existing formatted content survives, and reads both notes through the API.

## 6. Retries created a new lead and thank-you each time

The React form already reuses its submission ID until success. The API stored that ID without enforcing uniqueness and sent the thank-you before inserting the lead. Two requests carrying the same ID therefore both succeeded as new submissions.

Migration 006 makes submission IDs unique. For historical collisions it preserves every lead and keeps the ID on the earliest inserted row, which becomes the retry target. The API inserts the lead and queues its thank-you in one SQLite transaction. A retry receives the original lead ID, and submissions without an ID still work independently. The regression posts the same ID concurrently through two API instances with separate connections, retries after success, and verifies that a different ID creates its own lead and outbox entry.

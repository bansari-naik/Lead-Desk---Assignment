# Lead Desk AI prompt reconstruction

This file contains retrospective example prompts written after the implementation. They describe the engineering work and are not an unedited record of the conversation.

## 1. Establish a baseline

> Read the README, production notes, migration history, and existing tests. Trace each report from its user-facing entry point through the API and SQLite. Write a regression test for each failure and run them against the current implementation before changing the app. Record the actual failure you observe and flag any part of a report the local environment cannot reproduce.

## 2. Investigate the digest and dashboard

> Verify which business date the 9 AM IST digest should cover. Freeze the clock and test both midnight boundaries with the host set to a different timezone. Review how multiple Lambda instances and cold starts affect the dashboard count. Derive the count from persisted timestamps and use the same IST day-boundary logic for both features.

## 3. Measure list query volume

> Instrument the lead-list request with a few hundred leads and count database statements. Replace per-row lookups with a single list query that preserves the response fields, sorting, owner names, and note counts. Use the query count as the regression assertion so it is independent of machine speed.

## 4. Verify the role policy across routes

> Compare the documented admin, manager, and member rules with the list, detail, and note-write endpoints. Apply one scope policy across those routes. Test each role against permitted and out-of-scope records, including direct requests by lead ID.

## 5. Reproduce the notes upgrade

> Create a note under the old schema, apply the same migrations production already ran, and inspect both the stored value and the API response. Add a forward migration that restores missing content while preserving populated values. Check that the seed path writes usable notes too.

## 6. Make enquiry retries idempotent

> Trace how the form generates and reuses submission IDs. Send concurrent requests with the same ID through separate API instances, then retry after success. Enforce uniqueness in SQLite and commit the lead and its thank-you outbox entry together. Preserve historical lead rows during the upgrade and keep independent submissions working.

## 7. Verify and document the changes

> Rerun the full suite, seed a fresh database, and build the frontend. In `INCIDENTS.md`, explain the evidence, root cause, fix, and regression coverage for each report. Distinguish locally reproduced behavior from production observations that could not be verified.

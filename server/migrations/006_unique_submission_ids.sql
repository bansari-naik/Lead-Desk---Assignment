-- Keep the oldest lead as the retry target and retain all historical rows.
UPDATE leads
SET submission_id = NULL
WHERE submission_id IS NOT NULL
  AND id NOT IN (
    SELECT MIN(id) FROM leads WHERE submission_id IS NOT NULL GROUP BY submission_id
  );

CREATE UNIQUE INDEX leads_submission_id_idx ON leads (submission_id);

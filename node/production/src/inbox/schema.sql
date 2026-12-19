-- Version 1 is additive and safe to run repeatedly. Use a dedicated database.
CREATE TABLE IF NOT EXISTS oya_inbox_targets (
    target text PRIMARY KEY,
    execution jsonb NOT NULL,
    schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version = 1)
);
CREATE TABLE IF NOT EXISTS oya_inbox_jobs (
    target text NOT NULL REFERENCES oya_inbox_targets(target),
    request_id uuid NOT NULL,
    payload jsonb NOT NULL,
    payload_hash text NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','published','logged','failed','expired')),
    attempts integer NOT NULL DEFAULT 0,
    lease uuid,
    lease_until timestamptz,
    cid text,
    transaction_data jsonb,
    result jsonb,
    last_error text,
    PRIMARY KEY (target, request_id)
);
CREATE INDEX IF NOT EXISTS oya_inbox_pending ON oya_inbox_jobs(target, status, created_at);
-- Processing includes retries and unresolved Ledger transactions. Never skip this head of line.
CREATE UNIQUE INDEX IF NOT EXISTS oya_inbox_single_active ON oya_inbox_jobs(target) WHERE status = 'processing';

-- A job can start and finish while the report writer is pricing a transaction.
ALTER TABLE oya_inbox_targets ADD COLUMN IF NOT EXISTS claim_revision bigint NOT NULL DEFAULT 0;

-- A report occupies the same target's transaction writer until its result is durable.
CREATE TABLE IF NOT EXISTS oya_mycelium_reports (
    target text NOT NULL REFERENCES oya_inbox_targets(target),
    day date NOT NULL,
    reservation_id bigint GENERATED ALWAYS AS IDENTITY,
    cid text NOT NULL,
    transaction_data jsonb,
    result jsonb,
    PRIMARY KEY (target, day),
    CHECK (result IS NULL OR transaction_data IS NOT NULL)
);
-- An unsequenced prototype table must not be silently adopted on restore.
CREATE UNIQUE INDEX IF NOT EXISTS oya_mycelium_report_order ON oya_mycelium_reports(target, reservation_id);
CREATE UNIQUE INDEX IF NOT EXISTS oya_mycelium_one_pending ON oya_mycelium_reports(target) WHERE result IS NULL;

-- All supported claimers take the target-row lock. Check at lease assignment so
-- an older inbox sharing this database cannot skip the outstanding report.
CREATE OR REPLACE FUNCTION oya_fence_report_writer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM oya_mycelium_reports WHERE target=NEW.target AND result IS NULL) THEN
        RETURN NULL;
    END IF;
    UPDATE oya_inbox_targets SET claim_revision=claim_revision+1
        WHERE target=NEW.target AND execution->>'mode'='ledger';
    RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER oya_fence_report_writer BEFORE UPDATE OF lease ON oya_inbox_jobs
    FOR EACH ROW WHEN (NEW.lease IS NOT NULL AND NEW.lease IS DISTINCT FROM OLD.lease)
    EXECUTE FUNCTION oya_fence_report_writer();

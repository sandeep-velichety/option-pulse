-- Migration 004 (signal_inbox + expert_roster + expert_signals provenance/kind) as plain SQL,
-- for the Supabase SQL editor. Safe to re-run.
-- Run as the postgres super-user. (This database has no pgmigrations table, so do not use `npm run migrate`.)
--
-- Prerequisite: apply_003_expert_signals.sql first. The expert_signals ALTERs below are guarded,
-- so running this before 003 will silently skip them -- re-run this file after 003.

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'inbox_role')
      THEN CREATE ROLE inbox_role NOLOGIN; END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS signal_inbox (
      message_id      TEXT          PRIMARY KEY,
      channel_id      TEXT          NOT NULL,
      channel_name    TEXT,
      author          TEXT,
      posted_at       TIMESTAMPTZ,
      content         TEXT          NOT NULL,
      reply_to        TEXT,
      has_attachment  BOOLEAN       NOT NULL DEFAULT false,
      received_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
      processed_at    TIMESTAMPTZ,
      extract_note    TEXT
    );

    CREATE INDEX IF NOT EXISTS signal_inbox_unprocessed
      ON signal_inbox (received_at) WHERE processed_at IS NULL;
    CREATE INDEX IF NOT EXISTS signal_inbox_channel
      ON signal_inbox (channel_id, posted_at DESC);

    -- INSERT only, and no SELECT: the public service cannot read the inbox back.
    GRANT INSERT          ON signal_inbox TO inbox_role;
    GRANT SELECT, UPDATE  ON signal_inbox TO cp_role;
    GRANT SELECT          ON signal_inbox TO ops_role;

    -- Who counts as an expert, per sub-channel. Only these authors' messages are extracted;
    -- replies and chatter from other members of the channel are ignored.
    --
    -- Deliberate fallback: a channel with NO roster rows accepts every author in it, so capture
    -- works the day it is switched on. Add a row and the channel becomes a strict allowlist.
    -- The extension filters too; this table is the authority and needs no redeploy to change.
    CREATE TABLE IF NOT EXISTS expert_roster (
      channel_id   TEXT        NOT NULL,
      author       TEXT        NOT NULL,
      label        TEXT,
      active       BOOLEAN     NOT NULL DEFAULT true,
      added_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (channel_id, author)
    );
    GRANT SELECT ON expert_roster TO cp_role;
    GRANT SELECT ON expert_roster TO ops_role;
  

    DO $$
    BEGIN
      IF EXISTS (SELECT FROM pg_catalog.pg_tables WHERE tablename = 'expert_signals') THEN
        ALTER TABLE expert_signals ADD COLUMN IF NOT EXISTS channel_id        TEXT;
        ALTER TABLE expert_signals ADD COLUMN IF NOT EXISTS channel_name      TEXT;
        ALTER TABLE expert_signals ADD COLUMN IF NOT EXISTS source_message_id TEXT;
        -- entry / exit / trim / update. Existing rows are trade ideas, hence the 'entry' default.
        ALTER TABLE expert_signals ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'entry';
        BEGIN
          ALTER TABLE expert_signals
            ADD CONSTRAINT expert_signals_kind_chk
            CHECK (kind IN ('entry', 'exit', 'trim', 'update'));
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        -- Exit signals are looked up by ticker on a 1-minute loop while a position is open.
        CREATE INDEX IF NOT EXISTS expert_signals_exits
          ON expert_signals (underlying, posted_at DESC) WHERE kind IN ('exit', 'trim');
      END IF;
    END $$;
  

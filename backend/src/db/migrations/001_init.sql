-- Initial schema.
-- Every table that holds user content carries user_id, and every query filters on it.
-- Foreign keys cascade so deleting a user or a document removes everything derived from it.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Server-side sessions: the cookie holds a random token, the DB holds only its SHA-256 hash.
CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

-- A logical document ("Employee Handbook"). Its content lives in versions.
-- current_version_id points at the newest uploaded version. Retrieval only ever
-- reads chunks of that version, so a superseded version can never answer,
-- even while the new one is still processing.
CREATE TABLE documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title              text NOT NULL,
  current_version_id uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_user_idx ON documents(user_id);
CREATE UNIQUE INDEX documents_user_title_idx ON documents(user_id, lower(title));

CREATE TABLE document_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id     uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_number  int NOT NULL,
  filename        text NOT NULL,
  mime_type       text NOT NULL,
  size_bytes      bigint NOT NULL,
  sha256          text NOT NULL,
  storage_path    text,             -- NULL once the file has been purged (superseded or deleted)
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','processing','ready','failed','superseded')),
  progress        int NOT NULL DEFAULT 0,
  status_detail   text,
  page_count      int,
  chunk_count     int,
  warnings        jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- AI-generated overview, for documents the user didn't write themselves.
  summary         jsonb,
  attempts        int NOT NULL DEFAULT 0,
  locked_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz,
  UNIQUE (document_id, version_number)
);
CREATE INDEX versions_doc_idx ON document_versions(document_id);
CREATE INDEX versions_queue_idx ON document_versions(status, created_at) WHERE status IN ('queued','processing');

ALTER TABLE documents
  ADD CONSTRAINT documents_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES document_versions(id) ON DELETE SET NULL;

CREATE TABLE chunks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id   uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  chunk_index  int NOT NULL,
  page_start   int,
  page_end     int,
  section      text,
  kind         text NOT NULL DEFAULT 'text' CHECK (kind IN ('text','table')),
  content      text NOT NULL,
  embedding    vector(384) NOT NULL,
  tsv          tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(section,'') || ' ' || content)) STORED
);
-- Exact (non-approximate) vector search filtered by user. At per-user scale this is fast and,
-- unlike an HNSW index with a post-filter, never silently drops matches. See README.
CREATE INDEX chunks_user_version_idx ON chunks(user_id, version_id);
CREATE INDEX chunks_tsv_idx ON chunks USING gin(tsv);

CREATE TABLE conversations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       text NOT NULL DEFAULT 'New chat',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_user_idx ON conversations(user_id, updated_at DESC);

CREATE TABLE messages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role             text NOT NULL CHECK (role IN ('user','assistant')),
  content          text NOT NULL,
  -- grounded: answer has citations; not_found: the documents don't answer it;
  -- ungrounded: model answered without citing; redacted: a cited source was deleted.
  status           text NOT NULL DEFAULT 'grounded'
                   CHECK (status IN ('grounded','not_found','ungrounded','redacted','error')),
  scope_document_ids uuid[],
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conv_idx ON messages(conversation_id, created_at);

-- One row per numbered citation in an assistant message. Holds copied text from the
-- document, so it cascades away with the document. The message itself is redacted on delete.
CREATE TABLE citations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id   uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id   uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  number       int NOT NULL,
  document_title text NOT NULL,
  version_number int NOT NULL,
  page_start   int,
  page_end     int,
  quotes       jsonb NOT NULL DEFAULT '[]'::jsonb,
  chunk_text   text NOT NULL
);
CREATE INDEX citations_message_idx ON citations(message_id);
CREATE INDEX citations_document_idx ON citations(document_id);

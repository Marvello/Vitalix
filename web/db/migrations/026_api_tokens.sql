-- 026_api_tokens: personal access tokens for the read-only MCP endpoint (/mcp). Only the
-- sha256 of the token is stored; the plaintext is shown once at creation. Revoked rows are
-- kept (revoked_at) so the account page can show what was cut off.
CREATE TABLE api_tokens (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  token_hash text NOT NULL UNIQUE,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_tokens_user ON api_tokens (user_id);

-- 025_users_oidc_subject: Authentik sign-in binds to the IdP's stable (iss, sub), stored as
-- "<iss>#<sub>". The first verified-email match binds it; later logins match only by it, so
-- changing an email in Authentik can no longer take over another Vitalix account.
ALTER TABLE users ADD COLUMN IF NOT EXISTS oidc_subject text;
CREATE UNIQUE INDEX IF NOT EXISTS users_oidc_subject_key ON users (oidc_subject);

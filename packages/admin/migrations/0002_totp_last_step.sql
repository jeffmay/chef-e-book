-- The TOTP step each server user last logged in with, so a code works only once.
ALTER TABLE server_users ADD COLUMN totp_last_step bigint;

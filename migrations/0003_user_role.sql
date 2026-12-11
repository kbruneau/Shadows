-- Book of Shadows — migration 0003: user role.
-- Multi-user from the start: every personal-layer table is already keyed by
-- user_id and the API partitions every read/write by the Access identity.
-- This column simply records who is admin (Kyle, the first user) versus a
-- regular user, for future admin-only surfaces. Adding a user later needs
-- no schema change: allow their email in Cloudflare Access and the API
-- creates their users row (role 'user') on first sign-in.
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user';

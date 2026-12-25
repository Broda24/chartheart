# Chartheart deploy assets

This directory owns the deployment assets for the single-operator Chartheart
stack: Compose definitions, container build files, environment templates and
operational helpers.

The directory is a placeholder in the repository skeleton. Compose services
(`app`, `worker`, `postgres` and the optional `pinets-worker` profile) arrive
with the stack bootstrap ticket. Until then:

- Environment placeholders live in the root [`.env.example`](../.env.example).
- Never commit real `.env` files, TLS keys or secrets; they are ignored by
  `.gitignore`.
- Provider credentials are configured later through the server-side Secret
  Vault, not through Compose environment variables.

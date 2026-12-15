# Security

## Reporting a vulnerability

Do not open a public issue. Use **Report a vulnerability** in the
[Security tab](https://github.com/NachtTheFerret/nocode-platform/security) of the repository. Say
what you did, what happened, and which commit you tried. Never attach real keys or data.

Only the latest commit of `main` is supported.

## What to know before you host it

- The tool has no accounts. Whoever reaches its address can read and change every project. Put it
  behind a VPN or an access proxy.
- It runs the code of your projects (their checks, and their Dev environment). Each project runs as
  a system user of its own in the container, which separates projects from each other but is no
  sandbox for hostile code: only work on repositories you trust.
- Admin keys and repository tokens are encrypted in its database, and never shown again. The key
  that opens them is in `/data/secrets.json`: protect that volume and its backups.
- Set `ENVIRONMENT_ADDRESSES=public` on a server whose environments are all on the internet: the
  tool then refuses to call addresses of its own network.

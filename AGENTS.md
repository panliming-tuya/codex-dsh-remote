# Codex & DSH Remote

For setup, migration, or connectivity troubleshooting, read the [AI deployment runbook](docs/DEPLOYMENT.md) before changing the Mac, VPS, or Android device. Use the [Codex operations notes](docs/HANDOFF-codex-web.md) to check feature boundaries and which component needs updating.

- Confirm which entry points the user wants and identify the intended Mac, VPS, and Android device. Read the existing state and reuse working services.
- Read public defaults from `config.env` and machine overrides from `config.local.env`. Keep actual credentials, private Gist details, generated configs, and APKs on the intended hosts. Report results without printing secrets.
- Use the checked-in deployment scripts and verify each hop with the runbook's acceptance checks. State explicitly when a VPS or phone-side check could not run.
- Publish GitHub changes through the approved `gh` API and pull-request workflow. Keep `git push` disabled.

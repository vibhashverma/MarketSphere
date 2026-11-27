# Git workflow
- `main`: production-ready, protected (PR + 1 review + passing CI, no force-push). `develop`: integration branch.
- Feature branches `feat/<area>-<topic>`, `fix/...`, `docs/...` from `develop`; squash-merge via PR using the template.
- Commits: Conventional Commits (`feat(inventory): atomic reservation`).
- Migrations are append-only, reviewed via the PR checklist; never edit an applied migration.
- Release: PR `develop` → `main`, tag `vX.Y.Z`, production deploy needs manual approval (Phase 10).

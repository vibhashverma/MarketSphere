# TODO

## Done
- [x] P0 analysis · P1 init · P2 schema/auth/RBAC/audit · P3 backend modules · P5 reservation engine · P6 Python · P7 sandbox integrations · P4 frontend · P8 tests/security · P9 Docker files + local guide · P10 CI/CD files · P12 evidence · P13 report

## Needs the owner (blocked on external resources)
- [ ] Push to GitHub; set CODEOWNERS handle; enable branch protection (main/develop: PR + review + CI)
- [ ] Create `staging`/`production` environments (required reviewers) + SSH secrets; first CI run
- [ ] Build/run Docker stack on a machine with Docker; record evidence in `evidence/assessment-09-docker`
- [ ] Provision VM + domain → deploy; capture HTTPS/DNS/backup evidence (`evidence/assessment-14-deployment`)
- [ ] Record a short demo video (live demo script: docs/deployment/deployment.md §A + capstone tests)

## Backlog / hardening
- [ ] httpOnly-cookie sessions (BFF), MFA, password reset
- [ ] Carrier/payment reconciliation jobs, settlement clawbacks for settled-then-returned items
- [ ] Automated axe accessibility checks in Playwright
- [ ] Real provider adapters (payment/shipping/email/S3)

## Assessment checklist
01 ☑ 02 ☑ 03 ☑ 04 ☑ 05 ☑ 06 ☑ 07 ☑ 08 ☑(mock) 09 ◐(unverified) 10 ◐ 11 ◐(unverified) 12 ☑ 13 ☑ 14 ◐ 15 ☑ Capstone ☑

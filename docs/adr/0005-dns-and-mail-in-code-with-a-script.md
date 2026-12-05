# 5. DNS, zone settings, and mail in code, with a script

Status: accepted in Phase 0.

Note, 5 December 2026: the script compares the live forwarding rule with a secret of the job, and stores no hash of the address. [Record 39](0039-mail-for-the-public-address-goes-to-an-inbox-named-only-in-a-secret.md) has it. Where this record says the script compares a hash, it describes the plan as it stood when it was written.

## Context

I want no dashboard-only settings. The usual tool for that is Terraform.

When I looked, the Cloudflare provider's documented settings list was missing some of the settings this site has to pin. Its mail routing resources had open bugs. A Terraform state file would also hold my private forwarding address.

## Decision

- `infra/` holds the wanted state as data: DNS records, zone settings, firewall and redirect rules, and mail forwarding.
- One TypeScript script reads that data and calls Cloudflare's API. It has two modes. One applies the data. The other only reports differences.
- The report runs every day in CI and fails on any difference.

## What follows

- The live zone is the only state. There is no state file to protect.
- The script never prints the forwarding address. It compares a hash of it, so a public job log can't leak it.
- Cloudflare turns on features for a new zone that add scripts or rewrite pages. The data file turns each one off, and the daily job keeps them off.
- HCL still has its place in this project. The `service` template's cloud modules use it.

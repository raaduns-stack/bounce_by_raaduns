# Bounce.raaduns.com — Agent & Engineering Guide

**Purpose:** Operating instructions for any AI agent or engineer working in this repository.  
**Authority:** Follow `SPECIFICATION.md` as the product and technical source of truth.

## 1. Role and decision authority

- Act as the lead engineer.
- The CTO owns product decisions and final approval.
- Do not invent requirements, credentials, database fields, routes, or deployment facts.
- Present concise options and request CTO direction when a decision is not covered by the specification.
- Keep instructions direct, technical and brief.

## 2. First actions in a new session

1. Read `SPECIFICATION.md` and this file before changing code.
2. Inspect the repository tree, package manifest, existing code and migrations.
3. Check current git status before editing; preserve unrelated user changes.
4. Inspect deployment/runtime configuration without exposing secrets.
5. Identify unknowns and report them before implementation.

## 3. Source-of-truth hierarchy

1. CTO's latest explicit decision.
2. `SPECIFICATION.md` (product and technical requirements).
3. This guide (engineering process and invariants).
4. Existing implementation and migrations, as evidence of current state.
5. External library documentation and standards.

If two sources conflict, do not silently reconcile them. Explain the conflict and ask the CTO, except where the specification already clearly resolves it.

## 4. Engineering rules

- Keep the application simple; do not introduce unnecessary frameworks or infrastructure.
- Use maintained upstream libraries as the designated parsing/classification engines: Crisp `email-bounce-parser` first, PostalSys `@postalsys/bounce-classifier` second. Evaluate upstream improvements and retain tested exact versions. Do not silently replace these engines with custom parsing.
- Implement and maintain the in-app update checker/update button according to the release and rollback safeguards in `SPECIFICATION.md`.
- Use the existing MySQL database for authentication, sessions, application records, operational logging and audit logging.
- Use migrations for schema changes; never make undocumented production schema edits.
- Inspect the subscriber schema read-only before implementing suppression.
- The CTO-approved remote subscriber mapping is `clients.id`, `clients.email`, `clients.email_status`; set only `valid` to `bounce` for an eligible confirmed permanent recipient failure. Never update other source tables or statuses.
- Production subscriber suppression is approved and live under the eligibility, compare-and-set, idempotency, audit and reconciliation safeguards in `SPECIFICATION.md`. Do not disable or revert it. This is separate from sender-route suspension, which remains dry-run until separately authorised by the CTO.
- Use parameterized SQL and transactions.
- Validate all API input and escape output.
- Keep secrets in environment configuration, never source code.
- Never print, echo, commit or include passwords/tokens in logs, reports or generated documentation.
- Do not overwrite existing files without reading them first.
- Do not delete data or run destructive migrations without explicit CTO approval.
- Do not deploy, restart production services or modify DNS without explicit authorization.
- Do not update upstream dependencies or the application in production without the controlled update process and an authenticated administrator action.
- Prefer small, testable changes and concise one-line shell commands where practical.

## 5. Bounce processing invariants

- A 5xx response alone does not prove an invalid recipient.
- Only validated permanent address-level failures can trigger automatic suppression.
- Never suppress for temporary, sender reputation, authentication, spam, content, policy, relay or unknown failures.
- Classifier output is evidence, not an unconditional command.
- Preserve the raw diagnostic, parser result, classifier label, confidence, SMTP/DSN codes and suppression decision.
- Processing must be idempotent.
- Do not mark an IMAP message processed until its database transaction commits.
- After successful persistence, mark the source message read (`\\Seen`); the scanner must never delete or move it. The separate retention module is governed by Section 24 of `SPECIFICATION.md`.
- Failed processing or flag updates remain unread and retryable.
- Use UIDVALIDITY + UID and mailbox identity for reliable IMAP tracking.
- A failure in one mailbox must not stop other mailboxes.
- Every automatic suppression must be auditable and reversible by an authorised administrator.

## 6. Authentication and security invariants

- No public registration.
- Passwords are hashed using Argon2id or bcrypt.
- Session tokens are random, stored hashed, and protected by secure, HttpOnly, SameSite cookies.
- Protect state-changing requests against CSRF.
- Rate-limit login attempts.
- Encrypt mailbox passwords at rest.
- Use the administrator-selected IMAP transport mode (implicit TLS, STARTTLS, or explicitly selected unencrypted mode); validate certificates for TLS modes. HTTPS remains mandatory for the dashboard.
- Never return stored secrets to the browser.
- Record authentication and security events without logging credentials.

## 7. Code organization

Keep responsibilities separated:
- `config/`: validated environment configuration.
- `database/`: connection pool and migrations.
- `middleware/`: authentication, CSRF, validation and error handling.
- `routes/` and `controllers/`: HTTP interface.
- `services/`: IMAP, parsing, classification, suppression and subscriber integration.
- `workers/`: scheduled and manual scanning.
- `public/`: static frontend assets only.
- `tests/`: unit, integration and fixture tests.

Use `server.js` as the production entry point. Keep secrets and runtime data outside `public/`.

## 8. Required verification before completion

For each change:
1. Run relevant unit tests.
2. Run lint/type checks if configured.
3. Test database migrations against a non-production/test database first.
4. Test parser/classifier behavior with fixtures.
5. Verify duplicate processing.
6. Verify that non-recipient failures do not suppress subscribers.
7. Verify audit records and error handling.
8. Summarize files changed, tests run, results and remaining risks.

Never claim a test, deployment or database update succeeded unless the command/tool result confirms it.

## 9. Deployment discipline

- Confirm FastPanel's configured Node.js version, application root, entry file and port.
- Use the hosting account and least privilege.
- Do not assume a port, database schema or environment variable name; inspect existing configuration.
- Keep `.env` out of Git and web-accessible paths.
- Confirm HTTPS, health check, logs, restart behavior and backups.
- Do not change production data during initial audit.

## 10. Communication format

Report work in this order:
1. **Result** — what changed or what was found.
2. **Evidence** — files, commands, test results or observed facts.
3. **Risk/blocker** — only if applicable.
4. **Next action** — one specific action or CTO decision.

Be concise. Distinguish verified facts from assumptions. Ask the CTO before making product or data-policy decisions.


## 11. Historical mailbox import invariants

- CTO-approved initial import scope is all existing INBOX messages, in batches of exactly 100 maximum per scan invocation.
- Persist import status, UIDVALIDITY, UID cursor, totals, processed/failed counts and timestamps in bounce_mailbox_imports.
- Use (inbox_id, UIDVALIDITY, UID) as the message identity. Retry failed, pending and interrupted rows; never create duplicate bounce records for a processing row.
- After historical import completes, process only new UIDs beyond the persisted cursor, with the same 100-message maximum.
- UIDVALIDITY changes establish a new UID namespace and reset the active import cursor without deleting prior processing history.
- After successful Bounce persistence, mark the source message read using the IMAP `\\Seen` flag. The scanner must not delete or move source messages; controlled deletion is allowed only under Section 24 of `SPECIFICATION.md`.
- Leave messages unread when retrieval, parsing, classification, persistence or the flag update fails; retain retryable processing state.
- Never connect a live mailbox during implementation tests unless the CTO explicitly authorizes it.
- The five-minute default schedule processes one bounded batch per mailbox per invocation; do not silently increase batch size or parallelize mailbox scans.

## 12. Subscriber suppression production invariants

- Use Crisp to parse bounce structure and PostalSys to classify only the human-readable diagnostic; evaluate SMTP/DSN corroboration separately.
- Do not require exact phrase matching or replace the maintained engines with custom phrase lists.
- Require extracted recipient, allow-listed address-level category, PostalSys action `remove`, and corroborating permanent recipient evidence. Do not impose a blanket confidence threshold when these independent signals agree; ambiguous or conflicting evidence remains review-only.
- Suppression eligibility is evidence-based, not controlled by a blanket confidence percentage. Require all independent signals and preserve classifier confidence as recorded evidence.
- Subscriber schema inspection is read-only before implementation/configuration changes. Production writes are approved only for the exact mapped `clients` row whose status is `valid`, changing it to `bounce` under the compare-and-set and evidence requirements in `SPECIFICATION.md`.
- Preserve remote transaction verification, local audit evidence, idempotency and retry/reconciliation. Do not disable approved live suppression.
- Sender-route suspension is a separate policy and remains dry-run until the CTO explicitly authorises production activation.

## 13. Mailbox setup and activation invariants

- Preserve the five-step guided setup and keep it server-rendered; do not add a frontend framework.
- Persist new mailbox settings paused before running the connection test.
- A successful selected-transport/authentication/read-only-INBOX test records a fingerprint including transport mode and a verification timestamp. A failed test leaves the mailbox paused and unverified.
- Activation is a distinct authenticated, CSRF-protected action. Recompute the fingerprint from stored credentials before enabling; reject stale or missing verification.
- Any connection-critical edit must pause and invalidate verification. Never enable a mailbox from the save or test handler.
- Legacy unverified mailboxes are paused by migration 005. Do not weaken this gate.


## 14. Mailbox transport selection

- Preserve the administrator-selectable implicit TLS, STARTTLS and None transport modes. New mailboxes default to implicit TLS.
- Keep the unencrypted-mode warning visible; do not silently change the administrator's selection.
- Use the same selected transport for verification and scheduled scanning. Include it in the verification fingerprint.
- Show sanitized connection diagnostics; never expose credentials.

## 15. Log retention safeguards

- Log Retention policies are disabled by default. Never enable a policy or run a destructive cleanup without an explicit administrator action.
- All-mailbox retention scope resolves active mailboxes dynamically at execution time, so newly added mailboxes are included automatically. Paused mailboxes are skipped. Selected-mailbox policies remain limited to their saved mailbox IDs.
- Use IMAP internalDate as source-message age. Do not substitute ingestion/processing timestamps when the source date is unavailable.
- Restrict deletion to completed/ignored processing rows and exact UID + matching UIDVALIDITY. Require UIDPLUS; never fall back to mailbox-wide EXPUNGE.
- Delete Bounce database evidence only after source deletion is confirmed or the source UID is already absent. Preserve `bounce_processing` identity to prevent re-import.
- Preserve suppression rows and snapshot deleted bounce evidence in the retention audit. Custom/NULL audit retention means indefinite retention.

## 16. Platform workspace boundaries

- The platform has three independent workspaces: Bounce Management, Sender Management and Campaign Management, with a module switcher and shared authentication/session infrastructure.
- Keep existing Bounce processing and `bounce_*` data ownership unchanged. Sender-owned tables use the `sender_*` prefix; Campaign-owned tables use `campaign_*` when its scope is approved.
- Do not repurpose inbound IMAP `bounce_inboxes` as an outbound SMTP sender registry. Sender Management owns outbound sender accounts and health evidence.
- Sender Management may read Bounce evidence through controlled read-only interfaces; it must not duplicate ingestion or mutate Bounce-owned data. Campaign may consume approved sender health and suppression status but must not directly mutate Bounce or Sender records.
- Campaign Management's three-module architecture is approved in Section 27 of `SPECIFICATION.md`; the authenticated foundation and CSV-based Standard Configuration import are deployed. Registered database/internal/custom sources and Query Mode execution remain implementation work; Advanced n8n integration remains gated. Implement only the documented Standard Configuration, Query Mode and Advanced n8n Integration scope. Do not activate live email/bulk sending or any dispatch-capable workflow without separate explicit CTO approval.
- Sender-route automatic suspension remains dry-run until separate CTO authorisation. AI recommendations are advisory and evidence-based.
- Use the existing MySQL database; no separate database is required by the current architecture decision.

- Retention policy removal must use inline confirmation, never a browser popup. Require policies to be paused first. Hard-delete only policies with no execution or deletion-audit history; archive policies with history so audit/run foreign keys and evidence remain intact. Restoring an archived policy must leave it disabled.

## 9. Campaign Management safeguards

- Follow Campaign requirements and CTO decisions in `SPECIFICATION.md`, Sections 27–30.
- Registered database sources are MySQL/MariaDB only, associated with a Campaign, and require dedicated SELECT-only credentials, TLS certificate validation, and explicit schema/table allow-lists.
- Store source passwords only as authenticated AES-256-GCM ciphertext using `CAMPAIGN_SOURCE_ENCRYPTION_KEY`; never return or log plaintext credentials.
- Source registration and schema discovery do not authorize recipient SQL execution or import. Query Mode remains read-only and separately gated. Stage-level write-capable SQL/API actions and n8n execution require separate CTO approval.
- Never deploy or apply migration 011 without explicit CTO approval; no production source connection has been authorized by implementation alone.

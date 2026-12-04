# Bounce.raaduns.com — Product & Technical Specification

**Status:** Approved baseline  
**Owner:** CTO  
**Engineering owner:** Lead Engineer  
**Last updated:** 2026-12-04
**This document is the source of truth for product scope and technical decisions.**

## 1. Purpose

Bounce Management is the inbound bounce-monitoring and suppression workspace within the Bounce platform. It monitors registered bounce-receiving sources, identifies failed deliveries, parses and classifies bounce reports, records processing evidence, and updates the configured subscriber database for confirmed permanent recipient-address failures only. The platform has three independent workspaces: Bounce Management (inbound bounce processing), Sender Management (outbound sender configuration and health), and Campaign Management (campaign audience configuration, workflow orchestration and separately gated execution). Campaign Management's approved three-module scope and safeguards are defined in Section 27. These workspaces share application authentication and the MySQL database infrastructure but keep their data and responsibilities logically separated. The existing Bounce processing implementation remains protected from Sender and Campaign changes.

## 2. Approved technology and maintained engines

| Component | Approved technology | Responsibility |
|---|---|---|
| Web server/API | Node.js + Express | Dashboard and authenticated API |
| Mail access | ImapFlow | Read multiple bounce inboxes |
| MIME parsing | MailParser | Extract text and delivery-status parts |
| Primary bounce parser | `crisp-oss/email-bounce-parser` (`email-bounce-parser`) | Extract recipient, SMTP basic/enhanced codes and diagnostics |
| Diagnostic classifier | `postalsys/bounce-classifier` (`@postalsys/bounce-classifier`) | Classify diagnostic text and recommend action |
| Application database | MySQL `bounce_raadu` | Admin, inbox configuration, processing state, bounce records, audit and settings |
| Scheduler | `node-cron` | Automatic mailbox scans |
| UI | Server-rendered responsive dashboard | Monitoring and administration |
| Hosting | FastPanel, `bounce.raaduns.com` | Production runtime |

### Maintained-library selection and evaluation

- Use Crisp as the designated primary bounce parser and PostalSys as the designated diagnostic classifier. Do not replace them with custom regex-only parsing or hand-built classifier rules as the primary engines.
- Crisp parses text bodies (not raw HTML); MailParser must supply plain text and relevant DSN parts. PostalSys classifies the human-readable diagnostic string and does not replace MIME/DSN parsing. Combine their outputs with structured DSN evidence before policy decisions.
- Evaluate releases, Node compatibility, API changes, test coverage, licences, changelogs, security advisories and maintainer activity before adopting updates. Keep package versions locked and tested; upstream changes are not applied blindly.
- `cfortune/PHP-Bounce-Handler` is retained as a reference/alternative only. It is a legacy PHP implementation and is not part of the production Node.js runtime unless the CTO explicitly changes the architecture.
- Upstream repositories: https://github.com/crisp-oss/email-bounce-parser ; https://github.com/postalsys/bounce-classifier ; https://github.com/cfortune/PHP-Bounce-Handler .

### Upstream status snapshot (checked 2026-12-02)

- Crisp `email-bounce-parser` upstream package version: `2.0.0`; declared Node engine `>=22.0.0`. Its changelog records linear-time native RegExp patterns and removal of optional `re2`.
- PostalSys `@postalsys/bounce-classifier`: release `3.1.0`; declared Node engine `>=20.0.0`; classifier API supports local diagnostic classification and confidence scores.
- Historical shell/runtime snapshot observed earlier on 2026-12-02: Node.js `v22.23.3`. The active production application process was separately verified on 2026-12-02 as Node.js `v24.6.0` (FastPanel entry `app.js` → `server.js`); the interactive shell default remains v22.23.3. The package manifest declares `>=20`, so both observed runtimes satisfy the declared engine range.
- These are upstream versions observed during assessment, not a promise that every future release is automatically compatible.

### Runtime packages

Use exact tested versions in `package.json`/`package-lock.json`. Core dependency set includes Express, ImapFlow, MailParser, `email-bounce-parser`, `@postalsys/bounce-classifier`, `mysql2`, `node-cron`, `express-session`, `express-mysql-session`, `helmet`, `express-rate-limit`, `bcryptjs` and `dotenv`.

## 3. Core workflow and system behaviour

1. Scheduler selects enabled inboxes; each inbox has its own scan lock.
2. Scanner connects using IMAP over TLS with certificate validation.
3. Scanner retrieves messages using UID/UIDVALIDITY tracking and does not discard or mark a message processed before persistence succeeds.
4. After the message's Bounce processing result and related records are successfully persisted, the scanner marks that source IMAP message as read (`\\Seen`). This applies to successfully processed bounce and non-bounce messages. It does not delete or move messages during bounce scanning. Controlled deletion is permitted only through the Log Retention module under Section 24.
5. If retrieval, parsing, classification or persistence fails, the source message remains unread and the processing row remains retryable. If setting `\\Seen` fails, processing is treated as failed/retryable so the flag operation can be retried idempotently.
6. MailParser extracts text/plain, message metadata and `message/delivery-status`/DSN content where available.
7. Crisp parser extracts recipient, basic SMTP code, enhanced status code and diagnostic context from the text body.
8. PostalSys classifier classifies the human-readable diagnostic and returns category, confidence and suggested action; confidence is retained as evidence, not used as a blanket suppression threshold.
9. Bounce policy combines parser output, structured DSN fields, SMTP/enhanced codes, classifier label and confidence.
10. Engine checks idempotency, records the bounce event and suppression decision, and conditionally updates the configured subscriber table only if policy eligibility is conclusively satisfied.
11. Processing state is committed safely; remote update outcome is recorded and reconciled independently from the local Bounce database.
12. Dashboard exposes monitoring, bounce history, categories, account health, scan history and suppression outcomes.

A failed mailbox scan must not stop other inboxes. Manual scans and scheduled scans use the same processing pipeline.

### Dashboard modules (approved product scope)

1. **Overview:** monitored inboxes, messages scanned, hard/permanent recipient failures, soft/temporary failures, blocked/policy failures and suppression results.
2. **SMTP/IMAP Accounts:** add, edit, pause, enable, delete and test mailbox connections; display last scan and health.
3. **Bounce Records:** search/filter by recipient, source mailbox, SMTP server, category, status and date; inspect diagnostic evidence.
4. **Subscriber Suppression:** list addresses marked permanently undeliverable, source evidence, status update history and controlled reinstatement.
5. **Scan Management:** schedule/interval, manual global scan, per-inbox scan, run state, counts and errors.
6. **Activity Logs:** connection errors, parsing/classification decisions, remote database updates, retries and administrator operations.
7. **Settings:** subscriber database connection, scan interval, retention, classifier confidence display, timezone, update checker and security configuration.
8. **Application Updates:** upstream dependency/application update status, release notes, compatibility checks and an administrator-triggered Update button.

### Explicit non-goals

For the Bounce Management workspace: no campaign execution, bulk sending, contact import, SMTP server hosting, SaaS billing, public registration or unrelated CRM features. Sender Management and Campaign Management are separate workspaces governed by Sections 26 and subsequent CTO-approved specifications. Low-volume diagnostic test messages and narrowly scoped sender-route controls remain governed by their dedicated safeguards.

## 4. Suppression policy

### Automatically suppress
Only confirmed address-level permanent failures, initially:
- `user_unknown`
- `invalid_address`
- `mailbox_disabled`

The implementation must require a valid extracted recipient, an allow-listed permanent address category, classifier action `remove`, and corroborating permanent recipient-specific SMTP/DSN evidence. Classifier output alone is insufficient. Preserve confidence for audit, but do not impose a blanket percentage threshold when all independent signals agree. Missing, ambiguous or conflicting evidence remains review-only.

### Never automatically suppress
- Temporary failures: mailbox full, greylisting, rate limiting, server errors.
- Sender-side failures: IP/domain blocklists, SPF/DKIM/DMARC/authentication failures.
- Content, spam, policy, geographic or relay restrictions.
- Unknown, ambiguous, malformed or conflicting results.

These are logged and shown for review. Do not infer invalid recipient status from a 5xx code alone.

## 5. Frontend pages

Required pages:

1. **Login** — administrator authentication.
2. **Overview** — inbox health, scan activity, bounce totals, classifications and suppression totals.
3. **Mailbox Accounts** — add/edit/test/enable/pause/delete IMAP accounts; show last scan and connection state.
4. **Bounce Records** — searchable/filterable event history with recipient, mailbox, SMTP codes, classification, reason and timestamp.
5. **Suppression List** — suppressed addresses, evidence, source event, timestamp and administrator-controlled reinstatement.
6. **Scan History** — per-run status, duration, mailbox, counts and errors; allow manual global or per-inbox scan.
7. **Activity / Audit Logs** — authentication events, mailbox changes, scans, processing decisions and suppression/reinstatement events.
8. **Settings** — scan interval, retention, classifier confidence display, timezone and security settings.

Use a responsive, simple administrative interface for the Bounce Management workspace. Sender Management and Campaign Management use independent dashboards and navigation as defined in Section 26; do not merge their operational pages into Bounce Management.

## 6. Authentication and authorization

- Use database-backed administrator accounts and sessions.
- No public self-registration.
- Store passwords using Argon2id or bcrypt with an appropriate work factor; never store plaintext passwords.
- Store only hashed session tokens in the database.
- Protect state-changing requests with CSRF protection.
- Apply login rate limiting and secure cookie settings.
- All dashboard and API routes except login and health check require authentication.
- Record successful and failed login events.
- A single administrator role is sufficient for the initial release; design role expansion without implementing unnecessary complexity.

## 7. Database requirements

Use MySQL for application data, authentication, sessions, operational logs and audit history.

Create versioned migrations. Proposed tables:
- `admin_users`
- `admin_sessions`
- `bounce_inboxes`
- `bounce_processing`
- `bounce_logs`
- `bounce_suppressions`
- `bounce_scan_logs`
- `audit_logs`
- `bounce_settings`

The existing subscriber table is an integration target, not an assumed schema. Inspect it read-only before writing integration code. Confirm its actual table name, email column, status fields, suppression fields, unique keys and existing unsubscribe handling. Do not invent or silently alter subscriber columns.

### Approved subscriber database integration
- Support exactly one remote MySQL/MariaDB subscriber database in the initial release.
- Configure it under Settings → Subscriber Database.
- Store the full connection configuration encrypted with AES-256-GCM using a dedicated `REMOTE_DB_ENCRYPTION_KEY` held outside the database.
- Provide a connection test before saving; never display or return the saved password.
- Saving connection credentials must not modify subscriber records.
- After connection, inspect schema read-only and obtain CTO confirmation of the exact subscriber table and status mapping before enabling updates.

### CTO-approved subscriber mapping (2026-12-02)
- Remote table: `clients`.
- Stable record identifier: `clients.id`.
- Recipient address: `clients.email` (unique key).
- Suppression status field: `clients.email_status`.
- Approved suppression value: `bounce`.
- Only update a matching row whose current `email_status` is exactly `valid`. Preserve NULL, `invalid`, `bounce`, and any unrecognised status values without modification.
- Do not update `emails`, `campaign_outreach`, or any other table as part of subscriber suppression.
- Do not change campaign history or sending infrastructure.

### Subscriber suppression safeguards
1. Eligibility requires a parsed recipient address, an allow-listed permanent address-level classification (`user_unknown`, `invalid_address`, or `mailbox_disabled`), PostalSys recommendation `remove`, and corroborating permanent recipient-specific SMTP/enhanced-status evidence. No blanket classifier confidence threshold applies when these signals agree. A 5xx code, classifier label, or `remove` action alone is insufficient.
2. Sender/domain reputation, authentication, content, spam, policy, relay, geographic, temporary, malformed, conflicting and unknown failures are ineligible. Classifier confidence is retained for audit and review but is not a separate hard threshold when the required independent signals agree.
3. Use parameterized SQL and a compare-and-set update constrained by `id`, `email`, and `email_status = 'valid'`; never perform a broad update by domain or campaign.
4. Preserve the prior status (`valid`), subscriber ID, normalized address, source bounce event, diagnostic evidence, classification, confidence, and timestamps in Bounce's local suppression/audit records.
5. Make processing idempotent with unique message identity (mailbox + UIDVALIDITY + UID) and unique suppression identity (subscriber ID + normalized recipient + source event as appropriate).
6. The local Bounce database and remote subscriber database are separate transactional resources. Use an explicit pending/applied/failed state and safe retry/reconciliation; do not claim a remote update succeeded until the remote transaction commits and the result is verified.
7. Reinstatement is an explicit audited administrator action. Restore `valid` only when the current remote status is still `bounce` and the matching Bounce suppression record proves Bounce set it. Never overwrite a later external status change.
8. Production subscriber updates operate under the eligibility, compare-and-set, idempotency, audit and reconciliation safeguards defined in this section.


Use transactions for suppression decisions and subscriber updates. Add unique constraints for message processing and suppression identity. Preserve original diagnostic text and classification evidence, subject to a configurable retention policy.

## 8. Mailbox credential security

- Encrypt IMAP passwords at rest using authenticated encryption (for example AES-256-GCM) and a key held outside the database.
- Keep database credentials, encryption keys, session secrets and admin bootstrap credentials in environment variables or protected secret configuration.
- Never commit `.env`, passwords, tokens or private keys.
- Never return mailbox passwords through API responses or display them after initial entry.
- Mailbox setup exposes three administrator-selectable transport modes: implicit TLS, STARTTLS, and None (unencrypted). TLS modes must validate certificates. None is an explicit administrator choice and transmits credentials without transport encryption; display a clear warning before use.

## 9. Reliability and duplicate prevention

- Use IMAP UID plus UIDVALIDITY and mailbox identity for message tracking; use Message-ID as supporting metadata, not the sole idempotency key.
- Track processing states such as pending, processing, processed, ignored and failed.
- Use per-inbox locks and database uniqueness constraints.
- Do not mark a message processed before its database transaction commits.
- After successful Bounce persistence, set the source message's IMAP `\\Seen` flag. The scanner must never delete or move source messages. Controlled retention deletion is governed exclusively by Section 24.
- Failed processing or failed flag updates must remain retryable; do not mark failed messages read.
- Handle retries safely.
- Set connection and operation timeouts.
- Record scan start/end, counts and errors.
- Ensure overlapping scheduled scans cannot process the same inbox concurrently.

## 10. API scope

Authenticated API endpoints should cover:
- Authentication and logout.
- Dashboard metrics.
- Inbox CRUD, connection test and status toggle.
- Global and per-inbox scan trigger.
- Bounce record listing and detail.
- Suppression list and controlled reinstatement.
- Scan history and audit logs.
- Settings read/update.

Validate all input server-side. Use parameterized SQL. Escape user-controlled values in the UI.

## 11. Deployment

- Domain: `bounce.raaduns.com`.
- FastPanel Node.js site.
- Root: `/var/www/raaduns_com_usr/data/www/bounce.raaduns.com`.
- Entry point: `server.js`.
- Use the Node.js runtime configured for the FastPanel site (Node.js 20+).
- Use HTTPS and redirect HTTP to HTTPS.
- Bind to the port supplied by FastPanel/environment.
- Run as the hosting account, not root.
- Keep logs outside publicly served directories.
- Ensure `public/` contains only browser assets.
- Provide health check and graceful shutdown.
- Back up database and configuration secrets securely.

## 12. Acceptance criteria

- Admin can log in and log out securely.
- Admin can add, test, pause and enable multiple IMAP inboxes.
- Scanner can run manually and on schedule.
- Bounce reports are parsed and classified.
- Duplicate messages do not create duplicate processing or suppression records.
- Only validated permanent recipient failures are automatically suppressed.
- Temporary and sender-side failures never suppress recipients.
- Every suppression is traceable to its source message and evidence.
- Subscriber integration matches the verified existing schema.
- Dashboard exposes inbox health, records, suppression list, scan history and audit logs.
- No secrets are present in source control or API responses.
- Tests cover representative Postfix, Gmail, Outlook and other available anonymised fixtures.

## 13. Explicit non-goals for initial release

For Bounce Management, no campaign execution, bulk sending, contact import, SMTP server hosting, multi-tenant SaaS billing, public registration or autonomous AI decisions. Sender Management and Campaign Management are separate platform workspaces. Campaign execution permissions and sending safeguards must be specified and approved before implementation. Controlled diagnostic test messages are permitted only under their approved safeguards; AI recommendations remain evidence-based and advisory.

## 14. Application and dependency update manager

Bounce must include an administrator-facing update checker with a visible **Check for updates** action and an **Update** button when a compatible update is available. The updater must evaluate the Bounce application and its designated upstream parser/classifier packages, report installed/latest versions and changelog links, and show compatibility or security warnings before applying changes.

### Update manager safeguards
- Check upstream sources using trusted GitHub repository metadata/releases/commits and npm package metadata. Crisp has no GitHub Releases stream in the assessment snapshot; check its npm package version and upstream Git commit/changelog.
- Do not install unreviewed major/minor versions automatically. The UI must show version changes, release notes, Node engine requirements, dependency/security audit summary and whether a restart is required.
- The Update button runs a controlled server-side job as the hosting account (never root): acquire an update lock; create a timestamped backup of app files, package manifest/lockfile and database dump; stage changes in a separate release directory; install exact reviewed versions; run syntax, unit, parser fixture and compatibility checks; then atomically switch/restart only if all checks pass.
- If any stage fails or health check fails, restore the previous release and report the failure. Keep recent backups and log all update attempts. Never overwrite `.env`, encryption keys, mailbox credentials, subscriber settings or user data.
- Apply database migrations only when the update explicitly requires them, after backup and migration validation. Never run destructive migrations automatically.
- Do not run `git pull` in the live application directory. The deployed repository must be configured and verified first; the updater must use an approved release artifact or controlled Git ref and reject dirty/uncommitted deployment state.
- Updates are initiated by an authenticated administrator; no unattended production code updates. Scheduled background checks may notify only.
- Application update functionality must itself be tested with a no-op/check-only run and a rollback exercise before being enabled in production.

## 15. Change control

This document is authoritative. Any change to approved architecture, suppression policy, subscriber data handling or deployment topology requires CTO approval and an update to this document. When code and this specification conflict, stop and resolve the discrepancy rather than silently choosing.


## 16. Historical mailbox import and incremental scanning (CTO-approved 2026-12-02)

- Initial mailbox import scope: **all existing INBOX messages**.
- Processing batch size: **100 messages per scan invocation**.
- Historical import is resumable. bounce_mailbox_imports stores the mailbox UIDVALIDITY, import status, last completed UID, total message count, processed count, failed count and timestamps. The total message count is refreshed from the current INBOX UID list on every scan invocation, so messages arriving during historical import increase the discovered count without resetting the UID cursor or processed/failed totals.
- Message identity remains (inbox_id, UIDVALIDITY, UID) in bounce_processing. Processed/ignored messages are skipped; failed, pending and interrupted processing rows are retried.
- Once the initial UID range is exhausted and retryable work is cleared, import status becomes completed. Subsequent scheduled scans select new UIDs above the stored cursor, still capped at 100 per invocation.
- If UIDVALIDITY changes, the import state is reset for the new UID namespace; previous processing history remains keyed to the previous UIDVALIDITY.
- The scanner retrieves source messages without deleting or moving them. After successful Bounce persistence it sets the IMAP `\\Seen` flag; failed messages remain unread and retryable.
- Historical import is a message-ingestion mechanism, not a separate subscriber-update mechanism. Each imported message follows the same approved bounce classification, eligibility, idempotency and subscriber-suppression workflow as messages found by incremental scans. Eligible permanent recipient failures may update the configured subscriber record under Section 7 safeguards; ineligible, ambiguous or conflicting events remain review-only. Import progress and subscriber-update outcomes are tracked independently.
- A mailbox with a large historical backlog advances by one batch per scan invocation. With the default five-minute scheduler, 70,000 messages require approximately 700 successful batch invocations (about 58 hours at five-minute intervals, excluding retries and processing time).
- Before production mailbox activation, verify migration 002_mailbox_imports, test resumability/retries against fixtures or a controlled test mailbox, and confirm monitoring of import progress.

## 17. Production subscriber suppression implementation

- The production parser/classifier chain remains Crisp `email-bounce-parser` followed by PostalSys `@postalsys/bounce-classifier`. The classifier receives the human-readable diagnostic string, not a concatenation of parser labels and SMTP codes. SMTP/DSN evidence is evaluated separately.
- Wording is not required to match a fixed phrase. The classifier may return an address-level category for different diagnostic wording; the allow-listed category, recipient extraction, classifier action `remove`, and corroborating permanent SMTP/enhanced DSN evidence must all pass. Confidence is retained for audit, not used as a blanket threshold.
- There is no blanket confidence threshold for suppression eligibility. Require all independent conditions: parsed bounce, extracted recipient, allow-listed permanent address classification, classifier action `remove`, and corroborating permanent recipient-specific SMTP/enhanced DSN evidence. Any missing or conflicting signal remains review-only.
- `src/subscriber-suppression.js` decrypts the saved remote database configuration, inspects `clients.id`, `clients.email`, `clients.email_status`, and verifies the primary/unique-key requirements using read-only information_schema queries.
- For eligible events, the service performs a parameterized lookup for the normalized recipient and requires exactly one matching subscriber whose current status is exactly `valid` before attempting the compare-and-set update defined in Section 7.
- Migration `003_suppression_dry_run.sql` adds local outcome fields to `bounce_logs`: suppression status, matched subscriber ID, previous status, check timestamp and error detail.
- Subscriber lookup, eligibility decision, attempted update, affected-row result and verification outcome are recorded in Bounce's local processing and audit evidence. A remote update is considered applied only after the remote transaction commits and the resulting status is verified.
- Outcomes distinguish at least `not_eligible`, `not_configured`, `schema_mismatch`, `subscriber_not_found`, `ambiguous_match`, `normalized_address_mismatch`, `status_not_valid`, `pending`, `applied` and `failed`. Preserve detailed error and reconciliation evidence; do not report an update as successful when the remote result is uncertain.
- Production subscriber updates are part of the approved Bounce workflow. Apply only the safeguards in Section 7: strict evidence eligibility, parameterized compare-and-set against `id`, `email` and `email_status = 'valid'`, idempotency, separate-resource transaction handling, verified outcomes, audit evidence and safe reconciliation. Never broaden updates to other tables or statuses.

## 18. Mailbox setup and activation workflow

- Mailbox creation and configuration use a five-step server-rendered guided workflow: identity, IMAP server, authentication, connection verification, and final review.
- A mailbox is persisted in a paused state before its IMAP test is run. Credentials are encrypted at rest.
- The connection test must use the selected transport mode (implicit TLS, STARTTLS, or unencrypted), authenticate successfully, and open INBOX read-only. TLS modes must validate certificates. It must not mark source messages as read or modify them.
- A successful test records `connection_verified_at`, a SHA-256 fingerprint of host, port, transport mode, username and password, `connection_test_status=passed`, and a concise result message.
- A failed test leaves the mailbox saved but paused, clears verification, records `connection_test_status=failed`, and prevents activation.
- Activation is a separate explicit administrator action. The backend must recompute the fingerprint using the stored decrypted credentials and reject activation if verification is missing or does not match the current host, port, username and password.
- Editing connection-critical fields pauses the mailbox and invalidates verification. A subsequent successful test is required before reactivation. Name-only edits do not change the connection fingerprint.
- Legacy mailboxes without a valid verification record are paused by migration `005_pause_unverified_mailboxes.sql`.
- Scheduled scanning must continue to select only `is_enabled=1` mailboxes. Never bypass the activation gate from UI or scanner code.


## 19. Mailbox transport selection and diagnostics (CTO-approved 2026-12-02)

- The mailbox wizard provides a selectable connection-security dropdown: implicit TLS, STARTTLS, and None (unencrypted).
- Default new-mailbox mode remains implicit TLS. The administrator may select another mode; the UI warns that None transmits credentials without transport encryption.
- Apply the selected mode consistently in both connection verification and scheduled IMAP scanning.
- Connection verification fingerprints include the selected transport mode, so changing it invalidates prior verification and requires a new successful test.
- Display a concise, sanitized IMAP connection failure reason to the administrator. Never expose mailbox passwords or authentication secrets in UI messages or logs.
- Keep the connection-verification test read-only when opening INBOX. Scheduled scanning may set only the `\\Seen` flag after successful Bounce persistence; it must never delete or move source messages during scanning; controlled retention deletion is governed exclusively by Section 24. Preserve explicit activation after successful verification.


## 20. Bounce Records table and record inspection (CTO-approved 2026-12-02)

- Retain the existing server-rendered Express application and MySQL schema. Do not introduce a frontend framework or restructure existing bounce tables for this interface.
- Bounce Records uses a compact administrative data table with server-side pagination, search, filters and allow-listed sorting.
- Default page size is 50 rows. Administrator-selectable page sizes are 25, 50, 100 and 200. Display the visible row range and total matching record count.
- Search covers recipient address, mailbox name, diagnostic text, classification, SMTP code and enhanced status code.
- Filters cover mailbox, classification, suppression outcome, detected date range and originating scan run when the page is opened from Scan History.
- Table columns include record ID, recipient, mailbox, classification, SMTP/enhanced evidence, detection timestamp, suppression outcome and originating scan run.
- Column visibility and compact/comfortable row density are administrator controls. Preserve filter and scan-run context while searching, sorting and changing pages.
- Each row opens a modal inspection view. Load its full diagnostic evidence on demand from an authenticated record-detail endpoint; do not load parser/classifier JSON for every row in the initial table query.
- Record details expose only information already persisted in Bounce: recipient, mailbox, SMTP/enhanced codes, diagnostic, parser output, classifier output, processing Message-ID/UID/UIDVALIDITY, subscriber suppression decision, actual update outcome and supporting evidence fields, and linked scan runs.
- Do not invent or add sender/subject fields when the source message metadata is not persisted. Do not change the parser, classifier, suppression policy, scanner, mailbox import or subscriber write behaviour for this UI task.
- Records created before scan-run association was introduced remain visible and are labelled as legacy records without a scan association. Do not fabricate historical scan links.
- Search/filter/sort/page queries must use parameterized SQL. Sort columns are allow-listed. Record-detail requests require administrator authentication and return no-store responses.
- Modal inspection must use same-origin external JavaScript compatible with the application's Content Security Policy.
- No database migration is required for this interface. Existing recipient, classification, suppression, timestamp and scan-link indexes are retained.


## 21. Unified application navigation and operational pages (CTO-approved 2026-12-02)

- All authenticated pages use one shared sidebar renderer; individual pages must not maintain independent navigation markup.
- Navigation groups and routes are: Workspace (Overview), Monitoring (Mailbox Accounts, Bounce Records, Scan History), Suppression (Suppression List), System (Activity Logs), and Configuration (Subscriber Database).
- The current route is highlighted consistently, including nested scan-run detail routes. No navigation item may point to a placeholder or dead link.
- Sidebar branding, spacing, typography, active state and responsive behaviour are shared across all authenticated pages.
- Suppression List displays persisted suppression rows joined to their source bounce evidence, with status filtering, search and pagination. Provide an authenticated, audited reinstatement action subject to Section 7: restore `valid` only when the current remote status remains `bounce` and the matching Bounce record proves Bounce set it. Never overwrite a later external status change.
- Activity Logs is a read-only view of persisted audit events, with action filtering, search and pagination. Display structured event details safely and escape all user-controlled values.
- Both pages use existing MySQL tables. No database migration or change to suppression policy, scanner behaviour or subscriber writes is authorised by this UI milestone.


## 22. Bounce Records modal inspection (CTO-approved 2026-12-02)

- Selecting a record ID or inspection control opens a modal over the current Bounce Records page. It must not navigate away, reset filters, change pagination or lose the table position.
- Fetch record details only when the modal opens, using the existing authenticated, no-store record-detail endpoint.
- Present the persisted classification and actual suppression outcome prominently, followed by SMTP/enhanced status, original diagnostic text, mailbox identity, source Message-ID/UID/UIDVALIDITY, linked scan runs, parser output and classifier output. Distinguish applied, pending, failed, not eligible and review-only outcomes.
- Explain the recorded eligibility decision and actual remote-update result. The modal may expose the authorised reinstatement action only when the record meets the safeguards and preconditions in Section 7; all actions must be authenticated and audited.
- Raw original email body is not currently persisted by this record-detail API. Do not claim to show the original email; clearly distinguish the stored diagnostic and structured parser/classifier evidence from the original message content.
- Modal close button, backdrop click and Escape key close the modal. Restore focus to the invoking control and support keyboard focus containment.
- Use safe text rendering for all record values and retain same-origin external JavaScript to comply with CSP. No schema or migration changes.


## 23. Operational workspace visual system (CTO-approved 2026-12-02)

- Use the modern operational visual direction: compact dark workspace sidebar, clear active-route treatment, restrained accent colour, light content canvas and concise page hierarchy.
- Keep primary workflow destinations together under Workspace; place suppression and audit controls in a secondary Controls group and subscriber integration under Settings.
- Prefer compact, readable tables and clear operational status over decorative cards, oversized headings or excessive section labels.
- Preserve existing routes, server-rendered Express architecture, responsive behaviour, permissions, database queries and all business logic. This is a presentation-only refinement.

## 24. Log retention and controlled deletion (CTO-approved 2026-12-02)

- The administrator-facing Log Retention page supports independently configured policies scoped either to all active mailboxes (including mailboxes added in the future) or to an explicit selected-mailbox set. All-mailbox scope is resolved dynamically at execution time; paused mailboxes are excluded until reactivated. Existing policies retain their explicit selected-mailbox scope unless an administrator creates a new all-mailbox policy.
- Policy conditions include message age (days, weeks, months or years), capture status (captured, not captured or either), and mailbox scope (all active current/future mailboxes or selected active mailboxes). All configured conditions must match.
- Each policy is created disabled. Only an authenticated administrator can enable or pause it. No policy is enabled by migration or deployment.
- A separate daily node-cron schedule executes enabled policies; it does not alter the five-minute mailbox scan schedule. The schedule defaults to 02:17 UTC and is configurable through `RETENTION_CRON`; timezone follows `TZ`.
- Original messages are deleted only by exact UID and matching UIDVALIDITY. UIDPLUS is mandatory; if unavailable, the source message is not deleted and the failure is audited. Unrestricted EXPUNGE is prohibited.
- Only successfully processed or ignored messages are eligible. Pending, failed and processing messages are excluded. The source IMAP internal date is the authoritative age. Existing processing rows without a recorded internal date are hydrated from IMAP read-only before preview/execution; if unavailable they remain ineligible.
- Database bounce records are deleted only after source-message deletion is confirmed or the source UID is already absent. The processing identity is retained and marked with `source_deleted_at`, preventing historical re-import.
- Deleting a bounce record cascades its scan-record associations and nulls the suppression source foreign key; the suppression itself is retained. A snapshot of deleted bounce evidence is stored in retention audit history.
- Each item and execution is audited. The selected audit retention is Custom/undecided, represented by NULL; this means item-level retention audit records are kept indefinitely. If a period is explicitly configured later, only item-level retention audit rows are pruned; run summaries and the general `audit_logs` trail remain.
- No source mailbox or database cleanup occurs during migration, preview, or policy creation. Automatic deletion starts only after an administrator enables a policy.

## 25. Multi-Protocol Bounce Source Monitoring (CTO-approved direction, 2026-12-02)

### 25.1 Purpose and terminology

- In Bounce, a monitored "sender" means the same operational concept as an existing monitored inbox: a registered bounce source from which the application retrieves bounce messages. It does not mean an outbound sender identity, SMTP sending account or deliverability profile.
- The module expands the existing mailbox/inbox monitoring experience to support multiple source connection and authentication types beyond IMAP.
- A Bounce Source is a mailbox or provider endpoint used to retrieve bounce messages. Each source has a connection type, endpoint/provider identity, authentication profile, credentials or token reference, polling configuration, enabled state and operational health.
- This is an inbound bounce collection and monitoring capability. Outbound SMTP sending, inbox-placement testing, sender reputation scoring, blacklist-driven sending-route suspension and sending infrastructure changes are outside this requirement.
- Existing bounce ingestion, parsing, classification, suppression, persistence, history and reporting remain the authoritative pipeline. New connectors must feed that pipeline; they must not create duplicate bounce records or parallel processing logic.

### 25.2 Source registry and connection model

- Extend the existing monitored inbox/source management page rather than introducing a separate outbound sender registry or unrelated dashboard.
- Represent each monitored source as a configured endpoint with a connection adapter. Keep source identity separate from its authentication method so credentials can be rotated or authentication upgraded without changing the source's identity or history.
- IMAP is the existing supported connection type and must remain fully compatible with current inbox records and scanning behaviour.
- Design the adapter interface to support additional retrieval methods. Candidate types for compatibility assessment include POP3, Microsoft Graph, Gmail API and other provider-supported mailbox APIs. These are extension candidates, not a claim that they are already implemented or available; add each only after its API, permissions, authentication flow and operational behaviour are verified.
- Store only the configuration required by the selected adapter: provider/connection type, host and port where applicable, TLS mode, mailbox/folder or provider resource identifier, username where applicable, authentication mode, encrypted secret/token reference, polling interval, last successful check, last error and enabled/disabled state.
- Support the authentication methods required by each adapter, such as password/app-password or OAuth 2.0 where the provider supports it. Do not force API-based providers into IMAP host/port fields.
- Validate connection settings before enabling a source. Show incomplete, unverified or failed configurations as Not Tested, Warning or Failed; never report them as healthy by default.
- Preserve source identifiers and historical associations when connection settings or authentication methods change. Record configuration changes and credential rotations in the existing audit system without logging secrets.

### 25.3 Connector and ingestion architecture

- Define a common source-adapter contract for connection validation, authentication, mailbox/folder or resource discovery, message retrieval, checkpoint/cursor handling, health checks and safe disconnect/cleanup.
- Each adapter returns a normalized message envelope containing the source identifier, provider message identifier, received timestamp, envelope metadata and raw message content or a secure reference to it. The existing bounce parser and processing services remain responsible for determining whether a message is a bounce and extracting its evidence.
- Reuse existing deduplication, bounce processing, suppression safeguards, audit events and persistence. Provider message IDs and stable content fingerprints should be used as available to prevent duplicate ingestion across retries and overlapping scans.
- A connector failure must not block other sources. Apply per-source locks, bounded concurrency, connection/read timeouts, retry with backoff and idempotent checkpoint updates.
- Do not advance a source checkpoint past messages that have not been durably handed to the existing ingestion pipeline. Recover safely after process restarts and partial failures.
- Preserve the existing IMAP scanner behaviour unless a compatibility-tested adapter refactor proves equivalent. Do not silently change scan cadence, historical import semantics or production subscriber-suppression behaviour as part of adding connector types.

### 25.4 Scheduling and source health

- Continue using the application's existing scheduler and monitoring conventions. Each enabled source is polled according to its configured schedule and provider limits; default behaviour must remain compatible with the current IMAP scanning schedule.
- Track per-source last attempt, last successful connection, last successful retrieval, messages discovered, messages ingested, next scheduled check, consecutive failures and current operational status.
- Distinguish Connected, Checking, Healthy, Warning, Failed, Disabled and Authentication Required states where applicable. A successful connection with no new messages is a successful check, not an ingestion failure.
- Use bounded retry/backoff for transient network errors, provider throttling and service outages. Authentication failures must be surfaced clearly and must not cause uncontrolled retry loops.
- Keep source-level history and diagnostic details available after a scan or historical import completes. Historical runs must not replace or hide the current live monitoring state.

### 25.5 Management page and user experience

- Expand the existing inbox/source management page. Do not create a duplicate mailbox management page or a separate sender-health navigation area for this requirement.
- Provide a clear source list with source name/address, connection type, provider, enabled state, current health, last check, last successful retrieval and latest error summary.
- The add/edit flow must change its fields dynamically based on the selected connection type. IMAP-specific host/port/folder fields must not be shown as mandatory for provider APIs; each adapter exposes only its required settings.
- Provide explicit Test Connection and Save/Enable actions. Testing must not ingest or delete messages. Enabling a source starts it under the configured schedule.
- Source detail should consolidate configuration, current live status, recent scan activity, message counts, errors, historical imports and related bounce records. Details should remain accessible after a run completes.
- Clearly distinguish connection failures, authentication failures, retrieval failures, parser outcomes and ordinary scans that found no new bounce messages.
- Keep the existing page's simple, space-efficient interaction model. Add connection-type flexibility without crowding the primary monitoring view; place detailed configuration and diagnostics in a consolidated detail area.

### 25.6 Security and credential handling

- Reuse the existing mailbox encryption and secret-management implementation where compatible. Do not create a second encryption system or store credentials/tokens in plaintext.
- OAuth integrations must use provider-supported least-privilege scopes, secure token storage and refresh-token handling. Never expose access or refresh tokens to the browser after configuration.
- Mask secrets in all views and exclude passwords, app-passwords, OAuth tokens and authorization headers from application logs, audit metadata and error responses.
- Restrict source configuration, credential rotation, testing and enable/disable actions to authorised administrators, using existing authentication, CSRF protection, validation and audit conventions.
- Verify TLS and certificate behaviour for network-based connectors. Do not silently downgrade secure connections.

### 25.7 Data model and compatibility rules

- Audit the live schema and existing source-management code before proposing migrations. Reuse `bounce_inboxes` and existing source identifiers if they can represent the required connection metadata without compromising compatibility.
- Do not create a second source registry, duplicate bounce tables, duplicate scan-history tables or parallel suppression functions. Add columns, related configuration structures or adapter-specific persistence only when the existing schema cannot safely represent the requirement.
- If provider-specific OAuth/token state requires separate storage, keep it linked to the existing source identity and protect it with the existing encryption approach. Keep provider-specific details out of generic fields when doing so would make validation ambiguous.
- Preserve existing bounce records, scan records, historical imports, retention policies, audit history and all established relationships during schema evolution.
- Any migration must be additive and reversible where practical, include pre/post migration validation and be backed up under the project's `backup/` directory before execution.

### 25.8 Implementation gates and acceptance criteria

- Before coding, audit the production schema, existing inbox/source routes and views, scanner, scheduler, message parser, deduplication, mailbox encryption, audit logging and historical import flow. Produce a compatibility map identifying what can be reused and what is genuinely missing.
- Confirm the exact additional connection types to implement only after checking provider support, authentication requirements, API permissions, rate limits and test-account availability. Do not represent candidate adapters as implemented capabilities.
- Acceptance requires: existing IMAP sources continue to work; multiple connection types can coexist; each adapter validates and retrieves messages through the shared pipeline; duplicate ingestion is prevented; source checkpoints recover safely; per-source failures remain isolated; authentication and credential errors are visible without secret leakage; current and historical monitoring details remain accessible; existing suppression and bounce-processing behaviour is unchanged.
- Tests must cover IMAP regression, each implemented adapter's authentication and retrieval, token refresh where applicable, empty mailbox checks, duplicate messages, pagination/checkpoint recovery, provider throttling, network timeouts, malformed messages, partial failures, concurrent scans, credential rotation and secret redaction.
- Implementation and production deployment are separate CTO-directed steps. Do not change production code, schema, scan schedules or live source configuration until the compatibility review is presented and the CTO directs implementation.

### 25.9 Current implementation baseline — 2026-12-04

**Observed production state:** The multi-protocol architecture above remains an approved target, not an implemented multi-protocol connector framework. Production currently uses the existing IMAP inbox registry and scanner only.

- `bounce_inboxes` contains 8 registered inboxes; all 8 are enabled and have `connection_test_status='passed'`.
- The current production ingestion path remains `src/imap-scanner.js` and `src/imap-batch.js`, using the shared Bounce processing/classification/suppression pipeline. No POP3, Microsoft Graph, Gmail API or other provider retrieval adapter is implemented or registered for Bounce Source monitoring.
- `bounce_mailbox_imports` contains 8 mailbox states: 6 completed historical imports and 2 running imports. Both running import states had recent `updated_at` activity at the audit snapshot; they must not be labelled abandoned solely because they remain `running`.
- `bounce_scan_logs` contains 3,829 records. Twelve rows were still marked `running` at the audit snapshot (11 historical-import rows and 1 legacy row); the oldest had been open for more than 38 hours. These scan-run records require reconciliation against their mailbox import state and processing evidence. Do not delete or rewrite them as a documentation action.
- The application retains the existing five-minute scan schedule. Source-level current status and historical run detail remain distinct; connector expansion must not alter the approved 100-message batch, UID cursor, retry, read-acknowledgement or suppression semantics.
- Current inventory and row counts are a dated production snapshot, not constants. The detailed baseline and reconciliation findings are recorded in Section 28.

**Implementation gate:** Additional protocol adapters remain unimplemented. Before adding one, complete the compatibility review and CTO-directed implementation gate in Section 25.8. Do not represent a provider API as supported because a separate outbound Sender OAuth implementation exists.


## 26. Platform workspaces: Sender Management and Campaign Management

**CTO-approved direction and implementation status (2026-12-02):** Sender Management and Campaign Management are independent workspaces alongside Bounce Management. The workspace switcher, Sender navigation/dashboard foundation, Campaign placeholder and additive Sender schema are deployed. Stage 1 Sender Account management is implemented and deployed: authenticated account CRUD, credential encryption, paused-by-default setup and status controls. Outbound sending, diagnostic email, automatic sender-route enforcement and campaign execution remain unauthorised.

### 26.1 Workspace boundaries

- **Bounce Management:** Owns inbound bounce-source configuration, message retrieval, parsing/classification, bounce records, subscriber suppression, historical imports, scan history and log retention. Existing Bounce tables, scanner, import pipeline, suppression logic and retention behaviour remain unchanged by the Sender Management work.
- **Sender Management:** Owns outbound sender-account configuration, SMTP/provider connection settings, sending domains and IP associations, sender authentication/reputation checks, blacklist evidence, controlled deliverability diagnostics, seed-mailbox checks, health history and reports. It is not a campaign composer or campaign execution engine.
- **Campaign Management:** Owns campaign planning, audience configuration/selection, content and template association, workflow orchestration, campaign scheduling controls, execution monitoring and campaign analytics. The CTO-approved three-module architecture is specified in Section 27. Campaign sending permission, live sending activation, compliance policy and production execution remain separate approval gates; the architecture approval does not authorise sending.

### 26.2 Dashboard and navigation architecture

- Provide one authenticated application with a module switcher for **Bounce**, **Sender**, and **Campaigns**.
- Each workspace has its own dashboard, navigation structure, page state and route namespace. Switching workspaces changes the active navigation and workspace context without duplicating login/session infrastructure.
- Keep the existing Bounce dashboard and its navigation intact except for the addition of the workspace switcher. Do not merge Sender or Campaign pages into the Bounce navigation tree.
- Reuse the existing administrator authentication, session, CSRF, audit and application shell where compatible. Workspace-specific permissions can be added when roles are defined; do not invent a role model in this phase.

### 26.2.1 Scalable workspace selector and central navigation registry (CTO-approved 2026-12-02)

- Replace the fixed horizontal workspace tabs with an accessible, compact workspace selector in the shared sidebar. The selector presents the active workspace and opens a list of available workspaces.
- Maintain one central workspace registry containing each workspace identifier, display name, short label, description, entry route, brand mark, footer context and navigation groups. The selector and contextual sidebar must both render from this registry.
- Initial registered workspaces are Bounce Management (`/dashboard`), Sender Management (`/sender`) and Campaign Management (`/campaigns`). Adding a future workspace must require a registry entry and its approved route/module implementation, not a redesign of the selector.
- Each workspace retains independent navigation groups, active-route resolution and route namespace. Selecting a workspace navigates to its entry route; it must not merge the workspace's pages into another workspace's navigation.
- Use native keyboard-accessible disclosure behaviour, visible focus states, clear active-workspace indication and responsive sizing. Do not depend on a fixed number of tabs or JavaScript-only interaction.
- Preserve authentication, sessions, authorization, route handlers, database ownership and non-sending safeguards. The registry is navigation metadata, not a permission grant or proof that a module is fully implemented.

### 26.3 Database and data ownership

- Use the existing MySQL database and connection pool. A separate database is not required for this scope.
- Keep logical ownership clear through table prefixes: existing `bounce_*` tables remain Bounce-owned; new Sender tables use `sender_*`; future Campaign tables use `campaign_*`. Shared authentication/session/audit tables remain shared.
- Do not rename, migrate, repurpose, or generalise `bounce_inboxes` for outbound SMTP accounts. IMAP bounce-receiving accounts and SMTP/provider sending accounts are different entities and must have separate registries.
- Sender Management may consume relevant Bounce evidence through narrowly scoped read-only queries or views. It must not duplicate Bounce ingestion, write to Bounce-owned tables, change subscriber suppression outcomes, or alter retention behaviour.
- Campaign Management may consume approved sender-health status and Bounce suppression information through controlled interfaces. It must not directly mutate Bounce or Sender-owned records.

### 26.4 Sender Management initial functional scope

The first Sender Management release is a monitoring and diagnostic workspace, not a bulk sender. Its initial areas are:

1. **Overview:** fleet-wide sender status, critical warnings, last check, domain/IP posture and recent health snapshots.
2. **Sender Accounts:** register and manage outbound SMTP or supported provider sender identities; store connection type, host/port/security mode or provider identity, username and enabled/paused state. Do not assume SMTP is the only future transport.
3. **Domains and IPs:** associate verified sending domains and sending IP addresses with sender accounts/routes; retain ownership and verification evidence.
4. **Authentication and DNS:** inspect SPF, DKIM, DMARC and relevant DNS configuration; distinguish missing, invalid, misaligned and unverified evidence.
5. **Blacklist Monitoring:** check registered domains/IPs against approved sources, retain source, timestamp, exact match, listing status and evidence. An unavailable source is Unknown, never Pass.
6. **Deliverability Diagnostics:** run low-volume tests only to administrator-registered seed recipients or approved third-party test destinations. SMTP acceptance is not proof of inbox placement.
7. **Seed Mailboxes:** register authorised test inboxes and their provider/inspection method. Do not send to arbitrary recipients.
8. **Reports and History:** preserve immutable daily health snapshots and check-level evidence so current status and past reports remain independently accessible.
9. **Integrations and Settings:** configure validated third-party services and check schedules without exposing credentials.

### 26.5 Monitoring, recommendations and safeguards

- Apply the approved hybrid schedule: continuous or frequent checks for critical signals and a full daily sender assessment. Exact intervals must be configurable and bounded by provider/source rate limits.
- Cover all registered sender accounts, their associated domains/IPs and the relevant sending infrastructure. A disabled sender remains visible but is not treated as actively healthy.
- AI output is advisory and evidence-linked. It may explain findings and recommend corrective actions; it must not independently change DNS, credentials, routes, sending configuration, or activation state.
- Blacklist findings must be checked against a trusted current source and an exact registered asset. Missing, stale, ambiguous or conflicting evidence is not a confirmed listing.
- Sender-route automatic suspension remains **dry-run** until the CTO separately authorises production activation. If later activated, enforcement must be deterministic, isolate only the smallest verified affected route, preserve Bounce monitoring, and require administrator approval for reactivation. If safe isolation cannot be proven, escalate instead of suspending a shared resource.
- Use only approved third-party providers after validating API availability, terms, cost, credentials, rate limits and evidence quality. Do not claim an integration is available until it is implemented and tested.
- No bulk email, campaign execution, arbitrary recipient testing or general-purpose SMTP sending is included in this initial Sender Management scope.

### 26.6 Sender data model and migration status

The production database currently contains 13 Sender-owned tables. The initial Sender schema was introduced by `009_sender_management.sql`; subsequent additive migrations expanded account/domain relationships, DKIM selectors, seed-test evidence/history and SMTP verification. The authoritative applied migration list is in Section 28.4.

| Table | Current ownership / purpose |
|---|---|
| `sender_accounts` | Outbound sender identity, transport/provider metadata, enabled/paused state and SMTP verification state |
| `sender_credentials` | Encrypted Sender credentials and OAuth refresh-token envelopes |
| `sender_domains` | Unique sending-domain inventory and current DNS evidence |
| `sender_domain_accounts` | Many-to-many association between domains and Sender Accounts |
| `sender_domain_dkim_selectors` | Provider-specific DKIM selector registry and selector identity |
| `sender_ip_addresses` | Registered IP assets and DNS-discovered SMTP endpoint candidates |
| `sender_integrations` | Third-party provider configuration and encrypted integration credentials |
| `sender_health_checks` | Individual DNS, health and provider-check executions with timestamps/evidence |
| `sender_blacklist_checks` | Source-specific blacklist results and evidence |
| `sender_health_reports` | Daily or manually generated immutable health snapshots; currently empty |
| `sender_seed_mailboxes` | Legacy manual seed-mailbox table; current seed recipients are derived from enabled Sender Accounts with separate verified Bounce IMAP configuration |
| `sender_seed_test_runs` | Durable manual/scheduled seed-test run summaries |
| `sender_seed_test_results` | Per-sender/per-recipient SMTP and mailbox-placement evidence |

Credentials are stored as authenticated-encryption envelopes using the existing application encryption implementation. `SENDER_ENCRYPTION_KEY` is configured in the protected environment. SMTP verification fields are on `sender_accounts`; they are not a separate table. Migration `015_sender_smtp_verification.sql` is applied in production and is now tracked in the `main` repository baseline; see Sections 28.4 and 28.7.

Do not create another source registry or protocol-specific duplicate table without a schema review and CTO approval. `bounce_inboxes` remains separately owned by Bounce and stores inbound IMAP credentials; it is not the outbound Sender Accounts table.

### 26.7 Compatibility, implementation status and remaining gates

The dated implementation notes in this subsection are retained as change history. Where an earlier note conflicts with the later production snapshot in Section 26.8 or Section 28, the later verified snapshot is authoritative.

- Preserve all existing Bounce tables, routes, scanner, scheduler, historical imports, subscriber suppression, retention policies and audit history. Sender work is additive.
- Reuse shared authentication/session/audit infrastructure; do not create duplicate login systems or a second database connection pool without a demonstrated need.
- The module switcher, independent Sender navigation/dashboard shell and Campaign placeholder routes are deployed and active following the CTO-authorised production service restart on 2026-12-02. Health endpoint and authenticated route redirects were verified after restart.
- Migration `009_sender_management.sql` is applied. It created the Sender-owned tables listed in Section 26.6. Migration `010_seed_mailbox_testing.sql` adds durable seed-test run and per-sender/per-recipient evidence tables. The automatic seed pool is derived from enabled sender accounts; it is not populated by manually duplicating sender addresses into `sender_seed_mailboxes`.
- Pre/post migration verification on 2026-12-02 confirmed the existing Bounce baseline remained unchanged at 4 inboxes, 12,207 processing rows, 12,207 bounce rows, 1,345 suppression rows and 146 scan runs.
- The pre-migration database backup is stored at `backup/pre-009-sender-management-20261202.sql.gz`; source-file backups are also kept under `backup/`.
- Syntax checks and the complete existing test suite, including workspace navigation/foundation tests, passed after implementation.
- Stage 2 Domains & IPs is tested and deployed on 2026-12-02: authenticated domain/IP inventory CRUD, sender-account and domain associations, server-side domain/IPv4/IPv6 validation, duplicate checks, CSRF protection and audit events. New assets default to verification status unknown; no DNS, reverse-DNS, reachability, blacklist or deliverability probes are performed. No new database migration was required because migration 009 already provides the required fields and relationships. Syntax checks, the full existing test suite and new domain/IP validation plus inventory-rendering tests passed before the production restart. The production service was restarted and health/authenticated-route checks were completed.
- Sender domain auto-discovery and IP endpoint candidate inventory (2026-12-03): Sender Account create/update derives the domain from the sender email address, creates the domain inventory record if absent, and synchronises the account association automatically. Multiple sender accounts can share one domain through `sender_domain_accounts`; the former `sender_domains.sender_account_id` is retained as a nullable legacy field but is no longer the active relationship. Existing sender identities are backfilled into the domain registry by migration `012_sender_domain_accounts.sql`; domain rows with linked accounts cannot be manually renamed or deleted, and deleting one account removes only its association while preserving the domain. Manual domain registration remains available only for exceptional domains without a Sender Account. When an SMTP host is configured, its DNS A/AAAA results are recorded as `ip_type=discovered`, `verification_status=unknown` endpoint candidates associated with the account/domain. These are not asserted to be the actual outbound source IP and cannot be manually promoted by the discovery process; administrator-confirmed sending IPs remain separate manual records. Candidate entries are refreshed when the SMTP account configuration is saved. Provider-managed OAuth identities without an SMTP hostname do not generate endpoint candidates. No SMTP connections or email sends are performed.
- Stage 3 DNS & Authentication Engine is implemented, tested and deployed on 2026-12-02: authenticated, CSRF-protected, administrator-triggered read-only DNS checks for SPF, DKIM and DMARC on registered sending domains. DKIM selector is explicitly supplied by the administrator because it cannot be reliably discovered from the domain alone. SPF duplicate-record detection, DMARC policy structure checks, DKIM public-key/revocation checks and DKIM CNAME indirection are supported. Results distinguish pass, missing/warning, invalid/fail and transient/unknown; unavailable DNS is never treated as pass. Each run is recorded in `sender_health_checks` with structured evidence and retained as the domain `dns_evidence` snapshot; the latest result is shown in the Domains & IPs registry. No schema migration was required. No DNS changes, SMTP tests, message sends, SPF/DKIM alignment claims, reverse-DNS checks, blacklist lookups, scheduled checks or automatic sender suspension are enabled. Unit and route tests use mocked DNS responses and do not depend on live provider accounts.
- Provider-first Sender Accounts UX update (2026-12-02): the registration page presents provider choices before connection fields. Gmail/Google Workspace and Microsoft 365 are OAuth-first; SMTP manual configuration remains available only as an explicit legacy/manual fallback. Amazon SES, SendGrid, Mailgun, Brevo and custom SMTP/API configuration remain available as credential/configuration identities until their sending adapters are separately implemented. No provider API calls or outbound messages are activated by this UI.
- Stage 1 Sender Accounts is implemented and deployed on 2026-12-02: authenticated account CRUD, SMTP/provider identity metadata, paused-by-default registration, explicit enable/pause, deletion, CSRF protection, audit events and AES-256-GCM credential encryption using a dedicated `SENDER_ENCRYPTION_KEY`. The encryption key is stored in the restricted application `.env` file and its protected backup; credential values are never returned to the UI or audit log. The database stores versioned authenticated-encryption envelopes in `sender_credentials.encrypted_payload`. Changing transport requires a replacement credential; enabling requires a saved credential. SMTP/provider connectivity tests and sending are not part of this stage. Syntax checks, the full test suite, mocked route tests and a rolled-back MySQL encrypted credential write/read test passed.
- Gmail and Microsoft 365 OAuth implementation (2026-12-02): Sender Accounts now has server-side OAuth 2.0 authorization-code routes for Google Gmail API and Microsoft Graph, with PKCE S256, session-bound random state, ten-minute state expiry, exact callback validation, provider identity verification against the entered sender address, mail-send scopes, encrypted refresh-token storage using the existing SENDER_ENCRYPTION_KEY, refresh-token rotation support, and paused-by-default account creation/reconnection. Google requests offline access and consent; Microsoft requests offline_access, User.Read and Mail.Send. Callback routes are /sender/accounts/oauth/google/callback and /sender/accounts/oauth/microsoft/callback. Configure GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, optional GOOGLE_OAUTH_REDIRECT_URI, MICROSOFT_OAUTH_CLIENT_ID, MICROSOFT_OAUTH_CLIENT_SECRET, optional MICROSOFT_OAUTH_TENANT_ID (defaults to common) and optional MICROSOFT_OAUTH_REDIRECT_URI in the protected application environment. Default callback URLs use https://bounce.raaduns.com. These provider credentials were not present in production at implementation time, so real provider authorization and end-to-end token exchange remain blocked until the CTO registers the OAuth applications and supplies credentials. The implementation does not send email; no sending adapter, campaign execution or provider SMTP/API test was enabled. OAuth refresh tokens are stored in the existing sender_credentials table as encrypted oauth_refresh_token envelopes; no schema migration was required. Automated tests use mocked provider responses and do not contact live provider accounts. Source implementation and tests are staged in the production tree; service restart and production activation have not yet been performed. OAuth application credentials are currently absent from the protected environment.
- Optional Sender-to-Bounce mailbox integration (2026-12-02): the Sender Accounts form exposes the same optional Bounce checkbox for every SMTP or provider-API identity. When selected, the operator supplies separate IMAP host, port, security mode, username and mailbox password; SMTP credentials and provider API tokens are never reused as IMAP credentials. The application performs a read-only IMAP connection and INBOX open, then creates a separate bounce_inboxes record with is_enabled=0. Successful verification records the current configuration fingerprint and a passed status; failure is recorded with a redacted diagnostic and the inbox remains paused. Activation remains a separate action in Bounce Management. Existing Bounce tables, scanner, processing, suppression, imports and retention logic are not changed. Duplicate inbox identities are rejected. No outbound email is sent. The integration uses the existing MAILBOX_ENCRYPTION_KEY and AES-256-GCM mailbox credential format.
- Seed Mailbox end-to-end diagnostics (2026-12-04): every enabled Sender Account automatically becomes a seed recipient; paused/disabled accounts are excluded. Each enabled SMTP sender sends one uniquely identifiable, low-volume test message to every enabled seed recipient (N × N matrix). The recipient's separate Bounce IMAP configuration is used read-only to search INBOX, Spam/Junk and other available folders by exact Message-ID. Results retain sender, recipient, SMTP response, message ID, folder placement, evidence and timestamps in `sender_seed_test_runs` and `sender_seed_test_results`; every run has expandable per-message history. Missing/unverified IMAP is `Awaiting IMAP Configuration`; SMTP acceptance is not represented as inbox delivery. Daily schedule defaults to 02:45 server-local time (`SENDER_SEED_CRON`); administrator-triggered manual runs are available at `/sender/seeds`. SMTP sending is implemented through Nodemailer for SMTP accounts only. Non-SMTP/provider API sending adapters remain unsupported and are recorded as such, not simulated. Seed inspection does not activate Bounce scanning or alter Bounce-owned records. Migrations `010_seed_mailbox_testing` and `014_seed_history_retention` are applied; migration 014 preserves test history when a sender account is deleted by nulling its live foreign-key reference while retaining sender/recipient email snapshots. Three real administrator-triggered runs have been recorded: 48 attempts total, 24 SMTP failures, 18 SMTP-accepted messages found in Inbox and 6 SMTP-accepted messages not found. All three runs completed with issues. The recorded start/finish timestamps currently produce negative durations because local and UTC time bases are mixed; see Section 26.8.
- Remaining Sender work: provider sending adapters for non-SMTP identities, report generation/snapshot scheduling, SMTP connectivity diagnostics independent of seed delivery, and confirmed outbound-IP/reverse-DNS diagnostics. DNS authentication checks and the Sender Health dashboard are implemented. Build provider adapters behind a small common contract; keep IMAP retrieval and SMTP sending responsibilities distinct.
- Seed mailbox diagnostics are CTO-authorised only within the low-volume sender-to-enabled-seed matrix defined above. Other live sender checks, diagnostic destinations outside that pool, bulk sending, automatic route enforcement and campaign execution remain separate approval gates. Use controlled fixtures for automated tests.
- Campaign Management foundation and CSV Standard Configuration are deployed under the authenticated application shell. Migration 010 and six Campaign-owned tables are applied. Registered database/internal/custom source adapters, Query Mode execution and n8n execution remain subsequent stages.
- Other live sender checks, external diagnostic destinations, automatic route enforcement and campaign execution remain separate approval gates. Back up only under the project `backup/` directory.



### 26.8 Current production reconciliation — 2026-12-04

**Sender Accounts and connection state**

- Production contains 8 Sender Accounts, all currently configured as SMTP identities: 3 enabled and 5 paused. Four encrypted Sender credential records exist. No Google/Microsoft OAuth Sender Account is registered.
- Google and Microsoft OAuth authorization routes and token-handling code exist, but `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `MICROSOFT_OAUTH_CLIENT_ID` and `MICROSOFT_OAUTH_CLIENT_SECRET` are absent from the protected production environment. Real provider authorization is therefore not operational.
- SMTP connection verification is implemented using Nodemailer's `transporter.verify()` authentication/connection check. It does not send a test email. The administrator-triggered action records Passed/Failed, UTC timestamp, sanitized diagnostic and a configuration/credential fingerprint. Changes to connection-critical settings invalidate verification; enabling an SMTP account requires a current Passed result and matching fingerprint.
- Migration `015_sender_smtp_verification.sql` is applied. Current database states: 1 Passed, 1 Failed and 6 Not Tested. Two of the three currently enabled SMTP accounts remain Not Tested; these are legacy enabled records that predate the new verification gate. New enable operations are guarded. Do not silently pause or reconfigure existing accounts as part of documentation work.
- The SMTP verification code is present in the production source tree and was loaded by the active application process (the process started after the updated router file timestamp). The migration, implementation, UI asset and regression tests are now committed and pushed to `main`; see Section 28.7.

**Domains, IPs and health**

- Production inventory: 8 sending domains, 8 domain/account associations and 4 IP records. The IP inventory may include endpoint candidates; a DNS-resolved SMTP hostname is not proof of the actual outbound source IP.
- Persisted evidence at the audit snapshot: 28 sender health-check records, 10 blacklist-check records and 0 generated health reports.
- The daily provider-isolated reputation schedule is registered in the active `server.js` process. The latest recorded provider run is 2026-12-04 01:30 UTC: Abusix has 4 Unknown results; MxToolbox has 3 Unavailable results and 3 Unknown results. No Listed or clear/Not listed verdict is established by these records. MxToolbox network lookups remain constrained by the account's zero network-request quota; Unavailable is not a clean result.
- The health dashboard and manual DNS recheck are implemented. SMTP connectivity diagnostics independent of the seed test, confirmed outbound-IP identity/reverse-DNS diagnostics and health-report generation remain incomplete. `sender_health_reports` is empty.

**Seed-mailbox diagnostics**

- The production seed pool is derived from enabled Sender Accounts and requires a separately verified Bounce IMAP mailbox for inspection. At the time of the three administrator-triggered runs, each run recorded 4 SMTP senders × 4 seed recipients (16 attempts per run; 48 attempts total). The current Sender Account inventory has since changed to 3 enabled SMTP accounts.
- Persisted outcomes: 24 SMTP failures, 18 SMTP-accepted messages found in Inbox, and 6 SMTP-accepted messages not found. SMTP acceptance is not treated as inbox placement.
- All three runs are `completed_with_issues`. Their stored `started_at` and `finished_at` values currently produce negative durations because the two timestamp paths use inconsistent local/UTC time bases. This is a confirmed data-quality defect; do not rewrite historical timestamps without a separately approved reconciliation plan.
- The daily seed schedule is registered in the active server process. The test-run history and per-message detail are persisted in `sender_seed_test_runs` and `sender_seed_test_results`.

**Remaining Sender gates**

- Reconcile the two legacy enabled SMTP accounts that lack Passed verification; CTO direction is required before changing their operational state.
- Provision Google/Microsoft OAuth application credentials before attempting real provider authorization.
- Correct seed-run timestamp consistency for future records and define a safe historical reconciliation approach.
- Complete independent SMTP diagnostics, confirmed outbound-IP/reverse-DNS evidence and immutable health-report generation.
- Preserve the approved boundary: no bulk sending, arbitrary test destinations, autonomous sender suspension or campaign dispatch is authorised by these implementations.


## 27. Campaign Management — CTO-approved three-module architecture (2026-12-02)

**Approval scope:** Implement Campaign Management as an independent workspace with three functional modules sharing one campaign engine. This architecture approval does not authorise live email sending, autonomous activation of sending, or changes to Sender Health or Bounce operations.

### 27.1 Workspace and ownership

- Campaign Management has its own dashboard, page routes, navigation and operational state under the existing `/campaigns` route namespace.
- Reuse the existing authenticated application shell, administrator authentication, CSRF controls, MySQL connection pool and audit infrastructure. Do not create a second login system or a separate application database.
- Campaign-owned persistent data uses the `campaign_*` table prefix. Shared administrator/session/audit infrastructure remains shared.
- The three modules operate through one shared campaign engine and one authoritative campaign-recipient ledger. Do not create three independent campaign engines or duplicate recipient identity/state.
- Campaign may read approved Sender Health status and Bounce suppression data through controlled, narrowly scoped read-only interfaces. It must not write to or alter Sender- or Bounce-owned tables, credentials, schedules, policies, health checks, suppression decisions or retention behaviour.
- Keep IMAP receiving and outbound sender-account registries separate. Campaign uses sender identities only through the approved Sender interface; it does not own or modify sender credentials.

### 27.2 Module 1 — Standard Configuration

Purpose: configure and prepare campaign audiences using standard, administrator-selectable data sources.

Supported source categories:
- CSV file imports.
- Registered database tables/connections.
- Internal system subscriber sources.
- Custom/third-party sources added through an explicit adapter contract.

Required capabilities:
- Select and associate a source with a campaign.
- Map source fields to the canonical campaign-recipient fields.
- Apply configurable filters before inclusion.
- Preview the mapped and filtered audience before committing it.
- Normalize recipient identity and deduplicate records deterministically.
- Apply suppression checks against the approved Bounce suppression interface before a recipient can enter an eligible audience.
- Preserve source identity and source-record reference for each imported recipient.
- Report source/import errors without silently dropping records.

Source credentials must be stored using protected secret handling and must never be returned to the browser or written to logs. A custom source is not considered supported until its adapter, validation, error handling and tests are implemented.

### 27.3 Module 2 — Query Mode

Purpose: select and maintain campaign audiences from registered database sources using administrator-controlled SQL selection.

Required capabilities:
- Register/select an approved database source and inspect its available schema metadata.
- Define SQL recipient-selection queries and validate their result shape before use.
- Preview matching records and counts before committing a query result to a campaign.
- Normalize and deduplicate selected recipients using the shared recipient identity rules.
- Apply the same suppression and eligibility checks as Standard Configuration.
- Persist the selected recipient snapshot in the authoritative campaign-recipient ledger, including source reference, campaign association, selection time and relevant record identity.
- Track recipient processing state and the result of each campaign stage without losing the original source reference; populate the campaign ledger from the selected query result and update each recipient's stage state as processing advances so the same source record is not selected or processed twice within the same committed campaign run.
- Support explicitly configured stage-level MySQL SQL/API hooks for approved source-record updates and third-party system hand-offs. Each configured stage may define its own bounded action, success/failure mapping and idempotency key; stage actions must not imply permission to dispatch email.

Safety and integrity requirements:
- Audience selection must be read-only against source databases.
- Stage SQL/API hooks are separate, explicitly configured operations; they must use parameterized inputs, allow-listed operations/fields, bounded scope, audit records and verifiable outcomes.
- Never execute arbitrary SQL supplied by an imported row, recipient, workflow payload or external system.
- Preview the affected scope before a source-record update. Failed or uncertain updates must be reported as failed/unknown, not successful.
- Campaign-recipient ledger records remain the authoritative record of which recipients were selected and their campaign-stage outcomes. Re-running a query must not silently rewrite the historical recipient set for an already committed campaign run.

### 27.4 Module 3 — Advanced n8n Integration

Purpose: connect Campaign Management to n8n for controlled workflow orchestration and isolated third-party execution.

Required capabilities:
- Configure and verify an n8n connection.
- Import/discover available workflows.
- Associate an approved workflow with a campaign or campaign stage.
- Explicitly activate or deactivate the integration/workflow association.
- Trigger an authorised workflow execution.
- Monitor execution state and progress.
- Inspect execution details, inputs/outputs and sanitized errors.
- Retry failed executions under configurable retry rules and thresholds.
- Configure failure handling, retry limits, backoff/threshold behaviour and terminal failure outcomes.

Integration safeguards:
- n8n is an execution integration, not the authoritative campaign or recipient database.
- Persist workflow association, execution reference, status, timestamps, retry count and sanitized result/error evidence in Campaign-owned records.
- Use authenticated server-to-server requests, protected credentials, request timeouts, idempotency keys and bounded retries.
- Isolate third-party execution failures so they do not block unrelated campaigns or affect Bounce/IMAP scanning and Sender Health monitoring.
- Do not allow workflow payloads to override campaign ownership, recipient identity, suppression outcomes or administrator permissions.
- Workflow activation is not permission to send email. Campaign sending remains disabled until a separate explicit CTO approval and operational activation gate.

### 27.5 Shared campaign engine and recipient controls

- Standard Configuration, Query Mode and Advanced n8n Integration must use the same campaign lifecycle, recipient identity, deduplication, suppression and audit services.
- A single authoritative campaign-recipient ledger records campaign membership, source provenance, suppression/eligibility decision, stage/workflow association, execution references, retry state and final outcome.
- Enforce uniqueness at the database level for campaign-recipient identity so concurrent imports, query runs and workflow callbacks cannot create duplicate recipients.
- Treat Bounce suppression as authoritative and read-only. Recheck suppression at the final pre-execution boundary; a suppressed recipient must not be released by a campaign-side override.
- Sender Health is advisory input to campaign readiness. Campaign must not automatically alter sender status, route, credentials or health-check schedules.
- Every configuration change, import, query commit, workflow association/activation, execution, retry, suppression exclusion and source-record update must be auditable with actor, timestamp, target and outcome.
- Apply tenant/source boundaries and parameterized database access consistently. Do not expose source credentials, n8n tokens or provider secrets in UI, audit details or execution logs.

### 27.6 Explicit execution boundary

- Campaign audience configuration, query preparation, workflow configuration and execution monitoring may be implemented independently of live sending.
- No automatic sending activation is permitted.
- No live campaign email, bulk send, arbitrary SMTP send or test send is authorised by this architecture approval.
- A campaign may not send merely because a sender account is enabled, a workflow is active, an audience is populated or a schedule is due.
- Live sending requires a separate CTO approval covering sending provider/route, recipient eligibility, consent/compliance policy, rate limits, suppression recheck, approval workflow, stop controls, audit evidence and controlled production test.
- Until that approval, campaign execution must operate in non-sending/dry-run mode and any workflow path capable of dispatching messages must remain disabled or safely stubbed.

### 27.7 Implementation sequence and acceptance gates

1. **Satisfied 2026-12-02:** Secure and record a traceable, recoverable platform baseline. Evidence is recorded in Section 30.1; do not repeat baseline work unless release provenance changes.
2. Implement the independent Campaign dashboard, navigation and shared campaign engine foundation.
3. Implement Standard Configuration with source adapters, field mapping, filters, preview, deduplication and suppression checks.
4. Implement Query Mode with read-only audience selection, preview/commit, authoritative recipient ledger and separately governed SQL/API stage hooks.
5. Implement Advanced n8n Integration with connection management, workflow discovery/association, explicit activation/deactivation, execution monitoring, inspection and configurable retry/failure handling.
6. Run migrations additively using only `campaign_*` tables. Do not alter existing Bounce or Sender schemas or data.
7. Test each module with fixtures and isolated test integrations. Test deduplication under concurrency, suppression enforcement, query safety, source-record update rollback/verification, n8n timeouts, duplicate callbacks, retry thresholds, partial failures, audit evidence and cross-workspace isolation.
8. Verify Bounce processing, IMAP scanning, retention and Sender Management regressions before any Campaign deployment.
9. Production deployment is a separate CTO-directed step. The implementation must not activate live sending.

**Acceptance:** Each of the three modules is independently navigable, shares the campaign engine and recipient ledger, passes its module and cross-module tests, preserves Bounce/Sender boundaries, records auditable outcomes, and cannot send email without the separate explicit sending approval.

## 28. Production system baseline and deployment reconciliation — 2026-12-04

**Purpose:** Record the current production code, active runtime, applied database schema, module inventory, live row counts, Git state and verification evidence. This section is the current baseline; earlier snapshots remain historical and must not be used as current counts.

**Evidence date:** 2026-12-04. Counts are point-in-time production observations and will change as the application processes mail and administrators operate the system.

**Status vocabulary:** *Implemented* means the code exists; *deployed/active* means the running production process is using it; *verified* means a corresponding runtime/database/test check was performed. These terms are not interchangeable.

### 28.1 Runtime and deployment

| Component | Current observed value |
|---|---|
| Operating system | Ubuntu 22.04.5 LTS |
| Application entry | `app.js` → `server.js` |
| Active application runtime | Node.js v24.6.0 |
| Active Node executable | `/usr/local/lib/nodejs/node-v24.6.0/bin/node` |
| Interactive shell Node | v22.23.3 (not the active application runtime) |
| npm CLI | 10.9.9 |
| Application listener | `127.0.0.1:3036` behind Nginx |
| Health endpoint | `GET /health` returned `status=ok`, `database=connected` (HTTP 200) |
| Production service | `bounce_raaduns_com.service` / hosting-managed process |

The active Node process was observed running `./app.js` under Node v24.6.0. The SMTP verification router file timestamp preceded the active process start time, so the current process loaded the verification implementation. The interactive shell's Node v22.23.3 is not the production application runtime.

### 28.2 Application architecture

- Server-rendered Node.js / Express application; no separate frontend framework is deployed.
- MySQL is the shared application database; static browser assets are served from `public/`.
- Authenticated workspaces share administrator authentication/session, CSRF protection, navigation and audit infrastructure.
- Bounce, Sender and Campaign have separate route namespaces and table ownership. `bounce_*`, `sender_*` and `campaign_*` records are not interchangeable.
- Production startup is managed by the hosting environment; Nginx proxies requests to the local application listener.
- Existing schedules registered in `server.js` include five-minute Bounce scanning, daily seed diagnostics, daily Sender reputation checks and daily log retention. Schedule registration does not guarantee that an external provider returns a usable result.

### 28.3 Deployed workspace and module inventory

| Workspace / module | Current code/runtime state | Boundary or remaining work |
|---|---|---|
| Bounce Management | Deployed and operational | Existing IMAP ingestion, parser/classifier, Bounce Records, suppression, scan history and retention |
| Bounce Source connections | IMAP only | POP3, Microsoft Graph, Gmail API and other inbound adapters are not implemented |
| Sender workspace/navigation | Deployed | Shares authentication/session/audit infrastructure |
| Sender Accounts | Deployed and active | SMTP account CRUD, encrypted credentials, OAuth route implementation, SMTP verification; live OAuth credentials absent |
| Sender Domains & IPs | Deployed | Domain/account associations, DKIM selector registry, DNS discovery and endpoint candidate inventory |
| Sender Health Checks | Deployed | DNS evidence dashboard and manual DNS recheck; independent SMTP/reverse-DNS diagnostics and report generation remain incomplete |
| Sender Blacklist Monitoring | Deployed | Abusix and MxToolbox provider-specific evidence; current results are Unknown/Unavailable, not clean verdicts |
| Seed Mailbox diagnostics | Deployed and active | SMTP-only N×N tests to enabled seed recipients; three real manual runs recorded; timestamp defect remains |
| Campaign foundation | Deployed | Campaign routes, dashboard, campaign records, recipient ledger and CSV Standard Configuration |
| Campaign database sources | Code deployed; migration applied | Registration code is mounted, but no external source is registered and encryption key is absent |
| Campaign Query Mode | Not implemented | SQL selection, preview and immutable query snapshot remain pending |
| Campaign Advanced n8n Integration | Not implemented | Connection, workflow discovery/import, execution and reconciliation remain pending |
| Live Campaign sending | Not authorised / not implemented | No campaign dispatch path is enabled |

### 28.4 Database schema and live data baseline

Production database engine: MySQL 8.0.46 (from the production runtime baseline). The current database contains **36 application base tables**, all application-owned records remaining within the established table prefixes/shared infrastructure.

**Applied migrations:** `schema_migrations` contains 17 applied migration records:

`001_initial`, `002_mailbox_imports`, `003_suppression_dry_run`, `004_mailbox_verification`, `005_pause_unverified_mailboxes`, `006_scan_run_traceability`, `007_log_retention`, `008_retention_future_mailboxes`, `009_retention_policy_archive`, `009_sender_management`, `010_campaign_core`, `010_seed_mailbox_testing`, `011_campaign_source_credentials`, `012_sender_domain_accounts`, `013_sender_domain_dkim_selectors`, `014_seed_history_retention`, `015_sender_smtp_verification`.

The numbered migration identifiers are not globally unique (`009` and `010` each have two distinct migration names); use the exact `schema_migrations.version` strings rather than assuming a simple numeric sequence. Migration `015_sender_smtp_verification` is applied in production and its SQL file is included in the current Git baseline.

**Live table inventory:** 36 base tables comprise shared authentication/settings/audit tables, 11 Bounce-owned tables, 13 Sender-owned tables and 7 Campaign-owned tables. Shared tables are `admin_sessions`, `admin_users`, `app_settings`, `audit_logs` and `schema_migrations`. Bounce-owned tables are `bounce_inboxes`, `bounce_logs`, `bounce_mailbox_imports`, `bounce_processing`, `bounce_retention_audit`, `bounce_retention_policies`, `bounce_retention_policy_mailboxes`, `bounce_retention_runs`, `bounce_scan_logs`, `bounce_scan_records` and `bounce_suppressions` (11 tables). Sender-owned tables are listed in Section 26.6 (13 tables). Campaign-owned tables are `campaign_campaigns`, `campaign_runs`, `campaign_sources`, `campaign_source_credentials`, `campaign_stages`, `campaign_recipients` and `campaign_recipient_stages` (7 tables). The inventory categories above sum to 36.

**Selected live row counts at the audit snapshot:**

| Data set | Count |
|---|---:|
| Bounce inboxes | 8 |
| Bounce records (`bounce_logs`) | 155,795 |
| Processing records (`bounce_processing`) | 156,795 |
| Scan history (`bounce_scan_logs`) | 3,829 |
| Active suppression records | 14,852 |
| Sender Accounts | 8 |
| Sender credentials | 4 |
| Sender domains | 8 |
| Domain/account associations | 8 |
| Sender IP records | 4 |
| Sender health checks | 28 |
| Sender blacklist checks | 10 |
| Sender health reports | 0 |
| Seed test runs | 3 |
| Seed test results | 48 |
| Campaign campaigns / runs / sources / recipients | 0 records in each table |

Campaign also has zero rows in `campaign_source_credentials`, `campaign_stages` and `campaign_recipient_stages`. The seven Campaign tables exist but have no production records at this snapshot.

**Bounce operational evidence:** All 8 registered Bounce inboxes are enabled and have passed connection verification. Six historical imports are completed and two remain running with recent progress timestamps. Twelve scan-log rows remain marked `running` (11 historical-import rows and 1 legacy row), including records older than 38 hours; reconcile these with import and processing evidence before deciding whether they are stale. Active suppression count (14,852), Bounce records marked suppressed (14,852) and corresponding `subscriber.suppression_applied` audit events (14,852) reconcile at the audit snapshot. One enabled 30-day captured-record retention policy applies to all mailboxes, with 90-day audit retention.

**Bounce progress semantics issue:** `processed_messages` is incremented by subsequent incremental scans while `total_messages` is refreshed from the current INBOX UID count. A completed mailbox can therefore show processed greater than discovered (observed example: 5,776 processed versus 4,776 discovered). Historical-import progress and ongoing incremental totals must be presented separately; do not reset or falsify the underlying cursor/counts as a cosmetic fix.

### 28.5 Sender and Campaign configuration baseline

**Sender Accounts:** 8 SMTP identities: 3 enabled and 5 paused. Credential rows: 4. SMTP verification states: 1 Passed, 1 Failed and 6 Not Tested. Two currently enabled accounts remain Not Tested because they predate the new verification gate; the new enable path requires a current Passed state and matching fingerprint. No non-SMTP OAuth account is registered.

**Provider credentials:** `SENDER_ENCRYPTION_KEY`, `ABUSIX_DNSBL_API_KEY` and `MXTOOLBOX_API_KEY` are configured. Google and Microsoft OAuth client ID/secret values are absent. `CAMPAIGN_SOURCE_ENCRYPTION_KEY` is absent, so Campaign database-source registration cannot complete credential encryption until the key is provisioned.

**Sender reputation:** The active server process registers the daily provider-isolated reputation schedule. The latest persisted provider run at the audit snapshot (2026-12-04 01:30 UTC) contains 4 Abusix Unknown results, 3 MxToolbox Unavailable results and 3 MxToolbox Unknown results. No Listed or Not listed verdict is established. MxToolbox account network quota remains zero; an unavailable lookup is not evidence of a clean IP. Health-report table remains empty.

**Seed testing:** Three manual administrator-triggered runs cover 4 senders × 4 seed recipients each (48 attempts). Outcomes: 24 SMTP failures, 18 SMTP-accepted messages found in Inbox and 6 SMTP-accepted messages not found. All three runs completed with issues. `started_at` and `finished_at` use inconsistent local/UTC time bases and currently yield negative durations of approximately 58 minutes. Correct future writes and separately approve any historical reconciliation.

**Campaign:** Seven Campaign tables are present. CSV Standard Configuration is deployed. Registered MySQL/MariaDB database-source registration code is mounted and migration 011 is applied, but there are no registered sources/credentials and `CAMPAIGN_SOURCE_ENCRYPTION_KEY` is missing. Query Mode and Advanced n8n Integration are not implemented. No live campaign sending is enabled.

### 28.6 Dependency and verification snapshot

- Active production application runtime: Node.js v24.6.0; shell CLI: v22.23.3; npm 10.9.9.
- Root dependency versions recorded in the previous production dependency audit include Express 5.3.0, mysql2 3.26.0, imapflow 2.12.2, mailparser 3.15.1, `email-bounce-parser` 2.0.0, `@postalsys/bounce-classifier` 3.1.0 and node-cron 4.6.0. The session-store nested dependency includes mysql2 3.10.2; retain this as a dependency-tree discrepancy until a fresh dependency audit is performed.
- `GET /health`: HTTP 200, `status=ok`, `database=connected`.
- `npm run check`: passed on the current production working tree on 2026-12-04.
- `npm test`: all configured test scripts passed on the current production working tree on 2026-12-04 (18.84 seconds). Tests include Bounce processing/import/suppression, Sender account/OAuth/domain/health/blacklist/seed paths, Campaign core/CSV/database-source validation and workspace navigation.
- Test output included two `[sender-discovery]` diagnostic messages from mocked failure-path tests; the test process continued and exited successfully. These messages are not evidence of a production discovery failure.
- The automated suite validates code paths and fixtures; it does not prove live Google/Microsoft OAuth, real external Campaign database registration, successful MxToolbox network lookups or clean Abusix results.

### 28.7 Git, deployment and known discrepancies

- Current branch: `main`; upstream: `origin/main`.
- Latest commit at audit time: `cccd6203c158d608d0329a9cd4d837ea137e588a` (`chore: sync audited sender health and infrastructure work`, 2026-12-04).
- The SMTP verification source, UI asset, migration and regression tests have been reconciled into the repository baseline. The migration was already applied in production; it was not re-executed during Git reconciliation.
- The active application process had already loaded the SMTP verification implementation before this Git reconciliation. No application restart, schema change, mailbox change, sender-state change or runtime configuration change was required for the repository operation.
- Git reconciliation commits and pushes only the current application/specification/test/migration files verified as in use. Historical backup directories and the ignored `server.js.deploying` artifact are excluded; their server-side cleanup is a separate reviewed operation.

**Open reconciliation items:**

1. Reconcile the 12 scan-log rows still marked running against their import state and processing records; preserve evidence.
2. Separate historical-import counters from ongoing incremental scan totals in operational reporting.
3. Fix future seed-run timestamp consistency and approve a separate approach for historical negative durations.
4. Resolve the two enabled SMTP accounts that are Not Tested; CTO direction is required before pausing or changing them.
5. Provision Google/Microsoft OAuth application credentials if provider authorization is required.
6. Provision `CAMPAIGN_SOURCE_ENCRYPTION_KEY` before registering external Campaign database sources.
7. Obtain usable MxToolbox network quota and conclusive Abusix evidence before interpreting blacklist status as clear/listed.
8. Generate immutable Sender health reports; the current report table is empty.
9. Resolved 2026-12-04: migration 015 and its corresponding implementation, UI asset and tests are committed and pushed to `main`; the production working tree is clean and tracks `origin/main`.
10. Implement Query Mode and Advanced n8n Integration only within the approved Campaign architecture and CTO decision gates.

### 28.8 Change boundary

This baseline/specification update changes documentation only. It does not modify application behaviour, database rows/schema, credentials, schedules, mailbox settings, sender activation state, Campaign records, Git history or production service state. Any remediation above requires a separately approved implementation step.

## 29. Campaign Management — Exhaustive Functional and Technical Specification

**Status:** Detailed engineering specification derived from the CTO-approved architecture in Section 27.  
**Approval boundary:** This section expands the approved scope into implementation requirements. It does not authorise live email sending, production dispatch, changes to Bounce/Sender-owned data, or unapproved external integrations. Any item explicitly marked **CTO decision required** remains unresolved and must not be guessed by engineering.  
**Current state:** Campaign foundation and CSV-based Standard Configuration import are deployed. Registered database sources, Query Mode execution and Advanced n8n Integration remain unimplemented. The baseline gate in Section 27.7 was satisfied as recorded in Section 30.1. Remaining module gates and CTO decisions still apply.

### 29.1 Product objective

Campaign Management is an independent workspace for preparing campaign audiences, selecting and maintaining recipients, orchestrating campaign stages and integrating approved third-party n8n workflows. It provides controlled visibility into each recipient's source, eligibility, campaign membership, stage progress, workflow execution and final non-sending outcome.

The product consists of three independently navigable modules that share one campaign lifecycle, one recipient identity model, one authoritative recipient ledger and common audit, suppression and execution-control services:

1. Standard Configuration — configure audiences from CSV, registered database sources, internal system subscriber sources and supported custom adapters.
2. Query Mode — select audiences through administrator-authored SQL against registered sources, then track each selected record through campaign stages.
3. Advanced n8n Integration — connect to n8n, discover/import workflows, associate them with campaigns/stages, control workflow activation and execution, monitor results and enforce configurable failure/retry rules.

The modules are alternative and composable ways to prepare or process a campaign audience; they are not separate campaign products or independent recipient stores.

### 29.2 Terminology and core records

- **Campaign:** A named operational container with configuration, one or more audience sources, stage definitions, lifecycle status and audit history.
- **Campaign run:** An immutable execution instance of a campaign configuration. Re-running a campaign creates a distinct run and recipient snapshot; it must not silently rewrite an earlier run.
- **Source:** A CSV file, registered database table/connection, internal subscriber source or supported custom adapter from which candidate recipients are obtained.
- **Source record:** The original row/entity in a source, identified by its source connection, table/adapter and stable source key where available.
- **Recipient:** A normalized campaign contact represented in the campaign-owned ledger. A recipient record retains its source provenance and campaign/run association.
- **Recipient ledger:** The authoritative Campaign-owned record of which recipients were selected, excluded, eligible, processed, retried or completed for a campaign run.
- **Stage:** An ordered, configured step in a campaign run. A stage may perform a permitted data operation or invoke an approved workflow. It does not implicitly send email.
- **Stage action:** A configured SQL/API operation or workflow invocation associated with a stage.
- **Workflow association:** A Campaign-owned reference connecting a selected n8n workflow to a campaign or stage.
- **Workflow execution:** A specific n8n execution attempt with an external execution reference and locally recorded status/result.
- **Suppression decision:** A Campaign-side record of a read-only eligibility check against the authoritative Bounce suppression interface. Campaign does not own the suppression decision.
- **Dry-run:** A non-dispatch execution mode in which selection, validation, ledger transitions, permitted non-sending actions and workflow monitoring can be tested without sending email or invoking an unapproved dispatch path.

### 29.3 Workspace information architecture

Campaign Management must retain its own independent dashboard, navigation and page routes under the existing authenticated application shell. The module switcher continues to provide Bounce, Sender and Campaign workspace navigation.

Required Campaign navigation:

- Overview
- Campaigns
- Standard Configuration
- Query Mode
- n8n Integration
- Recipient Ledger
- Activity / Audit

The implementation may use shared page components where appropriate, but each module must have a clear dedicated destination and active navigation state. Do not merge Campaign operational screens into Bounce or Sender navigation.

#### 29.3.1 Overview dashboard

The dashboard must present a reliable snapshot of Campaign operations, not fabricated or inferred metrics. It should show, where data exists:

- Total campaigns by lifecycle state.
- Recent campaign runs and their status.
- Candidate, imported, selected, duplicate, suppressed, eligible and failed recipient counts.
- Recipient stage-state distribution.
- Active and inactive n8n workflow associations.
- Workflow executions by status, including retries and terminal failures.
- Recent configuration changes and operational errors.
- Explicit non-sending/dry-run status while live sending is not approved.

Every metric must be derived from Campaign-owned records or a documented read-only integration. Empty states must distinguish “not configured”, “no records yet”, “not connected” and “temporarily unavailable”. A dashboard must not imply that a workflow or campaign is sending.

#### 29.3.2 Campaign list and detail

Campaign list requirements:
- Search by campaign name or identifier.
- Filter by lifecycle state, source mode, date and owner/creator where supported by the existing administrator model.
- Display campaign name, state, source mode, last run, recipient totals and latest activity.
- Provide explicit actions permitted by the campaign's current state.
- Do not expose a Send or Bulk Send action in the approved non-sending release.

Campaign detail requirements:
- Summary and lifecycle state.
- Configuration and source associations.
- Run history.
- Recipient ledger view scoped to the campaign/run.
- Stage sequence and per-stage status.
- SQL/API stage-action configuration where applicable.
- n8n workflow associations and execution history.
- Suppression/eligibility summary.
- Audit history and error details.
- Clear separation between editable draft configuration and immutable committed run snapshots.

### 29.4 Campaign lifecycle and run lifecycle

The implementation must represent campaign configuration state separately from campaign-run execution state.

Minimum conceptual campaign states:
- Draft — being configured; not committed for processing.
- Configured — required configuration is valid and saved.
- Paused — administrator has paused further campaign processing.
- Archived — removed from normal active views; retained for audit/history.

Minimum conceptual run states:
- Pending — committed run awaiting processing.
- Preparing — source selection/import and recipient validation are in progress.
- Ready — recipient snapshot is committed and validation is complete.
- Running — one or more permitted stages are processing.
- Paused — processing is intentionally stopped by an administrator or configured control.
- Completed — all configured non-sending stages reached a terminal successful/accepted outcome.
- Completed with errors — run reached a terminal state with one or more failed/excluded records.
- Failed — run-level failure prevents continuation.
- Cancelled — administrator explicitly stopped the run.

These are required semantic states; implementation may use equivalent internal values if all transitions and UI labels remain unambiguous.

Lifecycle rules:
- Saving a draft must not import or execute a campaign.
- Committing a run creates an immutable run snapshot of the campaign configuration and recipient selection.
- A change to campaign configuration after a run is committed applies to a future run, not retrospectively to the committed run.
- Pause prevents new stage work from being claimed. In-flight external operations must be reconciled; they must not be falsely reported as cancelled if the remote system may have completed them.
- Resume continues eligible pending/retryable work using idempotency controls.
- Cancellation is audited and must not erase the recipient ledger or external execution evidence.
- Archive must not delete source evidence, run history, recipient ledger entries or audit records.
- No scheduled time, active workflow or enabled sender account can bypass the non-sending gate.

**CTO decision required:** Confirm whether campaign states should include additional states such as Approved or Scheduled before those states are exposed as operational controls. Do not infer an approval/sign-off process from the existence of a state label.

### 29.5 Canonical recipient data contract

Every source adapter must map to a shared canonical recipient structure. The logical contract is:

| Field | Requirement |
|---|---|
| recipient identity | Stable normalized identity used for deduplication within the defined uniqueness scope |
| email address | Optional until required by a future approved channel; normalized when present |
| phone number | Optional; preserve source value and normalize only under an approved country/format rule |
| display name | Optional |
| source type | CSV, registered database, internal system or named custom adapter |
| source connection/reference | Campaign-owned source reference; never raw credentials |
| source record key | Stable source identifier when available |
| source row/reference | Original row number or adapter-specific record reference |
| campaign ID | Required |
| campaign run ID | Required for committed recipient snapshots |
| mapping snapshot | Mapping used when the recipient was selected |
| eligibility status | Pending, eligible, suppressed, invalid or review-required, as applicable |
| suppression evidence reference | Reference to the read-only Bounce result; no Campaign-side override |
| recipient processing status | Current state in the campaign run |
| created/updated timestamps | Server-generated timestamps |

The exact database columns and normalization algorithm must be finalised during schema design. Do not assume email is the only future recipient identity; do not invent phone-country defaults or merge contacts across different source identities without a CTO-approved identity policy.

Deduplication must be deterministic and enforced in application logic and database constraints. The uniqueness scope must distinguish at minimum the committed campaign run from other runs, so the same recipient can intentionally participate in a later run while never being duplicated within the same run.

**CTO decision required:** Approve the initial recipient identity key and normalization policy (for example, normalized email as the initial key where email exists, with source-record identity retained). Until confirmed, preserve source identity and do not merge records based on speculative matching.

### 29.6 Module 1 — Standard Configuration: detailed requirements

#### 29.6.1 Source registration and selection

The operator must be able to select one of the supported source categories:
- Upload a CSV file for a campaign/run.
- Select a previously registered database connection and permitted table/view.
- Select an internal system subscriber source exposed by an approved internal adapter.
- Select a custom/third-party source only when a supported adapter has been installed and registered.

A source configuration must show:
- Source name and type.
- Connection/adapter status.
- Selected table/resource where applicable.
- Last verification time and result where applicable.
- Available fields/schema metadata.
- Credential status without displaying secret values.
- Whether the source is available, disabled or requires re-verification.

Database connection setup must reuse protected secret handling patterns where available. Credentials are stored server-side, encrypted or otherwise protected according to the platform's approved secret-management implementation, and never returned to browser responses or logs. Connection testing must be read-only.

#### 29.6.2 CSV import workflow

Required user flow:
1. Select or create a campaign draft.
2. Upload a CSV file.
3. Validate file type, size and encoding before parsing.
4. Read and display detected headers and a safe sample preview.
5. Allow the operator to map CSV columns to canonical recipient fields.
6. Validate required mappings and report missing/invalid values.
7. Configure optional filters.
8. Preview candidate, valid, invalid, duplicate and suppression-excluded counts.
9. Confirm import/commit into a specific campaign run.
10. Persist import summary, mapping snapshot, source file metadata and row-level errors.

CSV safeguards:
- Do not trust filename, MIME type or browser-provided metadata as proof of file content.
- Enforce configurable upload limits; exact maximum file size and row count require CTO decision before production.
- Reject malformed files safely and report actionable row/column errors.
- Do not execute formulas, macros, embedded links or imported content as code.
- Escape imported values when displayed.
- Preserve the original uploaded file only if a retention policy and protected storage location are explicitly defined; otherwise retain a content hash and necessary parsed provenance without leaving files in a public directory.
- Avoid logging full recipient data or sensitive source content.
- Import must be repeat-safe. Re-uploading the same file into the same committed run must not create duplicate ledger entries.

**CTO decision (2026-12-02):** Approved defaults are 5 MB maximum file size, 10,000 data rows, comma delimiter, UTF-8 (including UTF-8 BOM), and no original-file retention. The application retains the SHA-256 content hash, sanitized filename, mapping, byte count and import metadata only. The implementation also enforces a 100-column maximum as a defensive parser bound.

#### 29.6.3 Database table source workflow

- Select a registered connection.
- Discover schema metadata using read-only metadata queries.
- Select an allowed table or view from the connection's permitted scope.
- Select fields and map them to canonical recipient fields.
- Configure filters using a controlled builder; raw SQL audience selection belongs to Query Mode.
- Preview records and counts before import.
- Commit a stable recipient snapshot into a campaign run.
- Store the source connection reference and source record key for traceability.
- Surface rows that cannot be read, mapped or normalized without silently discarding them.

Use a least-privilege database account. Standard Configuration source access must not require write permission merely to import recipients.

#### 29.6.4 Internal subscriber source

- Expose internal subscriber data through a dedicated adapter/service contract, not ad hoc table access from UI code.
- Respect the actual internal subscriber schema and approved access scope.
- Keep source selection and audience inclusion separate from Bounce suppression.
- Query the authoritative Bounce suppression interface for eligibility; never infer suppression only from a Campaign-local cache.
- Do not modify subscriber records through Standard Configuration.

#### 29.6.5 Custom source adapter contract

A custom adapter is supported only after implementation and tests. Each adapter must define:
- Stable adapter identifier and display name.
- Authentication/credential requirements.
- Connection verification.
- Schema/field discovery or an explicit fixed field contract.
- Paginated/batched record retrieval.
- Stable source-record identity.
- Field mapping into the canonical recipient contract.
- Timeout, rate-limit and retry behaviour.
- Error classification and safe diagnostics.
- Idempotent import behaviour.
- Secret redaction and audit events.
- Contract tests and failure tests.

A generic “custom source” UI must not imply that arbitrary integrations work without an adapter.

### 29.7 Module 2 — Query Mode: detailed requirements

#### 29.7.1 Registered source and schema discovery

- Query Mode uses a registered, explicitly selected source connection.
- Schema discovery is read-only and exposes only approved schemas/tables/columns.
- The UI must show the active source clearly before SQL is authored or executed.
- Query execution must use a dedicated least-privilege read-only database identity wherever supported.
- A source connection must not be assumed to be the Campaign application's own database; connection boundaries must be explicit.

#### 29.7.2 Query authoring and validation

- Allow an administrator to author a SQL SELECT query for recipient selection.
- Validate the query before execution and reject statements or constructs outside the approved read-only query contract.
- Bind parameters safely; never concatenate untrusted UI values into SQL.
- Restrict access to approved schemas/tables/columns.
- Apply statement timeout, result-row limits and bounded fetch sizes.
- Do not permit multi-statement execution, DDL, DML, stored procedure calls, administrative commands or writes in an audience-selection query.
- Display source, query label, validation result and execution timestamp.
- Store the approved query text/configuration and a version/hash in Campaign-owned records, with secrets and sensitive parameter values redacted.
- Do not execute SQL supplied by recipient rows, imported data, n8n payloads or external callback content.

The exact SQL parser/allow-list implementation is an engineering design decision, but it must enforce the read-only contract server-side. Frontend validation alone is insufficient.

#### 29.7.3 Preview and commit

Before commit, display:
- Candidate row count.
- Sample mapped records.
- Mapping/result-shape validation.
- Missing required fields.
- Invalid records.
- Duplicate records within the candidate result.
- Records already present in the same run.
- Suppressed records and exclusion reasons, using the Bounce interface.
- Estimated processing workload.

Commit creates an immutable recipient snapshot for a campaign run. The query is not a live dynamic audience after commit. Re-executing or editing the query must create a new preview and, when explicitly committed, a new run/snapshot. It must not silently replace the prior run's ledger.

For large result sets, use bounded pagination/batching and resumable processing. Persist batch progress so a failed import can resume without duplicating recipients.

#### 29.7.4 Recipient and source-record stage updates

The campaign ledger is authoritative for Campaign processing state. Each stage transition must record:
- Campaign and run.
- Recipient ledger ID.
- Stage ID and stage sequence.
- Attempt number.
- Start/end timestamps.
- Operation type.
- Outcome: pending, running, succeeded, failed, skipped, retryable or unknown.
- Sanitized result/error details.
- Idempotency key and external reference where relevant.
- Actor or initiating process.

The system must update the ledger after each stage outcome and preserve the source record reference. A completed stage must not be repeated on resume unless the operation is explicitly retryable and idempotent.

#### 29.7.5 Stage-level MySQL SQL/API hooks

Each stage may have a separately configured action:
- No external action (ledger-only stage).
- A pre-approved parameterized MySQL operation.
- A configured HTTP/API integration using a registered endpoint/credential.

Stage action configuration must include:
- Action type and descriptive name.
- Registered source/endpoint reference.
- Approved operation/template identifier.
- Explicit input mapping from canonical recipient/ledger fields.
- Allowed target table/fields or API operation.
- Parameter definitions and validation.
- Expected success condition and response mapping.
- Timeout and retry policy.
- Idempotency strategy.
- Maximum affected-record scope where relevant.
- Audit and verification strategy.

SQL stage actions must not accept arbitrary executable SQL from row data or workflow payloads. Use pre-approved parameterized statements or templates and allow-listed operations/fields. The operator must preview the affected scope before activation. For source-record updates, constrain the update by stable source key and expected prior value/version where supported; verify affected rows and report zero, multiple, failed or uncertain outcomes accurately.

API stage actions must use registered HTTPS endpoints unless an explicit approved exception exists, protected credentials, bounded request/response sizes, timeouts, response validation and secret redaction. Do not allow an arbitrary URL from imported data to become an outbound request target.

A stage action failure must not be represented as success. If the remote system may have accepted an operation but the response was lost, mark the outcome unknown and reconcile before retrying.

**CTO decision required:** Approve which registered database sources may be updated by stage hooks, whether the initial release permits any write-capable stage hook in production, and the approved API endpoint registration policy.

### 29.8 Module 3 — Advanced n8n Integration: detailed requirements

#### 29.8.1 Connection management

- Provide an n8n connection configuration screen.
- Store base URL and authentication material server-side using protected secret handling.
- Verify connectivity and authentication before marking the connection verified.
- Display connection state, last verification time and sanitized diagnostics.
- Support explicit disconnect/deactivate controls.
- Never display stored API keys/tokens after save or include them in logs, browser payloads or audit details.
- Use server-to-server requests with TLS verification, request timeouts and bounded response sizes.
- Validate the configured base URL and prevent requests to disallowed local/private destinations unless explicitly approved for the deployed n8n topology.

**CTO decision required:** Confirm the authoritative n8n instance/base URL, authentication method, whether one or multiple n8n instances are required, and whether the production integration may access workflow activation APIs or only read/execute approved workflows.

#### 29.8.2 Workflow discovery and import

- Discover workflows available to the configured n8n identity.
- Show workflow name, stable external workflow ID, active/inactive state and available metadata.
- Allow an administrator to import/register a workflow reference into Campaign.
- Importing a workflow must not automatically activate it.
- Store a local workflow snapshot/reference and the external workflow ID; n8n remains authoritative for workflow definition and execution.
- Refresh metadata without silently overwriting local Campaign associations or execution history.
- Handle deleted, unavailable or permission-revoked workflows as disconnected/unavailable, not as successful.

#### 29.8.3 Workflow association and control

- Associate a workflow with a campaign or a specific stage.
- Validate association compatibility before saving.
- Display association owner, target campaign/stage, external workflow ID, active state and last execution.
- Provide explicit activate/deactivate controls for the Campaign integration association and, only if authorised, the remote n8n workflow itself. These are distinct controls and must not be conflated.
- Activation must require an authenticated administrator action, CSRF protection, confirmation and audit record.
- Deactivation prevents new executions from being initiated through Campaign; it must not claim to cancel a remote execution already in progress.
- Workflow activation is not email-send authorisation.

#### 29.8.4 Execution contract

A Campaign-initiated workflow execution must include a controlled payload containing only approved fields, such as:
- Campaign ID and run ID.
- Campaign stage ID.
- Recipient ledger ID and approved canonical recipient fields.
- Source provenance reference where required.
- Idempotency/correlation key.
- Execution mode (dry-run/non-sending).
- Approved context/configuration version.

Do not send database credentials, n8n credentials, administrator session data, unrestricted source rows or unrelated Bounce/Sender data to workflows.

Before triggering an execution:
- Confirm campaign/run/stage is in a state that permits execution.
- Confirm the workflow association is verified and active.
- Confirm recipient is eligible and not suppressed through a fresh Bounce check at the final pre-execution boundary.
- Confirm the stage is not already completed or currently claimed.
- Generate a unique idempotency/correlation key.
- Persist a pending execution record before the remote call.
- Apply timeout and bounded retry/reconciliation rules.

After the remote response:
- Persist external execution ID/reference where supplied.
- Record status, timestamps, retry count and sanitized result/error details.
- Reconcile asynchronous execution completion through the supported n8n mechanism.
- Treat duplicate callbacks as idempotent.
- Reject callbacks that do not match a known execution/correlation record.
- Never allow callback payloads to change campaign ownership, recipient identity, suppression status or administrator permissions.

#### 29.8.5 Monitoring and inspection

The integration UI must show:
- Workflow association and current state.
- Execution ID/reference.
- Campaign, run, stage and recipient association.
- Start/end/last-update timestamps.
- Current execution status.
- Attempt and retry counts.
- Sanitized input/output summary.
- Sanitized error details.
- Retry eligibility and next permitted action.

Sensitive fields and secrets must be redacted. Do not expose raw credentials or unrestricted workflow execution payloads to users who do not have access to the associated campaign.

#### 29.8.6 Retry, threshold and stop rules

The administrator must be able to configure failure handling and retry thresholds. The original CTO example is to stop a workflow when an error occurs more than three or four times. The UI must support a configurable numeric threshold rather than hard-code a single value.

The implementation must distinguish:
- A single execution attempt failing.
- A recipient-level workflow failure.
- A stage-level failure.
- A campaign-run failure.
- A workflow-wide/systemic failure.
- A connection/authentication failure that prevents all executions.

A retry policy must define:
- Maximum attempts or failure threshold.
- What counts as an error.
- Whether the threshold is evaluated per recipient, stage, workflow association or campaign run.
- Retryable versus terminal error categories.
- Delay/backoff between attempts.
- Whether manual retry is permitted after automatic retries stop.
- Stop scope: one recipient, one stage, one campaign run or the entire workflow association.
- Administrator notification/visibility.
- Resume/reset conditions and audit event.

The system must prevent unbounded retry loops. Non-retryable validation/authentication/configuration errors must not be retried indefinitely. A stop threshold must block new work at its configured scope while preserving in-flight execution evidence. A stop action must not falsely claim to cancel work already running in n8n.

**CTO decision required before final retry UI/schema approval:**
1. Is the threshold measured per recipient, per workflow execution, per stage, per campaign run, or globally per workflow?
2. Does “more than 3 errors” mean stop on the fourth failure, while “4 errors” means stop on the fourth failure, or should the UI use an explicit “stop at N failures” definition?
3. Should the stop action pause only the affected recipient, the campaign stage, the campaign run, or the workflow association?
4. Which error categories are retryable by default?
5. What default backoff and maximum attempt count should be used?

Until these decisions are made, implement the policy engine to support configurable scope and threshold, but do not invent production defaults or enable autonomous stopping/retry behaviour that changes operational outcomes.

### 29.9 Shared campaign engine and processing architecture

The three modules must use shared services for:
- Campaign and run lifecycle.
- Source registration and source provenance.
- Canonical recipient mapping and normalization.
- Deduplication and uniqueness enforcement.
- Suppression/eligibility checks.
- Recipient ledger state transitions.
- Stage orchestration and idempotency.
- SQL/API action execution.
- n8n workflow association and execution tracking.
- Audit events and operational metrics.

Processing should be bounded and resumable. A worker must claim eligible work atomically, persist a claim/lease or equivalent concurrency guard, and release or reconcile it safely after success/failure/timeout. Multiple workers or overlapping triggers must not process the same recipient-stage attempt concurrently.

External side effects must be idempotent where the provider supports it. Where true exactly-once execution cannot be guaranteed, use at-least-once delivery with stable idempotency keys, duplicate detection and reconciliation. Never report an uncertain remote operation as definitely failed or definitely successful without evidence.

Campaign worker failures must be isolated from Bounce scanning, IMAP connections, retention processing and Sender Health monitoring. Campaign must not share locks, queues or failure states in a way that can stall those workspaces.

### 29.10 Logical data model — proposed Campaign-owned records

The following is a logical entity inventory for schema design, not a claim that these tables currently exist. Final columns, indexes and foreign keys must be reviewed against the deployed MySQL version and the implementation plan. All Campaign-owned tables must use the `campaign_*` prefix.

| Logical entity / proposed table | Purpose |
|---|---|
| Campaigns — `campaign_campaigns` | Campaign identity, name, description, owner/creator, configuration state and timestamps |
| Campaign runs — `campaign_runs` | Immutable run configuration/version, source selection, lifecycle state and run summary |
| Sources — `campaign_sources` | Registered source metadata and source type |
| Source credentials — `campaign_source_credentials` | Protected references/material for external source connections; never expose secrets |
| Source mappings — `campaign_source_mappings` | Field mapping configuration and version snapshots |
| Imports — `campaign_imports` | CSV/database import job state, counts, file metadata/hash and error summary |
| Import errors — `campaign_import_errors` | Sanitized row/field validation errors |
| Recipients — `campaign_recipients` | Authoritative recipient ledger with run membership, normalized identity, provenance and eligibility |
| Stages — `campaign_stages` | Ordered stage configuration and action references |
| Recipient stage state — `campaign_recipient_stages` | Per-recipient stage status, attempts, timestamps and result references |
| Stage actions — `campaign_stage_actions` | Approved SQL/API action templates and configuration metadata |
| Query definitions — `campaign_queries` | Query configuration/version, source reference and safe query metadata |
| Query jobs — `campaign_query_jobs` | Preview/commit job status, batch progress and counts |
| n8n connections — `campaign_n8n_connections` | Connection metadata and protected secret reference |
| n8n workflows — `campaign_n8n_workflows` | Imported workflow references and metadata snapshots |
| Workflow associations — `campaign_workflow_associations` | Campaign/stage-to-workflow relationship and activation state |
| Workflow executions — `campaign_workflow_executions` | External execution IDs, status, timestamps, attempts and sanitized results |
| Retry policies — `campaign_retry_policies` | Configurable threshold, scope, backoff and terminal handling |
| Audit — shared audit infrastructure | Actor, action, target, timestamp and outcome; use existing audit service rather than creating a parallel audit system |

Design requirements:
- Use foreign keys where compatible with the existing schema and lifecycle.
- Use unique constraints for campaign/run recipient identity, stage attempt/idempotency identity, external execution reference and callback correlation.
- Index common access paths: campaign, run, recipient, stage, status, source, workflow association and created/updated timestamps.
- Use transactions for local state transitions and outbox-style persistence where required to avoid losing a remote action between local commit and dispatch.
- Do not store duplicate Bounce suppression truth or Sender Health truth in Campaign tables. A time-stamped read-only decision/reference cache may be used only as an optimisation and must be revalidated before execution.
- Do not add or alter Bounce/Sender tables to support Campaign.

### 29.11 API and service boundaries — proposed contract

These are logical API capabilities, not claims that routes currently exist. Exact URL naming should follow the existing route conventions discovered during implementation.

Campaign core:
- List/create/read/update/archive campaigns.
- Validate campaign configuration.
- Create/list/read/pause/resume/cancel campaign runs.
- Read campaign dashboard metrics.
- Read recipient ledger with filters and pagination.
- Read campaign/run audit history.

Standard Configuration:
- List/register/test/disable sources.
- Discover source schema/fields.
- Upload/validate CSV.
- Preview mapped audience.
- Preview database-source audience.
- Commit an import into a campaign run.
- Read import status and row-level errors.

Query Mode:
- List registered query sources and permitted schema metadata.
- Validate query.
- Preview query results.
- Commit a query result into a campaign run.
- Read query job/batch progress.
- Configure, validate and preview an approved stage SQL/API action.
- Read stage action outcomes.

n8n:
- Configure/test/disconnect n8n connection.
- Discover/import/refresh workflow metadata.
- Associate/disassociate workflow with campaign/stage.
- Activate/deactivate association and, only if authorised, remote workflow state.
- Trigger an authorised non-sending execution.
- Read/inspect execution status and sanitized details.
- Retry an eligible failed execution.
- Receive/verify provider callbacks or poll execution state.

All state-changing endpoints must require authentication, CSRF protection, server-side validation and audit events. Apply pagination and bounded filters to list endpoints. Never expose credentials, unrestricted SQL errors, stack traces or raw provider secrets.

### 29.12 Permissions and administrative controls

Use the existing administrator authentication and authorization model. Do not introduce public registration or a second login system.

At minimum, distinguish the following capabilities in the service layer even if the current product initially has one administrator role:
- View Campaign workspace.
- Create/edit campaign configuration.
- Register/test data sources.
- Preview/commit audience selection.
- Configure stage SQL/API actions.
- Configure n8n connection and import workflows.
- Activate/deactivate workflow associations.
- Trigger/retry/pause/resume/cancel campaign processing.
- View sensitive operational diagnostics.
- Archive campaigns.

If the deployed authorization model cannot yet represent these permissions, enforce the existing authenticated administrator boundary and record the future permission expansion as a separate implementation decision. Do not imply role-based access control exists unless it is implemented.

Destructive or externally consequential actions require explicit confirmation and audit evidence. No control in this section grants permission to send email.

### 29.13 Security, privacy and compliance controls

- Reuse existing authentication, CSRF, session and audit middleware.
- Use least-privilege database credentials for every registered source.
- Keep source and n8n credentials server-side, encrypted/protected, redacted and excluded from version control.
- Use parameterized SQL and strict allow-lists for stage actions.
- Query Mode audience selection is read-only.
- Stage writes are separately configured, bounded, previewed, audited and verified.
- Protect against SQL injection, SSRF, path traversal, unsafe file parsing, oversized uploads, malformed payloads, replayed callbacks and cross-campaign access.
- Validate every campaign, run, recipient, stage and workflow reference against authenticated ownership/association on the server.
- Treat n8n and custom-adapter payloads as untrusted input.
- Do not allow external payloads to alter campaign identity, suppression decision, permission, source ownership or recipient identity.
- Minimise personal data sent to n8n and external APIs.
- Redact email addresses, phone numbers, tokens and other sensitive values from routine logs; expose detailed recipient information only in the authorised UI.
- Define retention and deletion rules for CSV source files, recipient ledger, execution evidence and audit records before implementing automatic deletion.
- Suppression must be checked against Bounce as the authoritative source at import/commit and again immediately before any permitted downstream execution.
- A Campaign administrator cannot unsuppress a recipient or override Bounce's suppression result.
- Sender Health may inform readiness, but Campaign cannot change Sender account status, credentials, routes or health schedules.

**CTO decision required:** Confirm the applicable consent/compliance policy and required source consent/provenance fields before any future live sending design is approved. This specification does not assert that importing a contact grants permission to send.

### 29.14 UI/UX requirements

- Use the existing server-rendered application and design conventions; do not add a frontend framework without CTO approval.
- Provide a clear independent Campaign workspace identity and active navigation.
- Prefer guided, step-based source configuration for CSV/database imports.
- Separate configuration, preview and commit actions. Never commit an audience as a side effect of preview.
- Display counts and exclusion reasons before commit.
- Use clear status labels, timestamps, source references and actionable error messages.
- Provide empty, loading, success, partial-success, failed, disconnected and permission-denied states.
- Make long-running imports/query jobs/workflow executions observable without blocking the page.
- Use pagination and server-side filtering for large recipient ledgers and execution histories.
- Confirm pause, cancel, activation and retry actions; communicate their exact scope.
- Distinguish Campaign association activation from remote n8n workflow activation.
- Show a persistent non-sending/dry-run indicator while sending is not authorised.
- Do not show a Send button, send progress, delivery-success claim or sending-rate metric in this release.
- Ensure layouts are responsive and usable on desktop and mobile; preserve accessible labels, keyboard focus and readable contrast.

### 29.15 Observability and audit

Record auditable events for:
- Campaign create/update/archive.
- Source registration, verification and disablement.
- CSV upload, validation, preview and commit.
- Database source selection and import.
- Query creation/edit, validation, preview and commit.
- Recipient inclusion, deduplication and suppression exclusion.
- Stage configuration and SQL/API action changes.
- Source-record update attempt and verified outcome.
- n8n connection test, workflow discovery/import/refresh.
- Workflow association and activation/deactivation.
- Execution trigger, callback, inspection and retry.
- Threshold reached, stop/pause, resume and cancellation.
- Authentication/authorization failures affecting Campaign operations.

Each event should include actor/system identity, timestamp, action, target IDs, correlation ID and outcome. Include sanitized reason/error codes and before/after configuration references where appropriate. Do not include secrets or unnecessary full recipient payloads.

Operational logs must support correlation across campaign, run, recipient, stage and n8n execution. A failure in n8n must be visible in Campaign without flooding or blocking Bounce/Sender logs.

### 29.16 Failure handling and recovery

The implementation must explicitly handle:
- Invalid or unavailable source connection.
- CSV parse/encoding/validation failure.
- Partial import failure.
- Database timeout or connection loss.
- Query timeout, unsafe query or result-limit breach.
- Duplicate source rows and duplicate callbacks.
- Suppression service unavailable or inconclusive.
- Source record changed between preview and stage update.
- SQL/API stage action timeout or uncertain remote outcome.
- n8n unavailable, authentication failure or rate limit.
- Workflow deleted, deactivated or permission revoked.
- Execution accepted remotely but response lost.
- Callback delayed, duplicated, malformed or out of order.
- Worker crash during a claimed stage.
- Campaign pause/cancel while remote work is in flight.
- Retry threshold reached.

For every failure, preserve evidence, state whether the operation is retryable, avoid duplicate side effects, and provide an explicit reconciliation path. If suppression cannot be checked at a required boundary, fail closed: do not proceed with that recipient's downstream action.

### 29.17 Performance and scalability

- Use bounded batches for CSV import, query result ingestion and recipient-stage processing.
- Use streaming or incremental parsing for large CSV files within approved size limits.
- Use pagination for recipient and execution history.
- Use database indexes matching common campaign/run/status/source/stage lookups.
- Avoid loading full recipient populations into application memory.
- Use worker concurrency limits and per-campaign/per-stage claims.
- Use query timeouts and row limits for external source queries.
- Apply provider rate limits and bounded concurrency to n8n calls.
- Isolate slow source systems and workflow providers from the main web request lifecycle.
- Expose progress and counts from persisted job state, not in-memory-only counters.
- Define performance targets only after representative production data volume and hardware constraints are measured.

**CTO decision required:** Approve initial CSV row/file limits, maximum query result size, worker concurrency and n8n request concurrency before production tuning.

### 29.18 Testing strategy and acceptance criteria

Unit tests:
- Canonical mapping and validation.
- Recipient normalization and deduplication.
- CSV parsing and malformed-file handling.
- Query validation and parameter binding.
- Stage state transitions and idempotency.
- Suppression result mapping and fail-closed behaviour.
- Retry threshold evaluation and stop scope.
- n8n payload validation and secret redaction.

Integration tests:
- CSV import through committed recipient ledger.
- Registered database source preview and import.
- Internal subscriber adapter.
- Query Mode read-only selection and snapshot commit.
- Parameterized stage SQL/API operation against a test source.
- n8n connection, workflow discovery and association using a non-production integration.
- Workflow execution status reconciliation and duplicate callbacks.
- Pause/resume/cancel with in-flight work.
- Audit event completeness.

Security tests:
- SQL injection and attempted write statements in Query Mode.
- Arbitrary SQL injection through row/workflow payload.
- SSRF and disallowed n8n base URLs.
- Cross-campaign/run/recipient access attempts.
- Secret leakage in browser responses, logs and audit records.
- Replayed or forged workflow callbacks.
- CSV formula/content handling and path traversal.
- Suppressed recipient attempting to pass final pre-execution check.

Reliability tests:
- Concurrent imports/query commits do not create duplicate ledger entries.
- Worker restart recovers claimed work safely.
- Provider timeout does not create duplicate external side effects.
- Unknown remote outcomes are reconciled before retry.
- Retry thresholds stop at the approved scope.
- Campaign failure does not interrupt Bounce scanning, retention or Sender monitoring.

Acceptance gates:
1. Each module has its own navigable screens and uses the shared Campaign engine.
2. All audience paths populate the same authoritative recipient ledger.
3. Committed run snapshots are immutable and repeatable.
4. Duplicate records are prevented under concurrent execution.
5. Bounce suppression is enforced and cannot be overridden by Campaign.
6. Query Mode audience selection is read-only; stage writes are separately controlled.
7. n8n workflows can be discovered, associated, activated/deactivated under explicit controls, monitored and inspected.
8. Retry/stop behaviour follows CTO-approved scope and threshold semantics.
9. Credentials and sensitive recipient data are protected.
10. All material operations are auditable.
11. Bounce and Sender workspace data and runtime behaviour remain unaffected.
12. No live email/bulk/test sending is possible in the delivered release.
13. The application passes relevant tests and regression checks.
14. Deployment occurs only after the traceable baseline and rollback gate is satisfied and the CTO directs production deployment.

### 29.19 Implementation sequence

1. **Satisfied 2026-12-02:** Confirm the traceable and recoverable production baseline gate using Section 30.1 evidence.
2. Inspect current Campaign placeholder routes, navigation, application conventions, database migration framework and existing audit/auth services.
3. Finalise the CTO decisions listed in this section that affect schema, source permissions, identity, limits and retry semantics.
4. Produce the additive Campaign schema/migration design for review.
5. Implement Campaign workspace navigation, overview, campaign list/detail and shared service foundation.
6. Implement canonical recipient model, ledger, lifecycle and audit integration.
7. Implement Standard Configuration: CSV, registered database sources, internal subscriber adapter, mapping, filters, preview and commit.
8. Implement Query Mode: registered sources, safe read-only SQL selection, preview, immutable commit and stage-level SQL/API hooks under explicit policy.
9. Implement Advanced n8n Integration: connection, discovery/import, associations, activation controls, execution monitoring, inspection, retry and stop rules.
10. Complete security, reliability, performance and regression tests.
11. Verify no live sending path is active and no Bounce/Sender-owned records or behaviour changed.
12. Prepare deployment/rollback plan and obtain explicit CTO direction for live deployment.

### 29.20 Explicit exclusions

Unless separately approved by the CTO, this specification does not authorise:
- Live email sending, bulk sending, SMTP dispatch or test sending.
- Automatic sender selection, sender-route changes or Sender Health policy changes.
- Campaign-side suppression overrides or writes to Bounce suppression records.
- Changes to Bounce IMAP scanning, parsing, retention or subscriber suppression.
- Changes to Sender Accounts, Sender Domains & IPs, Sender Health checks or credentials.
- Arbitrary SQL execution from imported records, recipient payloads or n8n callbacks.
- Unreviewed custom source adapters or arbitrary external API endpoints.
- Automatic deletion of campaign source files, recipients, execution evidence or audit records.
- Unbounded retries, autonomous global workflow stopping or unapproved production retry defaults.
- Public registration, separate Campaign authentication or a separate application database.

### 29.21 CTO decisions register

The following decisions must be recorded in this specification before the corresponding production behaviour is finalised:

| ID | Decision required | Affected area | Current safe default |
|---|---|---|---|
| CM-01 | Initial canonical recipient identity and normalization policy | Shared ledger/deduplication | Preserve source identity; do not merge uncertain matches |
| CM-02 | CSV maximum size, row limit, delimiter/encoding support and source-file retention | Standard Configuration | **Approved 2026-12-02:** 5 MB, 10,000 rows, comma-delimited, UTF-8/BOM, no source-file retention |
| CM-03 | Permitted database sources and least-privilege connection policy | Standard/Query | **Approved 2026-12-02:** registered MySQL/MariaDB connections only; dedicated read-only credentials; TLS where supported; explicit schema/table allow-lists. Query Mode audience queries remain read-only. |
| CM-04 | Which sources/tables may be updated by stage SQL hooks | Query Mode | No write-capable production action until approved |
| CM-05 | Whether production API stage hooks are allowed and endpoint registration rules | Query Mode | Registered, approved endpoints only; no arbitrary URL |
| CM-06 | n8n instance URL, authentication method and number of instances | n8n | No production connection until configured and verified |
| CM-07 | Whether Campaign may remotely activate/deactivate n8n workflows or only its local association | n8n controls | Do not alter remote workflow state without explicit approval |
| CM-08 | Retry threshold scope: recipient, stage, workflow association or campaign run | n8n retry | No assumed production scope |
| CM-09 | Meaning of “more than N errors” and stop-on-N semantics | n8n retry | Explicit stop-at-N definition required |
| CM-10 | Stop scope and default retryable error categories | n8n retry | No unbounded retry; preserve failed state |
| CM-11 | Retry backoff and maximum attempts | n8n retry | No autonomous retry defaults until approved |
| CM-12 | Campaign approval/scheduling lifecycle states, if required | Campaign lifecycle | Draft/configured/paused/archive only; no inferred approval |
| CM-13 | Consent/compliance evidence required for any future sending | Future sending only | Sending remains disabled |
| CM-14 | Initial batch size, worker concurrency, query row limits and n8n concurrency | Performance | Bounded processing; production values to be measured/approved |
| CM-15 | Campaign data and audit retention/deletion policy | Governance | No automatic deletion until approved |

**Change control:** Record each CTO decision with date, decision text and affected requirement. Update this section and any affected schema/API acceptance criteria before implementing behaviour that depends on it.

## 30. Campaign implementation progress record — 2026-12-02

This section records implementation facts after the CTO instruction to proceed with Campaign coding. It supplements, but does not replace, the approved requirements in Sections 27 and 29.

### 30.1 Baseline and change control

**Current Git snapshot — 2026-12-04:**

- The deployed repository is on branch `main`, tracking `origin/main`.
- The repository baseline has been reconciled on `main`, tracking `origin/main`; the SMTP verification migration, its implementation, UI asset and tests are included in the source-controlled release.
- The Git reconciliation includes only the verified current files: `SPECIFICATION.md`, `public/app.css`, `public/seed-mailboxes.js`, `src/sender-account-router.js`, `src/sender-seed-router.js`, `src/sender-seed-testing.js`, `migrations/015_sender_smtp_verification.sql`, `tests/sender-bounce-link.test.js` and `tests/sender-seed-testing.test.js`.
- `origin` is configured and the local branch tracks `origin/main`. The reconciliation is performed as a normal forward commit and push; no reset, clean, rebase or remote-history rewrite is used.
- Secrets and protected environment files are excluded from source control. The current source tree, database schema and active runtime must be reconciled before any push or deployment.

The earlier pre-Campaign archive and commit notes below remain historical records; they are not the current branch or deployment baseline.

### 30.2 Implemented foundation

- Replaced the Campaign placeholder route with an authenticated Campaign router.
- Added Campaign overview dashboard with persisted counts and recent campaign records.
- Added Campaign list, draft creation, campaign detail and archive operations.
- Added independent sidebar destinations for Overview, Campaigns, Recipient Ledger, Standard Configuration, Query Mode, Advanced n8n Integration and Activity/Audit.
- Added explicit non-sending notices and no dispatch controls.
- Added the first additive Campaign schema migration: `010_campaign_core.sql`.
- The migration creates six Campaign-owned tables: `campaign_campaigns`, `campaign_runs`, `campaign_sources`, `campaign_stages`, `campaign_recipients` and `campaign_recipient_stages`.
- Recipient ledger uniqueness currently preserves source-record identity within a campaign run. It does not merge contacts across sources or assert an unresolved canonical identity policy.
- Campaign activity is written to the existing shared audit service.
- Campaign styles are added to the existing application stylesheet; no new frontend framework was introduced.

### 30.3 Verification and production state

- `npm run check`: passed after Campaign foundation changes.
- `npm test`: all configured tests passed, including new Campaign validation/schema tests and updated workspace/navigation tests.
- `git diff --check`: passed.
- Migration `010_campaign_core`: applied successfully; six Campaign-owned tables were verified in MySQL.
- Application service `bounce_raaduns_com.service`: restarted successfully.
- Local health endpoint returned HTTP 200 with database connected.
- Campaign route returned the expected unauthenticated redirect to `/login`.
- Campaign workspace is now live in non-sending foundation mode.

### 30.4 Not yet implemented

The following remain subsequent implementation work and must not be represented as complete:
- Registered database source management and schema discovery is implemented in the working tree but not deployed or migrated.
- Internal subscriber adapter and authoritative Bounce suppression integration.
- Custom source adapter framework.
- Query Mode SQL editor, read-only query validation, preview, snapshot commit and batch recovery.
- Parameterized stage-level SQL/API action registry and execution.
- n8n connection management, workflow discovery/import, associations, activation/deactivation, execution, monitoring and callback reconciliation.
- Retry policy configuration, failure thresholds, stop scopes, backoff and manual recovery.
- Worker/queue orchestration, concurrency claims, idempotent stage execution and run lifecycle controls beyond the initial schema foundation.
- Comprehensive Campaign route-level, integration, security, concurrency and recovery tests.

### 30.5 Current safeguards

- No live email, SMTP, bulk or test sending code has been added.
- No Campaign action can dispatch messages.
- No Bounce-owned or Sender-owned table was altered by migration 010.
- Bounce suppression remains authoritative and Campaign has no suppression override.
- No Sender Health behaviour or Sender credentials were changed.
- The unresolved CTO decisions in Section 29.21 remain open and must be resolved before implementing dependent production behaviour.

**Implementation status:** Campaign foundation and CSV Standard Configuration deployed. Registered database-source registration, TLS connection verification, SELECT-only grant checks, schema/table allow-list validation and encrypted credential storage are implemented in the working tree only; migration 011 is not applied and no production deployment or source connection has been performed. Internal/custom adapters, Query Mode execution and Advanced n8n Integration remain unimplemented.



### Retention policy lifecycle and removal

- Administrators can remove a disabled retention policy using an inline confirmation control; browser modal/pop-up confirmation is not used. Enabled policies must first be paused.
- A policy with no execution or deletion-audit history may be permanently deleted. Its selected-mailbox associations are removed by the policy foreign-key cascade.
- A policy with execution or deletion-audit history is archived, not hard-deleted. Its execution and audit records remain available and retain their policy relationship. Archived policies do not execute and can be restored; restoration does not automatically enable them.


### 30.6 Standard Configuration — CSV import implementation (2026-12-02)

- CTO-approved CSV defaults implemented: 5 MB, 10,000 data rows, comma-delimited UTF-8 (BOM accepted), and no original-file retention. Parser also caps columns at 100.
- Added `src/campaign-csv.js` for bounded CSV parsing, UTF-8 validation, header validation, canonical field mapping, email normalization, within-file duplicate detection and safe filename handling.
- Added the Standard Configuration upload/preview/mapping/import UI and `public/campaign-csv.js`. The UI previews sample rows before commit and creates a new immutable campaign run on import.
- CSV content is processed in memory only. The Campaign source record stores sanitized filename, SHA-256 hash, byte count, field mapping and row count; no source file is saved to disk or public storage.
- Imports create a Campaign-owned source, run and recipient-ledger snapshot transactionally. Rows retain source row identity; invalid, duplicate and suppressed rows remain visible in the ledger with non-processing outcomes.
- Active Bounce suppressions are checked through read-only access to `bounce_suppressions`; Campaign does not change Bounce-owned records or suppression decisions. Suppressed recipients are marked `suppressed` and skipped.
- Recipient identity is source/run scoped; no cross-source contact merging is performed. Email is normalized to lowercase for within-file duplicate detection. Each committed import creates a separate immutable run.
- Import endpoint requires authenticated session and CSRF token, validates campaign state, uses parameterized queries, bounded batches and transaction rollback on failure. No sending or workflow execution is available.
- Added parser, mapping, duplicate, invalid-row, preview, CSRF, suppression and ledger-import tests. `npm run check` and the complete `npm test` suite passed after implementation.
- This implementation was deployed in the combined 2026-12-02 release recorded in Section 30.8. No new migration was required; no live CSV import or sending operation was performed during deployment.

**Next implementation:** Query Mode with strict read-only SELECT validation, preview and immutable ledger commits. Registered database-source registration is implemented and deployed as recorded in Section 30.9. Stage-level write-capable hooks remain gated by CTO decisions CM-04/CM-05.


### 30.7 Bounce dashboard UX corrections (2026-12-02)

- Reworked Recent Activity to parse persisted audit JSON and display readable event titles, administrator/system actor, timestamp, event ID and up to three key-value highlights. Full event fields are available through a native expandable details disclosure; values are escaped before rendering.
- Added explicit labels for the common `subscriber.suppression_result`, `subscriber.suppression_applied` and `bounce.classified` audit actions. Unknown actions retain a readable title derived from the action key.
- Wrapped Recent Scan Runs and Recent Bounce Records tables in bounded horizontal-scroll containers so wide tabular content does not expand the dashboard viewport.
- Constrained dashboard grid tracks and panel widths, applied responsive single-column layout, and contained dashboard-level horizontal overflow.
- Preserved authenticated read-only snapshot API, no-store caching, existing data sources and 60-second automatic refresh. No mailbox, Bounce, subscriber or Campaign records are changed by dashboard rendering.
- Verification: `node --check` for dashboard router/client, dashboard route/API tests, `npm run check`, complete `npm test`, `git diff --check` and production `/health` check all passed; health returned `status=ok`, `database=connected`.
- These dashboard UX changes were deployed in the combined 2026-12-02 release recorded in Section 30.8. The service was restarted and the dashboard asset and authenticated route were smoke-tested.


### 30.8 Combined production release — 2026-12-02

**CTO direction:** Approved deployment of the dashboard corrections together with the other pending, tested changes.

- Release code and documentation were committed locally on branch `campaign/implementation`; no remote push was performed. Historical `.backups/`, `backup/` and the stale `server.js.deploying` artifact were excluded from the commit.
- Deployed the dashboard operations snapshot with readable Recent Activity audit summaries, expandable event details, contained table overflow and responsive dashboard layout. The snapshot remains authenticated, read-only, uncached and refreshes every 60 seconds.
- Deployed Campaign Standard Configuration CSV upload, preview, field mapping, validation, duplicate detection, read-only Bounce suppression checks and transactional immutable recipient-ledger import. CSV bytes are not retained. No live audience import was run as part of deployment.
- Hardened CSV import post-commit audit handling: if the ledger transaction commits but the audit service is unavailable, the API reports HTTP 201 with `auditRecorded=false` and an explicit do-not-repeat warning rather than returning a false rollback failure. A regression test covers this case.
- Deployed retention-policy inline delete/archive/restore controls and lifecycle safeguards. Policies with execution/audit history are archived; policies without history may be deleted after being paused. Restored policies remain disabled.
- Included the pending Sender provider API selection fix, navigation/workspace UI refinements, shared styling and corresponding test/documentation updates.
- No new migration was applied during this release. All 11 SQL migration files were already present in `schema_migrations`; the production gap check reported 11 files, 11 applied and zero missing. Migration 009 retention archive and migration 010 Campaign core were already applied.
- Pre-release database dump and source archive were stored under `/var/backups/bounce/release-20261202-214800/`; both gzip/tar integrity checks passed and SHA-256 checksums were recorded in `SHA256SUMS`. The database backup was taken before the release restart.
- Production service is managed by the hosting user's systemd unit `bounce_raaduns_com.service` and runs Node.js v24.6.0. The unit was restarted after release and remained active.
- Post-restart health returned `status=ok`, `database=connected`. Static asset checks returned HTTP 200 for `dashboard.js`, `campaign-csv.js` and `log-retention.js`. Dashboard, Campaign Standard Configuration and Log Retention routes returned the expected unauthenticated redirect to `/login`.
- `npm run check`, the complete `npm test` suite, targeted Campaign audit-failure regression test and `git diff --check` passed.
- No SMTP/email sending, live Campaign import, Query Mode execution, registered database-source connection, n8n connection/workflow execution, or Bounce/Sender data mutation was performed as part of this release.

**Deployed state:** Dashboard corrections, CSV Standard Configuration import, retention policy lifecycle controls, Sender provider selection fix and pending workspace/navigation refinements are live. Query Mode and Advanced n8n Integration remain subsequent work under the approved Campaign architecture and outstanding CTO decision gates.


### 30.9 Registered database source implementation — current production state 2026-12-04

**Status:** Registration code and authenticated route are present in the active Campaign application; migration `011_campaign_source_credentials.sql` is applied. No external source has been registered or connected in production.

- `src/campaign-db-sources.js` implements the Campaign Standard Configuration database-source page and registration/verification endpoint for MySQL/MariaDB. It is mounted by `src/campaign-router.js` at `/campaigns/standard/database`.
- Registration captures campaign association, host/port, database/schema, dedicated read-only username/password and explicit schema/table allow-lists. The service validates identifiers, requires TLS certificate verification, inspects grants and limits discovery to allow-listed schemas/tables.
- Source metadata is stored in `campaign_sources`; encrypted credential envelopes are stored separately in `campaign_source_credentials`. Passwords use AES-256-GCM and are not returned to the browser or stored in `campaign_sources.configuration`.
- Migration `011_campaign_source_credentials.sql` is applied and `schema_migrations` records it. The production environment currently does **not** contain `CAMPAIGN_SOURCE_ENCRYPTION_KEY`; therefore source registration requiring credential encryption is not operational until the key is provisioned securely.
- Current production counts: `campaign_sources` = 0 and `campaign_source_credentials` = 0. No real external database connection has been registered or verified. No Query Mode recipient selection, stage write, n8n execution or sending path is enabled by this registration module.
- Validation and authenticated credential-encryption tests are included in the current test suite. The complete suite passed on 2026-12-04. No source registration was performed during this audit.
- This supersedes the earlier 2026-12-02 note that migration 011 was unapplied and the code was not deployed. Query Mode and Advanced n8n Integration remain unimplemented.


### 30.10 Sender DNS & Authentication Engine — 2026-12-02

**Status:** Deployed to production on 2026-12-02 after syntax checks, the complete test suite and a controlled service restart.

- Implemented `src/sender-dns.js` using Node.js DNS TXT/CNAME resolution; no third-party dependency or schema migration was added.
- Added authenticated `POST /sender/domains/dns/check` with CSRF protection, registered-domain lookup, strict DKIM selector validation, read-only SPF/DKIM/DMARC inspection, audit event `sender.dns_authentication_checked`, and structured result persistence to `sender_health_checks` and `sender_domains.dns_evidence`.
- Domain registry now presents per-domain DKIM selector input, an on-demand Check DNS action, latest SPF/DKIM/DMARC statuses and check timestamp.
- Overall results are `pass`, `warning`, `fail` or `unknown`. DNS absence is not a pass; transient resolver errors remain unknown. SPF multiple records, DMARC duplicate/invalid policy tags, DKIM missing/duplicate public-key tags and revoked keys are flagged. DKIM CNAME targets are followed for TXT lookup.
- This is a DNS publication/structural check only. It does not prove SPF/DKIM alignment, message signing, sending authorization, inbox placement or DNS ownership. It does not change DNS, connect to SMTP, send email, run automatically or suspend sender routes.
- Tests cover passing records, missing records, multiple SPF records, revoked DKIM, transient resolver failures, ENOTFOUND handling, DKIM CNAME indirection, CSRF, persistence and audit. No live production domain was queried during automated tests or deployment. At deployment verification, the Sender domain registry contained zero domains; live provider-specific DNS verification therefore awaits administrator registration of a sending domain and its DKIM selector.
- Backups for modified source, tests, package manifest, server entry and specification are stored under `backup/` with suffix `.pre-dns-auth-20261202`.


### 30.11 Sender Domain Auto-Discovery & IP Candidate Inventory — 2026-12-03

**Status:** Deployed to production on 2026-12-03 after applying migration `012_sender_domain_accounts.sql`, reconciling existing Sender Accounts, running SMTP endpoint DNS candidate discovery, passing syntax checks and the complete automated test suite, and restarting the production service.

- Added `src/sender-infrastructure.js` to derive and validate a canonical domain from each Sender Account email address, create the domain inventory record idempotently, and maintain the many-to-many account/domain association. When a sender email changes, only that account's previous association is removed; the old domain record remains available for other accounts and historical DNS evidence.
- Added additive migration `012_sender_domain_accounts.sql` to create the indexed `sender_domain_accounts` relation, migrate existing legacy domain/account links, discover domains for existing sender identities and backfill all account associations. The legacy `sender_domains.sender_account_id` column is retained but cleared after migration. Production migration `012_sender_domain_accounts.sql` is applied; the eight existing Sender Accounts were reconciled into eight unique domains and eight domain/account associations.
- Sender Account creation and update now synchronise domain associations inside the existing account transaction. Domain health remains domain-scoped and is not duplicated per mailbox.
- SMTP host DNS A/AAAA results are stored as `sender_ip_addresses.ip_type='discovered'` with `verification_status='unknown'` and an explicit note that the address is an SMTP endpoint candidate, not a confirmed outbound source IP. DNS lookup failure produces no candidate and does not block saving the Sender Account. Candidates are refreshed when that SMTP configuration is saved. OAuth/API accounts without a configured SMTP hostname do not create candidates.
- Domain registry groups all associated sender identities under one domain. Domain rename/delete is blocked while sender identities are associated. Manual domain registration is retained only as an exception for domains not represented by Sender Accounts. Discovered IP candidates are read-only and cannot be deleted/edited as if they were confirmed sending IP assets.
- Tests cover domain extraction, canonicalisation, association replacement, multiple accounts per domain, IPv4/IPv6 candidate discovery, resolver failure, candidate persistence, Sender Account transaction integration and inventory rendering. `npm run check` and the complete `npm test` suite passed before deployment.
- No SMTP connection, provider API call, email send, DNS modification, Bounce table or processing change is included.


### 30.12 Sender Domain Authentication UX & DKIM Selector Registry — 2026-12-03

**Status:** Deployed to production on 2026-12-03 after applying migration `013_sender_domain_dkim_selectors.sql`, passing the complete syntax and automated test suites, and restarting the production service.

- Reworked `/sender/domains` as a domain-first authentication operations dashboard with a compact hero, posture metrics, one card per unique sending domain, grouped Sender Account identities, independent SPF/DKIM/DMARC status indicators, last-check timestamps, and expandable authentication details.
- Manual domain registration and manual sending-IP registration are hidden behind explicit actions; both remain exceptional workflows rather than the primary page content.
- Domain operational notes can be edited for automatically discovered domains without renaming or removing their Sender Account-derived identity. A domain with active Sender Account associations cannot be deleted. Unlinked manually registered domains can be deleted.
- Added `sender_domain_dkim_selectors`, storing provider, selector, optional associated Sender Account, latest status and evidence per selector. One domain can hold multiple selectors for different providers. Selectors are unique per domain. Production migration `013_sender_domain_dkim_selectors.sql` is applied.
- Added nullable `selector_id` to `sender_health_checks`, retaining per-selector DNS check history. Removing a selector does not delete historical health-check evidence; the selector foreign key is set null.
- DNS checks now run against a saved selector record. SPF and DMARC are checked at the domain level; DKIM is checked using the selected provider selector. Results are stored per selector and in health-check history.
- Added authenticated, CSRF-protected selector create/remove, domain-note update, and selector-specific DNS check routes with audit events.
- Discovered SMTP endpoint candidates remain read-only and clearly distinguished from manually registered outbound IP assets. No SMTP connections, outbound messages, DNS changes, reverse-DNS checks, blacklist checks or automatic suspension are introduced.
- UI uses responsive domain cards, expandable details, compact provider selector rows, inline metadata editing and clear Unknown/Pass/Fail states.


### 30.13 Sender DNS Auto-Discovery on Account Save — 2026-12-03

**Status:** Deployed to production on 2026-12-03; syntax checks, complete automated tests and post-restart health check passed.

- Added `src/sender-discovery.js` as a dedicated discovery orchestration service. It is invoked asynchronously after a Sender Account create/update transaction commits; account-save latency and success are independent of DNS resolver availability.
- Uses the existing Node.js `node:dns/promises` resolver and the maintained `src/sender-dns.js` record checks. No separate operating system, DNS daemon, external scanner or third-party package is required.
- Automatically checks domain SPF and DMARC records. For every DKIM selector already registered for that domain, it checks the selector's TXT/CNAME-backed public-key record and updates selector status/evidence. DKIM remains `Unknown`/unconfigured where no provider selector is registered; selectors are not guessed.
- Refreshes SMTP A/AAAA endpoint candidates for associated SMTP accounts and retains the explicit distinction between an endpoint candidate and a confirmed outbound source IP. Provider API identities without SMTP hostnames do not produce endpoint candidates.
- Persists domain discovery evidence in `sender_domains.dns_evidence`, an aggregate `sender_health_checks` row with `check_type='dns_discovery'`, and per-selector `dns_authentication` history. Existing selector history and account/domain associations are preserved.
- Discovery is read-only and does not connect to SMTP, authenticate to a provider, send email, alter DNS, or change Sender Account status. Temporary resolver errors remain `unknown`; missing records are not treated as passing. The initial trigger is a detached in-process task after the account transaction commits; it is not a durable job queue, so a process interruption before execution can defer discovery until the account is saved again or a selector check is manually run.
- Provider-specific DKIM selector and confirmed outbound IP retrieval is not included in this stage. Existing Gmail/Microsoft OAuth permissions are for mail sending and do not by themselves grant provider-domain administration access. Such adapters require provider-specific admin/API scopes and credentials, separately validated against provider documentation.
- `mailauth` is not used for this account-creation discovery path: its `authenticate()` API validates SPF/DKIM/DMARC against an actual raw message plus SMTP envelope/IP context. No message exists at account-creation time, so invoking it with synthetic data would produce misleading results. Static DNS discovery correctly uses the existing resolver and record-specific checks.
- Verification: dedicated mocked discovery tests cover SPF, DMARC, DKIM selector checks, evidence/history persistence and SMTP endpoint candidate refresh. `npm run check` and the complete `npm test` suite passed. Production user service restarted successfully; `/health` returned HTTP 200 with `status=ok` and `database=connected`. No production Sender Account was created or modified as a test.
- No scheduled periodic DNS monitor, DNS change alert, provider API integration or sending capability is introduced.


### 30.14 Sender Domain Cards — Inline IP Associations — 2026-12-03

**Status:** Implemented and deployed to production on 2026-12-03.

- Associated IP records are displayed directly inside their matching sending-domain card; the separate IP inventory table and its standalone registration control are removed from the page.
- SMTP endpoint candidates show a green `DNS resolved` indicator only when the saved discovery evidence identifies a DNS-discovered candidate. The label explicitly describes hostname DNS resolution and does not claim confirmed outbound sending identity or deliverability health.
- Registered IP records remain visible in the same domain card with their verification status. Domains without associated IP records display `No IP endpoint discovered`.
- IP records remain stored in `sender_ip_addresses`; SMTP discovery and account/domain associations are unchanged. No IP records, DNS records, sender credentials, sending behaviour or Bounce processing were modified.
- The card layout is now the primary place to inspect domain-associated IP endpoints; no separate IP inventory panel is rendered.
- CSS asset version advanced to `20261203-03` to avoid stale browser cache.


### 30.15 Domain and IP Creation Actions — Visible Inventory Header — 2026-12-03

**Status:** Implemented and deployed to production on 2026-12-03.

- `Add domain` and `Add IP` actions are displayed in the Sending Domains inventory heading, alongside the domain count.
- Both actions reveal their existing forms inline at the top of the inventory; forms are collapsed by default and automatically open when editing an existing record.
- Removed the previous bottom-of-inventory Add domain action.
- The existing IP registration validation, CSRF protection, audit behavior, and confirmation requirement remain unchanged.
- Responsive header layout and CSS cache version `20261203-04`.


### 30.16 Remove Redundant Domain Card Details Action — 2026-12-03

**Status:** Implemented and deployed to production on 2026-12-03.

- The former `Details` link only navigated to the card's native Authentication records disclosure; it did not expose a separate detail view or additional data.
- Removed the redundant Details action. The native `Authentication records` disclosure remains the single control for expanding SPF/DMARC evidence, DKIM selector management, and operational notes.
- No routes, DNS checks, records, or business logic changed.


### 30.17 Sender Health Checks Workspace — 2026-12-03

**Status:** Implemented and deployed to production on 2026-12-03.

- Replaced the generic Sender Health placeholder with a dedicated authenticated health dashboard using the Domains & IPs design system: dark hero, compact inventory metrics, responsive cards, neutral evidence states, and consistent navigation.
- The page reads Sender Accounts, Sending Domains, associated IP endpoint records, `sender_health_checks` history and latest persisted DNS evidence. It displays account enabled/paused configuration separately from actual diagnostic health.
- Domain cards show the latest stored SPF, DKIM selector and DMARC result, associated IP records, account associations and last-check timestamp. Missing evidence remains Unknown/Not checked; an absent DKIM selector is Not configured.
- Added administrator-triggered `POST /sender/health/dns/recheck`, protected by shared authentication and CSRF. It reuses `discoverSenderDomain` for up to 50 registered domains, persists results in existing domain evidence and `sender_health_checks`, refreshes discovered SMTP endpoint candidates, and writes an audit event. It does not send email, connect to SMTP, alter DNS or change Sender Account status.
- Added a recent-check history table (latest 30 records), with asset, check type, status, summary and timestamps.
- Explicitly documents unavailable diagnostics: SMTP connectivity, confirmed outbound source-IP identity, reverse DNS, blacklist lookups, seed-inbox placement and scheduled monitoring. These are not represented as passing or active.
- No database migration or schema changes. No Bounce processing, suppression, scanner, retention or Campaign behavior changed.
- Validation: route tests cover authenticated page rendering, evidence states, history, CSRF rejection and the manual recheck path using injected discovery; full syntax and test suites passed before production restart.


### 30.17 Blacklist Monitoring Page — Evidence-First Inventory — 2026-12-03

**Status:** Page and MxToolbox source integration deployed; live IP results remain Unknown because the configured MxToolbox account currently has zero network-request quota.

- Replaced the generic `/sender/blacklists` workspace placeholder with an authenticated evidence-first monitoring page using the Domains & IPs / Health Checks design system.
- Reads registered sending domains, registered IP assets, `sender_blacklist_checks` history (latest 100) and matching `sender_integrations` source records. No schema migration was required.
- Displays source availability, complete registered asset inventory, source-specific historical results, exact asset identity and check timestamps. Missing or unavailable results remain Unknown; a DNS-resolved SMTP endpoint candidate is not represented as a confirmed outbound IP.
- The page exposes administrator-triggered MxToolbox IP blacklist checks for verified IP assets and displays persisted source evidence. Provider quota failures remain Unknown.
- No scheduled or bulk checks, no sender suspension or sending changes. Blacklist-based enforcement remains dry-run and separately gated by CTO approval.
- Provider configuration and credentials are complete. The remaining gate is an MxToolbox plan with non-zero network lookup quota; automated schedules and enforcement remain separately unapproved.


### 30.18 Health Checks ↔ Blacklist Evidence Integration — 2026-12-03

**Status:** Shared read-only status presentation and MxToolbox integration deployed; provider network quota currently blocks live blacklist verdicts.

- Health Checks now reads the latest source-specific `sender_blacklist_checks` records using the same persisted records displayed by Blacklist Monitoring. It does not create a second blacklist result store.
- Domain cards show per-IP blacklist status and link directly to detailed Blacklist Monitoring. Listed takes precedence if any source reports an exact listing; Not listed is shown only when all latest source records for that IP are explicit clear/not-listed results; otherwise status is Unknown.
- DNS-discovered SMTP endpoint candidates are not eligible by discovery alone. The CTO subsequently confirmed the three existing candidate IPs as correct and they were marked `verification_status='verified'`; verified records are eligible for the manual MxToolbox check. Unknown/unverified assets remain ineligible.
- MxToolbox is the CTO-approved live blacklist provider and is configured in the protected service environment. The account currently reports `NetworkRequests=0` and `NetworkMax=0`; blacklist lookups are network requests, so the provider returns HTTP 429. Until a plan with network-request quota is enabled, checks cannot produce a blacklist verdict and remain Unknown, not Pass. No sender suspension is triggered.
- No IP ownership challenge is required for the current inventory because the CTO explicitly attested that the three listed IPs are correct. The `verified` flag records this administrative attestation, not cryptographic proof.

### 30.19 MxToolbox IP Blacklist Lookup — 2026-12-03

**Status:** API adapter and administrator-triggered UI deployed; API key validated. Live blacklist verdicts are blocked by the current account plan having zero network-request quota.

- Uses the official MxToolbox REST API `GET https://api.mxtoolbox.com/api/v1/lookup/blacklist/{ip}` with the API key in the `Authorization` header. The key is read only from `MXTOOLBOX_API_KEY`; it is never sent to the browser or stored in source control.
- Blacklist Monitoring exposes a manual Check IP action for IP assets with `verification_status='verified'`. The CTO explicitly confirmed the three discovered SMTP endpoint IPs as correct; those records were administratively marked verified and are eligible. Unverified assets remain blocked server-side.
- Results are normalized as Listed when the provider reports failed/listing checks; Not listed only when completed checks provide positive Passed evidence without timeouts; otherwise Unknown. Raw provider evidence and UID are retained in `sender_blacklist_checks` and linked `sender_health_checks` rows.
- API requests are administrator-triggered; no scheduler, bulk requests, monitor subscriptions, automatic enforcement or sender suspension are enabled. On 2026-12-03, all three verified IP lookups returned HTTP 429. A subsequent authenticated `GET /api/v1/Usage` returned HTTP 200 with `DnsRequests=0`, `DnsMax=64`, `NetworkRequests=0`, `NetworkMax=0`, and both overage counters at zero. This confirms the API key is valid but the current plan has no network lookup allowance. All three persisted results remain Unknown; no Listed or Not listed conclusion is asserted. Do not retry until the account has an enabled network-request allowance.
- IP `verification_status='verified'` is an administrative attestation state in the current inventory; it is not cryptographic proof of control. Do not mark an IP verified unless the administrator has confirmed it is assigned to their sending infrastructure. Optional future ownership challenge can use provider PTR plus forward-confirmed reverse DNS; not required for this initial simple flow.
- Official API documentation: https://lookup.mxtoolbox.com/api/api-reference. Network blacklist lookups count against the account's `NetworkRequests` quota. The official Usage endpoint documents current consumption and plan maximums; HTTP 429 can mean either rate limiting or usage quota exceeded. Current observed `NetworkMax=0` is the blocker. The CTO must enable/upgrade a plan with network lookup allowance before the three checks are retried. No blind retries or automated polling.


### 30.20 Abusix DNSBL integration — 2026-12-03

**Status:** Provider adapter and authenticated manual IP lookup route implemented in the production working tree; restart and live DNS validation are pending CTO approval.

- `src/sender-abusix.js` performs IPv4 lookups against Abusix `combined.mail.abusix.zone` using the protected `ABUSIX_DNSBL_API_KEY`. It accepts alphanumeric, underscore and hyphen key characters; the credential is never rendered, logged or persisted in application tables.
- Blacklist Monitoring displays Abusix source configuration and exposes a CSRF-protected administrator-triggered check for IP assets marked `verification_status='verified'` only. IPv6, unverified assets and DNS-discovered candidates not attested as verified are rejected.
- Each result is written to `sender_health_checks` and `sender_blacklist_checks` with provider-specific evidence, timestamp, status and response codes. Listed, clear, unavailable and unknown remain distinct; resolver failures never become a clean verdict.
- MxToolbox remains configured but is not called by the Abusix route. Its exhausted network quota remains unchanged. No scheduler, automatic suspension, sender status change, SMTP test or outbound email is introduced.
- The API key was found in `.env`; `.env` and a protected pre-permission backup were set to mode `600`, owned by the application account. No credential value is recorded here.
- Offline adapter and page tests are required before restart. No live Abusix DNS query has been executed. Subscription permission for multi-tenant SaaS use must be confirmed against the selected Abusix plan/terms before production lookups are run.



**Status:** Adapter and offline tests implemented in the working tree. Not deployed; no credentials configured and no live DNSBL query performed.

- Added `src/sender-abusix.js` as the first provider adapter for the approved provider-independent blacklist architecture. It uses Node.js `dns.promises.resolve4`; no dependency, database migration, external HTTP API, or MxToolbox call is required.
- Credential contract: protected service environment variable `ABUSIX_DNSBL_API_KEY`. The value is never written to source, database, browser output or logs. The adapter refuses to query when the key is absent or malformed.
- Initial scope is verified IPv4 assets and Abusix's documented combined zone: `<reversed-ip>.<API-key>.combined.mail.abusix.zone`. The combined zone is described by Abusix as covering its spam, exploit and policy IP lists. Individual category decoding and additional Abusix zones are deliberately not asserted until the provider's current return-code documentation is verified.
- A positive DNS answer is recorded as Listed with the raw response codes. NXDOMAIN/ENOTFOUND/ENODATA is treated as Not listed for this zone. Resolver errors and timeouts remain Unknown; missing credentials remain Unavailable. These states are not combined into a global clean verdict.
- The adapter is currently a tested service module only. It is not mounted into the Blacklist Monitoring route, does not create database records, and does not perform a live lookup. Provider activation, UI action, persistence and operational query limits remain a subsequent integration step after credentials and licensed use are confirmed.
- Abusix Guardian Mail product terms currently limit use to the customer's own mail-filtering/email-security infrastructure and internal purposes, with no resale or redistribution except as expressly permitted in an Order Form. The initial Bounce use must therefore remain restricted to RaaDuns-owned sending infrastructure unless Abusix expressly confirms the intended third-party/tenant use in writing.
- MxToolbox remains unchanged and its DNS quota is not queried or consumed by this adapter. No scheduler, automatic suspension, sender status changes, or email sending is introduced.
- Verification: offline unit tests cover IPv4 reverse lookup, query-name construction, invalid/missing credentials, listed response, clear NXDOMAIN response and inconclusive resolver failure. No external DNS query or production service restart is part of this preparation.

**External references:** Abusix production zone overview and FAQ; Abusix Product-Specific Terms (effective 2026-07-13): https://abusix.com/legal/product-terms/ ; Abusix Guardian Mail pricing: https://abusix.com/pricing/ .



### 30.21 Daily multi-provider blacklist monitoring — active schedule and current evidence — 2026-12-04

- CTO direction: implement the two currently approved providers only: Abusix Mail Intelligence and MxToolbox. Do not add or advertise additional providers without CTO approval.
- src/sender-reputation.js implements a provider-isolated daily assessment over Sender IP assets explicitly marked verification_status='verified'. It stores one source-specific sender_health_checks and sender_blacklist_checks record per provider/asset execution. Unverified assets are excluded.
- The daily schedule is registered in server.js using SENDER_REPUTATION_CRON, default 30 2 * * * UTC (subject to the configured TZ). The five-minute Bounce scan and existing retention schedule remain unchanged. Manual administrator check routes remain available as overrides.
- Abusix uses the configured combined DNSBL adapter. MxToolbox performs a Usage preflight and is skipped when NetworkRequests has reached NetworkMax, when the quota is zero, or when quota cannot be verified. Skipped checks are persisted as Unavailable, not Not listed. The scheduler does not repeatedly consume exhausted quota with blacklist lookups.
- Provider results retain source, asset, timestamp, trigger, summary and structured response evidence. The Blacklist Monitoring source panel lists the two approved providers and the history presentation exposes provider summary and available response details.
- No automatic sender suspension, route changes, SMTP connections, outbound email, DNS changes or Campaign execution are introduced. No new database migration is required.
- The schedule is registered in the active production `server.js` process. The latest persisted provider run is 2026-12-04 01:30 UTC: Abusix has four Unknown results; MxToolbox has three Unavailable and three Unknown results. No confirmed Listed or Not listed result was produced. The MxToolbox account quota and Abusix evidence state remain blockers to a conclusive provider result. The schedule does not imply that either provider has returned a clean verdict. The adapter/scheduler source is part of the committed `main` baseline at the current audit snapshot. The SMTP verification and seed-mailbox UI work was reconciled and pushed to `main` on 2026-12-04; the production working tree matches `origin/main`. No automatic suspension or sender changes are enabled.

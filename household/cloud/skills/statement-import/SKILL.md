---
name: statement-import
description: Verify Canadian credit-card PDF extraction, payment suppression, merchant classification, and calendar-month reporting in the household ledger.
---

Resolve dates from issuer headers and transaction rows. Use the first row date for calendar reporting and posting dates to validate statement membership. Confirm extraction against the statement preview, particularly around December and January.

An incoming credit-card payment represents settlement of an existing balance. Exclude it from statement imports. Keep refunds and statement credits eligible. A cheque-account bill payment can be recorded separately as a transfer. Never infer a Vanilla load or its fee from a retailer name. Ask for the receipt breakdown when an imported checkout includes prepaid principal, a fee, and groceries.

Categorize with deterministic merchant patterns first. An optional model may receive cleaned merchant labels solely for category suggestions. Validate its output against the category vocabulary. Leave uncertain labels uncategorized and preserve user edits. Amounts, dates, PDF text, account details, and transfers stay outside model prompts.

Use synthetic month-boundary and repeat-import checks. Category spending excludes transfers and opening balances. Use database totals so a truncated history view does not truncate the report.

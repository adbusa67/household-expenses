# Hosted household ledger

This optional Vercel app keeps a household ledger in Turso. The browser reads a selected CSV, lets you map its columns and sends the confirmed transactions to the server. The database holds account balances through transaction and split entries. Original statements, file names, unmapped columns and receipt images have no storage field.

The hosted ledger and the local Actual Budget installation have independent databases. Entries added in one application do not appear automatically in the other. Use synthetic examples to evaluate hosting before choosing where to keep your household records.

## Connect the free database

1. Sign in to Turso and choose the Free plan. Create a dedicated database. With the Turso CLI, run `turso db create household-ledger --size-limit 256mb --wait`. The 256 MB cap reserves room within the organization-wide allowance.
2. Create a Vercel project from this fork. Set its root directory to `household/cloud` and select the Other framework preset. The project serves the files in `public` and the Node function in `api`.
3. In Vercel’s project settings, configure the variables below for the intended environment. Store the database token and password verifier as sensitive variables. Keep a different database for any preview that can receive unreviewed code.
4. Redeploy after configuring the variables. Open the exact configured HTTPS address and sign in. Test a synthetic CSV twice, then check account balances after refreshing the browser.

| Variable | Value |
| --- | --- |
| TURSO_DATABASE_URL | The dedicated database URL from `turso db show household-ledger --url` |
| TURSO_AUTH_TOKEN | A database-scoped read/write token from the Turso dashboard |
| HOUSEHOLD_USER | A local choice of household login name |
| HOUSEHOLD_PASSWORD_SHA256 | SHA-256 hex digest of a randomly generated, high-entropy household password |
| APP_ORIGIN | Optional exact HTTPS custom origin, without a trailing slash. The deployment and branch addresses supplied by Vercel are supported automatically |

## Monthly imports and privacy

Select the account that issued the statement and map only the required fields. Check date order, amount signs and the statement period in the preview. Use one register for a shared statement. For a prepaid checkout, record the face value as a transfer and record the activation fee and grocery remainder as expenses. Later prepaid purchases reduce the prepaid register. The issuer’s balance provides a reconciliation check.

Imports use integer cents. A transaction can have several splits while retaining one merchant and posting date. Incoming transfers derive their destination balance from the source split. This avoids storing a duplicate receipt or importing its original file. The confirmed dates, merchants, categories and amounts are sensitive household data accessible to the configured cloud services. Never enter card numbers, PINs or security codes as merchant names or categories.

For a rough storage benchmark, a local SQLite database using the ledger tables and indexes occupied about 2.5 MB for 10,000 synthetic purchases with one category each. Actual usage depends on merchant lengths, splits and database overhead. Monitor the database in Turso, including reads and writes, which have separate limits. [Turso pricing](https://turso.tech/pricing)

## Local checks

From this folder, run `npm ci` and `npm test` with Node 22 or newer. The public files contain no database credentials. Keep local credentials, statements, database files and Vercel project metadata outside version control.

## Import a text-based PDF statement

Choose PDF in Import statement, select the issuer, and enter the billing cycle dates. The browser extracts rows for review. The local command below is also available for the Amex, Scotiabank and TD credit-card layouts. It requires Python and pdfplumber. Run the converter with the statement's actual opening and closing dates, including the years. Choose a CSV destination outside the repository.

```sh
python3 -m venv ~/.local/share/household-pdf-venv
~/.local/share/household-pdf-venv/bin/python -m pip install pdfplumber
~/.local/share/household-pdf-venv/bin/python tools/statement_pdf.py amex ~/Downloads/example.pdf 2026-09-16 2026-10-15 ~/Downloads/example-review.csv
```

The converter reads both dates on each transaction row and saves the purchase date. Review the row count, dates and net total against the PDF, including payments and refunds. Layout changes and scanned PDFs may require manual entry. Import the reviewed CSV into the issuing account with the signed Amount column and ISO date format. Select a Month in the ledger to see its purchases and totals, even when the statement cycle starts mid-month. The combined balance reflects the full ledger.

### Optional AI category suggestions

The browser first identifies the PDF's issuer and cycle dates and applies local merchant rules. To enable model suggestions in the reviewed import preview, configure `LLM_BASE_URL`, `LLM_MODEL` and sensitive `LLM_API_KEY` in Vercel, then redeploy. Use an HTTPS OpenAI-compatible endpoint. The button sends only cleaned merchant labels for eligible uncategorized rows. Review those labels and suggestions before saving. Credit-card payments are excluded at preview, while refunds can be imported. The app reports by transaction month.

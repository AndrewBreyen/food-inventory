# Architecture

The browser talks to one `/api` contract. Local development sends it to the local JSON server. The GitHub Pages app sends it to a Lambda Function URL, and the function checks the Cognito ID token before it answers. Cognito provides household sign-in; browsers receive user tokens and never AWS credentials. The React app uses a public client with the SRP flow, while the GitHub Pages client uses the OAuth authorization code flow with PKCE. Self-registration is disabled so the household owner adds family accounts.

The stack defines both Cognito app clients in `infra/food-inventory.yaml`. The Pages client callback and logout URLs match `https://andrewbreyen.github.io/food-inventory/` exactly. New user pools set MFA to optional TOTP; enable TOTP manually on a reused pool if needed. The Function URL CORS list uses `*` because AWS rejects the Capacitor custom scheme; the Lambda adds its own origin allowlist to responses. The Lambda keeps no reserved concurrency because the account concurrency limit is 10 and AWS requires 10 unreserved executions.

## Data model

The stack uses four DynamoDB tables, each keyed by the household partition (`HOME#primary`) and a sort key:

- `Products` stores food records.
- `Events` stores stock history.
- `Scans` stores pending scans, audit results, expiration requests, and scanner replay receipts.
- `Settings` stores scanner and inventory-reset settings.

Stock changes and event writes remain atomic across tables. Each table uses 2 provisioned read and 2 provisioned write units, so the four tables use 8 of the AWS free tier's 25 units. A transactional write uses 2 write units on each table it touches, so 2 units allow one stock change per second. Unused capacity stays available for short bursts. Each table has deletion protection and a retain policy. Point-in-time recovery is off on all four tables because it is not part of the AWS free tier.

This model suits a small household and key-based lookups. If expiration tracking, reporting, complex filters, or multiple homes become central, revisit the schema and compare a relational database before building those features.

## Migrate from the combined table

For the existing deployment, the old combined table is retained as the migration source. Pause inventory changes during cutover. Deploy the stack to create and connect the four tables, then copy the records before resuming use. Read the four table names from the stack outputs and run:

```sh
SOURCE_TABLE_NAME=YOUR-OLD-COMBINED-TABLE \
PRODUCTS_TABLE_NAME=YOUR-PRODUCTS-TABLE \
EVENTS_TABLE_NAME=YOUR-EVENTS-TABLE \
SCANS_TABLE_NAME=YOUR-SCANS-TABLE \
SETTINGS_TABLE_NAME=YOUR-SETTINGS-TABLE \
npm run migrate:dynamo
```

While inventory changes remain paused, rerun the copy if it is interrupted; it overwrites matching keys in the destination tables. Keep the old table until the new inventory has been checked.

## Roll back to the combined table

The migration leaves the old table untouched. If the app needs to return to it, pause inventory changes, restore the latest records from the four new tables, then redeploy the pre-cutover single-table version of the Lambda and template. The restore command replaces only the `HOME#primary` partition in the old table and requires an explicit flag:

```sh
OLD_TABLE_NAME=YOUR-OLD-COMBINED-TABLE \
PRODUCTS_TABLE_NAME=YOUR-PRODUCTS-TABLE \
EVENTS_TABLE_NAME=YOUR-EVENTS-TABLE \
SCANS_TABLE_NAME=YOUR-SCANS-TABLE \
SETTINGS_TABLE_NAME=YOUR-SETTINGS-TABLE \
npm run restore:dynamo -- --replace-old-household-data
```

The pre-cutover code and template are in Git revision `f2bb6e0f7e1ab1b3cd4f93d65f0aed31285542fe`. Keep the four new tables until the rollback is complete; they use a retain policy too.

## Free tier

The stack uses only services that stay inside their always-free allowances for a household, because the account is past the 12-month introductory free tier. DynamoDB uses 2 read and 2 write capacity units per table, so the four tables use 8 of the free-tier 25 units, and storage stays under 25 GB. The free allowance is one pool for the whole account, and every table counts toward it: another table on this account uses 1 more unit, so 16 units stay free. Retained tables from older stacks count toward the same 25 units, so delete tables you no longer use. Lambda gives 1 million requests and 400,000 GB-seconds each month. The Function URL adds no charge. The Lambda keeps no reserved concurrency because the account concurrency limit is 10 and AWS requires 10 unreserved executions. Cognito has a free tier of 10,000 monthly active users. CloudWatch Logs keeps 7 days, under the 5 GB free tier. API Gateway is not used: its free tier for HTTP APIs ends after 12 months. Data transfer stays under the 100 GB monthly allowance. Check current pricing and billing alerts before deploying.

## Barcode scanning dependency

The app uses the browser's `BarcodeDetector` when it exists and falls back to `@zxing/browser`. `@zxing/browser@^0.1.5` is unmaintained, so keep the fallback isolated and test the native path on supported browsers.

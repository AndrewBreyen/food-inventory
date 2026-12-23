# Architecture

The browser talks to one `/api` contract. Local development sends it to the local JSON server. The GitHub Pages app sends it to a Lambda Function URL, and the function checks the Cognito ID token before it answers. Cognito provides household sign-in; browsers receive user tokens and never AWS credentials. The React app uses a public client with the SRP flow, while the GitHub Pages client uses the OAuth authorization code flow with PKCE. Self-registration is disabled so the household owner adds family accounts.

The stack defines both Cognito app clients in `infra/food-inventory.yaml`. The Pages client callback and logout URLs match `https://andrewbreyen.github.io/food-inventory/` exactly. New user pools set MFA to optional TOTP; enable TOTP manually on a reused pool if needed. The Function URL CORS list uses `*` because AWS rejects the Capacitor custom scheme; the Lambda adds its own origin allowlist to responses. The Lambda keeps no reserved concurrency because the account concurrency limit is 10 and AWS requires 10 unreserved executions.

## Data model

The target layout is one DynamoDB table, `InventoryTable`, keyed by the household partition (`HOME#primary`) and a sort key. The sort-key prefixes keep the record types apart:

- `PRODUCT#` stores food records.
- `EVENT#` stores stock history.
- `PENDING#`, `EXPIRATION#`, `AUDIT#`, `AUDITSCAN#`, `AUDITMISS#`, `AUDITFEED#`, and `SCAN#` store pending scans, audit results, expiration requests, and scanner replay receipts.
- `SETTINGS#` stores scanner and inventory-reset settings.

The target table uses 8 provisioned read and 8 provisioned write units. A transactional write uses 2 write units for each item it writes, so all record types share the one table's capacity. Automatic expiry stays on the `expiresAt` field, which only scan and audit records set. The table has deletion protection and a retain policy. Point-in-time recovery is off because it is not part of the AWS free tier.

During the move, the template still defines the four old tables: `Products`, `Events`, `Scans`, and `Settings`. Each old table keeps 2 read and 2 write units. The template defaults to `InventoryStorageMode=four-tables`, which keeps the Lambda on the old layout. `InventoryStorageMode=one-table` sets `INVENTORY_TABLE_NAME` so every record type uses `InventoryTable`. `WritesPaused=true` sets `INVENTORY_WRITES_PAUSED` and makes write routes return 503 while reads stay available.

This model suits a small household and key-based lookups. If expiration tracking, reporting, complex filters, or multiple homes become central, revisit the schema and compare a relational database before building those features.

## Move to the one table

The old four tables and the new `InventoryTable` both stay in the template until the new layout is verified. Read `InventoryTableName` and the four old table names from the stack outputs.

1. Deploy with the default parameters (`InventoryStorageMode=four-tables`, `WritesPaused=false`). This creates `InventoryTable`; the app still uses the old tables.
2. Run the first copy while the app stays live. The destination must be empty, so the script refuses to overwrite records without `--replace`:

   ```sh
   PRODUCTS_TABLE_NAME=YOUR-PRODUCTS-TABLE \
   EVENTS_TABLE_NAME=YOUR-EVENTS-TABLE \
   SCANS_TABLE_NAME=YOUR-SCANS-TABLE \
   SETTINGS_TABLE_NAME=YOUR-SETTINGS-TABLE \
   INVENTORY_TABLE_NAME=YOUR-INVENTORY-TABLE \
   npm run migrate:dynamo
   ```

   The command checks for duplicate keys before writing. After the write it reads the new table back, compares every record with the source, and stops with an error on a mismatch. It prints the verified count, checksum, stale-record count, and counts by sort-key prefix.
3. Deploy again with `WritesPaused=true` and `InventoryStorageMode=four-tables`. Wait at least 10 seconds for requests already in progress to finish. Then run the final copy with `--replace`. It writes every source record, then removes target records that are not in the old tables:

   ```sh
   PRODUCTS_TABLE_NAME=YOUR-PRODUCTS-TABLE \
   EVENTS_TABLE_NAME=YOUR-EVENTS-TABLE \
   SCANS_TABLE_NAME=YOUR-SCANS-TABLE \
   SETTINGS_TABLE_NAME=YOUR-SETTINGS-TABLE \
   INVENTORY_TABLE_NAME=YOUR-INVENTORY-TABLE \
   npm run migrate:dynamo -- --replace
   ```

   The script verifies the copied records again before it reports success.
4. Deploy with `InventoryStorageMode=one-table` and `WritesPaused=false`. Check that the app loads the same products, history, scanner mode, and pending scans. Do one test add and remove.

The old tables stay untouched during this switch. While both layouts exist, the tables use 17 of the 25 free units: 8 for `InventoryTable`, 8 for the four old tables, and 1 for the other table on the account.

## Roll back to the four tables

Keep the old tables until the new table passes verification. If rollback is needed before any new write, set `InventoryStorageMode=four-tables` and `WritesPaused=false`. If the new table has received writes, pause writes first, copy back, then switch the Lambda:

```sh
PRODUCTS_TABLE_NAME=YOUR-PRODUCTS-TABLE \
EVENTS_TABLE_NAME=YOUR-EVENTS-TABLE \
SCANS_TABLE_NAME=YOUR-SCANS-TABLE \
SETTINGS_TABLE_NAME=YOUR-SETTINGS-TABLE \
INVENTORY_TABLE_NAME=YOUR-INVENTORY-TABLE \
npm run restore:dynamo -- --replace
```

1. Deploy with `WritesPaused=true` and `InventoryStorageMode=one-table`.
2. Wait at least 10 seconds. Run the rollback command above. It refuses an empty source table, checks every old table before writing, writes records by sort-key prefix, removes old records that are not in the new table, and verifies each old table before reporting success. Without `--replace`, all four old tables must be empty.
3. Deploy with `InventoryStorageMode=four-tables` and `WritesPaused=false`.

## Remove the old tables

After the new table passes verification, remove the four old tables from the template and delete them in AWS after turning off deletion protection. Removing a retained resource from the template leaves the table in place, and a retained table still uses its 8 units. Remove the old table-name settings and the dual-layout fallback from the Lambda at the same time.

## Free tier

The stack uses only services that stay inside their always-free allowances for a household, because the account is past the 12-month introductory free tier. DynamoDB storage stays under 25 GB. The target `InventoryTable` uses 8 read and 8 write capacity units. While the move keeps the four old tables, the account uses 17 of the free-tier 25 units: 8 for the new table, 8 for the old four tables, and 1 for another table on the account. After the old tables are deleted, 9 units are used and 16 stay free. The free allowance is one pool for the whole account, and every table counts toward it. Retained tables from older stacks count toward the same 25 units, so delete tables you no longer use. Lambda gives 1 million requests and 400,000 GB-seconds each month. The Function URL adds no charge. The Lambda keeps no reserved concurrency because the account concurrency limit is 10 and AWS requires 10 unreserved executions. Cognito has a free tier of 10,000 monthly active users. CloudWatch Logs keeps 7 days, under the 5 GB free tier. API Gateway is not used: its free tier for HTTP APIs ends after 12 months. Data transfer stays under the 100 GB monthly allowance. Check current pricing and billing alerts before deploying.

## Barcode scanning dependency

The app uses the browser's `BarcodeDetector` when it exists and falls back to `@zxing/browser@^0.2.1`. Keep the fallback isolated and test the native path on supported browsers.

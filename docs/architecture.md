# Architecture

The browser talks to one `/api` contract. Local development sends it to the local JSON server. The GitHub Pages app sends it to a Lambda Function URL, and the function checks the Cognito ID token before it answers. The Lambda runs on the Node.js 24 runtime (`nodejs24.x`), and the bundle is built for Node 24. Cognito provides household sign-in; browsers receive user tokens and never AWS credentials. The React app uses a public client with the SRP flow, while the GitHub Pages client uses the OAuth authorization code flow with PKCE. Self-registration is disabled so the household owner adds family accounts.

The stack defines both Cognito app clients in `infra/food-inventory.yaml`. The Pages client callback and logout URLs match `https://andrewbreyen.github.io/food-inventory/` exactly. New user pools set MFA to optional TOTP; enable TOTP manually on a reused pool if needed. The Function URL CORS list uses `*` because AWS rejects the Capacitor custom scheme; the Lambda adds its own origin allowlist to responses. The Lambda keeps no reserved concurrency because the account concurrency limit is 10 and AWS requires 10 unreserved executions.

## Data model

The layout is one DynamoDB table, `InventoryTable`, with one partition per space and a sort key. Food uses `HOME#primary`, so existing records need no migration. Home uses `HOME#primary#home`. Every space uses the same sort-key prefixes:

- `PRODUCT#` stores item records for the space.
- `EVENT#` stores stock history.
- `PENDING#`, `EXPIRATION#`, `AUDIT#`, `AUDITSCAN#`, `AUDITMISS#`, `AUDITFEED#`, and `SCAN#` store pending scans, audit results, expiration requests, and scanner replay receipts.
- `SETTINGS#` stores scanner and inventory-reset settings for the space. Food also stores the daily recipe counter in `SETTINGS#RECIPES`.

Each space has its own locations, categories, scanner mode, audit state, and reset. The same barcode can be a Food record and a Home record at the same time. Food has `Fridge`, `Freezer`, and `Cabinets`; Home has `Main Level Double Cabinet`, `Bathroom`, `Garage`, `Laundry`, `Office`, `Game Room`, `Basement`, and `Print Farm`. Home has no expiration dates, lots, or waste history. Food lookup uses Open Food Facts; Home lookup uses Open Products Facts. The API enforces these limits, not just the UI.

Requests without a space belong to Food, which keeps the old `/api/...` paths. Home uses `/api/spaces/home/...`; `/api/spaces/food/...` also works. Local JSON storage keeps Food at the top level and Home under `spaces.home` in the same file.

The table uses 8 provisioned read and 8 provisioned write units. A transactional write uses 2 write units for each item it writes, so all record types share the one table's capacity. Automatic expiry stays on the `expiresAt` field, which only scan and audit records set. The table has deletion protection and a retain policy. Point-in-time recovery is off because it is not part of the AWS free tier.

This model suits a small household and key-based lookups. If expiration tracking, reporting, complex filters, or multiple homes become central, revisit the schema and compare a relational database before building those features.

## Recipe suggestions

`POST /api/recipes` exists for Food only. The page sends a source (`spoonacular` by default, or `groq`), meal type, time limit, the "use food that expires soon first" switch, and optional dietary notes. The route reads the Food inventory itself and never trusts stock data from the browser. The Lambda timeout is 20 seconds.

`GET /api/recipes/usage` returns today's used amount and daily limit for both sources, so the page can show what is left today. Each successful `POST /api/recipes` answer also carries `usage` for its source.

**Spoonacular source.** The route calls `GET https://api.spoonacular.com/recipes/complexSearch` with the in-stock food names (up to 12, soonest-expiring first), `number=5`, `sort=max-used-ingredients`, `ignorePantry=true`, `instructionsRequired=true`, `fillIngredients=true`, `addRecipeInformation=true`, and `addRecipeInstructions=true`. The meal type maps to a Spoonacular type (lunch and dinner use `main course`), the time limit maps to `maxReadyTime`, and dietary notes map to Spoonacular `diet` and `intolerances` filters through a small keyword table; notes outside the table are ignored. The route keeps up to three recipes that have used ingredients and steps, ranks recipes that use soonest-expiring food first when that switch is on, and returns the source name, source link, and image with each recipe. Each suggestion costs about 1.25 to 1.5 points. The route stops at 45 points a day, which leaves headroom under Spoonacular's free plan of 50 points a day. The points used come from the `X-API-Quota-Request` response header and live in `SETTINGS#RECIPES#SPOONACULAR` under the Food partition key, reset at midnight UTC. An empty `SPOONACULAR_API_KEY` turns this source off. The free plan requires the Spoonacular backlink and source credit on the Recipes page, and cached recipe data must not last more than one hour; the page cache keeps results for 10 minutes.

**Groq source.** The route sends Groq only the name, quantity, unit, location, and days until expiry of each in-stock food. Barcodes, brands, and account details stay out of the model request. The request uses the Groq free-tier model `openai/gpt-oss-20b` with JSON output, a 15-second timeout, and no automatic retry. The server checks the model answer. Each day allows 30 generations; the count lives in `SETTINGS#RECIPES` under the Food partition key and resets at midnight Pacific time. The update is atomic, so two requests cannot both take the last slot. The cap leaves headroom under Groq's 100 requests per day limit for this model. A call that reaches Groq counts even if Groq then fails. An empty `GROQ_API_KEY` turns this source off. Groq receives no inventory beyond the food list above.

## Retired old tables

The stack used to define four separate tables: `Products`, `Events`, `Scans`, and `Settings`. The template now defines only `InventoryTable`. Older deploys left the four old tables in AWS because they were retained. Turn off deletion protection on each old table and delete it. Each old table used 2 read and 2 write units, so deleting all four frees 8 read and 8 write units.

## Free tier

The stack uses only services that stay inside their always-free allowances for a household, because the account is past the 12-month introductory free tier. DynamoDB storage stays under 25 GB. `InventoryTable` uses 8 read and 8 write capacity units, which leaves 16 of the account's 25 free units. Retained tables from older stacks count toward the same 25 units, so delete tables you no longer use. Lambda gives 1 million requests and 400,000 GB-seconds each month. The Function URL adds no charge. The Lambda keeps no reserved concurrency because the account concurrency limit is 10 and AWS requires 10 unreserved executions. Cognito has a free tier of 10,000 monthly active users. CloudWatch Logs keeps 7 days, under the 5 GB free tier. API Gateway is not used: its free tier for HTTP APIs ends after 12 months. Data transfer stays under the 100 GB monthly allowance. Check current pricing and billing alerts before deploying.

## Barcode scanning dependency

The app uses the browser's `BarcodeDetector` when it exists and falls back to `@zxing/browser@^0.2.1`. Keep the fallback isolated and test the native path on supported browsers.

# food-inventory

A household inventory app for food and home items, with barcode scanning and audit mode. Food tracks expiration dates and waste; Home tracks household, personal care, pet, tool, and battery items without expiration dates or waste. It runs on a phone, a computer, or a Mac mini, and all household members share one live inventory.

## Start

Use Node.js 24 or newer.

```sh
npm install
./launch.sh          # local data in data/inventory.json
./launch.sh aws      # live AWS inventory
```

Run `./launch.sh --help` for the options. See [docs/development.md](docs/development.md) for live AWS mode and the iPhone camera setup.

## Spaces

The sidebar switches between **Food** and **Home**. The spaces use separate records in the same `InventoryTable`, so the same barcode can exist in both. Food keeps the old URLs and `/api` paths. Home uses `/home` in the app and `/api/spaces/home/...` for the API. Home has its own categories and locations and does not use expiration dates or waste. Food scans look up products on Open Food Facts; Home scans look up products on Open Products Facts. No data migration is needed: Food keeps the `HOME#primary` partition key.

## Recipe suggestions

Food has a **Recipes** page with two tabs. **Spoonacular** is the default tab: it finds real recipes posted online and shows the original source link. **Groq AI** is the second tab: it asks Groq's free tier for recipe ideas. Both tabs show up to three recipes and today's remaining limit. Home has no Recipes page. The server reads the Food inventory itself and checks each answer before the page shows it. Spoonacular uses 45 points a day; the points used are stored in `SETTINGS#RECIPES#SPOONACULAR` and reset at midnight UTC. Groq allows 30 suggestions a day; the count is stored in `SETTINGS#RECIPES` and resets at midnight Pacific time. Set the `SpoonacularApiKey` and `GroqApiKey` stack parameters to turn each tab on; see [docs/deploy.md](docs/deploy.md).

## How it fits together

- `src/` is the React app. It calls one `/api` contract, so the same code runs on local data and on AWS.
- `server/` holds the API routes. `server/index.mjs` serves them with a JSON file for local use. `server/lambda-entry.mjs` runs them in Lambda and checks the Cognito ID token.
- `infra/food-inventory.yaml` is the AWS SAM stack: Lambda with a Function URL with restricted CORS, and one DynamoDB table, `InventoryTable`, for all Food and Home inventory records. The table keeps point-in-time recovery off because it is not part of the AWS free tier. The stack reuses the household Cognito user pool and defines its web and GitHub Pages clients.
- `public-pages/`, `public-aws/`, `public-ios/`, and `public-android/` hold the runtime config for each build. The `ApiUrl` stack output goes in all four as `apiBaseUrl`.
- `data/` is local test data and is not in Git.
- `test/` holds the tests. `./test.sh` enforces the coverage limits.

## Rules for changes

- Stay inside the AWS free tier. The account is past the 12-month window, so use only services with always-free allowances. Do not add API Gateway: its free tier ends after 12 months.
- Keep the Cognito token check in the Lambda. The Function URL has no authorizer.
- Keep `InventoryTable` at 8 read and 8 write units. The old four tables are retired and do not belong in the template. With only the new table, the account uses 9 of the free-tier 25 units, so 16 stay free. The Lambda keeps no reserved concurrency because the account concurrency limit is 10 and AWS requires 10 unreserved executions.
- Add or update a test in `test/` with every code change under `src/`, `server/`, or `scripts/`. Run `node scripts/check-code-has-tests.mjs` before you push. CI runs the same check against `origin/main` and fails a branch that changes code with no test change. `./test.sh` also holds `src/app`, `src/services`, `src/*.js` at 100% coverage and `server/` at 99%.
- Run `npm run lint` and `./test.sh` before you commit.
- Do not commit secrets, AWS credentials, or `data/`.

- Keep Food and Home records in separate DynamoDB partition keys in the one table. Do not add another table for a space.

## More detail

- [Architecture, data model, free tier](docs/architecture.md)
- [Deploy the stack and publish the site](docs/deploy.md)
- [Scanner, Home Assistant, and mode labels](docs/scanner.md)
- [Install on an iPhone](docs/ios.md)
- [Build the Android app](docs/android.md)
- [Local development](docs/development.md)

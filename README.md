# food-inventory

A household food inventory app with barcode scanning, expiration dates, and audit mode. It runs on a phone, a computer, or a Mac mini, and all household members share one live inventory.

## Start

Use Node.js 24 or newer.

```sh
npm install
./launch.sh          # local data in data/inventory.json
./launch.sh aws      # live AWS inventory
```

Run `./launch.sh --help` for the options. See [docs/development.md](docs/development.md) for live AWS mode and the iPhone camera setup.

## How it fits together

- `src/` is the React app. It calls one `/api` contract, so the same code runs on local data and on AWS.
- `server/` holds the API routes. `server/index.mjs` serves them with a JSON file for local use. `server/lambda-entry.mjs` runs them in Lambda and checks the Cognito ID token.
- `infra/food-inventory.yaml` is the AWS SAM stack: Lambda with a Function URL with restricted CORS, and DynamoDB storage. The template still defines the four old tables and adds the new one-table `InventoryTable`. The Lambda uses the four old tables until `InventoryStorageMode` is set to `one-table`. All tables keep point-in-time recovery off because it is not part of the AWS free tier. The stack reuses the household Cognito user pool and defines its web and GitHub Pages clients.
- `public-pages/`, `public-aws/`, `public-ios/`, and `public-android/` hold the runtime config for each build. The `ApiUrl` stack output goes in all four as `apiBaseUrl`.
- `data/` is local test data and is not in Git.
- `test/` holds the tests. `./test.sh` enforces the coverage limits.

## Rules for changes

- Stay inside the AWS free tier. The account is past the 12-month window, so use only services with always-free allowances. Do not add API Gateway: its free tier ends after 12 months.
- Keep the Cognito token check in the Lambda. The Function URL has no authorizer.
- Keep the new `InventoryTable` at 8 read and 8 write units. Keep each old table at 2 and 2 until the move is verified. During the move the tables use 17 of the free-tier 25 units, counting the other table on the account. After the four old tables are deleted, the new table uses 8 units and 16 stay free. The Lambda keeps no reserved concurrency because the account concurrency limit is 10 and AWS requires 10 unreserved executions.
- Add or update a test in `test/` with every code change under `src/`, `server/`, or `scripts/`. Run `node scripts/check-code-has-tests.mjs` before you push. CI runs the same check against `origin/main` and fails a branch that changes code with no test change. `./test.sh` also holds `src/app`, `src/services`, `src/*.js` at 100% coverage and `server/` at 99%.
- Run `npm run lint` and `./test.sh` before you commit.
- Do not commit secrets, AWS credentials, or `data/`.

## More detail

- [Architecture, data model, migration, free tier](docs/architecture.md)
- [Deploy the stack and publish the site](docs/deploy.md)
- [Scanner, Home Assistant, and mode labels](docs/scanner.md)
- [Install on an iPhone](docs/ios.md)
- [Build the Android app](docs/android.md)
- [Local development](docs/development.md)

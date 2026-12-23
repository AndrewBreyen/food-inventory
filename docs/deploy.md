# Deploy

`infra/food-inventory.yaml` is an AWS SAM template. SAM defines the Lambda function and its Function URL; the function checks the Cognito token on each request. CloudFormation still creates and manages the stack and the remaining AWS resources. The URL has no authorizer and no endpoint charge, so API Gateway is not used. The function source is bundled locally, then SAM uploads the built package to the existing artifact bucket under the `inventory-api/` prefix.

The stack creates only the API and its data. The app is hosted on GitHub Pages, so the stack creates no web bucket and no CloudFront distribution. The live stack reuses its existing Cognito user pool. The template defines both the web client and the GitHub Pages authorization-code client; the Pages callback and logout URLs match `https://andrewbreyen.github.io/food-inventory/` exactly. The Function URL CORS list uses `*` because AWS rejects the Capacitor custom scheme; the Lambda adds its own origin allowlist to responses. The Lambda keeps no reserved concurrency because this account's concurrency limit is 10 and AWS requires 10 unreserved executions.

## Execution role

The account-specific CloudFormation execution role, artifact bucket, and user pool values are kept in the ignored private note at `docs/private/deploy-account.md`; this public guide uses placeholders. Use `infra/cloudformation-execution-policy.json` as the desired permission reference and merge changes into the existing role policy rather than replacing one policy with the entire file. The scoped permissions for the managed Lambda policies and bucket logging are in `infra/cloudformation-security-hardening-policy.json`; attach that document as a managed policy if the inline-policy size limit is reached.

The Function URL needs `lambda:CreateFunctionUrlConfig`, `lambda:UpdateFunctionUrlConfig`, `lambda:DeleteFunctionUrlConfig`, and `lambda:GetFunctionUrlConfig` on the inventory function. Keep the API Gateway statements in the policy for the first deploy: CloudFormation deletes the old HTTP API with them. Remove those statements after that deploy, because the stack no longer creates an API Gateway resource.

A public Function URL also needs `lambda:InvokeFunction` on the same function. The template creates both permissions. Do not remove either one, or the URL returns 403. The CORS method list cannot contain `OPTIONS`; the URL service answers preflight requests itself.

## Deploy the stack

After updating the execution role permissions, build the Lambda bundle and deploy from a shell with AWS credentials that can upload to the artifact bucket and pass the execution role:

```sh
npm install
npm run package:lambda
sam validate --template-file infra/food-inventory.yaml
sam build --template-file infra/food-inventory.yaml
sam deploy \
  --template-file infra/food-inventory.yaml \
  --stack-name pantry-food-inventory-service \
  --region us-east-1 \
  --s3-bucket YOUR-ARTIFACT-BUCKET \
  --s3-prefix inventory-api \
  --role-arn YOUR-CLOUDFORMATION-EXECUTION-ROLE-ARN \
  --capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM CAPABILITY_AUTO_EXPAND \
  --parameter-overrides \
    ExistingHouseholdUserPoolId=YOUR-EXISTING-USER-POOL-ID \
    ScannerTokenSha256="${SCANNER_TOKEN_SHA256:-}"
```

Set `SCANNER_TOKEN_SHA256` from a secure local environment variable when scanner access is enabled; do not store the digest in this file or in source control.

SAM uploads the Lambda package using the credentials running `sam deploy`. CloudFormation then reads that package using its execution role. These parameters reconnect the stack to the retained user pool; SAM creates or updates the Function URL, Lambda, both Cognito app clients, the new `InventoryTable`, and the four old DynamoDB tables. The stack's `ApiUrl` output is the Function URL. Put it in `apiBaseUrl` in `public-pages/runtime-config.json`, `public-aws/runtime-config.json`, `public-ios/runtime-config.json`, and `public-android/runtime-config.json`, without a trailing slash, then rebuild Pages and the mobile apps. Update the Home Assistant REST command to the same base also; see [Scanner path](scanner.md).

After the first deploy with the template-managed Pages client, copy the `GitHubPagesUserPoolClientId` stack output into `userPoolClientId` in `public-pages/runtime-config.json`, rebuild Pages, and then delete the old out-of-band Pages client from the user pool. The template-created user pool sets MFA to optional TOTP; for the reused pool, enable TOTP MFA in the Cognito console if you want it.

The Lambda package contains only the API and serves no site files. The function verifies the Cognito ID token for inventory requests, and Home Assistant uses its own credential.

## One-table move

The stack keeps the four old tables while it adds `InventoryTable`. The `InventoryStorageMode` parameter defaults to `four-tables`, so a normal deploy does not move the app. `InventoryTable` uses 8 read and 8 write units; each old table stays at 2 and 2.

Add these values to the existing `--parameter-overrides` list for each step:

1. First deploy: keep `InventoryStorageMode=four-tables` and `WritesPaused=false` (the defaults). Get `InventoryTableName` from the stack outputs.
2. Run the first copy, then deploy with `WritesPaused=true` and `InventoryStorageMode=four-tables`.
3. Run the final copy with `--replace`, then deploy with `InventoryStorageMode=one-table` and `WritesPaused=false`.
4. Keep the old tables and the new table until the app is verified. For rollback, use the reverse copy and deploy with `WritesPaused=true`, then `InventoryStorageMode=four-tables` and `WritesPaused=false`.

The exact copy and rollback commands are in [Architecture](architecture.md#move-to-the-one-table). Both scripts need the four old table names and `INVENTORY_TABLE_NAME`. While both layouts exist, the account uses 17 of the 25 free units, so do not remove the old tables until the new table is verified, and delete them after removing them from the template.

Create the first user in the Cognito console; self-registration is disabled. Open the app at the GitHub Pages URL.

## GitHub Pages

[food-inventory on GitHub Pages](https://andrewbreyen.github.io/food-inventory/) uses the AWS API, household accounts, and inventory. The Pages deployment redirects password entry to AWS Cognito. Home Assistant sends scans directly to the AWS API.

The GitHub Actions workflow builds and publishes Pages from `main`. Use `npm run build:pages` to build locally into `dist-pages/`. The `/food-inventory/` asset path is set in the Vite configuration. Local development uses `npm run dev`.

`public-pages/runtime-config.json` contains public connection settings. The Pages Cognito client is defined in the stack and uses the authorization code flow with PKCE. Its sign-in and sign-out URLs match the Pages URL exactly. The inventory API accepts tokens from both the web client and the Pages client.

## Admin reset

Members of the Cognito `inventory-admins` group can open **Admin → Delete all inventory** at the bottom of the app. Typing `DELETE ALL` clears products, stock history, audit results, and pending scans from DynamoDB, then returns to inventory with the scanner in Add at its last destination. Clearing stops after one minute without progress so scanning can resume. Reopen Admin to start a new reset if needed. Sign out and back in after receiving group membership.

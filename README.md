# food-inventory

A household inventory app with barcode entry and a path to shared access across phones, computers, and a Mac mini.

## Local development

Use Node.js 22.12 or newer (`.nvmrc` points to 22). Run `npm install`, then `./launch.sh`. Open the Vite address printed in the terminal. This default mode uses a local API and saves data to `data/inventory.json`; that file is intentionally ignored by Git. Run `./launch.sh aws` to use the shared AWS inventory instead. `./launch.sh --help` shows the options.

To run the local UI against the live AWS API and inventory, run `npm run dev:aws` instead. It uses the Cognito and API settings in `public-aws/runtime-config.json` and signs in with the household account. Changes made in this mode update the shared live inventory. The config contains public client settings, not AWS credentials.

For iPhone camera access over the local network, run `npm run setup:dev-https` once, then `npm run dev:aws`. The setup uses `mkcert` to create an HTTPS certificate for the Mac's current Wi-Fi address; certificates and private keys stay in the ignored `.local-certs/` directory. If this is a new device, install and fully trust the mkcert root certificate from `mkcert -CAROOT` on the iPhone. Re-run setup if the Mac's Wi-Fi address changes.

## What's here

- React inventory interface with product search, categories, low stock, add/remove actions, and recent activity.
- Barcode camera support in browsers that provide `BarcodeDetector`, plus a manual field that works with keyboard-wedge USB/Bluetooth scanners.
- Open Food Facts lookup that automatically adds matched products after a new barcode is scanned.
- Local Node API and JSON persistence for development.
- AWS SAM template for Cognito sign-in, API Gateway HTTP API, Lambda, DynamoDB, private S3 hosting, and CloudFront.
- Cloud builds read Cognito configuration from a deployment-generated `/runtime-config.json`; local development doesn't require AWS credentials.

## Product and cloud architecture

The browser talks to one `/api` contract. Local development sends it to the local JSON server. The hosted app sends it through CloudFront to an authenticated API Gateway route and Lambda. Cognito provides household sign-in; browsers receive user tokens and never AWS credentials. A public app client uses Cognito's SRP flow, and self-registration is disabled so the household owner adds family accounts.

The hosted app uses four DynamoDB tables, each keyed by the household partition (`HOME#primary`) and a sort key: `Products` stores food records, `Events` stores stock history, `Scans` stores pending scans, audit results, expiration requests, and scanner replay receipts, and `Settings` stores scanner and inventory-reset settings. Stock changes and event writes remain atomic across tables. Each table uses 5 provisioned read and 5 provisioned write units, which fits inside the AWS free tier's 25 units, plus deletion protection and a retain policy. Point-in-time recovery is off because it is not part of the free tier.

For the existing deployment, the old combined table is retained as the migration source. Pause inventory changes during cutover. Deploy the stack to create and connect the four tables, then copy the records before resuming use. Read the four table names from the stack outputs and run:

```sh
SOURCE_TABLE_NAME=pantry-food-inventory-live-InventoryTable-1SK4S9QR1WU3W \
PRODUCTS_TABLE_NAME=YOUR-PRODUCTS-TABLE \
EVENTS_TABLE_NAME=YOUR-EVENTS-TABLE \
SCANS_TABLE_NAME=YOUR-SCANS-TABLE \
SETTINGS_TABLE_NAME=YOUR-SETTINGS-TABLE \
npm run migrate:dynamo
```

While inventory changes remain paused, rerun the copy if it is interrupted; it overwrites matching keys in the destination tables. Keep the old table until the new inventory has been checked.

### Roll back to the combined table

The migration leaves the old table untouched. If the app needs to return to it, pause inventory changes, restore the latest records from the four new tables, then redeploy the pre-cutover single-table version of the Lambda and template. The restore command replaces only the `HOME#primary` partition in the old table and requires an explicit flag:

```sh
OLD_TABLE_NAME=pantry-food-inventory-live-InventoryTable-1SK4S9QR1WU3W \
PRODUCTS_TABLE_NAME=YOUR-PRODUCTS-TABLE \
EVENTS_TABLE_NAME=YOUR-EVENTS-TABLE \
SCANS_TABLE_NAME=YOUR-SCANS-TABLE \
SETTINGS_TABLE_NAME=YOUR-SETTINGS-TABLE \
npm run restore:dynamo -- --replace-old-household-data
```

The pre-cutover code and template are in Git revision `f2bb6e0f7e1ab1b3cd4f93d65f0aed31285542fe`. Keep the four new tables until the rollback is complete; they use a retain policy too.

This model suits a small household and key-based lookups. If expiration tracking, reporting, complex filters, or multiple homes become central, revisit the schema and compare a relational database before building those features.

## Deploy with AWS SAM

`infra/food-inventory.yaml` is an AWS SAM template. SAM defines the Lambda function, authenticated HTTP API routes, and their connection; CloudFormation still creates and manages the stack and the remaining AWS resources. The function source is bundled locally, then SAM uploads the built package to the existing artifact bucket under the `inventory-api/` prefix.

AWS requires account verification to create this account's CloudFront distribution, so deploy with `UseCloudFront=false` until that is resolved. The live `pantry-food-inventory-service` stack reuses its existing Cognito user pool and assets bucket. S3 access logging is configured for the stack-created bucket path; the reused external bucket is not managed by this stack and does not receive that setting.

The CloudFormation execution role `PantryFoodInventoryCloudFormationExecution` and artifact bucket already exist. Use `infra/cloudformation-execution-policy.json` as the desired permission reference and merge changes into the existing API Gateway policies rather than replacing one policy with the entire file. The scoped permissions for the managed Lambda policies and bucket logging are in `infra/cloudformation-security-hardening-policy.json`; the live role has this document attached as the `PantryFoodInventorySecurityHardening` managed policy because IAM's inline-policy size limit was reached. API Gateway V2 `TagResource` requires `apigateway:PATCH`, `apigateway:POST`, and `apigateway:PUT` on the URL-encoded API ARN under `/tags/`. For the generated stage, this account also required the literal `apigateway:TagResource` action on `/apis/*/stages*`, conditioned on `App=pantry-food-inventory`.

After updating the execution role permissions, build the Lambda bundle and deploy from a shell with AWS credentials that can upload to the artifact bucket and pass the execution role:

```sh
npm install
npm run build
npm run package:lambda
sam validate --template-file infra/food-inventory.yaml
sam build --template-file infra/food-inventory.yaml
sam deploy \
  --template-file infra/food-inventory.yaml \
  --stack-name pantry-food-inventory-service \
  --region us-east-1 \
  --s3-bucket pantry-artifacts-475693412214-us-east-1-an \
  --s3-prefix inventory-api \
  --role-arn arn:aws:iam::475693412214:role/PantryFoodInventoryCloudFormationExecution \
  --capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM CAPABILITY_AUTO_EXPAND \
  --parameter-overrides \
    UseCloudFront=false \
    UseExistingInventoryWebBucket=true \
    InventoryWebBucketName=pantry-food-inventory-service-webassetsbucket-zhlnwgixlpnw \
    ExistingHouseholdUserPoolId=us-east-1_b3ywbIS7E \
    GitHubPagesUserPoolClientId=30orj0saoq7m1qfmi9jriungi1 \
    ScannerTokenSha256="${SCANNER_TOKEN_SHA256:-}"
```

Set `SCANNER_TOKEN_SHA256` from a secure local environment variable when scanner access is enabled; do not store the digest in this file or in source control.

SAM uploads the Lambda package using the credentials running `sam deploy`. CloudFormation then reads that package using its execution role. These parameters reconnect the stack to the retained assets bucket and user pool; SAM creates a fresh API, Lambda, Cognito app client, and the four DynamoDB tables.

The API Gateway-hosted app includes the public sign-in page and compiled assets. The Lambda package generates the public Cognito settings from its environment. Inventory requests still require Cognito sign-in, and Home Assistant uses its own credential.

For CloudFront hosting, read the `AssetsBucketName`, `UserPoolId`, and `UserPoolClientId` stack outputs. Upload the frontend and runtime Cognito settings, then invalidate CloudFront so the new app appears:

```sh
aws s3 sync dist/ s3://YOUR-ASSETS-BUCKET --delete
printf '{"userPoolId":"YOUR-USER-POOL-ID","userPoolClientId":"YOUR-CLIENT-ID"}\n' | aws s3 cp - s3://YOUR-ASSETS-BUCKET/runtime-config.json --content-type application/json
aws cloudfront create-invalidation --distribution-id YOUR-DISTRIBUTION-ID --paths '/*'
```

Create the first user in the Cognito console; self-registration is disabled. Use the `AppUrl` output to open the app.

## GitHub Pages

[food-inventory on GitHub Pages](https://andrewbreyen.github.io/food-inventory/) uses the same AWS API, household accounts, and inventory as the AWS site. The Pages deployment redirects password entry to AWS Cognito. Home Assistant sends scans directly to the AWS API.

The GitHub Actions workflow builds and publishes Pages from `main`. Use `npm run build:pages` to build locally into `dist-pages/`. The `/food-inventory/` asset path is set in the Vite configuration. The AWS and local builds continue to use `npm run build` and `dist/`.

Members of the Cognito `inventory-admins` group can open **Admin → Delete all inventory** at the bottom of the app. Typing `DELETE ALL` clears products, stock history, audit results, and pending scans from DynamoDB, then returns to inventory with the scanner in Add at its last destination. Clearing stops after one minute without progress so scanning can resume. Reopen Admin to start a new reset if needed. Sign out and back in after receiving group membership.

`public-pages/runtime-config.json` contains public connection settings. The Pages Cognito client is in the same user pool as the AWS site and uses the authorization code flow with PKCE. Its sign-in and sign-out URLs match the Pages URL exactly. Set `GitHubPagesUserPoolClientId` to the Pages client ID when deploying the infrastructure so the inventory API accepts tokens from both clients.

## Install on an iPhone

The iOS app bundles the inventory interface locally and connects to the hosted API. Building and installing it requires a Mac with Xcode, Node.js 22 or newer, and an iPhone paired with the Mac.

Install dependencies once with `npm ci`. Configure your Apple development team and device ID in the Git-ignored `.env.ios.local` file:

```sh
IOS_DEVELOPMENT_TEAM=YOUR_TEAM_ID
IOS_DEVICE_ID=YOUR_DEVICE_ID
```

Find the device ID with `xcrun devicectl list devices`, then run `./ios-build-install.sh` to build, sign, and install the app. You can pass the device name or ID as an argument to override the local setting. To rebuild after web changes, run `npm run ios:sync`; open the native project with `npm run ios:open`.

AWS usage can incur charges. DynamoDB uses 5 read and 5 write capacity units per table, so the four tables use 20 of the free-tier 25 units. S3, CloudFront, API Gateway, Lambda, Cognito, backups, logs, and data transfer also have account-specific pricing and free-tier rules. Check current pricing and billing alerts before deploying; free-tier eligibility and remaining credits could not be verified from the connected role.

## Scanner path

Camera and keyboard-wedge scanning are available now. A Wi-Fi scanner is not implemented: the right option depends on whether its firmware sends keyboard input, posts to a configurable HTTP endpoint, or speaks a vendor protocol. Once a specific model is selected, add a Mac mini listener only if its protocol needs one. The API's `/api/scans` endpoint accepts a barcode and an Add, Remove, Audit, or Expiration action. Hosted requests require Cognito authorization.

For a bulk add in **Quick scan**, choose **Fridge**, **Freezer**, or **Cabinets**. In the hosted app, this sets the same destination for the Eyoyo, barcode field, and camera. Wait for the Eyoyo status to show the new destination before scanning. **Remove** remembers the last destination, and **Add** resumes it. Choose a destination before your first add. The same barcode can have stock in multiple locations, and the inventory can be filtered by location. Unknown scans keep their destination while they wait for product details.

In **Audit** mode, a scan checks for a product record by barcode, even if its stock is zero. **Recent audit scans** updates automatically and shows the latest 20 results from the past day, including Eyoyo scans. Missing barcodes also appear under **Missing from inventory**, with a scan count and the time of the last miss. **Stop audit** clears both lists and returns the scanner to Add at the last selected destination. Switching modes with the other controls keeps the current audit results. The scan API returns `audit_matched` or `audit_unmatched`.

In **Add** mode, scanning a barcode records the stock addition and opens its expiration-date prompt in the app. In **Expiration** mode, scans open the same prompt without adding stock. **Save date** sets one editable expiration date per product barcode, displayed in the inventory list. Type six digits and the date field inserts the slashes for `MM/DD/YY`. For example, `022928` becomes `02/29/28`. **Skip** advances to the next scan. If a barcode is unknown, choose **Add product** to save its details and expiration date together. The product form uses the scanned storage destination when available.

The hosted API also accepts scans from Home Assistant at
`POST /api/integrations/home-assistant/scans`. Set the stack's
`ScannerTokenSha256` to the lowercase SHA-256 digest of a 32-byte random
token encoded as lowercase hex. Store the token itself in Home Assistant's
secrets and send it as an HTTPS Authorization bearer token. If the digest
parameter is empty, the scanner endpoint rejects all requests.

Trigger on `eyoyo_barcode_scanned` and forward the barcode as text with the
Home Assistant event context ID, for example
`{"barcode":"000100","eventId":"01M8G1EF6TPQT2351TT9YEWDA1"}`. Submit each
event with its own context ID. Retries using the same ID within seven days
do not change stock or audit counts twice. Unknown barcodes scanned in Add mode appear in the pending setup list.
The hosted scanner looks up the barcode in [Open Food Facts](https://world.openfoodfacts.org/) after recording the scan. An exact match creates the product and applies the accumulated scans in one transaction. The inventory keeps the barcode exactly as scanned, including any leading zeros. Scans without a match or received during an outage remain available for manual entry.

To announce a barcode that Open Food Facts does not recognize, keep `response_variable: scan_result` on the REST command in the Eyoyo forwarding automation and add this action after it:

```yaml
- if:
    - condition: template
      value_template: >-
        {{ scan_result.status == 200 and scan_result.content is mapping
           and scan_result.content.get('status') == 'needs_product'
           and scan_result.content.get('lookupStatus') == 'not_found' }}
  then:
    - event: food_inventory_unknown_product
      event_data:
        barcode: "{{ scan_result.content.get('barcode') }}"
```

This event fires only when the lookup completed and returned no product. It does not announce when Open Food Facts is unavailable or the lookup is deferred. Duplicate your existing kitchen announcement automation, trigger it on `food_inventory_unknown_product`, and use a message such as **Unknown barcode, please add product details**. The barcode is available in the event data as `barcode`.

### Eyoyo mode labels

Choose a destination from **Quick scan** or scan a destination code before your first add batch. These commands can be encoded as QR codes or Code 128 labels. The last destination survives Remove and Audit mode and restarts of the scanner and Home Assistant. Forward the scanner events in order by using queued mode in the Home Assistant automation.

| Scanner command | What the next product scans do |
| --- | --- |
| `PANTRY-MODE-FRIDGE` | Add to Fridge |
| `PANTRY-MODE-FREEZER` | Add to Freezer |
| `PANTRY-MODE-CABINETS` | Add to Cabinets |
| `PANTRY-MODE-ADD` | Resume adding to the last selected destination |
| `PANTRY-MODE-REMOVE` | Remove one unit |
| `PANTRY-MODE-AUDIT` | Check whether each barcode is in the inventory |
| `PANTRY-MODE-EXPIRATION` | Queue each scanned product for its expiration date picker |

Remove mode also cancels one unit from a matching pending barcode and clears the entry when the last unit is removed. To remove from a specific location, use the corresponding row in the inventory.
When an Eyoyo scan adds or removes a known product, the open app shows a popup with the product, quantity, and location. The popup dismisses automatically after five seconds.

### Test scan announcement

`PANTRY-TEST-SCAN` checks the scanner connection in any mode. The API returns `{"status":"test_scan","message":"Scan successful"}` without touching inventory, the setup queue, or the audit report. An Eyoyo test scan uses the same Home Assistant forwarding automation as a product scan.

Duplicate an existing kitchen announcement automation. Set its trigger to the `food_inventory_test_scan_successful` event and its spoken message to **Scan successful**. Keep the existing speaker and speech action that work in your kitchen.

In the Eyoyo forwarding automation, use `response_variable: scan_result` on the existing REST command. Append this action to send the event after the API acknowledges a new test scan:

```yaml
- if:
    - condition: template
      value_template: >-
        {{ scan_result.status == 200 and scan_result.content is mapping
           and scan_result.content.get('status') == 'test_scan' }}
  then:
    - event: food_inventory_test_scan_successful
```

See the [Home Assistant RESTful Command documentation](https://www.home-assistant.io/integrations/rest_command/#using-rest-command-response-in-automations) for the response fields.

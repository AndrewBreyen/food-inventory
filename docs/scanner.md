# Scanner path

Camera and keyboard-wedge scanning are available now. A Wi-Fi scanner is not implemented: the right option depends on whether its firmware sends keyboard input, posts to a configurable HTTP endpoint, or speaks a vendor protocol. Once a specific model is selected, add a Mac mini listener only if its protocol needs one. The API's `/api/scans` endpoint accepts a barcode and an Add, Remove, Audit, or Waste action. Hosted requests require Cognito authorization. Food uses `/api/scans`. Home uses `/api/spaces/home/scans` and supports Add, Remove, and Audit only. Food remains the default when a request does not name a space.

## Modes

For a bulk add in **Quick scan**, choose a location for the active space. Food uses **Fridge**, **Freezer**, or **Cabinets**; Home uses **Main Level Double Cabinet**, **Bathroom**, **Garage**, **Laundry**, **Office**, **Game Room**, **Basement**, or **Print Farm**. In the hosted app, this sets the same destination for the scanner, barcode field, and camera. Each space has its own scanner mode and destination, so switching spaces does not change the other space's mode. Wait for the scanner status in **Quick scan** to show the new destination before scanning. **Remove** and **Waste** remember the last destination, and **Add** resumes it. Choose a destination before your first add. The same barcode can have stock in multiple locations, and the inventory can be filtered by location. Unknown scans keep their destination while they wait for product details.

In **Audit** mode, a scan checks for a product record by barcode, even if its stock is zero. **Recent audit scans** updates automatically and shows the latest 20 results from the past day, including scans from your scanner. Missing barcodes also appear under **Missing from inventory**, with a scan count and the time of the last miss. **Stop audit** clears both lists and returns the scanner to Add at the last selected destination. Switching modes with the other controls keeps the current audit results. The scan API returns `audit_matched` or `audit_unmatched`.

In **Add** mode for Food, turn on **Ask for expiration date**. Home has no expiration dates, so this switch and the expiration fields do not appear there. The app remembers this switch on this device. Each scan adds its stock, then opens an expiration-date popup for that product. For an existing food, the popup shows its current dates and asks for a date for the new items. The popup closes after saving or skipping; scans are not added to a queue list. Type six digits and the date field inserts the slashes for `MM/DD/YY`; for example, `022928` becomes `02/29/28`. Press Enter to save. The product form uses the scanned storage destination when available. A food can have several expiration dates, one per dated group, and the inventory shows its dates with the earliest first. To correct or remove a date, edit the food and change or remove that lot. Moving stock merges lots with the same date and location. When you remove stock, dated groups are used first, starting with the earliest date. Undated stock is used last.

**Ask for details for unknown items** is on by default. When it is on, a Food scan of an unknown barcode uses Open Food Facts for details, and a Home scan uses Open Products Facts. When it is off, the scan goes to the pending scan queue on the Item list page, so you can add the details later. Label scans that are too short to be a barcode are not looked up and return `lookupStatus: "not_attempted"`.

## Home Assistant

The hosted API also accepts scans from Home Assistant at
`POST /api/integrations/home-assistant/scans` for Food. For Home, use
`POST /api/spaces/home/integrations/home-assistant/scans`. Both paths use the same scanner token and JSON body. Set the stack's
`ScannerTokenSha256` to the lowercase SHA-256 digest of a 32-byte random
token encoded as lowercase hex. Store the token itself in Home Assistant's
secrets and send it as an HTTPS Authorization bearer token. If the digest
parameter is empty, the scanner endpoint rejects all requests.

Use the stack's `ApiUrl` output as the base for the Home Assistant REST
command. A new deploy makes a new URL, so update this line when the URL
changes and restart Home Assistant:

```yaml
rest_command:
  food_inventory_submit_scan:
    url: "https://YOUR-FUNCTION-URL.lambda-url.us-east-1.on.aws/api/integrations/home-assistant/scans"
    method: POST
    headers:
      authorization: !secret food_inventory_scanner_token
      content-type: application/json
    payload: '{"barcode":"{{ barcode }}","eventId":"{{ event_id }}"}'
    content_type: application/json
```

Keep the token and its authorization header as they are. The automation
does not change, because the API returns the same JSON.

The Home Assistant scanner path for Home reads and changes only the Home scanner mode, pending scans, and inventory. The Food path and the default `/api/integrations/home-assistant/scans` path read and change Food only.

For the Eyoyo scanner, trigger on `eyoyo_barcode_scanned`. If you use a different scanner, trigger on the event that scanner sends. Forward the barcode as text with the
Home Assistant event context ID, for example
`{"barcode":"000100","eventId":"01M8G1EF6TPQT2351TT9YEWDA1"}`. Submit each
event with its own context ID. Retries using the same ID within seven days
do not change stock or audit counts twice. Unknown barcodes scanned in Add mode appear in the pending setup list.
The hosted scanner looks up the barcode after recording the scan. Food uses [Open Food Facts](https://world.openfoodfacts.org/). Home uses [Open Products Facts](https://world.openproductsfacts.org/) and assigns a matching Home category or `Other`. An exact match creates the product and applies the accumulated scans in one transaction. The inventory keeps the barcode exactly as scanned, including any leading zeros. Scans without a match or received during an outage remain available for manual entry.

### Announce an unknown barcode

To announce a barcode that the product database does not recognize, keep `response_variable: scan_result` on the REST command in the scanner forwarding automation and add this action after it:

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

This event fires only when the lookup completed and returned no product. It does not announce when the product database is unavailable or the lookup is deferred. Duplicate your existing kitchen announcement automation, trigger it on `food_inventory_unknown_product`, and use a message such as **Unknown barcode, please add product details**. The barcode is available in the event data as `barcode`.

## Scanner mode labels

Choose a destination from **Quick scan** or scan a destination code before your first add batch. These commands can be encoded as QR codes or Code 128 labels. The last destination survives Remove and Audit mode and restarts of the scanner and Home Assistant. Forward the scanner events in order by using queued mode in the Home Assistant automation.

| Scanner command | What the next product scans do |
| --- | --- |
| `PANTRY-MODE-FRIDGE` | Add to Fridge |
| `PANTRY-MODE-FREEZER` | Add to Freezer |
| `PANTRY-MODE-CABINETS` | Add to Cabinets (Food) |
| `PANTRY-MODE-MAINLEVELDOUBLECABINET` | Add to Main Level Double Cabinet (Home) |
| `PANTRY-MODE-BATHROOM` | Add to Bathroom (Home) |
| `PANTRY-MODE-GARAGE` | Add to Garage (Home) |
| `PANTRY-MODE-LAUNDRY` | Add to Laundry (Home) |
| `PANTRY-MODE-OFFICE` | Add to Office (Home) |
| `PANTRY-MODE-GAMEROOM` | Add to Game Room (Home) |
| `PANTRY-MODE-BASEMENT` | Add to Basement (Home) |
| `PANTRY-MODE-PRINTFARM` | Add to Print Farm (Home) |
| `PANTRY-MODE-ADD` | Resume adding to the last selected destination |
| `PANTRY-MODE-REMOVE` | Remove one unit |
| `PANTRY-MODE-AUDIT` | Check whether each barcode is in the inventory |
| `PANTRY-MODE-WASTE` | Record wasted items with No reason given (Food only) |

Home recognizes only Home location labels. Food recognizes only Food location labels. A location label for the other space does not change the mode; the scan continues as a product barcode. In Home, `PANTRY-MODE-WASTE` returns the `Choose Add, Remove, or Audit.` error.

Remove mode also cancels one unit from a matching pending barcode and clears the entry when the last unit is removed. To remove from a specific location, use the corresponding row in the inventory.

In **Waste** mode, an app scan opens a **Why are you wasting?** popup before stock changes. Choose a reason, then save to remove one unit or use the picker to choose how many to waste, up to the stock at that location or **Waste all**. Waste takes the earliest expiration lots first and records the quantity and reason with the stock event. The `confirm_waste` request accepts an optional `quantity` (default 1); a quantity above the stock at that location returns a conflict. Cancel leaves stock unchanged. Scanning an unknown barcode changes nothing and does not touch pending scans. Waste scans from Home Assistant have no screen for the popup, so they remove one unit at once and record **No reason given**. Because the mode is shared, choosing Waste in the app also puts Home Assistant in Waste mode. The **Waste** page in the sidebar shows waste totals, reasons, categories, locations, most wasted foods, and recent records. Waste history is stored in stock events with `wasteReason` and optional `wasteNote` fields. **Delete all inventory** clears waste history with the other stock history.

When a scanner adds, removes, or wastes a known product, the open app shows a popup with the product, quantity, and location. The popup dismisses automatically after five seconds.

## Printed labels

Some items have no barcode, or the packaging is thrown away. Print a sheet of self-adhesive QR labels for these items and link each label to an item in the inventory.

1. Print a sheet on Avery 8460 labels (1" x 2-5/8", 30 labels per sheet, US Letter). Run `node scripts/generate-code-sheet.mjs` or `npm run codes:sheet` to write `output/pdf/codessheets/pantry-label-codes.pdf`. The script makes 30 new random codes per sheet, each like `K7M2-9QXA`: four letters or digits, a hyphen, then four more. The alphabet leaves out `0`, `1`, `I`, `L`, and `O` so a code is easy to read and type. Use `--sheets 2` for 60 codes (two sheets), or `--out <file>` to save the PDF somewhere else. Every code is new each time you run the script, and old sheets keep working. The QR code holds only the label code, so a label is never looked up on Open Food Facts or Open Products Facts. UUID codes from the first version of the sheet still work.
2. Open **Scan** and choose **Link label**. Step 1 scans the barcode on the original item's package. This picks the item and does not change stock. You can also type a barcode or search for the item; search results appear only while you type. An item with no barcode is picked from the search results. Step 2 scans the printed label code (or you can type it; lowercase letters and a missing hyphen are fixed for you). The dialog shows the picked item and the label code. Save. A label has one item, and an item can have many labels. Choose the same label code with a different item to move it.
3. Put the label on the item. Scan it like a barcode in Add, Remove, Audit, or Waste mode. Each scan adds or removes the linked item, in Food and in Home.

Scanning a label code that is not linked to an item goes through the normal unknown barcode flow, in Food and in Home. In Add mode it opens the item form with the label code as the barcode, or goes to the pending queue when **Ask for details for unknown items** is off. Save the name, details, and amount, and the item now uses the label code. The code is never sent to Open Food Facts or Open Products Facts. In Audit mode an unlinked label counts as missing, and in Remove mode it removes nothing. A label whose item was removed at zero stock shows that the item is not in inventory; the link stays, so adding the item again makes the label work again. Deleting all inventory clears the label links too.

## Test scan announcement

`PANTRY-TEST-SCAN` checks the scanner connection in any mode. The API returns `{"status":"test_scan","message":"Scan successful"}` without touching inventory, the setup queue, or the audit report. A test scan from a Home Assistant scanner uses the same forwarding automation as a product scan.

Duplicate an existing kitchen announcement automation. Set its trigger to the `food_inventory_test_scan_successful` event and its spoken message to **Scan successful**. Keep the existing speaker and speech action that work in your kitchen.

In the scanner forwarding automation, use `response_variable: scan_result` on the existing REST command. Append this action to send the event after the API acknowledges a new test scan:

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

# Local development

Use Node.js 24 or newer (`.nvmrc` points to 24).

```sh
npm install
./launch.sh
```

Open the Vite address printed in the terminal. This default mode uses a local API and saves data to `data/inventory.json`; that file is intentionally ignored by Git. Run `./launch.sh aws` to use the shared AWS inventory instead. `./launch.sh --help` shows the options.

## Tests

Run `npm run lint` and `./test.sh` before you push. `./test.sh` runs every file in `test/` and checks the coverage limits.

Every code change under `src/`, `server/`, or `scripts/` needs a test added or changed in `test/`. Run `node scripts/check-code-has-tests.mjs` before you push; it compares your branch with `main` and lists code files that came with no test change. CI runs the same check against `origin/main`. CSS, docs, and config files need no test.

## Recipe suggestions

Recipe suggestions have two sources. Set `SPOONACULAR_API_KEY` in your shell before `npm run dev` to use the default **Spoonacular** tab. Set `GROQ_API_KEY` to use the **Groq AI** tab. Without a key, that tab shows a setup message and makes no call. The local server uses the same daily limits as AWS and keeps the counters in `data/inventory.json` under the Food space.

## Run against the live AWS API

To run the local UI against the live AWS API and inventory, run `npm run dev:aws` instead. It uses the Cognito and API settings in `public-aws/runtime-config.json` and signs in with the household account. Changes made in this mode update the shared live inventory. The config contains public client settings, not AWS credentials.

## iPhone camera access over the local network

For iPhone camera access over the local network, run `npm run setup:dev-https` once, then `npm run dev:aws`. The setup uses `mkcert` to create an HTTPS certificate for the Mac's current Wi-Fi address; certificates and private keys stay in the ignored `.local-certs/` directory. If this is a new device, install and fully trust the mkcert root certificate from `mkcert -CAROOT` on the iPhone. Re-run setup if the Mac's Wi-Fi address changes.

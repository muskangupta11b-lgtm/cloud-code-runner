# Cloud Code Runner

Run Python and JavaScript from a browser, provide standard input, and see stdout, stderr, and the exit status separately. Sign in to save and reopen projects.

## Architecture

```mermaid
flowchart LR
    Blob[Azure Blob Storage] -->|Vite build| Browser[React and Monaco in the browser]
    Browser <-->|HTTPS API| Caddy[Caddy on Azure Ubuntu VM]
    Caddy <-->|Loopback port 3000| API[Node.js and Express]
    API <-->|Docker CLI and process streams| Runner[Python or JavaScript container]
    API <-->|Mongoose| Atlas[MongoDB Atlas]
```

The runner writes each submission to a temporary source file, mounts it read-only in a fresh container, and attaches stdin, stdout, and stderr. It caps execution at five seconds and combined output at 64 KiB. It also limits container CPU, memory, and process count, disables container networking, and removes the container and temporary directory after the run. Passwords are hashed with bcrypt, and project queries are scoped to the owner identified by a verified JWT.

## Run locally

Install Node.js 24 and Docker with Linux containers. Make Docker accessible to the account running the API, then pull the runtime images once:

```sh
docker pull python:3.11-alpine
docker pull node:24-alpine
```

Inside `backend`, run `npm ci`. Copy `.env.example` to `.env` and set `MONGODB_URI` and `JWT_SECRET` to enable accounts and saved projects. Use a MongoDB database user scoped to the intended database and a randomly generated secret of at least 32 bytes. Start the API with:

```sh
node --env-file=.env src/server.js
```

For local runner-only development, leave both credentials unset and run `npm start` without loading `.env`. In a second terminal, run `npm ci` and then `npm run dev` inside `frontend`. Open `http://127.0.0.1:5173`. Vite proxies `/api` to Express on port 3000.

## Verify the application

Run these commands inside `backend`. The checks start their own temporary API processes. The project checks create test accounts, so use a dedicated test database.

```sh
node scripts/check-runner.js
node --env-file=.env scripts/check-projects.js
node --env-file=.env scripts/check-projects.js --production
```

The last command requires `cloud_code_runner_test` and checks the origin allowlist, authenticated execution, and both Docker runtimes. Inside `frontend`, run `npm run build` to verify the static build.

## Azure deployment

- Host the frontend on an Azure StorageV2 account with static website hosting. Set `index.html` as the index document. Set `VITE_API_ORIGIN` to the public HTTPS origin of the API before `npm run build`, then upload the contents of `frontend/dist` to `$web`.
- Run the backend on the Ubuntu VM under systemd. Install Node.js and Docker, pull the same runtime images, then install backend dependencies with `npm ci --omit=dev`. Use `node --env-file=.env src/server.js` from the backend directory, with `NODE_ENV=production` and `FRONTEND_ORIGIN` set to the exact Blob website HTTPS origin without a trailing slash.
- Use Caddy for HTTPS and reverse proxy to `127.0.0.1:3000`. Restrict SSH and API HTTPS to approved source IPs. Port 80 serves the ACME HTTP challenge and HTTPS redirects. Allow the VM's outbound public IP in the Atlas project and keep database credentials and the signing secret on the VM.
- Verify the deployed page, sign-in, project save and reopen, and Python and JavaScript execution from the allowed network. This deployment is a restricted portfolio demo. Deallocate the VM between demos to stop compute charges. The static site stays online, and retained storage and IP resources may still incur charges.

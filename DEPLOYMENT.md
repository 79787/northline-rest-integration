# Deployment and independent ownership

This application uses Cloudflare Workers with a dedicated D1 database. The source deployment manifest is the root `hosting.json`; `d1: "DB"` declares this application's own database binding. All editable files are at the repository root. `npm run build` copies that manifest to `.openai/hosting.json`, copies root ordered SQL files such as `0000_products.sql` to `drizzle/`, and bundles `backend.js`, `ui.js` and `config.js` into `dist/server/index.js`. The build also includes the manifest and schema in `dist/.openai/`. Database migrations are applied separately from request handling.

## Existing pair

| Application | Public URL | Partner API called by its backend |
| --- | --- | --- |
| Northline | [Northline](https://northline-product-exchange.lissomegiraffe2.chatgpt.site) | `https://fieldwork-product-exchange.lissomegiraffe2.chatgpt.site/api/products` |
| Fieldwork | [Fieldwork](https://fieldwork-product-exchange.lissomegiraffe2.chatgpt.site) | `https://northline-product-exchange.lissomegiraffe2.chatgpt.site/api/products` |

The two applications must remain deployed independently, with different D1 resources. Do not bind both Workers to one database, and do not provide either Worker with credentials for the partner's database.

## Runtime configuration

| Value | Purpose |
| --- | --- |
| `DB` | Platform-provided D1 binding, owned by this application |
| `ADMIN_TOKEN` | Secret of at least 12 characters; authorizes API and local writes |
| `ADMIN_EMAIL` | Optional hosted-only secret allowlist value for the store owner's verified email |
| `PARTNER_URL` | Optional server-side override of the configured partner origin |
| `PORT` | Local server only; use 3001 for Northline |
| `DATABASE_PATH` | Local server only; defaults to `.data/products.sqlite` inside this repository |

The deployed default partner URL is set in the application's configuration. If overriding `PARTNER_URL`, use the partner's `https://` origin without an API path. Keep hosted `ADMIN_TOKEN` values in the hosting platform's secret configuration. Use different tokens for the two applications. The `.env.example` file documents local values; set them in the shell or through your host rather than assuming it is loaded automatically.

## Hosted owner access

Set `ADMIN_EMAIL` as a runtime secret to enable owner sign-in. In the web interface, **Sign in with ChatGPT** uses the Sites-managed `/signin-with-chatgpt?return_to=%2F` route. The backend authorizes the owner only when Sites supplies both a nonempty `oai-authenticated-user-id` and an `oai-authenticated-user-email` that matches `ADMIN_EMAIL`, ignoring case. Keep the actual owner email out of the public repository and API responses. Bearer `ADMIN_TOKEN` access remains available.

This mechanism trusts Sites to strip client-supplied identity headers and supply verified identity. Leave `ADMIN_EMAIL` unset on a raw Node deployment unless an equivalent trusted upstream enforces that boundary. The bundled local runner intentionally does not pass `ADMIN_EMAIL`; its local write flow uses `ADMIN_TOKEN=local-development-token`.

## Publish through Sites

For an update to this deployment, keep its existing project ID in root `hosting.json`. Configure runtime values with Sites environment-variable tools before publishing; mark `ADMIN_TOKEN` and any `ADMIN_EMAIL` value as secrets. Build and validate the source:

```sh
npm test
npm run build
npm run validate
```

Use the Sites source synchronization and archive publication workflow for the same project. Run the build before the Sites source synchronization helper: it prepares `.openai/hosting.json` and the ordered `drizzle/` migrations expected by that helper. Include the manifest, Worker output and generated migration directory. Keep `.openai/` and `drizzle/` tracked when the helper commits; they are intentionally not ignored. The root manifest and root SQL files remain the editable sources. Publish with public audience access, because both the web interface and partner REST requests must be reachable without a private login gate. The application still authorizes each write through its own administrator token or recognized hosted owner session.

When deploying a separate copy under another account, create a **new** Sites project and replace the project ID in root `hosting.json` with that project's actual ID, then rebuild. Retain the `DB` binding name but provision a separate database. A copied project ID must not be used to overwrite another student's deployment.

After deployment, call `/api/health`, seed the database with an authenticated `POST /api/admin/seed`, and check `/api/products`. Configure the two partner origins to point at one another, then check `/api/external-products` on both applications. If a partner is unavailable, the response must contain `status: "unavailable"` and the local catalog must remain usable.

## GitHub and submission

The assignment requires each of two students to create a new repository on their own GitHub account and upload only their own application folder as that repository's root. This pair currently has a single author, student 79787, using accounts `79787` and `corazonrx`; instructor approval is needed for a solo arrangement. A second account does not establish a second student. The two applications can be run and deployed without checking out the other repository; the REST API is their only runtime integration.

Before submission:

- Resolve the solo/team arrangement with the instructor and supply a real second student ID if a partner joins.
- Verify all repository URLs in `README.md`.
- Include `catalog.jpg`, showing local and external data.
- Confirm that source files, migrations and run instructions are committed.
- Exclude administrator secrets, `.data/`, local environment files and temporary hosting credentials.
- Open both public URLs and verify create, read, update and delete through owner sign-in or your administrator token.
- Confirm that a new local product appears in the other application's external section, in both directions.
- Submit your repository URL, your application URL and your partner's application URL through Platon.

Both students remain responsible for their own repository, deployment and availability until the final grade is awarded. Keep a copy of the administrator secret in your own credential manager so you can maintain your application.

## Flat source distribution

The repository can initially be uploaded using only root files. `npm test` and the local server work directly from these root files without a build or dependency installation. `npm run build` creates `.openai/`, `drizzle/` and `dist/` for the Sites workflow; these generated directories are not needed for the initial source upload. Never put runtime secrets into `hosting.json`. Add later schema changes as new ordered root SQL files, preserving applied migration history.

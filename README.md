# Northline — Cross-Application Product Exchange

Northline is an independent product catalog. It stores and manages its own products, exposes them through a REST API, and retrieves Fieldwork products through a request made by its backend. The web interface labels local and partner products separately. If Fieldwork is unavailable, the local catalog and local CRUD operations continue to work.

| Submission detail | Value |
| --- | --- |
| Student ID | 79787 |
| Partner's student ID | **No second student supplied; both applications are authored by student 79787** |
| Application | [Northline](https://northline-product-exchange.lissomegiraffe2.chatgpt.site) |
| Partner application | [Fieldwork](https://fieldwork-product-exchange.lissomegiraffe2.chatgpt.site) |
| Own GitHub repository | [https://github.com/79787/northline-rest-integration](https://github.com/79787/northline-rest-integration) |
| Partner GitHub repository | [https://github.com/corazonrx/fieldwork-rest-integration](https://github.com/corazonrx/fieldwork-rest-integration) |

Both applications are authored by student **79787**, using the GitHub accounts `79787` and `corazonrx`. The assignment requires a team of two students. Two accounts owned by one student do not satisfy that requirement by themselves; obtain the instructor's approval for a solo arrangement or involve a second student before submission. No second student ID has been invented.

## Features

- Create, list, edit and delete local products using the web interface or REST API.
- Store local products in a dedicated database: Cloudflare D1 when hosted, SQLite when running locally.
- Display partner products fetched by the backend from Fieldwork's public `/api/products` endpoint.
- Report external API failures without blocking local work.
- Protect write operations with hosted owner sign-in or a server-side administrator token; public catalog reads need no token.

## Architecture

```mermaid
flowchart LR
    UA[Northline browser] -->|same-origin HTTP| A[Northline application]
    UB[Fieldwork browser] -->|same-origin HTTP| B[Fieldwork application]
    A -->|SQL: own data only| DA[(Northline D1 / local SQLite)]
    B -->|SQL: own data only| DB[(Fieldwork D1 / local SQLite)]
    A -->|GET /api/products over HTTPS| B
    B -->|GET /api/products over HTTPS| A
```

Each application is deployed independently and has its own database binding. The databases are never shared. `/api/products` returns only that application's local products, so backend requests do not recurse. Each backend uses a fixed partner URL and a request timeout capped at three seconds.

The implementation uses JavaScript ES modules, a Cloudflare Worker for hosted HTTP handling, and a Node.js 24 local server. No third-party runtime packages are required.

## Manage the hosted catalog

Select **Manage catalog**, then **Sign in with ChatGPT**, and sign in as the configured store owner. The hosting platform supplies verified identity to the backend; the backend authorizes writes only when a verified user ID is present and the verified email matches its server-side owner configuration. The owner email is kept in the hosting secret `ADMIN_EMAIL` and is not published in the source or API. Administrator bearer tokens remain available for API clients and local development.

The sign-in link uses the Sites-managed `/signin-with-chatgpt?return_to=%2F` route. This owner sign-in option is hosted only; the bundled local server uses the administrator token.

## Repository layout

All editable source, SQL migrations, documentation and the screenshot are files at the repository root. `index.js` imports `backend.js`, `ui.js` and `config.js`. `local-server.mjs` runs the application with its own persistent SQLite database. `0000_products.sql` is the initial schema migration; append later ordered SQL files at the root rather than changing applied migrations. `hosting.json` is the source deployment manifest. The build prepares the generated Sites layout and standalone Worker. See [API documentation](API.md), [OpenAPI](openapi.yaml), [deployment instructions](DEPLOYMENT.md) and [catalog screenshot](catalog.jpg).

## Run locally

Install Node.js **24 or later**, including its built-in `node:sqlite` module. Place the two repositories next to each other. No `npm install` is required.

Start Northline in one terminal:

```sh
cd northline-rest-integration
PORT=3001 PARTNER_URL=http://127.0.0.1:3002 ADMIN_TOKEN=local-development-token npm run dev
```

Start Fieldwork in a second terminal:

```sh
cd fieldwork-rest-integration
PORT=3002 PARTNER_URL=http://127.0.0.1:3001 ADMIN_TOKEN=local-development-token npm run dev
```

Open [Northline locally](http://127.0.0.1:3001) and [Fieldwork locally](http://127.0.0.1:3002). Use `local-development-token` as the administrator token for this local setup. Use a different secret for each public deployment.

Each local server creates and migrates its own SQLite database at `.data/products.sqlite` inside its repository. Override its location with `DATABASE_PATH` if needed. Add demonstration products using the authenticated seed request for each application:

```sh
curl -X POST http://127.0.0.1:3001/api/admin/seed \
  -H 'Authorization: Bearer local-development-token'
curl -X POST http://127.0.0.1:3002/api/admin/seed \
  -H 'Authorization: Bearer local-development-token'
```

The seed operation inserts missing demonstration IDs without overwriting edits to existing products.

## REST API

Public base URL: `https://northline-product-exchange.lissomegiraffe2.chatgpt.site`

| Method | Path | Purpose | Authorization |
| --- | --- | --- | --- |
| GET | `/api/health` | Application and database readiness | Public |
| GET | `/api/products` | Local products and supplier metadata | Public |
| GET | `/api/products/{id}` | One local product | Public |
| POST | `/api/products` | Create a local product | Token or hosted owner |
| PUT | `/api/products/{id}` | Replace editable local product fields | Token or hosted owner |
| DELETE | `/api/products/{id}` | Delete a local product | Token or hosted owner |
| GET | `/api/external-products` | Products retrieved by this backend from Fieldwork | Public |
| GET | `/api/openapi.json` | Machine-readable API contract | Public |
| POST | `/api/admin/verify` | Verify administrator access | Token or hosted owner |
| POST | `/api/admin/seed` | Insert missing demonstration products | Token or hosted owner |

Example read request:

```sh
curl https://northline-product-exchange.lissomegiraffe2.chatgpt.site/api/products
```

Illustrative response; IDs, products and timestamps depend on the database:

```json
{
  "apiVersion": "1",
  "supplier": { "id": "northline", "name": "Northline" },
  "currency": "PLN",
  "products": [
    {
      "id": "example-product-id",
      "name": "Desk light",
      "description": "Adjustable task light",
      "category": "Lighting",
      "priceCents": 14900,
      "stock": 12,
      "createdAt": "2026-12-27T12:00:00.000Z",
      "updatedAt": "2026-12-27T12:00:00.000Z"
    }
  ]
}
```

Example create request (`ADMIN_TOKEN` must be set in the shell):

```sh
curl -X POST https://northline-product-exchange.lissomegiraffe2.chatgpt.site/api/products \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"name":"Desk light","description":"Adjustable task light","category":"Lighting","priceCents":14900,"stock":12}'
```

Prices use integer minor units: `14900` means **149.00 PLN**. See [the full API guide](API.md) for update, delete, validation and external API examples.

## Validate the integration

```sh
npm test
npm run build
npm run validate
```

To demonstrate both directions, create a product in Northline and refresh the external section in Fieldwork, then create a product in Fieldwork and refresh Northline. Edit and delete a local product to demonstrate the remaining CRUD operations.

To demonstrate failure handling locally, stop Fieldwork and refresh Northline. Its external section should report unavailability while the local products and local editor remain usable. Restart Fieldwork and refresh to restore the external catalog.

## Screenshots

The screenshot shows local and external products in the same interface, with their sources labelled.

![Northline local and external product sections](catalog.jpg)

## Deployment and submission

See [deployment and configuration](DEPLOYMENT.md). Keep both applications and their APIs online until the final grade is awarded. Localhost execution and screenshots alone do not satisfy the assignment.

Submit these three links individually through Platon:

1. The Northline student's new GitHub repository.
2. The deployed Northline application.
3. The deployed Fieldwork application.

Before submission, resolve the teamwork requirement with the instructor, confirm both repository URLs, and test the public integration in both directions.

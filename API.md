# Northline REST API

The API uses JSON, UTC ISO 8601 timestamps, and integer prices in PLN minor units. Public reads require no token. Mutations require either a valid `Authorization: Bearer <ADMIN_TOKEN>` header or an authorized owner session on the hosted Sites application. The examples below use the bearer-token flow.

## Authorization

For hosted owner access, select **Manage catalog**, then **Sign in with ChatGPT**. Sites handles the `/signin-with-chatgpt?return_to=%2F` sign-in route and injects verified `oai-authenticated-user-id` and `oai-authenticated-user-email` headers into backend requests. The backend requires a nonempty verified user ID and compares the verified email, case-insensitively, with the secret runtime allowlist value `ADMIN_EMAIL`. Both identity headers are needed. The owner email is not returned by the API or stored in public source.

API clients and the local server use `Authorization: Bearer <ADMIN_TOKEN>`. This server secret must contain at least 12 characters. The bundled local runner deliberately does not enable `ADMIN_EMAIL` and does not provide the hosted sign-in flow. The documented local token is `local-development-token`; use a separate secret in production.

Owner-header authorization relies on the trusted Sites boundary. Do not enable `ADMIN_EMAIL` on a raw Node server that accepts client-supplied identity headers. An alternative deployment must have a trusted upstream that strips such headers and injects verified identity before enabling this option.

Set a base URL for the examples:

```sh
export BASE_URL=https://northline-product-exchange.lissomegiraffe2.chatgpt.site
# Set ADMIN_TOKEN to your deployment's administrator secret separately.
```

The complete executable contract is available at [`/api/openapi.json`](https://northline-product-exchange.lissomegiraffe2.chatgpt.site/api/openapi.json). An expanded documentation copy is in [openapi.yaml](openapi.yaml).

## Product fields

| Field | Type | Constraints |
| --- | --- | --- |
| `id` | string | Server-generated on create; read-only |
| `name` | string | Trimmed; 1–100 characters |
| `description` | string | Trimmed; 0–500 characters; include even when empty |
| `category` | string | Trimmed; 1–50 characters |
| `priceCents` | integer | 0–100000000; `14900` = 149.00 PLN |
| `stock` | integer | 0–1000000 |
| `createdAt` | string | Server-generated ISO 8601 timestamp; read-only |
| `updatedAt` | string | Server-generated ISO 8601 timestamp; read-only |

POST and PUT require all five editable fields. PUT replaces those fields; PATCH is not implemented. JSON request bodies are limited to 16 KiB. IDs in paths must contain 1–80 letters, digits, underscores or hyphens.

## List local products

```sh
curl "$BASE_URL/api/products"
```

HTTP 200, with only Northline's database records:

```json
{
  "apiVersion": "1",
  "supplier": { "id": "northline", "name": "Northline" },
  "currency": "PLN",
  "products": []
}
```

An empty database legitimately returns an empty `products` array. The list excludes external products.

## Create a local product

```sh
curl -i -X POST "$BASE_URL/api/products" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"name":"Desk light","description":"Adjustable task light","category":"Lighting","priceCents":14900,"stock":12}'
```

HTTP 201 with a `Location: /api/products/<generated-id>` header. Example body:

```json
{
  "id": "d64f8b06-a8bf-48c7-811b-1479c9b0f186",
  "name": "Desk light",
  "description": "Adjustable task light",
  "category": "Lighting",
  "priceCents": 14900,
  "stock": 12,
  "createdAt": "2026-12-27T12:00:00.000Z",
  "updatedAt": "2026-12-27T12:00:00.000Z"
}
```

The ID and timestamps above are illustrative. Copy the actual ID returned by your request:

```sh
export PRODUCT_ID='<actual-id-from-create-response>'
```

## Read and update one local product

```sh
curl "$BASE_URL/api/products/$PRODUCT_ID"
curl -X PUT "$BASE_URL/api/products/$PRODUCT_ID" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"name":"Desk light","description":"Updated task light","category":"Lighting","priceCents":13900,"stock":10}'
```

Both return HTTP 200 with a direct product object, rather than a list envelope. PUT preserves the ID and `createdAt`, and sets a new `updatedAt`. A missing product returns HTTP 404.

## Delete a local product

```sh
curl -i -X DELETE "$BASE_URL/api/products/$PRODUCT_ID" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

Successful deletion returns **HTTP 204 with no body**. A subsequent GET or DELETE of that ID returns HTTP 404.

## Retrieve external products

```sh
curl "$BASE_URL/api/external-products"
```

Northline's backend calls `https://fieldwork-product-exchange.lissomegiraffe2.chatgpt.site/api/products`. The browser does not call the partner directly. The backend checks the supplier ID, API version, currency, product fields and response size before displaying the data.

Available response, HTTP 200:

```json
{
  "status": "available",
  "supplier": {
    "id": "fieldwork",
    "name": "Fieldwork",
    "url": "https://fieldwork-product-exchange.lissomegiraffe2.chatgpt.site"
  },
  "currency": "PLN",
  "products": [],
  "error": null,
  "checkedAt": "2026-12-27T12:00:00.000Z"
}
```

`products` contains the same product fields as a local list. An empty array with `status: "available"` means the partner responded successfully but currently has no products.

A timeout, connection failure, non-success HTTP response, redirect, invalid JSON or incompatible response produces **HTTP 200** with an unavailable envelope:

```json
{
  "status": "unavailable",
  "supplier": {
    "id": "fieldwork",
    "name": "Fieldwork",
    "url": "https://fieldwork-product-exchange.lissomegiraffe2.chatgpt.site"
  },
  "currency": "PLN",
  "products": [],
  "error": "The partner catalog is temporarily unavailable. Your local catalog remains available.",
  "checkedAt": "2026-12-27T12:00:00.000Z"
}
```

The default timeout is 2.5 seconds and is capped at three seconds. The external request never reads or writes the partner database. External products are displayed as read-only: their owner must edit them in the partner application.

## Administrator and readiness endpoints

```sh
curl -X POST "$BASE_URL/api/admin/verify" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
curl -X POST "$BASE_URL/api/admin/seed" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
curl "$BASE_URL/api/health"
```

Verification returns `{"authorized":true}` for either a valid token or a recognized hosted owner session. Seeding returns `{"seeded":true,"count":N}`, where `N` is the configured number of demonstration entries, not a count of rows newly inserted. It inserts only missing seed IDs and preserves edits. Repeating it can restore a deleted demonstration product.

A healthy response is:

```json
{
  "status": "ok",
  "supplier": { "id": "northline", "name": "Northline" },
  "database": "ready"
}
```

The health endpoint queries the application's own database. If the query fails it returns HTTP 503 with `status` and `database` set to `"unavailable"`.

## Errors

Errors have a JSON `error` object. For example, an unauthenticated write returns HTTP 401:

```json
{
  "error": {
    "code": "UNAUTHORIZED",
    "message": "A valid administrator token is required."
  }
}
```

An invalid product returns HTTP 422 with per-field details:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Please correct the product fields.",
    "fields": { "stock": "Must be an integer between 0 and 1000000." }
  }
}
```

| Status | Meaning |
| --- | --- |
| 400 | Invalid JSON or product ID |
| 401 | No recognized hosted owner session and no valid administrator token |
| 404 | Unknown route or product |
| 405 | Unsupported method on a known route |
| 413 | Request exceeds the body size limit |
| 415 | Product write lacks `Content-Type: application/json` |
| 422 | Product fields fail validation |
| 500 | Unexpected internal error; private details are not returned |
| 503 | Database unavailable, or no authorized hosted owner session and no configured administrator token of at least 12 characters |

External dependency failures use the availability envelope described above so that local functionality can continue independently.

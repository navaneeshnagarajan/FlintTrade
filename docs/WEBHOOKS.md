# Webhooks

A webhook endpoint accepts signed JSON from your own script or relay. The source
in the URL is always `custom`. Any other source returns HTTP 404.

## What an endpoint does

| `action` | Result |
|---|---|
| `signal` (default) | Logged. HTTP 200, `message` `Signal logged`. |
| `alert` | Same as `signal`. |
| `place_order` | HTTP 422, `Webhook broker execution is not armed; no broker write was sent.` |
| `cancel_order` | HTTP 422, same `message`. |
| Any other value | HTTP 422, `No handler registered for action '<action>'`. |

No webhook places or cancels an order. Use `signal` and `alert` to record an event.

## 1. Create an endpoint

In the terminal, open Automate, then Webhooks, then the Create tab.

| Field | Rule |
|---|---|
| Name | Up to 64 characters. |
| Strategy ID | Lowercase letters, numbers, hyphens and underscores. Up to 64 characters. |
| Signing secret | Up to 128 characters. Stored encrypted. Never shown again. |

**Create Endpoint** registers the relay path `/v1/webhook/custom/<strategy-id>`.
The Active tab enables, disables and deletes an endpoint. An endpoint with no
stored secret shows **Needs secret** and cannot be enabled.

The same actions are available over the API with a session token or API key:

| Route | Purpose |
|---|---|
| `GET /api/v1/webhooks` | List endpoints. The response has `id`, `path`, `name`, `type`, `enabled` and `secret_configured`. |
| `POST /api/v1/webhooks` | Create or replace an endpoint. Body: `name`, `path`, `secret`, optional `type` (`custom`) and `enabled`. HTTP 201. |
| `PATCH /api/v1/webhooks/<id>` | Body `{"enabled": true}` or `{"enabled": false}`. `<id>` is the `id` from the list. |
| `DELETE /api/v1/webhooks/<id>` | Remove an endpoint. |

`path` is stored as `/v1/webhook/custom/<slug>`. `/webhook/custom/<slug>` and
`/ft-api/v1/webhook/custom/<slug>` are accepted and rewritten to that form.

## 2. URL

```text
POST http://<flinttrade-host>:5100/v1/webhook/custom/<strategy-id>
```

Behind a reverse proxy or the Vite dev proxy, the path starts with `/ft-api`.
The route takes no session token. The signature authenticates the request. Send
`Content-Type: application/json` and a JSON object as the body.

`POST /v1/webhook/custom` with no endpoint name returns HTTP 401. Send to a
named endpoint.

## 3. Sign the request

Send these headers:

| Header | Value |
|---|---|
| `X-Signature` | `sha256=<hex digest>` |
| `X-Webhook-Nonce` | A unique string for this request. `X-Nonce` is also read. |
| `X-Webhook-Timestamp` | Unix seconds or an ISO 8601 time. `X-Timestamp` is also read. |

The nonce and timestamp can go in the body as `nonce` and `timestamp` instead.

The digest is HMAC-SHA256 with the signing secret, over these bytes:

```text
{"nonce":"<nonce>","timestamp":"<timestamp>","version":"flinttrade-webhook-v1"}
<newline>
<raw request body>
```

The first line is JSON with sorted keys and no spaces. Use the nonce and
timestamp exactly as sent. The body is the raw bytes of the request.

- A timestamp more than 600 seconds from the server clock returns HTTP 400
  `Webhook timestamp is stale`.
- A nonce already used on the same endpoint returns HTTP 409
  `Webhook replay rejected`.
- The receiver accepts 60 requests in a 60-second window, counted across all
  endpoints. The next request
  returns HTTP 429 `Rate limit exceeded` and releases its nonce, so the same
  request can be sent again.

## 4. Body

```json
{ "action": "signal", "symbol": "NIFTY", "exchange": "NSE", "note": "breakout" }
```

| Field | Notes |
|---|---|
| `action` | `signal` when omitted. |
| `symbol` | Also read as `ticker`. Uppercased. |
| `exchange` | Uppercased. |
| Other fields | Kept with the event. |

## 5. Responses

Success:

```json
{
  "status": "success",
  "data": {
    "status": "received",
    "action": "signal",
    "symbol": "NIFTY",
    "message": "Signal logged"
  }
}
```

| HTTP | `message` |
|---|---|
| 400 | `Request body must be a JSON object` |
| 400 | `Signed webhooks require a nonce and timestamp` |
| 400 | `Webhook timestamp is stale` |
| 401 | `Signature verification failed` |
| 404 | `Unknown source '<source>'. Allowed: ['custom']` or `Webhook endpoint is not registered` |
| 409 | `Webhook replay rejected` |
| 422 | `Webhook parse failed`, or an action result from the table above |
| 429 | `Rate limit exceeded` |
| 500 | `Webhook dispatch failed` |
| 503 | `Webhook endpoint disabled`, `Webhook secret store unavailable`, `Webhook endpoint registry unavailable` or `Webhook replay check unavailable` |

## 6. Example

Python with `requests`. No client SDK is published.

```python
import hashlib
import hmac
import json
import time
import uuid

import requests

BASE_URL = "http://127.0.0.1:5100"
PATH = "/v1/webhook/custom/nifty-trend-v1"
SECRET = "your-signing-secret"

body = json.dumps(
    {"action": "signal", "symbol": "NIFTY", "exchange": "NSE"},
    separators=(",", ":"),
).encode("utf-8")
nonce = uuid.uuid4().hex
timestamp = str(int(time.time()))

envelope = json.dumps(
    {"nonce": nonce, "timestamp": timestamp, "version": "flinttrade-webhook-v1"},
    separators=(",", ":"),
    sort_keys=True,
).encode("ascii") + b"\n" + body
digest = hmac.new(SECRET.encode("utf-8"), envelope, hashlib.sha256).hexdigest()

response = requests.post(
    BASE_URL + PATH,
    data=body,
    headers={
        "Content-Type": "application/json",
        "X-Signature": "sha256=" + digest,
        "X-Webhook-Nonce": nonce,
        "X-Webhook-Timestamp": timestamp,
    },
    timeout=10,
)
print(response.status_code, response.json())
```

## 7. History

`GET /v1/webhook/log` returns recent events. It needs a session token or API key.
`limit` is 50 by default and 500 at most. The response has `data.entries`,
`data.count` and `data.rate_limit_remaining`.

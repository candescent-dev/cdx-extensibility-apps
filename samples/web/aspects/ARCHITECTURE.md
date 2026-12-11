# Web aspects: layers, message bus and OIDC identity

How a web **Chatbot** or **Modal** aspect is built for online banking (OLB), and the rules each piece must follow. The sample templates (`chatbot`, `modal`) implement everything described here, so use them as the reference when you build your own aspect, by hand or with an AI coding agent.

All rules follow aspect manifest schemaVersion 2.0.0. OLB behaviour described here is that of the V2 aspect host on the `digital-banking` `develop` branch; it is not on `master` yet. Try your aspect in the [OLB web playground](../../../playground/web/README.md) at `http://localhost:4200/home-page`; for the mobile equivalent of this document, see [mobile ARCHITECTURE.md](../../mobile/aspects/ARCHITECTURE.md).

## 1. Layers

Names used here: the **aspect extension** is `aspect-extension.js`, committed to your FI repo as `aspects/web/<name>/<name>.js` (earlier docs call it the bootstrap). The **static loader** is `static-loader.js` (hosted as `static-loader.vN.js`), the SRI-pinned script it loads into the sandbox. The UI page is the only file named for what it shows (`support-chat-ui.html`, `card-activation-banner-ui.html`). "Loader" below is short for the static loader.

The **Script Name** is the key that ties the three together: it names the loader's URL, SRI and Script Data in the submission (`ASPECT_SCRIPT_<Script Name>_…`, see section 7), and the aspect extension passes the same string to `dbk.loadSecureExternalScript(<Script Name>)`. The aspect extension reads it from the `staticLoaderKey` aspect property (`ASPECT_PROPERTY_WEB_STATICLOADERKEY`). `loadSecureExternalScript` adds the loader to the aspect extension's own sandbox document as a `<script>` tag with its SRI, so **the aspect extension and the loader share one window**.

```text
Browser tab                                                          owner
└─ OLB host page: FI origin                                          Candescent
   ├─ OLB host (aspect store, placement, message listener)           Candescent
   └─ Sandbox iframe: FI origin, aspect CSP, allow-scripts            created by OLB
      │  allow-same-origin
      ├─ dbk runtime (window.dbk, loadSecureExternalScript)          Candescent
      ├─ Aspect extension (aspect-extension.js)                      you, committed to your FI repo
      ├─ Static loader (static-loader.js), same window              you, SRI-pinned, your CDN
      └─ UI iframe: uiUrl                                            you, your origin (frame-src)
Your backend: code exchange, your session, your APIs                 you
```

`window.parent` of the sandbox is the OLB host page. **Only the aspect extension talks to OLB**, in both directions: it posts `ASPECT_MESSAGE` to `window.parent` and reads OLB's messages on its own window. The loader talks only to the aspect extension (a same-window `CustomEvent`, see section 3) and to your UI.

The sandbox shares the FI origin with the OLB page. The boundary that matters is between the sandbox (FI origin) and the UI iframe (your origin). Everything that crosses it goes through the message bus below.

```mermaid
flowchart TB
  Host["OLB host page<br/>FI origin"] --> Sandbox["Sandbox iframe, FI origin<br/>window.dbk"]
  Sandbox --> Ext["Aspect extension"]
  Sandbox --> Loader["Loader (same window)"]
  Loader --> UI["UI iframe, your origin<br/>your UI page"]
  UI -- "ASPECT_UI: requests" --> Loader
  Loader -- "ASPECT_EXTENSION: hostAction" --> Ext
  Ext -- "checked, ASPECT_MESSAGE to window.parent" --> Host
  Host -- "{type: action, aspectId, payload}" --> Ext
  Ext -- "ASPECT_EXTENSION: hostMessage" --> Loader
  Loader -- "ASPECT_UI" --> UI
```

## 2. Responsibilities

| Layer | Owns | Must | Must not |
| --- | --- | --- | --- |
| **OLB host** | The aspect record, the sandbox, CSP, placement and size, display, frequency, the navigate rule, the bank session, the token endpoint | Drop a message whose `aspectId` isn't the aspect's own. Refuse undeclared actions and bad payloads. Send context to the aspect. | |
| **Aspect extension** (sandbox) | The link to OLB. The identity broker. Loading the loader. | Use `window.dbk`. Read `staticLoaderKey`, `oidcClientId`, `redirectUrl` and the timeouts from `data-aspect-properties` on its own `<script>` tag. Check every request from the loader against the manifest schema (and, for a modal, the lifecycle), post it to `window.parent` on the FI origin, and refuse the rest with `messageRejected`. Pass OLB's messages to the loader. Get a code from the FI token endpoint and give it only to `redirectUrl`. Call `dbk.loadSecureExternalScript(<Script Name>)`. | Render UI. Log or store the code. Hold a client secret. |
| **Static loader** (sandbox, same window) | Your UI's frame and its end of the bus | Read its Script Data with `dbk.getAspectScriptConfig(<Script Name>).script.scriptData`; validate it and fail closed. Mount exactly one UI iframe on the registered origin. Accept UI messages only from that iframe and origin, and pass its requests to the aspect extension. Pass the aspect extension's messages to the UI. Pass the UI only your session. | Post `ASPECT_MESSAGE` to the host, or listen to `window.parent`. Render product UI. Call the token endpoint. Use `eval`, `innerHTML`, `document.write`, `window.open` or forms. |
| **UI page** (child iframe) | Product UI and state | Talk only to `window.parent`, using the `ASPECT_UI` envelope with `data`. Take the loader's origin from `#parentOrigin`, check it against the FI origins it serves, and check `aspectInit.fiOrigin` against it. Send manifest actions only, with exact payloads. Put the session token only in calls to your backend. | Read FI cookies or tokens (it can't). Open links itself: use `navigate`. Send `payload` in an `ASPECT_UI` message (see section 3). |
| **Your backend** | Code exchange and your session | Swap the code for tokens server side, using the client secret. Validate the ID token. Issue its own short-lived token. Use CORS limited to the FI origins it serves. | Return Candescent tokens to the browser. Trust user data sent by the browser. |

**Script Data reaches the loader through `dbk`.** You submit one plain string per value (`ASPECT_SCRIPT_<Script Name>_DATA_<key>`). The platform collects them into the script's `scriptData`, and the loader reads it with `dbk.getAspectScriptConfig(<Script Name>).script.scriptData`; the loader learns its Script Name from the `data-aspect-script-key` attribute on its own `<script>` tag (capture `document.currentScript` when the file first runs; it is `null` later). Keys can arrive lowercased, so look them up case-insensitively. Values are normally strings; convert with `String(value)` and treat a missing key as unset. A value can also be JSON text (for example the modal's `widget`): `JSON.parse` it inside a `try` and check every field.

**Aspect properties reach the aspect extension as one JSON object.** OLB puts them on the extension's `<script>` tag as `data-aspect-properties`, with keys lowercased and without the `ASPECT_PROPERTY_WEB_` prefix (`staticloaderkey`, `oidcclientid`, `redirecturl`, …). Read them with `JSON.parse(currentScript.getAttribute('data-aspect-properties'))` and lowercase the keys. The aspect id comes from `data-aspect-id` on the same tag, falling back to `dbk.__aspectId`.

**The UI's list of FI origins.** Nothing on the bus proves which bank the UI is serving, so the UI page keeps its own allowlist of FI origins (`ALLOWED_PARENT_ORIGINS` in the chatbot template). While it is empty the template trusts any parent, which is fine for the playground only; fill it in before production. Include each FI's test domain while you test there, and `http://localhost:4200` only in local builds.

**This split is about who owns what, not a security boundary.** The loader shares the sandbox window with the aspect extension and `dbk`, so a loader could reach OLB itself. Following the split keeps every OLB call in the aspect extension, which is reviewed in your FI repo's pull request. What protects the customer is OLB's own checks, the sandbox CSP, the loader's SRI pin and that review. The UI iframe's separate origin keeps your UI away from the FI page, its cookies and `dbk`.

## 3. Message bus

Three hops, each with its own envelope:

| Hop | Envelope |
| --- | --- |
| UI ↔ loader | `postMessage` `{ type: 'ASPECT_UI', version: '1.0', direction, action, data }` |
| loader ↔ aspect extension | Same-window `CustomEvent('ASPECT_EXTENSION')` with `detail` `{ type: 'ASPECT_EXTENSION', version: '1.0', direction: 'loaderToExtension' \| 'extensionToLoader', name, payload }` |
| aspect extension ↔ OLB | Out: `window.parent.postMessage({ type: 'ASPECT_MESSAGE', version: '1.0', aspectId, action, payload }, <FI origin>)`. In: `{ type: <action>, aspectId, payload }` posted into the sandbox (the templates also accept the `ASPECT_MESSAGE` envelope with `direction: 'hostToAspect'`) |

**Why `data`, not `payload`, on `ASPECT_UI`:** OLB's listener also treats any message with a `type` and a `payload` object as an action named by `type`. An `ASPECT_UI` message with a `payload` key could be picked up twice. Keep `payload` for the extension's `ASPECT_MESSAGE` only.

**UI ↔ loader** (`ASPECT_UI`):

| direction | From → to | Actions | Who checks it |
| --- | --- | --- | --- |
| `aspectToHost` | UI → loader → aspect extension → OLB | The manifest `aspectToHost` actions for the type, with exact payloads | Loader: source is the UI iframe and origin is the `uiUrl` origin. Aspect extension: the schema (and the modal lifecycle). OLB: the `aspectId` and the schema again. |
| `hostToAspect` | OLB → aspect extension → loader → UI | The manifest `hostToAspect` actions | Aspect extension: source is `window.parent`, origin is the FI origin, `aspectId` (if present) is its own, a declared action. Loader: from the aspect extension. UI: source is `window.parent` and origin is the parent origin. |
| `uiToLoader` | UI → loader only | `uiReady`, `identityRefresh`; a modal adds `resize {width, height}` | Loader. |
| `loaderToUi` | loader → UI only | `aspectInit {schemaVersion:1, aspectType, aspectId, fiOrigin, context, config, identity}` (a modal adds `shown`), `identityUpdate {identity}`, `messageRejected {action, reason}` | UI. |

Here `identity` is `{ status: 'ok', sessionToken, expiresAt }` (`expiresAt` in epoch milliseconds), `{ status: 'pending' | 'none' }` or `{ status: 'failed', reason }` (reasons in section 4).

- The loader appends `#parentOrigin=<FI origin>` to the UI URL, because the UI often gets no referrer. The UI uses it as the target origin for every message, including `uiReady`.
- `aspectInit.config` is the loader's display settings from its Script Data, after validation. The chatbot template sends `{}`; the modal template sends the banner size, links, `widget` copy and `requestOpen` (see section 6). Never put `uiUrl` or `configUrl` in it. `aspectInit.context` is the latest context from OLB, or `{}` if none has arrived yet.
- The loader keeps messages for the UI that arrive before `uiReady` and sends them after `aspectInit`.
- `messageRejected.reason` is a short human-readable text for logs. Don't branch on its wording.
- Messages with no data (`hello`, `identityRefresh`, `uiReady`) may omit it or send `{}`; receivers must accept both.

**Loader ↔ aspect extension** (`ASPECT_EXTENSION`). These are DOM events on the shared window, not `postMessage`, so they never reach OLB and the identity never goes through `postMessage` or storage:

| direction | name | payload |
| --- | --- | --- |
| `loaderToExtension` | `hello` (once, at start), `identityRefresh` | none |
| `loaderToExtension` | `hostAction` | `{ action, payload }`: a UI request for OLB |
| `extensionToLoader` | `init` (answer to `hello`) | `{ configTimeoutMs, identity }`, plus `shown` for a modal |
| `extensionToLoader` | `identityUpdate` | `{ identity }` |
| `extensionToLoader` | `hostMessage` | `{ action, payload }`: a message from OLB |
| `extensionToLoader` | `messageRejected` | `{ action, reason }`: a refused `hostAction` |

The aspect extension registers its listener before it calls `loadSecureExternalScript`, so the loader's `hello` is always answered. It keeps OLB messages that arrive before `hello` (up to 20). The loader mounts the UI after `init`, and after its runtime config if it has one (below).

**Runtime config (optional).** A loader can take `configUrl` and `uiOrigin` Script Data instead of `uiUrl`. After `init` it waits (up to `configTimeoutMs`) for identity to settle, then fetches `configUrl` with `credentials: 'omit'`, adding `Authorization: Bearer <sessionToken>` only when identity is `ok`. The templates expect `{ schemaVersion: 1, isActive: true, uiUrl }`, with `uiUrl` on exactly the `uiOrigin` origin. If the fetch fails, times out or is invalid, or `isActive` isn't `true`, the loader mounts nothing.

**How OLB delivers its messages** (`postAspectMessageToRuntime`): it posts `{ type: <action>, aspectId, payload }` to the sandbox iframe's window, target origin the FI origin. The aspect extension accepts it only when `event.source === window.parent` and `event.origin` is its own origin.

**How OLB receives messages** (`aspectMessageListener`): it accepts `ASPECT_MESSAGE` from a registered aspect frame, drops it unless `aspectId` equals the registered id, checks the action and payload, then runs the handler. It never replies, so a refused message is dropped silently (a console line only). That is why the aspect extension checks first and tells the UI with `messageRejected`.

```mermaid
sequenceDiagram
  participant H as OLB host
  participant B as Aspect extension
  participant L as Loader
  participant U as UI iframe
  H->>B: chatbotOpen / modalOpen (context)
  Note over B: kept until hello
  L->>B: hello
  B->>L: init, then hostMessage
  L->>U: mount iframe (uiUrl#parentOrigin=…)
  U->>L: uiToLoader uiReady
  L->>U: loaderToUi aspectInit {context, config, identity, shown}
```

**Manifest actions** (schemaVersion 2.0.0, web):

| Type | aspectToHost (UI may send) | hostToAspect (UI receives) |
| --- | --- | --- |
| chatbot | `chatbotOpen {reason: user_clicked_fab \| proactive_engagement \| new_message_received}`, `chatbotMinimize {status: user_minimized \| session_ended}`, `navigate {url}` | `chatbotOpen` (context, sent once when OLB mounts the launcher frame; it does not mean "open"), `contextUpdate` (declared, not sent by OLB yet), `chatbotMinimize {status: host_minimized}` (declared; handle it anyway) |
| modal | `modalOpen {reason}`, `modalDismiss {status: success \| cancelled \| error, actionData?}`, `navigate {url}` | `modalOpen` (OLB has shown the modal; context) |

- Context is `{locale, theme, viewport, isAuthenticate}`. On web, `viewport` is an object `{width, height, scale, devicePixelRatio}`, `theme` is the FI theme attribute map, and the auth flag is spelled `isAuthenticate` (not the manifest's `isAuthenticated`). Keys OLB can't resolve are left out.
- Payloads take no extra keys, so `navigate` takes `url` and nothing else. `modalDismiss.actionData` must be an object, but any keys are allowed inside it.
- `navigate.url` is one of:
  - an in-app route starting with `/app/` (for example `/app/home/settings/overview`): OLB navigates inside the SPA;
  - an `https://` URL on another host: OLB opens it in a new tab (`noopener,noreferrer`);
  - another URL on an allowed domain: OLB loads it in its frame page.

  Anything else is refused.
- The aspect extension checks only that `url` is a non-empty string and leaves the rest to OLB, which alone knows its routes and allowed domains.
- The templates keep the modal `reason` to a snake_case id. The manifest itself allows any string.

**Origin note:** use `window.location.origin` for the FI origin inside the sandbox; the sandbox is a same-origin document, not `srcdoc`.

## 4. OIDC identity handoff (optional)

Use this when your backend needs to know who the customer is. The aspect only receives a one-time code, and your backend does the token exchange and every API call ([OIDC for Aspects FAQ](https://docs.candescent.com/guides/Building%20Extensions/Aspects/faq/#oidc-for-aspects)). The exchange itself follows the [OIDC Integration technical reference](https://docs.candescent.com/guides/OIDC%20Integration/technical-reference/).

It is configured with aspect properties, which the aspect extension reads from `data-aspect-properties` (section 2; key case doesn't matter). Script Data is the loader's, so the aspect extension doesn't use it.

- `oidcClientId` (legacy key `clientId`): the public client id your Candescent Integration PM issues, along with the client secret and the JWKS file ([overview, step 4](https://docs.candescent.com/guides/OIDC%20Integration/overview/#4-integration-testing-in-fi-environments)). Never put the secret here.
- `redirectUrl`: your backend endpoint that receives the code (https; `http://localhost` only while OLB itself runs on localhost; its origin goes into `connect-src`). It is not an OAuth `redirect_uri`: nothing redirects the browser.
- `tokenPath` (`/feng-bff/live/v1/aspect/token`): the FI token endpoint path. It must start with a single `/`.
- `tokenTimeoutMs` (5000), `redirectTimeoutMs` (5000), `refreshIntervalMs` (30000) and `configTimeoutMs` (8000, for the loader's runtime config, passed on in `init`). The defaults apply when a property is missing or not a positive number.

If `oidcClientId` or `redirectUrl` is missing, identity is `none` and the aspect works anonymously. A `redirectUrl` that isn't allowed gives `failed` with `redirect_url_invalid`; a bad `tokenPath` gives `token_path_invalid`. Neither is retried.

The templates write these as `ASPECT_PROPERTY_WEB_<NAME>` in the metadata, with `<NAME>` in upper case and no separators (`ASPECT_PROPERTY_WEB_OIDCCLIENTID`, `ASPECT_PROPERTY_WEB_REDIRECTURL`). Values are strings, so parse the timeouts as whole numbers.

```mermaid
sequenceDiagram
  participant B as Aspect extension
  participant F as FI token endpoint (same origin)
  participant Y as Your backend (redirectUrl)
  participant L as Loader
  B->>F: GET tokenPath?clientId=… (bank session cookie)
  F-->>B: {token, token_type:'authorization_code'}
  B->>Y: POST {code}
  Y-->>B: {sessionToken, expiresIn}
  B->>L: identityUpdate {status:'ok', sessionToken, expiresAt}
```

1. **Aspect extension** sends `GET <FI origin><tokenPath>?clientId=<oidcClientId>` with `credentials: 'include'` and a `correlationId` header. The sandbox is on the FI origin, so the browser attaches the customer's bank session cookie; `connect-src 'self'` covers it. It starts the first handoff as soon as it runs, in parallel with the loader download, so identity is often ready by `init` (otherwise `init` carries `pending`).
2. The answer is `{token, token_type:'authorization_code'}`: a one-time code for the signed-in customer. Errors are a body `{statusCode, error, message, details}`; the aspect extension maps them to a `reason`:

   | Answer | `reason` | Refresh retries? |
   | --- | --- | --- |
   | `SessionUnauthorizedException` (no bank session, or it expired) | `session_expired` | no |
   | `ValidationException` (clientId missing or malformed) | `invalid_client_id` | no |
   | `ClientUnauthorizedException`, `details.code` `CMN_90007` (client id not registered for this FI and environment) | `client_not_authorized` | no |
   | `ClientUnauthorizedException`, any other details | `code_unavailable` | yes |
   | 404 | `token_endpoint_not_found` | no |
   | 5xx, a non-JSON body, or any other JSON | `code_unavailable` | yes |
   | No answer within `tokenTimeoutMs`, or a network error | `code_timeout` | yes |

3. **Aspect extension** sends `POST redirectUrl` with body `{"code": "…"}` as `Content-Type: application/json` (so your backend must answer the CORS preflight), `credentials: 'omit'` and a `redirectTimeoutMs` timeout. Failures are `redirect_http_<status>`, `redirect_unreachable` (network, CORS or `connect-src`), `redirect_bad_response` and `redirect_timeout`; all can be retried, because a new code can fix an expired or reused one.
4. **Your backend**:
   - Exchanges the code at the Candescent token endpoint (`client_secret_basic` or `_post`). Stage: `https://api.stage.candescent.com/oauth2/v1/token`; production: `https://api.candescent.com/oauth2/v1/token`. See [Token exchange](https://docs.candescent.com/guides/OIDC%20Integration/technical-reference/#token-exchange). Confirm with your Integration PM whether your client needs `redirect_uri`.
   - Validates the ID token, following [ID token validation](https://docs.candescent.com/guides/OIDC%20Integration/technical-reference/#id-token-validation):
     - RS256 signature, checked with the JWKS **file** from your PM;
     - `iss` = `https://www.digitalinsight.com`;
     - `exp` in the future.
   - Skips the `aud` and `nonce` checks: the ID token has no `aud` claim, and this flow sends no `nonce` or `state`.
   - Uses the code at once: it lives 60–120 s. The ID token expires after 5 minutes and the access token after about 30 ([timeouts](https://docs.candescent.com/guides/OIDC%20Integration/technical-reference/#critical-timeouts)).
   - Maps the pairwise `sub` (see [supported claims](https://docs.candescent.com/guides/OIDC%20Integration/technical-reference/#supported-claims)) to its own user.
   - Answers `{sessionToken, expiresIn}` with a token scoped to your service; `expiresIn` is in seconds. The aspect extension turns it into `expiresAt = Date.now() + expiresIn * 1000`.
   - Can be tested locally with the [OIDC Toolkit](https://docs.candescent.com/guides/OIDC%20Integration/local-development/) and its credentials checked with [Testing your credentials](https://docs.candescent.com/guides/OIDC%20Integration/technical-reference/#testing-your-credentials).
5. **Aspect extension** sends `{status:'ok', sessionToken, expiresAt}` (or `{status:'failed', reason}`) to the loader in `init` or `identityUpdate`. It logs the reason only (`console.warn`), never the code or the token.
6. **Loader** sends `identity` in `aspectInit` (as `pending` if not yet resolved), then `identityUpdate`.
7. **UI** calls your APIs with `Authorization: Bearer <sessionToken>`. When the token is close to expiry or gets a 401, it sends `identityRefresh`. The aspect extension starts a new handoff at most once per `refreshIntervalMs` (counted from the start of the last one) and never after a failure that can't be retried; otherwise it answers with the current identity. There is no automatic retry: a failure that can be retried is retried on the next `identityRefresh`.

```mermaid
flowchart TB
  R["identityRefresh"] --> N{"identity 'none'?<br/>(no client id or redirectUrl)"}
  N -- yes --> Cur["reply: current identity"]
  N -- no --> I{"handoff in flight?"}
  I -- yes --> Cur
  I -- no --> C{"last failure had retry=false?"}
  C -- yes --> Cur
  C -- no --> T{"last attempt < refreshIntervalMs ago?"}
  T -- yes --> Cur
  T -- no --> Run["new handoff, then identityUpdate"]
```

**Keep in mind:**

- The client id is an aspect property; there is no dedicated console field for it.
- You can test the aspect side before your backend is ready. Point `redirectUrl` at a stand-in endpoint that answers the CORS preflight and returns `{sessionToken, expiresIn}`, and add its origin to `connect-src`. A client id that isn't registered for that FI gives `client_not_authorized`.
- Never put the code or the session token in `localStorage`, `sessionStorage`, cookies, URLs or logs.
- The aspect extension is not a security boundary. It shares a window and `dbk` with the loader, so keep secrets on your backend only.

## 5. What gets rejected

**OLB tightens the sandbox, whatever you submit:**

- **CSP:** your policy is merged onto a deny-by-default base: `default-src 'none'; script-src 'self'; connect-src 'none'; img-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; worker-src 'none'; frame-ancestors 'self'`. `default-src` stays pinned to `'none'`. Directives the manifest doesn't allow for the aspect type are dropped, and any allowed directive you leave out stays `'none'`. OLB adds only the aspect extension's origin (`sourceUrl`) to `script-src`, and appends `report-to`. The loader's host (`scripts[].url`) is not added: declare it in your own `script-src`, or the loader is blocked.
- **Sandbox:** always `allow-scripts allow-same-origin`. Any other token is applied only if the manifest's web guide lists it, and is otherwise dropped with a console warning.
- **Permissions-Policy:** OLB's default is `geolocation=(), camera=(), microphone=(), fullscreen=()`.

**The aspect loads, but nothing shows:**

- A page other than the one in `ASPECT_PROPERTY_WEB_PAGE` (the templates use `/app/home`).
- A `partner_delegated` modal that doesn't send `modalOpen` within 15 s (`PARTNER_MODAL_OPEN_TIMEOUT_MS`). The 15 s start when OLB starts loading the aspect, so downloading your extension, loader and UI, and the token handoff, all count.
- A modal blocked by frequency.
- A Script Name that doesn't match the submission, or an aspect extension or loader that fails its SRI, the CSP or the network. A loader host missing from `script-src`, a missing `connect-src` origin for `redirectUrl` or `configUrl`, or a missing `frame-src` origin for the UI, fails the same way.
- Missing or invalid Script Data: the loader fails closed and mounts nothing (`fail closed: …` in the console).

**OLB refuses the message:**

- An `aspectId` that isn't the aspect's own, or an envelope whose `type` isn't `ASPECT_MESSAGE`.
- An action that isn't declared for the type.
- A missing required key, an extra key, a value of the wrong type, a blank string, or a value outside the enum (matched exactly, case-sensitive).
- A `navigate` URL that is neither an `/app/` route, an external https URL, nor on an allowed domain.

OLB drops a refused message silently and never replies, so the aspect extension refuses these first and the loader tells the UI why (`messageRejected`).

If your aspect still doesn't load or show, see [Troubleshooting in the Aspects FAQ](https://docs.candescent.com/guides/Building%20Extensions/Aspects/faq/#troubleshooting).

**Code rules:** no `eval`, `new Function`, `innerHTML =`, `document.write`, `window.open`, `getUserMedia` or geolocation, and no `<form>`, because the sandbox has no `allow-forms`.

## 6. Lifecycle

- **Chatbot:**
  - OLB places the sandbox frame in the bottom-right corner (`placementId` `bottom_right`; `bottom_left` and `bottom_center` also work) at launcher size once the aspect loads. **Your UI draws the launcher**: while collapsed, the UI page renders just a button that fills the whole frame.
  - When OLB mounts the launcher frame it sends `chatbotOpen` with context, once. It does not mean "open": don't expand the panel on it.
  - OLB doesn't send `contextUpdate` yet, so the context from `chatbotOpen` is the only one the chatbot gets. Handle `contextUpdate` anyway, so the UI keeps working once OLB starts sending it.
  - When the customer clicks the button, the UI switches to its panel and sends `chatbotOpen {reason: user_clicked_fab}`. OLB expands the frame to the panel size. OLB sends no confirmation, so don't wait for one; switch back to the button only if the aspect extension sends `messageRejected` for `chatbotOpen`.
  - `chatbotMinimize` from the UI collapses the frame back to the launcher; the UI switches back to the button right away.
  - The aspect extension doesn't check the chatbot lifecycle; OLB accepts `chatbotOpen` and `chatbotMinimize` at any time, as long as the payload matches the manifest.
  - **After an in-app `navigate`** (`/app/...`), send `chatbotMinimize {status: user_minimized}` too if the new page should be visible. Keep the panel open for an external https link, because that opens in a new tab.
- **Modal, `host_immediate`** (the `modal` template):
  - OLB shows the modal in a centered overlay (`center_overlay`) as soon as the aspect loads and frequency allows, then sends `modalOpen` with context. The aspect extension treats the modal as shown from the start and sends `shown: true` in `init`; the loader sends `config.requestOpen: false`, so the UI never sends `modalOpen`.
  - The UI can size the frame with `uiToLoader` `resize {width, height}` (CSS lengths); the loader sizes the UI iframe and `window.frameElement`, and OLB caps it at the manifest maximum for the placement size. `bannerWidth` / `bannerHeight` Script Data set the starting size.
  - The UI closes the modal with `modalDismiss {status}`; OLB hides the overlay. The overlay's own close button and a click on the backdrop also close it, but OLB doesn't tell the aspect.
  - With frequency `always`, OLB shows the modal again on a later qualifying visit to the page and sends a new `modalOpen`; the aspect extension then treats it as a fresh display. `oncePerSession` is kept in `sessionStorage` and reset on logout.
- **Modal, `partner_delegated`:**
  - It is mounted hidden. Set `eligibilityAllow` / `eligibilityDelayMs` Script Data to decide whether and when the UI asks to open (the delay is capped at 10 s).
  - The UI sends `modalOpen` once, as soon as it is ready. The aspect extension can't see when OLB started its 15 s, so it keeps its own clock from the loader's `hello` and refuses `modalOpen` after 13 s (`OPEN_DEADLINE_MS`; the 2 s margin covers the time before it ran).
  - When OLB shows the modal, it sends `modalOpen` back. Frequency can stop it.
  - The template refuses a second `modalOpen` and anything after `modalDismiss` until OLB's next `modalOpen`.
- **Display authority:** the aspect extension reads it from `dbk.getAspectConfig(aspectId)`: `lifecycleControls`, `lifeCycleControls` or `lifecycleControl` `.displayAuthority`, then `displayAuthority` on the aspect itself (a list means its first entry), the same lookup OLB uses. OLB treats a missing or unknown value as `host_immediate`.

A `partner_delegated` modal open, end to end:

```mermaid
sequenceDiagram
  participant H as OLB host
  participant B as Aspect extension
  participant L as Loader
  participant U as UI iframe
  U->>L: aspectToHost modalOpen {reason}
  Note over L: sender and origin
  L->>B: hostAction {modalOpen, {reason}}
  Note over B: schema, own 13 s clock, once only
  B->>H: ASPECT_MESSAGE modalOpen {reason}
  Note over H: 15 s gate passes, overlay shown
  H->>B: {type:'modalOpen', aspectId, payload: context}
  Note over B: shown = true
  B->>L: hostMessage {modalOpen, context}
  Note over L: context merged
  L->>U: hostToAspect modalOpen
```

## 7. Submission fields (metadata)

**What you submit, and where.** Two things go to the platform; your hosted loader and UI are not among them.

- **The aspect extension** is committed to your FI repo as `aspects/web/<name>/<name>.js`, where `<name>` is the metadata `name`. That path is how the platform ties the file to the aspect; the metadata has no field for it. You don't host this file or supply its hash: the platform serves it from its own host (`sourceUrl`) with an SRI (`sourceSRI`), and OLB loads it only if both are valid.
- **The metadata** below goes in the body of that pull request as a `Metadata:` block. `pnpm run submit-to-fi` writes both. Without a terminal, use the Developer Console: Manage Submissions → Aspects, Platform Web, Upload code snippet. Paste the aspect extension there and enter the same values in the form.

An aspect is submitted as a `metadata.json` (or the same values in the Developer Console form). Top-level keys: `name`, `widgetType: "ASPECT"`, `widgetDescription`, `isEnabledWeb: true`, `isEnabledMobile: false`, `sector` (`RETAIL` or `BUSINESS`) and `properties`. Each property is `{ propertyName, propertyType: "TEXT", propertyLabel, propertyValue, propertyValueLocale: "", isRichText: false, isLocalized: false, isLocked: false }`; every value is a string.

| `propertyName` | Chatbot | Modal |
| --- | --- | --- |
| `ASPECT_TYPE` | `chatbot` | `modal` |
| `ASPECT_SCRIPT_<Script Name>_URL` | Hosted loader, https, versioned | same |
| `ASPECT_SCRIPT_<Script Name>_SRI` | `sha384-…` of that exact file | same |
| `ASPECT_SCRIPT_<Script Name>_DATA_<key>` | `uiurl`, or `configurl` + `uiorigin` | same, plus `bannerwidth`, `bannerheight`, `bannerlinkurl`, `internalnavigateurl`, `widget`, `eligibilityallow`, `eligibilitydelayms` |
| `ASPECT_PROPERTY_WEB_STATICLOADERKEY` | The Script Name | same |
| `ASPECT_PROPERTY_WEB_CONTENTSECURITYPOLICY` | Your origins only (section 5) | same |
| `ASPECT_PROPERTY_WEB_PERMISSIONPOLICY` | e.g. `camera=()` | same |
| `ASPECT_PROPERTY_WEB_SANDBOXDIRECTIVES` | `allow-scripts allow-same-origin` | same |
| `ASPECT_PROPERTY_WEB_PLACEMENTID` | `bottom_right` (or `bottom_left`, `bottom_center`) | `center_overlay` |
| `ASPECT_PROPERTY_WEB_PLACEMENTSIZE` | | `small`, `medium` or `large` |
| `ASPECT_PROPERTY_WEB_PAGE` | `/app/home` | `/app/home` |
| `ASPECT_PROPERTY_WEB_DISPLAYAUTHORITY` | `host_immediate` | `host_immediate` or `partner_delegated` |
| `ASPECT_PROPERTY_WEB_TRIGGER` | `pageLoad` | `pageLoad` |
| `ASPECT_PROPERTY_WEB_FREQUENCY` | `always` | `oncePerSession` (default) or `always` |
| `ASPECT_PROPERTY_WEB_<NAME>` | Your own aspect properties, e.g. `OIDCCLIENTID`, `REDIRECTURL`, `TOKENPATH`, the timeouts (section 4) | same |

Web aspects don't set Mount Strategy. The sample `metadata.json` and `template.json` files still carry `ASPECT_PROPERTY_WEB_MOUNTSTRATEGY`, but `pnpm run create-aspect:web` drops it from the files it writes, so it never reaches your submission.

Don't name a Script Data key `redirecturl`: the platform treats it as the same key as the `redirecturl` aspect property and drops that property from the aspect record. The modal template uses `bannerlinkurl` for that reason.

The CSP the templates start from: `script-src 'self' 'nonce-aspect'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; connect-src 'self'`. Add your loader's host to `script-src`, your backend (`redirectUrl`, `configUrl`) to `connect-src` and your UI origin to `frame-src`. OLB adds only the aspect extension's origin to `script-src` itself; `'nonce-aspect'` is kept so the same policy works on mobile and has no effect on web.

**SRI:** compute it from the exact hosted bytes with `openssl dgst -sha384 -binary static-loader.vN.js | openssl base64 -A` and prefix `sha384-`. `submit-to-fi` downloads the hosted loader and does this for you. Any byte change, even whitespace, needs a new SRI.

## 8. Build checklist

Use this list when you build or review an aspect, or give it to your AI coding agent together with this file and the sample templates.

- [ ] Start from a template with `pnpm run create-aspect:web`, so the aspect extension, loader, metadata and Script Name already match.
- [ ] Aspect extension: `staticLoaderKey` equals the Script Name; it uses `window.dbk`, is the only piece that talks to OLB (checks each request against the manifest schema, posts `ASPECT_MESSAGE` with its own `aspectId` to `window.parent` on the FI origin, passes OLB's messages to the loader), brokers identity and calls `dbk.loadSecureExternalScript`.
- [ ] Loader: reads Script Data with `dbk.getAspectScriptConfig`, validated, `https` links only; fails closed on bad config. It talks to the aspect extension only through the `ASPECT_EXTENSION` event and never posts to `window.parent`.
- [ ] Loader: mounts exactly one UI iframe on the `uiUrl` origin with `#parentOrigin`, accepts UI messages only from it (source, origin) and passes requests to the aspect extension as `hostAction`.
- [ ] UI page: talks only to `window.parent` through the `ASPECT_UI` envelope with `data` (never `payload`), has its FI origin allowlist filled in, and opens links with `navigate`.
- [ ] Modal: `host_immediate` UI never sends `modalOpen`; `partner_delegated` UI sends one `modalOpen` within 15 s of the aspect starting to load.
- [ ] CSP has your loader's host in `script-src`, your UI origin in `frame-src` and your backend in `connect-src`.
- [ ] OIDC (if used): code exchange and ID token validation on your backend only; the browser only ever holds your own session token.
- [ ] No `eval`, `innerHTML`, `document.write`, `window.open` or `<form>`.
- [ ] The hosted loader URL is versioned and never changed in place; each change gets a new URL and a new SRI.
- [ ] The playground at `http://localhost:4200/home-page` shows no errors, and you have tried the aspect in the FI's test environment before production.

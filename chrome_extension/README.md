# Page Session Helper

Experimental, local Chrome extension. Create a Page using your personal browser
context; switch into that Page yourself; invite another account with full control
using the Page's browser context. No Python, cURL export, or OAuth token required.

This uses Facebook's **private web mutations**, not a supported public invitation
API. Bundled operation IDs may expire. Facebook may reject a request or require
password/security confirmation. Browser-session capture does not guarantee that
either mutation will work.

## Install

1. Open `chrome://extensions` in Chrome 112 or newer.
2. Enable **Developer mode**.
3. Select **Load unpacked** and choose this `chrome_extension` directory.
4. Pin **Page Session Helper** from Chrome's Extensions menu.
5. Open `https://www.facebook.com/` and reload that tab after installation.

No build or dependency installation needed. After changing extension files, select
**Reload** on its extension card, then reload Facebook. Chrome's site-access setting
must allow this extension on `www.facebook.com`.

## 1. Create Page

1. Switch to your **personal account** in Facebook.
2. Open the extension after Facebook finishes loading. Network capture is optional.
3. Check the **Observed actor** against the profile you are using. The extension
   cannot independently determine whether that ID belongs to a personal account.
4. The popup loads a random first and last name from `randomuser.me`; select
   **Another random name** to get a new one, or enter a name yourself.
5. Check the name and observed actor, then select **Create Page**. This sends
   the request immediately, without another confirmation step.
6. Read the result and check Facebook. After an HTTP-successful creation request,
   the popup prints the full response body. If a recognized Page ID is returned,
   the popup also shows it and a link. Otherwise find the Page through Facebook.
7. **Manually switch into the new Page.** The extension does not switch for you.

Creation uses the category and other defaults from an observed creation operation
when available. Bundled fallback uses category ID `1601`, empty bio,
`creation_source=comet`, and `page_referrer=launch_point`, matching the sanitized
local template. There is no category editor; inspect/edit the Page in Facebook.
After a creation attempt, the request context is cleared. Check Facebook before
sending another creation request.

## 2. Invite Administrator

**This action requests full control, including management of Page access and
settings. Verify the recipient's identity and intended Page before sending.**

1. In Facebook, switch into the intended **Page**, not your personal account.
2. Navigate or reload while acting as that Page; wait for Facebook to load.
3. Open the extension and check the freshly captured **Observed actor**.
4. Select **Invite admin**. Enter the target Page ID; it must equal the observed
   actor ID. The initially empty field is prefilled from the observed actor.
5. Enter the recipient's numeric **Facebook web user ID**. No profile-URL lookup
   or name search is provided. Do not assume an app-scoped OAuth `/me` ID is the
   same ID. The extension does not resolve or verify the recipient's identity.
6. Select **Review full-control invitation**, verify both IDs and the access level,
   then **Confirm and send**.
7. Check Facebook's **Page access** settings for the intended pending invitation.
   Recipient reviews and accepts from their own Facebook account separately.

If the Page ID field still contains a previous actor, replace it with the current
Page ID. A matching observed actor alone does not prove that the account has the
authority needed to grant full control.

## Capture A Manual Invite

1. Switch into the intended Page in Facebook and open the extension.
2. Select **Start network capture**, then close the popup.
3. Send one invitation through Facebook's own Page access UI.
4. Reopen the extension, select **Stop**, then **Show capture**. Copy the JSON
   from the text box for comparison with the extension's invite request.

The capture runs for at most ten minutes or 200 requests. It records ordered
top-frame requests to `www.facebook.com`: method, sanitized path, HTTP status,
form field names, GraphQL operation names, document IDs, route names, and redacted
variable shapes when available. It stores no cookies, security fields, URL query values,
raw request bodies, or response bodies. A manual invitation can already have
been sent; check Page access before any replay through the extension.

## Capture And Results

- The background worker observes top-frame requests to `www.facebook.com`
  initiated by that origin while capture runs. Session extraction uses only
  top-frame POST requests to `/api/graphql/`.
- The extension reads session fields from the open Facebook page when available.
  Automatic request observation can also refresh those fields and operation templates.
  **Start network capture** is optional and only records a sanitized comparison report.
  If required session fields are unavailable, clicking Create Page shows an error.
- Session context belongs to one tab/document, expires after ten minutes, and is
  refreshed from the page when available. Navigation or actor changes invalidate
  prior context. Opening the popup does not create Facebook network traffic.
- Recognized creation/invitation requests refresh sanitized operation templates
  for the current context. Observing them does **not** cause automatic replay.
  If Facebook rejects a stale bundled document ID, use Facebook's UI instead;
  no code can guarantee a private operation ID remains valid. An operation observed
  while using Facebook's UI has already been sent by Facebook: check its outcome
  before attempting anything through the extension.
- The popup identifies each template as **live capture** or **bundled
  (experimental)**. A fresh session and a fresh operation template are different
  things; current page data does not validate a bundled mutation.
- **Reported success** means a recognized mutation response returned a created
  Page ID or explicit success indicator. Still verify Facebook's Page/access UI.
- **Outcome unknown** includes unrecognized response shapes, HTTP failures,
  response-size limits, timeouts, or a destroyed browser document. HTTP 200 alone
  does not establish success. The operation might already have completed.
- GraphQL errors show a bounded error code and summary in the popup when Facebook
  provides them. They do not prove nothing changed. Inspect Facebook for the
  outcome and any required password/security steps before retrying.
- There are no automatic retries. While a request is pending, another send is
  blocked. Closing the popup does not cancel it; reopen to read the stored result.
- **Reset** clears local captures/results. It cannot cancel a submitted request.
  Reset stays disabled during the first 90 seconds of a pending request. A stale
  pending marker after a worker interruption requires checking Facebook first.

## Privacy And Permissions

Credentials remain in your browser. The extension does not read/export cookies
or read `admin_access_token`. The popup contacts `randomuser.me` to get a first
and last name; it sends no Facebook session data. Its `MAIN`-world fetch sends
current browser cookies automatically with `credentials: "include"`; it never
sets `Cookie`, `i_user`, or a synthetic Page session.

Required session form fields are sensitive. They are read from Facebook's page or
observed requests and live only in trusted-context
`chrome.storage.session`, separated by tab. They are not exposed to page content
scripts, local disk exports, popup output, or logs. Chrome clears session storage
on browser restart and extension disable/reload/update. Do not share extension
worker storage, raw network captures, or screenshots containing session values.

After an HTTP-successful creation request, the raw response body is saved in
`chrome.storage.session` and displayed in the popup, including after reopening it.
It is cleared by **Reset**, tab closure, browser restart, or extension reload.
Response bodies can contain account data; avoid sharing screenshots or copied output.
Other popup results contain fixed messages, numeric IDs, limited response field
names, and up to 320 characters of a GraphQL error code and summary when present.
There is no analytics, remote code, or browser-wide access.

Permissions:

- `webRequest`: observe Facebook GraphQL request bodies, without blocking traffic.
- `scripting`: execute the explicitly confirmed request in the Facebook document.
- `storage`: retain ephemeral capture/pending/result state across popup closures.
- `webNavigation`: invalidate stale context and target the captured document.
- Host access: `https://www.facebook.com/*` for session capture and requests,
  plus `https://randomuser.me/*` for random names. Other Facebook hosts and mobile
  Facebook are unsupported.

Extension-origin messages are accepted only from this extension's popup. There
are no content scripts, web-accessible resources, or external message endpoints.
Execution in Facebook's `MAIN` world is not isolated from Facebook's own scripts.

## Local Validation

Run syntax checks without sending Facebook requests:

```sh
node --check chrome_extension/core.mjs
node --check chrome_extension/templates.mjs
node --check chrome_extension/background.js
node --check chrome_extension/popup.js
python3 -m json.tool chrome_extension/manifest.json > /dev/null
```

For manual browser checks, verify capture after personal-profile navigation,
creation review/cancel, capture invalidation on navigation/profile switch, Page-ID
mismatch rejection, full-control invitation review/cancel, and results after popup
closure. Real creation/invitation checks change Facebook state: use intended
accounts/Pages and confirm each action deliberately. Recipient acceptance is not
automated.

Chrome references:

- https://developer.chrome.com/docs/extensions/reference/api/webRequest
- https://developer.chrome.com/docs/extensions/reference/api/scripting
- https://developer.chrome.com/docs/extensions/reference/api/storage#property-session
- https://developer.chrome.com/docs/extensions/reference/api/webNavigation

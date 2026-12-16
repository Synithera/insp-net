import argparse
from http.client import HTTPException
import json
import os
from pathlib import Path
import re
import stat
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


GRAPH_ORIGIN = "https://graph.facebook.com"
REQUIRED_PERMISSIONS = ("pages_show_list", "pages_manage_metadata")
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
MAX_TOKEN_BYTES = 8192
MAX_PAGES = 100


class AccessCheckError(Exception):
    pass


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        return None


def load_token(path: Path | None, env_name: str, label: str,
               optional: bool = False) -> str | None:
    if path is None:
        token = os.environ.get(env_name)
        if token is None:
            if optional:
                return None
            raise AccessCheckError(f"{label}: token environment variable is not set.")
    else:
        try:
            descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(descriptor, "rb") as token_file:
                details = os.fstat(token_file.fileno())
                if (not stat.S_ISREG(details.st_mode)
                        or details.st_uid != os.getuid()
                        or details.st_mode & 0o077):
                    raise AccessCheckError(
                        f"{label}: token file must be owner-owned, regular, and private "
                        "(chmod 600).")
                if details.st_size > MAX_TOKEN_BYTES + 2:
                    raise AccessCheckError(f"{label}: token file exceeds size limit.")
                token = token_file.read(MAX_TOKEN_BYTES + 3).decode("ascii")
        except (OSError, UnicodeError, ValueError):
            raise AccessCheckError(f"{label}: cannot read private ASCII token file.") from None
    token = token.strip()
    if (not token or len(token) > MAX_TOKEN_BYTES
            or re.fullmatch(r"[!-~]+", token) is None):
        raise AccessCheckError(f"{label}: token must be nonempty ASCII without whitespace.")
    return token


def numeric_id(value: object, label: str) -> str:
    if not isinstance(value, str) or re.fullmatch(r"[1-9][0-9]*", value) is None:
        raise AccessCheckError(f"{label}: expected a positive numeric ID.")
    return value


def identity(payload: dict, label: str) -> dict:
    user_id = numeric_id(payload.get("id"), label)
    name = payload.get("name")
    if not isinstance(name, str) or not name:
        raise AccessCheckError(f"{label}: response is missing a name.")
    return {"id": user_id, "name": name}


def graph_error(status: int, payload: dict) -> AccessCheckError:
    error = payload.get("error")
    code = error.get("code") if isinstance(error, dict) else None
    code = code if type(code) is int else None
    if code == 190 or status == 401:
        reason = "token expired, invalid, or revoked; obtain a fresh app-issued user token"
    elif code in {10, 200, 294} or status == 403:
        reason = "access denied; check app permissions, app access level, and Page access"
    elif code in {4, 17, 32, 613, 80001} or status == 429:
        reason = "rate limit reached; wait before retrying"
    else:
        reason = "request rejected; check API version, permissions, and Page availability"
    suffix = f", Graph code {code}" if code is not None else ""
    return AccessCheckError(f"Facebook API: {reason} (HTTP {status}{suffix}).")


class GraphClient:
    def __init__(self, version: str):
        if re.fullmatch(r"v[1-9][0-9]{0,2}\.0", version) is None:
            raise AccessCheckError("API version must use explicit vMAJOR.0 syntax.")
        self.version = version
        self.opener = build_opener(NoRedirects())
        self.version_verified = False

    def get(self, resource: str, token: str, **parameters: str) -> dict:
        if resource not in {"me", "me/permissions", "me/accounts"}:
            raise AccessCheckError("Unsupported read-only API resource.")
        url = f"{GRAPH_ORIGIN}/{self.version}/{resource}?{urlencode(parameters)}"
        request = Request(url, headers={"Authorization": f"Bearer {token}",
                                        "Accept": "application/json"}, method="GET")
        try:
            try:
                response = self.opener.open(request, timeout=30)
            except HTTPError as error:
                response = error
            with response:
                status = response.status
                if 300 <= status < 400:
                    raise AccessCheckError("Facebook API redirect blocked; no token forwarded.")
                body = response.read(MAX_RESPONSE_BYTES + 1)
                actual_version = response.headers.get("facebook-api-version")
        except (OSError, URLError, HTTPException):
            raise AccessCheckError("Facebook API connection failed or timed out.") from None
        if len(body) > MAX_RESPONSE_BYTES:
            raise AccessCheckError("Facebook API response exceeds size limit.")
        try:
            payload = json.loads(body)
        except (ValueError, UnicodeError, RecursionError):
            if status >= 400:
                raise graph_error(status, {}) from None
            raise AccessCheckError("Facebook API returned invalid JSON.") from None
        if not isinstance(payload, dict):
            raise AccessCheckError("Facebook API response must be a JSON object.")
        if status >= 400 or "error" in payload:
            raise graph_error(status, payload)
        if actual_version != self.version:
            self.version_verified = False
            raise AccessCheckError(
                "Requested API version could not be verified: response version header "
                "is absent or different. Check Meta's current version support schedule.")
        self.version_verified = True
        return payload

    def edge(self, edge: str, token: str, user_id: str, fields: str):
        if edge not in {"accounts", "permissions"}:
            raise AccessCheckError("Unsupported read-only API edge.")
        parameters = {"fields": fields, "limit": "100"}
        seen_cursors = set()
        for _ in range(MAX_PAGES):
            payload = self.get(f"me/{edge}", token, **parameters)
            entries = payload.get("data")
            if not isinstance(entries, list) or any(not isinstance(entry, dict)
                                                    for entry in entries):
                raise AccessCheckError(f"Facebook {edge}: malformed data list.")
            paging = payload.get("paging", {})
            if not isinstance(paging, dict):
                raise AccessCheckError(f"Facebook {edge}: malformed pagination.")
            next_url = paging.get("next")
            if next_url is None:
                yield from entries
                return
            if (not isinstance(next_url, str)
                    or any(ord(character) < 33 or ord(character) == 127
                           for character in next_url)):
                raise AccessCheckError("Facebook API returned an unsafe pagination URL.")
            try:
                parsed = urlsplit(next_url)
            except ValueError:
                raise AccessCheckError("Facebook API returned an unsafe pagination URL.") from None
            paths = {f"/{self.version}/me/{edge}", f"/{self.version}/{user_id}/{edge}"}
            if (parsed.scheme != "https" or parsed.netloc != "graph.facebook.com"
                    or parsed.path not in paths or parsed.fragment):
                raise AccessCheckError("Facebook API returned an unsafe pagination URL.")
            cursors = paging.get("cursors")
            after = cursors.get("after") if isinstance(cursors, dict) else None
            if not isinstance(after, str) or not after or after in seen_cursors:
                raise AccessCheckError("Facebook API pagination cursor missing or repeated.")
            seen_cursors.add(after)
            parameters["after"] = after
            yield from entries
        raise AccessCheckError("Facebook API pagination limit reached; results are incomplete.")


def check_access(client: GraphClient, page_id: str, admin_token: str,
                 recipient_token: str | None, secrets: list[str]) -> dict:
    report = {
        "mode": "read_only",
        "api_version": client.version,
        "api_version_verified": False,
        "preflight": "failed",
        "admin": None,
        "recipient": None,
        "permissions": [],
        "missing_permissions": list(REQUIRED_PERMISSIONS),
        "page": {"id": page_id, "status": "not_checked"},
        "errors": [],
        "invitation": {
            "sent": False,
            "status": "public_api_support_unverified",
            "reason": "The supplied /page_access invitation contract is unverified. "
                      "Token checks do not establish invitation support or Full control.",
        },
        "notes": [
            "Permissions and tasks are reported as returned, not mapped to Full control.",
            "Recipient IDs are app-scoped; this check does not verify matching app IDs.",
            "No browser cookies, invitations, acceptance, or portfolio changes are used.",
        ],
        "manual_steps": [
            f"In Facebook, switch into the intended Page (ID {page_id}).",
            "Open Settings, then Page setup, then Page access (labels may vary).",
            "Under People with Facebook access, choose Add New and find the intended profile.",
            "Verify the recipient and choose Full control only if intended, then send the invite.",
            "Have the recipient review and accept through their own Facebook account; "
            "verify access in Page access settings.",
        ],
    }
    try:
        admin = identity(client.get("me", admin_token, fields="id,name"), "Admin")
        report["admin"] = admin
        permissions = list(client.edge("permissions", admin_token, admin["id"],
                                       "permission,status"))
        for permission in permissions:
            if (not isinstance(permission.get("permission"), str)
                    or not isinstance(permission.get("status"), str)):
                raise AccessCheckError("Facebook permissions: malformed permission entry.")
        report["permissions"] = [{"permission": entry["permission"], "status": entry["status"]}
                                 for entry in permissions]
        granted = {entry["permission"] for entry in permissions if entry["status"] == "granted"}
        report["missing_permissions"] = [name for name in REQUIRED_PERMISSIONS
                                         if name not in granted]
        if "pages_show_list" not in granted:
            report["errors"].append("pages_show_list is not granted; Page lookup skipped.")
        else:
            page = None
            for candidate in client.edge("accounts", admin_token, admin["id"],
                                         "id,name,access_token,tasks"):
                numeric_id(candidate.get("id"), "Page")
                if candidate["id"] == page_id:
                    page = candidate
                    break
            if page is None:
                report["page"]["status"] = "not_returned"
                report["errors"].append(
                    "Selected Page was not returned by /me/accounts; check Page access "
                    "and the Pages selected during login. This does not prove nonexistence.")
            else:
                report["page"] = {**identity(page, "Page"), "status": "returned",
                                  "tasks": [], "token_available": False}
                tasks = page.get("tasks", [])
                if not isinstance(tasks, list) or any(not isinstance(task, str) for task in tasks):
                    raise AccessCheckError("Facebook Page: malformed tasks list.")
                report["page"]["tasks"] = tasks
                page_token = page.get("access_token")
                if (not isinstance(page_token, str) or len(page_token) > MAX_TOKEN_BYTES
                        or re.fullmatch(r"[!-~]+", page_token) is None):
                    raise AccessCheckError("Facebook Page: valid Page access token unavailable.")
                secrets.append(page_token)
                report["page"]["token_available"] = True
                page_identity = identity(client.get("me", page_token, fields="id,name"), "Page token")
                if page_identity["id"] != page_id:
                    raise AccessCheckError("Facebook Page token identity does not match selected Page.")
                report["page"]["status"] = "token_verified"
        if recipient_token is not None:
            report["recipient"] = identity(client.get("me", recipient_token, fields="id,name"),
                                           "Recipient")
        if report["missing_permissions"]:
            report["errors"].append("Required permissions are missing; preflight is incomplete.")
        if not report["errors"]:
            report["preflight"] = "passed_read_only_checks"
    except AccessCheckError as error:
        report["errors"].append(str(error))
    report["api_version_verified"] = client.version_verified
    return report


def redact(value: object, secrets: list[str]) -> object:
    if isinstance(value, str):
        for secret in sorted(set(secrets), key=len, reverse=True):
            value = value.replace(secret, "[REDACTED]")
        return value
    if isinstance(value, list):
        return [redact(item, secrets) for item in value]
    if isinstance(value, dict):
        return {key: redact(item, secrets) for key, item in value.items()}
    return value


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Read-only Facebook app-issued user-token and Page checks. "
                    "Never sends or accepts invitations.")
    parser.add_argument("--page-id", required=True, help="Target numeric Page ID")
    parser.add_argument("--api-version", required=True, help="Explicit supported version, e.g. vMAJOR.0")
    admin_source = parser.add_mutually_exclusive_group()
    admin_source.add_argument("--admin-token-file", type=Path,
                              help="Private admin user-token file (default: ./admin_access_token)")
    admin_source.add_argument("--admin-token-env",
                              help="Read admin token from this environment variable instead of a file")
    recipient_source = parser.add_mutually_exclusive_group()
    recipient_source.add_argument("--recipient-token-file", type=Path,
                                  help="Optional private recipient user-token file")
    recipient_source.add_argument("--recipient-token-env", default="FACEBOOK_RECIPIENT_TOKEN",
                                  help="Optional recipient token variable (default: FACEBOOK_RECIPIENT_TOKEN)")
    arguments = parser.parse_args()
    secrets = []
    try:
        page_id = numeric_id(arguments.page_id, "Page ID")
        client = GraphClient(arguments.api_version)
        admin_token_file = arguments.admin_token_file
        if admin_token_file is None and arguments.admin_token_env is None:
            admin_token_file = Path("admin_access_token")
        admin_token = load_token(admin_token_file,
                                 arguments.admin_token_env or "FACEBOOK_ADMIN_TOKEN", "Admin")
        secrets.append(admin_token)
        recipient_token = load_token(arguments.recipient_token_file, arguments.recipient_token_env,
                                     "Recipient", optional=arguments.recipient_token_file is None
                                     and arguments.recipient_token_env == "FACEBOOK_RECIPIENT_TOKEN")
        if recipient_token is not None:
            secrets.append(recipient_token)
        report = check_access(client, page_id, admin_token, recipient_token, secrets)
    except AccessCheckError as error:
        print(f"Error: {redact(str(error), secrets)}", file=sys.stderr)
        return 2
    print(json.dumps(redact(report, secrets), ensure_ascii=True, indent=2))
    return 0 if report["preflight"] == "passed_read_only_checks" else 2


if __name__ == "__main__":
    raise SystemExit(main())

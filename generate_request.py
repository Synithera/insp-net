import argparse
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import shlex
import sys
from urllib.parse import parse_qsl, urlencode


GRAPHQL_URL = "https://www.facebook.com/api/graphql/"
CREATION_OPERATION = "AdditionalProfilePlusCreationMutation"
OPERATION_FIELDS = (
    "doc_id",
    "fb_api_req_friendly_name",
    "fb_api_caller_class",
    "__crn",
    "server_timestamps",
)


class RequestError(Exception):
    pass


@dataclass
class CurlRequest:
    headers: dict[str, str]
    cookie: str
    fields: dict[str, str]

def is_graphql_url(url: str) -> bool:
    return (url.split("?", 1)[0] == GRAPHQL_URL
            and "#" not in url and not has_control_characters(url))


def remove_line_continuations(text: str) -> str:
    result = []
    quote = None
    index = 0
    while index < len(text):
        character = text[index]
        if character == "\\" and quote != "'":
            if text[index + 1:index + 2] == "\n":
                index += 2
                continue
            if text[index + 1:index + 3] == "\r\n":
                index += 3
                continue
            result.append(text[index:index + 2])
            index += 2
            continue
        if character in ("'", '"'):
            if quote is None:
                quote = character
            elif quote == character:
                quote = None
        result.append(character)
        index += 1
    return "".join(result)


def has_control_characters(text: str) -> bool:
    return any(ord(character) < 32 or ord(character) == 127 for character in text)


def parse_curl(text: str, label: str) -> CurlRequest:
    if re.match(r'\s*curl(?:\s+--url)?\s+\^"', text):
        text = re.sub(r"\^(?:\r?\n|([^\r\n]))",
                      lambda match: match.group(1) or "", text)
    try:
        lexer = shlex.shlex(remove_line_continuations(text), posix=True,
                            punctuation_chars=";&|<>")
        lexer.whitespace_split = True
        lexer.commenters = ""
        arguments = list(lexer)
    except ValueError:
        raise RequestError(f"{label}: malformed shell quoting.") from None
    if not arguments or arguments[0] != "curl":
        raise RequestError(f"{label}: expected one curl command.")

    url = None
    cookie = None
    body = None
    headers = {}
    index = 1
    options = {"--url", "-H", "--header", "-b", "--cookie", "--data-raw", "--data"}
    while index < len(arguments):
        option = arguments[index]
        if option not in options:
            if is_graphql_url(option) and url is None:
                url = option
                index += 1
                continue
            raise RequestError(f"{label}: unsupported argument or extra command; "
                               "use the documented cURL capture format.")
        if index + 1 >= len(arguments):
            raise RequestError(f"{label}: option is missing its value.")
        value = arguments[index + 1]
        index += 2

        if option == "--url":
            if url is not None:
                raise RequestError(f"{label}: multiple destinations are not supported.")
            url = value
        elif option in ("-H", "--header"):
            name, separator, header_value = value.partition(":")
            name = name.strip().lower()
            header_value = header_value.strip()
            if (not separator or has_control_characters(value)
                    or re.fullmatch(r"[a-z0-9!#$%&'*+.^_`|~-]+", name) is None):
                raise RequestError(f"{label}: invalid HTTP header.")
            if name in headers:
                raise RequestError(f"{label}: duplicate HTTP headers are not supported.")
            headers[name] = header_value
        elif option in ("-b", "--cookie"):
            if cookie is not None:
                raise RequestError(f"{label}: multiple cookie inputs are not supported.")
            cookie = value
        else:
            if body is not None:
                raise RequestError(f"{label}: multiple request bodies are not supported.")
            if option == "--data" and value.startswith("@"):
                raise RequestError(f"{label}: request body must be inline, not a file.")
            body = value

    if url is None or not is_graphql_url(url):
        raise RequestError(f"{label}: destination must be {GRAPHQL_URL} "
                           "with optional query parameters.")
    if "cookie" in headers:
        if cookie is not None:
            raise RequestError(f"{label}: use either a cookie header or -b, not both.")
        cookie = headers.pop("cookie")
    if cookie is None or not cookie.strip() or has_control_characters(cookie):
        raise RequestError(f"{label}: missing or invalid inline cookies.")
    content_type = headers.get("content-type", "application/x-www-form-urlencoded")
    if content_type.split(";", 1)[0].strip().lower() != "application/x-www-form-urlencoded":
        raise RequestError(f"{label}: body must use application/x-www-form-urlencoded.")
    if body is None or not body or re.search(r"%(?![0-9a-fA-F]{2})", body):
        raise RequestError(f"{label}: missing or invalid URL-encoded form body.")
    try:
        pairs = parse_qsl(body, keep_blank_values=True, strict_parsing=True,
                          encoding="utf-8", errors="strict", max_num_fields=1000)
    except (ValueError, UnicodeError):
        raise RequestError(f"{label}: invalid URL-encoded form body.") from None
    fields = {}
    for name, value in pairs:
        if not name or name in fields:
            raise RequestError(f"{label}: empty or duplicate form field names.")
        fields[name] = value
    if "variables" in fields:
        parse_variables(fields["variables"], label)
    return CurlRequest(headers=headers, cookie=cookie, fields=fields)


def parse_variables(value: str, label: str) -> dict:
    def unique_object(pairs):
        result = {}
        for name, item in pairs:
            if name in result:
                raise ValueError("Duplicate JSON key")
            result[name] = item
        return result

    def reject_constant(value):
        raise ValueError("Non-JSON constant")

    try:
        variables = json.loads(value, object_pairs_hook=unique_object,
                               parse_constant=reject_constant)
    except (ValueError, RecursionError):
        raise RequestError(f"{label}: variables must contain valid JSON without "
                           "duplicate keys.") from None
    if not isinstance(variables, dict):
        raise RequestError(f"{label}: variables must be a JSON object.")
    return variables


def require_field(fields: dict[str, str], name: str, label: str) -> str:
    value = fields.get(name, "")
    if not value.strip() or has_control_characters(value):
        raise RequestError(f"{label}: missing or invalid {name} field.")
    return value


def reference_cookies(reference: CurlRequest) -> dict[str, str]:
    cookies = {}
    for part in reference.cookie.split(";"):
        if not part.strip():
            continue
        name, separator, value = part.partition("=")
        name = name.strip()
        if not separator or not name or name in cookies:
            raise RequestError("Reference: malformed or duplicate cookies.")
        cookies[name] = value.strip()
    actor = cookies.get("c_user", "")
    if re.fullmatch(r"[0-9]+", actor) is None or not cookies.get("xs"):
        raise RequestError("Reference: require inline c_user and xs session cookies.")
    return cookies

def reference_actor(reference: CurlRequest) -> str:
    actor = reference_cookies(reference)["c_user"]
    if reference.fields.get("av") != actor or reference.fields.get("__user") != actor:
        raise RequestError("Reference: c_user, av, and __user must match; capture "
                           "a request while acting as the target personal account.")
    return actor


def generate_request(reference: CurlRequest, template: CurlRequest, page_name: str) -> str:
    if not page_name.strip() or "\x00" in page_name:
        raise RequestError("Page name must not be blank or contain a null character.")
    actor = reference_actor(reference)
    for name in ("fb_dtsg", "jazoest", "lsd"):
        require_field(reference.fields, name, "Reference")
    lsd = reference.fields["lsd"]
    if "x-fb-lsd" in reference.headers and reference.headers["x-fb-lsd"] != lsd:
        raise RequestError("Reference: x-fb-lsd header and lsd form field must match.")

    operation = {name: require_field(template.fields, name, "Template")
                 for name in OPERATION_FIELDS}
    if operation["fb_api_req_friendly_name"] != CREATION_OPERATION:
        raise RequestError("Template: expected AdditionalProfilePlusCreationMutation.")
    if re.fullmatch(r"[0-9]+", operation["doc_id"]) is None:
        raise RequestError("Template: doc_id must be numeric.")
    if template.headers.get("x-fb-friendly-name", CREATION_OPERATION) != CREATION_OPERATION:
        raise RequestError("Template: operation header and form field must match.")
    variables = parse_variables(require_field(template.fields, "variables", "Template"),
                                "Template")
    creation_input = variables.get("input")
    if not isinstance(creation_input, dict) or not {"actor_id", "name"} <= creation_input.keys():
        raise RequestError("Template: variables.input must contain actor_id and name.")
    creation_input["actor_id"] = actor
    creation_input["name"] = page_name

    fields = dict(reference.fields)
    fields.update(operation)
    fields["av"] = actor
    fields["__user"] = actor
    fields["variables"] = json.dumps(variables, ensure_ascii=False, separators=(",", ":"))
    headers = {name: value for name, value in reference.headers.items()
               if name not in {"x-fb-navigation-chain", "content-length", "host",
                               "transfer-encoding"}}
    headers["content-type"] = "application/x-www-form-urlencoded"
    headers["x-fb-friendly-name"] = CREATION_OPERATION
    headers["x-fb-lsd"] = lsd

    return render_request(headers, reference.cookie, fields)

def render_request(headers: dict[str, str], cookie: str, fields: dict[str, str]) -> str:
    lines = ["curl --url " + shlex.quote(GRAPHQL_URL)]
    lines.extend("  -H " + shlex.quote(f"{name}: {value}") for name, value in headers.items())
    lines.append("  -b " + shlex.quote(cookie))
    lines.append("  --data-raw " + shlex.quote(urlencode(fields, encoding="utf-8", errors="strict")))
    return " \\\n".join(lines) + "\n"


def read_capture(path: Path, label: str) -> CurlRequest:
    try:
        text = path.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeError, ValueError):
        raise RequestError(f"{label}: cannot read capture as a UTF-8 file.") from None
    return parse_curl(text, label)


def write_private(path: Path, content: str) -> None:
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        raise RequestError("Output already exists; choose a new output path.") from None
    except (OSError, ValueError):
        raise RequestError("Cannot create output file; check parent directory and permissions.") from None
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as output:
            os.fchmod(output.fileno(), 0o600)
            output.write(content)
    except (OSError, UnicodeError):
        try:
            path.unlink()
        except OSError:
            pass
        raise RequestError("Cannot write output file.") from None


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Generate Page-creation cURL from a local session capture. "
                    "No network requests are made.",
    )
    parser.add_argument("--reference", type=Path, required=True, help="Reference GraphQL cURL file")
    parser.add_argument("--page-name", required=True, help="New Page name")
    parser.add_argument("--output", type=Path, required=True, help="New private cURL output file")
    parser.add_argument("--template", type=Path,
                        default=Path(__file__).resolve().with_name("request"),
                        help="Creation cURL template (default: request beside this script)")
    arguments = parser.parse_args()
    try:
        reference = read_capture(arguments.reference, "Reference")
        template = read_capture(arguments.template, "Template")
        content = generate_request(reference, template, arguments.page_name)
        write_private(arguments.output, content)
    except RequestError as error:
        print(f"Error: {error}", file=sys.stderr)
        return 2
    print(arguments.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

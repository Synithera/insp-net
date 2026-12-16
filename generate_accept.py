import argparse
import json
from pathlib import Path
import re
import sys

from generate_request import (
    CurlRequest,
    OPERATION_FIELDS,
    RequestError,
    parse_variables,
    read_capture,
    reference_actor,
    reference_cookies,
    render_request,
    require_field,
    write_private,
)


ACCEPT_OPERATION = "ProfilePlusCometAcceptOrDeclineAdminInviteMutation"


def generate_accept(reference: CurlRequest, template: CurlRequest, page_id: str,
                    invite_id: str) -> str:
    for label, value in (("Page ID", page_id), ("Invitation ID", invite_id)):
        if re.fullmatch(r"[1-9][0-9]*", value) is None:
            raise RequestError(f"{label} must be a positive numeric ID.")

    actor = reference_actor(reference)
    cookies = reference_cookies(reference)
    if "i_user" in cookies and cookies["i_user"] != actor:
        raise RequestError("Reference: capture a fresh request while acting as the "
                           "invited personal account, not as a Page.")
    for name in ("fb_dtsg", "jazoest", "lsd"):
        require_field(reference.fields, name, "Reference")
    lsd = reference.fields["lsd"]
    if "x-fb-lsd" in reference.headers and reference.headers["x-fb-lsd"] != lsd:
        raise RequestError("Reference: x-fb-lsd header and lsd form field must match.")

    operation = {name: require_field(template.fields, name, "Template")
                 for name in OPERATION_FIELDS}
    if operation["fb_api_req_friendly_name"] != ACCEPT_OPERATION:
        raise RequestError(f"Template: expected {ACCEPT_OPERATION}.")
    if re.fullmatch(r"[0-9]+", operation["doc_id"]) is None:
        raise RequestError("Template: doc_id must be numeric.")
    if template.headers.get("x-fb-friendly-name", ACCEPT_OPERATION) != ACCEPT_OPERATION:
        raise RequestError("Template: operation header and form field must match.")
    variables = parse_variables(require_field(template.fields, "variables", "Template"),
                                "Template")
    accept_input = variables.get("input")
    required = {"actor_id", "is_accept", "profile_admin_invite_id", "user_id"}
    if not isinstance(accept_input, dict) or not required <= accept_input.keys():
        raise RequestError("Template: variables.input must contain actor_id, is_accept, "
                           "profile_admin_invite_id, and user_id.")
    if not isinstance(accept_input["is_accept"], bool):
        raise RequestError("Template: is_accept must be a boolean.")
    accept_input["actor_id"] = actor
    accept_input["is_accept"] = True
    accept_input["profile_admin_invite_id"] = invite_id
    accept_input["user_id"] = page_id

    fields = dict(reference.fields)
    fields.update(operation)
    fields["av"] = actor
    fields["__user"] = actor
    fields["variables"] = json.dumps(variables, ensure_ascii=False, separators=(",", ":"))
    headers = {name: value for name, value in reference.headers.items()
               if name not in {"x-fb-navigation-chain", "content-length", "host",
                               "transfer-encoding"}}
    headers["content-type"] = "application/x-www-form-urlencoded"
    headers["x-fb-friendly-name"] = ACCEPT_OPERATION
    headers["x-fb-lsd"] = lsd
    return render_request(headers, reference.cookie, fields)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Generate a Page-admin invitation acceptance cURL from a local "
                    "recipient-session capture. No network requests are made.",
    )
    parser.add_argument("--reference", type=Path, required=True,
                        help="Fresh GraphQL cURL from the invited personal account")
    parser.add_argument("--page-id", required=True, help="Page ID whose invitation to accept")
    parser.add_argument("--invite-id", required=True, help="Pending profile_admin_invite_id")
    parser.add_argument("--output", type=Path, required=True, help="New private cURL output file")
    parser.add_argument("--template", type=Path,
                        help="Acceptance cURL template (default: reference capture)")
    arguments = parser.parse_args()
    try:
        reference = read_capture(arguments.reference, "Reference")
        template = (read_capture(arguments.template, "Template")
                    if arguments.template is not None else reference)
        content = generate_accept(reference, template, arguments.page_id, arguments.invite_id)
        write_private(arguments.output, content)
    except RequestError as error:
        print(f"Error: {error}", file=sys.stderr)
        return 2
    print(arguments.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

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
    reference_cookies,
    render_request,
    require_field,
    write_private,
)


INVITE_OPERATION = "ProfilePlusCoreAppAdminInviteMutation"


def generate_invite(reference: CurlRequest, template: CurlRequest, page_id: str,
                    admin_id: str, full_control: bool,
                    experimental_personal_session: bool = False) -> str:
    for label, value in (("Page ID", page_id), ("Admin ID", admin_id)):
        if re.fullmatch(r"[1-9][0-9]*", value) is None:
            raise RequestError(f"{label} must be a positive numeric ID.")
    if not isinstance(full_control, bool):
        raise RequestError("Full control must be a boolean.")
    if not isinstance(experimental_personal_session, bool):
        raise RequestError("Experimental personal-session mode must be a boolean.")

    cookies = reference_cookies(reference)
    cookie = reference.cookie
    if experimental_personal_session:
        personal_id = cookies["c_user"]
        if (reference.fields.get("av") != personal_id
                or reference.fields.get("__user") != personal_id
                or cookies.get("i_user", personal_id) != personal_id):
            raise RequestError("Reference: experimental mode requires a personal-account "
                               "capture with av and __user matching c_user, and no "
                               "conflicting i_user Page context.")
        cookies["i_user"] = page_id
        cookie = "; ".join(f"{name}={value}" for name, value in cookies.items())
    elif (cookies.get("i_user") != page_id
            or reference.fields.get("av") != page_id
            or reference.fields.get("__user") != page_id):
        raise RequestError("Reference: i_user, av, and __user must match the Page ID; "
                           "capture a fresh request while acting as that Page.")
    for name in ("fb_dtsg", "jazoest", "lsd"):
        require_field(reference.fields, name, "Reference")
    lsd = reference.fields["lsd"]
    if "x-fb-lsd" in reference.headers and reference.headers["x-fb-lsd"] != lsd:
        raise RequestError("Reference: x-fb-lsd header and lsd form field must match.")

    operation = {name: require_field(template.fields, name, "Template")
                 for name in OPERATION_FIELDS}
    if operation["fb_api_req_friendly_name"] != INVITE_OPERATION:
        raise RequestError(f"Template: expected {INVITE_OPERATION}.")
    if re.fullmatch(r"[0-9]+", operation["doc_id"]) is None:
        raise RequestError("Template: doc_id must be numeric.")
    if template.headers.get("x-fb-friendly-name", INVITE_OPERATION) != INVITE_OPERATION:
        raise RequestError("Template: operation header and form field must match.")
    variables = parse_variables(require_field(template.fields, "variables", "Template"),
                                "Template")
    invite_input = variables.get("input")
    required = {"additional_profile_id", "admin_id", "grant_full_control", "actor_id"}
    if not isinstance(invite_input, dict) or not required <= invite_input.keys():
        raise RequestError("Template: variables.input must contain additional_profile_id, "
                           "admin_id, grant_full_control, and actor_id.")
    if not isinstance(invite_input["grant_full_control"], bool):
        raise RequestError("Template: grant_full_control must be a boolean.")
    invite_input["additional_profile_id"] = page_id
    invite_input["actor_id"] = page_id
    invite_input["admin_id"] = admin_id
    invite_input["grant_full_control"] = full_control

    fields = dict(reference.fields)
    fields.update(operation)
    fields["av"] = page_id
    fields["__user"] = page_id
    fields["variables"] = json.dumps(variables, ensure_ascii=False, separators=(",", ":"))
    headers = {name: value for name, value in reference.headers.items()
               if name not in {"x-fb-navigation-chain", "content-length", "host",
                               "transfer-encoding"}}
    headers["content-type"] = "application/x-www-form-urlencoded"
    headers["x-fb-friendly-name"] = INVITE_OPERATION
    headers["x-fb-lsd"] = lsd
    return render_request(headers, cookie, fields)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Generate a Page-admin invitation cURL from a local session "
                    "capture. No network requests are made.",
    )
    parser.add_argument("--reference", type=Path, required=True,
                        help="Fresh Page-context GraphQL cURL, or a personal-account "
                             "capture with --experimental-personal-session")
    parser.add_argument("--experimental-personal-session", action="store_true",
                        help="Reuse personal login cookies and synthesize Page context "
                             "in the output only; Facebook acceptance is unverified")
    parser.add_argument("--page-id", required=True, help="Target Page ID")
    parser.add_argument("--admin-id", required=True, help="User ID to invite")
    permissions = parser.add_mutually_exclusive_group(required=True)
    permissions.add_argument("--full-control", dest="full_control", action="store_true",
                             help="Set grant_full_control to true")
    permissions.add_argument("--no-full-control", dest="full_control", action="store_false",
                             help="Set grant_full_control to false")
    parser.add_argument("--output", type=Path, required=True, help="New private cURL output file")
    parser.add_argument("--template", type=Path,
                        default=Path(__file__).resolve().with_name("invite"),
                        help="Invitation cURL template (default: invite beside this script)")
    arguments = parser.parse_args()
    try:
        reference = read_capture(arguments.reference, "Reference")
        template = read_capture(arguments.template, "Template")
        content = generate_invite(reference, template, arguments.page_id,
                                  arguments.admin_id, arguments.full_control,
                                  arguments.experimental_personal_session)
        write_private(arguments.output, content)
    except RequestError as error:
        print(f"Error: {error}", file=sys.stderr)
        return 2
    if arguments.experimental_personal_session:
        print("Warning: experimental personal-session reuse; Page context was synthesized "
              "without verifying Facebook acceptance. No network request was made.",
              file=sys.stderr)
    print(arguments.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

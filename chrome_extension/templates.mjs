export const OPERATIONS = Object.freeze({
  create: "AdditionalProfilePlusCreationMutation",
  invite: "ProfilePlusCoreAppAdminInviteMutation",
});

export const TEMPLATES = {
  create: {
    fields: {
      doc_id: "28209629245377312",
      fb_api_req_friendly_name: OPERATIONS.create,
      fb_api_caller_class: "RelayModern",
      __crn: "comet.fbweb.CometAdditionalProfilePlusCreationRoute",
      server_timestamps: "true",
    },
    variables: {
      input: {
        bio: "",
        categories: ["1601"],
        creation_source: "comet",
        name: "",
        off_platform_creator_reachout_id: null,
        page_referrer: "launch_point",
        actor_id: "",
        client_mutation_id: "1",
      },
    },
  },
  invite: {
    fields: {
      doc_id: "28337766255905652",
      fb_api_req_friendly_name: OPERATIONS.invite,
      fb_api_caller_class: "RelayModern",
      __crn: "comet.genericcometdonotuse.CometProfilePlusProfessionalDashboardAdminPermissionsRoute",
      server_timestamps: "true",
    },
    variables: {
      input: {
        additional_profile_id: "",
        admin_id: "",
        grant_full_control: true,
        actor_id: "",
        client_mutation_id: "1",
      },
      scale: 2,
    },
  },
};

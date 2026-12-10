use super::IntegrationService as Service;
use serde_json::json;
use std::fs;

#[test]
fn github_repository_requires_name_and_clone_url_and_handles_optional_metadata() {
    let payload = json!({"full_name": "team/app", "clone_url": "https://github.com/team/app.git", "description": null});
    let repo = Service::map_github_repo(&payload, "viewer", true).unwrap();
    assert_eq!(repo.full_name, "team/app");
    assert_eq!(repo.viewer_login, "viewer");
    assert_eq!(repo.description, "");
    assert!(!repo.is_private);
    assert!(repo.is_public_search_result);
    assert!(Service::map_github_repo(&json!({"full_name": "team/app"}), "viewer", false).is_none());
    assert!(Service::map_github_repo(
        &json!({"clone_url": "https://github.com/team/app.git"}),
        "viewer",
        false
    )
    .is_none());
}

#[test]
fn github_repository_preserves_organization_visibility_and_stars() {
    let item = json!({"full_name": "team/app", "clone_url": "https://github.com/team/app.git", "description": "Dashboard", "private": true, "stargazers_count": 18, "owner": {"login": "team", "type": "Organization"}});
    let repo = Service::map_github_repo(&item, "viewer", false).unwrap();
    assert_eq!(repo.owner_login, "team");
    assert_eq!(repo.owner_type, "Organization");
    assert_eq!(repo.stars, 18);
    assert!(repo.is_private);
    assert!(!repo.is_public_search_result);
}

#[test]
fn github_permission_is_derived_and_ranked_for_contributor_priority() {
    let admin = Service::map_github_repo(
        &json!({"full_name": "team/admin", "clone_url": "https://github.com/team/admin.git", "permissions": {"admin": true, "push": true, "pull": true}}),
        "viewer",
        false,
    )
    .unwrap();
    assert_eq!(admin.viewer_permission, "admin");
    assert_eq!(Service::github_permission_rank(&admin), 0);

    let contributor = Service::map_github_repo(
        &json!({"full_name": "team/app", "clone_url": "https://github.com/team/app.git", "permissions": {"push": true, "pull": true}}),
        "viewer",
        false,
    )
    .unwrap();
    assert_eq!(contributor.viewer_permission, "push");
    assert_eq!(Service::github_permission_rank(&contributor), 2);

    let reader = Service::map_github_repo(
        &json!({"full_name": "other/lib", "clone_url": "https://github.com/other/lib.git", "permissions": {"pull": true}}),
        "viewer",
        true,
    )
    .unwrap();
    assert_eq!(reader.viewer_permission, "read");
    assert_eq!(Service::github_permission_rank(&reader), 4);

    let unknown = Service::map_github_repo(
        &json!({"full_name": "other/repo", "clone_url": "https://github.com/other/repo.git"}),
        "viewer",
        true,
    )
    .unwrap();
    assert_eq!(unknown.viewer_permission, "");
    assert_eq!(Service::github_permission_rank(&unknown), 5);

    let role_only = Service::map_github_repo(
        &json!({"full_name": "team/role", "clone_url": "https://github.com/team/role.git", "role_name": "write"}),
        "viewer",
        false,
    )
    .unwrap();
    assert_eq!(role_only.viewer_permission, "push");
}

#[test]
fn github_query_matches_repo_description_or_owner_without_case_or_outer_spacing() {
    let repo = json!({"full_name": "group/App", "description": "Telemetry dashboard", "owner": {"login": "Tools Team"}});
    for query in ["APP", " TELEMETRY  ", "Tools Team", "   "] {
        assert!(Service::github_repo_matches_query(&repo, query), "{query}");
    }
    assert!(!Service::github_repo_matches_query(&repo, "unrelated"));
    assert!(!Service::github_repo_matches_query(
        &json!({"description": null}),
        "app"
    ));
}

#[test]
fn self_hosted_provider_urls_keep_required_api_prefix_and_port() {
    assert_eq!(
        Service::github_enterprise_base_url(" https://EXAMPLE.INVALID ").unwrap(),
        "https://example.invalid/api/v3"
    );
    assert_eq!(
        Service::github_enterprise_base_url(" http://Git.Example.Invalid:8443/team/project/ ")
            .unwrap(),
        "https://git.example.invalid:8443/api/v3"
    );
    assert_eq!(
        Service::bitbucket_dc_base_url("code.example.invalid/scm/team/app").unwrap(),
        "https://code.example.invalid/rest/api/1.0"
    );
    assert!(Service::bitbucket_dc_base_url("  / ").is_err());
    assert!(Service::github_enterprise_base_url("https:///path").is_err());
}

#[test]
fn azure_cloud_url_uses_only_the_organization_and_supports_legacy_and_on_prem_hosts() {
    assert_eq!(
        Service::azure_api_base_url(" https://DEV.AZURE.COM/Example/project/_git/app/ ").unwrap(),
        "https://dev.azure.com/Example"
    );
    assert_eq!(
        Service::azure_api_base_url("example.visualstudio.com/old/project").unwrap(),
        "https://example.visualstudio.com"
    );
    assert_eq!(
        Service::azure_api_base_url("http://tfs.example.invalid:8443/tfs/Collection/").unwrap(),
        "https://tfs.example.invalid:8443/tfs/Collection"
    );
    assert_eq!(
        Service::azure_api_base_url("tfs.example.invalid").unwrap(),
        "https://tfs.example.invalid"
    );
}

#[test]
fn azure_cloud_requires_a_host_and_organization() {
    for domain in ["", "dev.azure.com", "https:///organization"] {
        assert!(Service::azure_api_base_url(domain).is_err(), "{domain}");
    }
}

#[test]
fn basic_auth_encoding_handles_empty_and_padding_boundaries() {
    for (source, encoded) in [
        (b"".as_slice(), ""),
        (b"f", "Zg=="),
        (b"fo", "Zm8="),
        (b"foo", "Zm9v"),
        (b"foobar", "Zm9vYmFy"),
    ] {
        assert_eq!(Service::base64_encode(source), encoded);
    }
    assert_eq!(
        Service::basic_auth_header("user", "example"),
        "Basic dXNlcjpleGFtcGxl"
    );
    assert_eq!(
        Service::bitbucket_dc_auth_header(" fixture "),
        "Bearer fixture"
    );
}

#[test]
fn bitbucket_cloud_prefers_first_nonempty_clone_link_per_transport() {
    let payload = json!({"values": [{"full_name": "team/app", "is_private": false, "links": {"clone": [
        {"name": "https", "href": " "}, {"name": "SSH", "href": "git@bitbucket.org:team/app.git"},
        {"name": "HTTPS", "href": "https://bitbucket.org/team/app.git"},
        {"name": "https", "href": "https://bitbucket.org/team/other.git"}
    ]}}]});
    let repos = Service::parse_bitbucket_repos(&payload);
    assert_eq!(repos.len(), 1);
    assert_eq!(
        repos[0].clone_url_https,
        "https://bitbucket.org/team/app.git"
    );
    assert_eq!(repos[0].clone_url_ssh, "git@bitbucket.org:team/app.git");
    assert!(!repos[0].is_private);
}

#[test]
fn bitbucket_cloud_ignores_incomplete_entries_and_accepts_https_without_ssh() {
    let payload = json!({"values": [null, {"full_name": "team/missing"}, {"links": {"clone": [{"name": "https", "href": "https://bitbucket.org/team/unnamed.git"}]}},
        {"full_name": "team/app", "links": {"clone": [{"name": "https", "href": "https://bitbucket.org/team/app.git"}]}}]});
    let repos = Service::parse_bitbucket_repos(&payload);
    assert_eq!(repos.len(), 1);
    assert_eq!(repos[0].full_name, "team/app");
    assert_eq!(repos[0].clone_url_ssh, "");
    assert!(repos[0].is_private);
    assert!(Service::parse_bitbucket_repos(&json!({"values": {}})).is_empty());
}

#[test]
fn bitbucket_data_center_maps_project_slug_and_both_link_names() {
    let item = json!({"slug": "app", "project": {"key": "TEAM"}, "public": true, "links": {"clone": [
        {"name": "http", "href": "https://code.example.invalid/scm/team/app.git"},
        {"name": "ssh", "href": "ssh://git@code.example.invalid/team/app.git"}
    ]}});
    let repo = Service::map_bitbucket_dc_repo(&item).unwrap();
    assert_eq!(repo.full_name, "TEAM/app");
    assert!(repo.clone_url_https.starts_with("https://"));
    assert!(repo.clone_url_ssh.starts_with("ssh://"));
    assert!(!repo.is_private);
    assert!(Service::map_bitbucket_dc_repo(&json!({"slug": "missing"})).is_none());
}

#[test]
fn api_errors_fall_back_to_bounded_unicode_text() {
    assert_eq!(
        Service::parse_api_error_message(r#"{"error":{"message":"nested"},"message":"outer"}"#),
        "nested"
    );
    assert_eq!(
        Service::parse_api_error_message(r#"{"message":"outer"}"#),
        "outer"
    );
    assert_eq!(Service::parse_api_error_message(" \n "), "no response body");
    assert_eq!(
        Service::parse_api_error_message(&format!("  {}  ", "\u{e9}".repeat(400)))
            .chars()
            .count(),
        300
    );
    assert_ne!(
        Service::bitbucket_token_hint(401),
        Service::bitbucket_token_hint(403)
    );
    assert!(Service::bitbucket_token_hint(500).is_empty());
}

#[test]
fn load_public_key_normalizes_whitespace_and_keeps_optional_label() {
    let directory = tempfile::tempdir().unwrap();
    for filename in ["fixture.PUB", "fixture-key"] {
        let key = directory.path().join(filename);
        fs::write(&key, " ssh-ed25519 \t AAAA fixture  label\n").unwrap();
        assert_eq!(
            Service::load_ssh_public_key_from_file(key.to_str().unwrap()).unwrap(),
            "ssh-ed25519 AAAA fixture label"
        );
    }
}

#[test]
fn load_public_key_rejects_missing_directory_and_incomplete_public_keys() {
    let directory = tempfile::tempdir().unwrap();
    let missing = directory.path().join("missing.pub");
    assert!(Service::load_ssh_public_key_from_file(missing.to_str().unwrap()).is_err());
    assert!(Service::load_ssh_public_key_from_file(directory.path().to_str().unwrap()).is_err());
    let empty = directory.path().join("empty.pub");
    fs::write(&empty, "  \n").unwrap();
    assert!(Service::load_ssh_public_key_from_file(empty.to_str().unwrap()).is_err());
    fs::write(&empty, "ssh-ed25519").unwrap();
    assert!(Service::load_ssh_public_key_from_file(empty.to_str().unwrap()).is_err());
}

#[test]
fn github_query_matching_requires_every_term() {
    let item = json!({"full_name": "acme/frontend-app", "description": "Customer portal", "owner": {"login": "acme"}});
    assert!(Service::github_repo_matches_query(&item, ""));
    assert!(Service::github_repo_matches_query(&item, "acme frontend"));
    assert!(Service::github_repo_matches_query(&item, "ACME/portal"));
    assert!(!Service::github_repo_matches_query(&item, "acme backend"));
    assert_eq!(Service::github_query_terms(" Acme, frontend ; api/ "), vec!["acme", "frontend", "api"]);
}

#[test]
fn github_public_search_targets_the_organisation_for_single_words() {
    assert!(Service::github_public_search_queries("   ").is_empty());
    assert_eq!(
        Service::github_public_search_queries("acme"),
        vec!["user:acme".to_string(), "acme in:name,description".to_string()]
    );
    assert_eq!(
        Service::github_public_search_queries("acme api"),
        vec!["user:acme api".to_string(), "acme api in:name,description".to_string()]
    );
}

#[test]
fn github_results_rank_access_then_permission_then_relevance() {
    let repo = |name: &str, owner: &str, permission: &str, public: bool, stars: u32| crate::models::GithubRepo {
        full_name: format!("{owner}/{name}"),
        clone_url: format!("https://github.com/{owner}/{name}.git"),
        description: String::new(),
        is_private: false,
        stars,
        owner_login: owner.to_string(),
        owner_type: "Organization".to_string(),
        viewer_login: "me".to_string(),
        viewer_permission: permission.to_string(),
        is_public_search_result: public,
    };
    let mut repos = vec![
        repo("popular", "stranger", "", true, 900),
        repo("docs", "acme", "read", false, 3),
        repo("api", "acme", "push", false, 1),
        repo("tool", "acme", "admin", false, 0),
        repo("acme-cli", "other", "admin", false, 50),
    ];
    Service::sort_github_repos(&mut repos, "acme");
    let names: Vec<_> = repos.iter().map(|r| r.full_name.as_str()).collect();
    assert_eq!(names, vec!["acme/tool", "other/acme-cli", "acme/api", "acme/docs", "stranger/popular"]);
}

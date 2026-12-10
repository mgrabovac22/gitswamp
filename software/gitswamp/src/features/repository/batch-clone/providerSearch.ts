import { invoke } from "@tauri-apps/api/core";
import {
  dedupeCandidates,
  viewerRoleFromGithub,
  type OrganisationProvider,
  type OrganisationRepoCandidate,
} from "./batchClone";

interface GithubRepoPayload {
  full_name: string;
  clone_url: string;
  description: string;
  is_private: boolean;
  stars: number;
  owner_login?: string;
  owner_type?: string;
  viewer_login?: string;
  is_public_search_result?: boolean;
  viewer_permission?: string;
}

interface GitlabRepoPayload {
  full_name: string;
  path_with_namespace: string;
  clone_url_ssh: string;
  clone_url_https: string;
  description: string;
  is_private: boolean;
  stars: number;
}

interface HostedRepoPayload {
  full_name: string;
  clone_url_ssh: string;
  clone_url_https: string;
  description: string;
  is_private: boolean;
  stars: number;
}

export const ORGANISATION_PROVIDERS: OrganisationProvider[] = ["github", "gitlab", "bitbucket", "azure"];

export const PROVIDER_LABELS: Record<OrganisationProvider, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  azure: "Azure DevOps",
};

export interface ProviderSearchContext {
  tokenFor: (provider: OrganisationProvider) => string | null;
  azureDomain: string;
}

export interface ProviderSearchOptions {
  /** Include public repositories that match the query (organisation search). */
  includePublic: boolean;
  /** Bypass the backend's short-lived "accessible repositories" cache. */
  refresh?: boolean;
}

function ownerFromFullName(fullName: string): string {
  return fullName.split(/[\\/]/).filter(Boolean)[0] || fullName;
}

function repoFromFullName(fullName: string): string {
  const parts = fullName.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || fullName;
}

function ownerType(value: string | undefined): OrganisationRepoCandidate["ownerType"] {
  const normalised = (value || "").toLowerCase();
  if (normalised === "user") return "user";
  if (normalised === "project") return "project";
  return "organization";
}

export function mapGithubRepos(items: GithubRepoPayload[]): OrganisationRepoCandidate[] {
  return items.map(repo => ({
    id: `github:${repo.full_name.toLowerCase()}`,
    provider: "github",
    fullName: repo.full_name,
    ownerName: repo.owner_login || ownerFromFullName(repo.full_name),
    repoName: repoFromFullName(repo.full_name),
    ownerType: ownerType(repo.owner_type),
    accessSource: repo.is_public_search_result ? "public" : "connected",
    cloneUrlHttps: repo.clone_url,
    cloneUrlSsh: `git@github.com:${repo.full_name}.git`,
    webUrl: `https://github.com/${repo.full_name}`,
    description: repo.description || "",
    isPrivate: repo.is_private,
    stars: repo.stars || 0,
    viewerRole: viewerRoleFromGithub(repo),
  }));
}

export function mapGitlabRepos(items: GitlabRepoPayload[]): OrganisationRepoCandidate[] {
  return items.map(repo => ({
    id: `gitlab:${repo.full_name.toLowerCase()}`,
    provider: "gitlab",
    fullName: repo.full_name,
    // Nested groups: everything but the last segment is the owner.
    ownerName: repo.path_with_namespace.split("/").slice(0, -1).join("/") || ownerFromFullName(repo.full_name),
    repoName: repoFromFullName(repo.path_with_namespace || repo.full_name),
    ownerType: "organization",
    accessSource: "connected",
    cloneUrlHttps: repo.clone_url_https,
    cloneUrlSsh: repo.clone_url_ssh,
    webUrl: `https://gitlab.com/${repo.path_with_namespace}`,
    description: repo.description || "",
    isPrivate: repo.is_private,
    stars: repo.stars || 0,
    viewerRole: "write",
  }));
}

export function mapBitbucketRepos(items: HostedRepoPayload[]): OrganisationRepoCandidate[] {
  return items.map(repo => ({
    id: `bitbucket:${repo.full_name.toLowerCase()}`,
    provider: "bitbucket",
    fullName: repo.full_name,
    ownerName: ownerFromFullName(repo.full_name),
    repoName: repoFromFullName(repo.full_name),
    ownerType: "organization",
    accessSource: "connected",
    cloneUrlHttps: repo.clone_url_https,
    cloneUrlSsh: repo.clone_url_ssh,
    webUrl: `https://bitbucket.org/${repo.full_name}`,
    description: repo.description || "",
    isPrivate: repo.is_private,
    stars: repo.stars || 0,
    viewerRole: "write",
  }));
}

export function mapAzureRepos(items: HostedRepoPayload[]): OrganisationRepoCandidate[] {
  return items.map(repo => ({
    id: `azure:${repo.full_name.toLowerCase()}`,
    provider: "azure",
    fullName: repo.full_name,
    ownerName: ownerFromFullName(repo.full_name),
    repoName: repoFromFullName(repo.full_name),
    ownerType: "project",
    accessSource: "connected",
    cloneUrlHttps: repo.clone_url_https,
    cloneUrlSsh: repo.clone_url_ssh,
    webUrl: repo.clone_url_https.replace(/\.git$/i, ""),
    description: repo.description || "",
    isPrivate: repo.is_private,
    stars: repo.stars || 0,
    viewerRole: "write",
  }));
}

export function providerIsConnected(provider: OrganisationProvider, context: ProviderSearchContext): boolean {
  if (!context.tokenFor(provider)) return false;
  return provider !== "azure" || !!context.azureDomain;
}

export function connectedProviders(context: ProviderSearchContext): OrganisationProvider[] {
  return ORGANISATION_PROVIDERS.filter(provider => providerIsConnected(provider, context));
}

export async function searchProvider(
  provider: OrganisationProvider,
  query: string,
  context: ProviderSearchContext,
  options: ProviderSearchOptions,
): Promise<OrganisationRepoCandidate[]> {
  const token = context.tokenFor(provider);
  if (!token) {
    throw new Error(`${PROVIDER_LABELS[provider]} is not connected. Add a token in Integrations first.`);
  }

  if (provider === "github") {
    const repos = await invoke<GithubRepoPayload[]>("search_github_repos", {
      token,
      query,
      includePublic: options.includePublic,
      refresh: options.refresh ?? false,
    });
    return mapGithubRepos(repos ?? []);
  }
  if (provider === "gitlab") {
    const repos = await invoke<GitlabRepoPayload[]>("search_gitlab_repos", { domain: "gitlab.com", token, query });
    return mapGitlabRepos(repos ?? []);
  }
  if (provider === "bitbucket") {
    const repos = await invoke<HostedRepoPayload[]>("search_bitbucket_repos", { token, query });
    return mapBitbucketRepos(repos ?? []);
  }
  if (!context.azureDomain) {
    throw new Error("Azure DevOps organisation is not configured. Save it in Integrations first.");
  }
  const repos = await invoke<HostedRepoPayload[]>("search_azure_repos", { domain: context.azureDomain, token, query });
  return mapAzureRepos(repos ?? []);
}

export interface MultiProviderResult {
  repos: OrganisationRepoCandidate[];
  failed: OrganisationProvider[];
}

/** Searches every given provider in parallel; one failing provider does not hide the rest. */
export async function searchProviders(
  providers: OrganisationProvider[],
  query: string,
  context: ProviderSearchContext,
  options: ProviderSearchOptions,
): Promise<MultiProviderResult> {
  if (!providers.length) {
    throw new Error("No provider is connected. Add a GitHub, GitLab, Bitbucket or Azure DevOps token in Integrations first.");
  }
  const settled = await Promise.allSettled(providers.map(provider => searchProvider(provider, query, context, options)));
  const repos: OrganisationRepoCandidate[] = [];
  const failed: OrganisationProvider[] = [];
  const errors: string[] = [];
  settled.forEach((result, index) => {
    if (result.status === "fulfilled") repos.push(...result.value);
    else {
      failed.push(providers[index]!);
      errors.push(String(result.reason));
    }
  });
  if (!repos.length && failed.length) {
    throw new Error(failed.length === 1 ? errors[0]! : `Search failed for ${failed.map(p => PROVIDER_LABELS[p]).join(", ")}.`);
  }
  return { repos: dedupeCandidates(repos), failed };
}

const SEARCH_CACHE_TTL_MS = 2 * 60 * 1000;
// Module level, so re-opening the dialog or switching tabs is instant.
const searchCache = new Map<string, { at: number; repos: OrganisationRepoCandidate[] }>();

/** A short, non-reversible marker so results from one account are never shown for another token. */
function tokenFingerprint(token: string | null): string {
  if (!token) return "-";
  let hash = 0;
  for (let index = 0; index < token.length; index += 1) hash = (Math.imul(hash, 31) + token.charCodeAt(index)) | 0;
  return (hash >>> 0).toString(36);
}

export function clearProviderSearchCache(): void {
  searchCache.clear();
}

/**
 * `searchProviders` with a two-minute cache. `refresh` skips the cache (and the
 * backend's own cache); results with a failed provider are not cached so a
 * retry asks again.
 */
export async function cachedSearchProviders(
  providers: OrganisationProvider[],
  query: string,
  context: ProviderSearchContext,
  options: ProviderSearchOptions,
): Promise<MultiProviderResult> {
  const key = [
    providers.map(provider => `${provider}:${tokenFingerprint(context.tokenFor(provider))}`).join(","),
    context.azureDomain ?? "",
    options.includePublic ? "public" : "mine",
    query.trim().toLowerCase(),
  ].join("|");
  const hit = searchCache.get(key);
  if (!options.refresh && hit && Date.now() - hit.at < SEARCH_CACHE_TTL_MS) return { repos: hit.repos, failed: [] };
  const result = await searchProviders(providers, query.trim(), context, options);
  if (result.failed.length) searchCache.delete(key);
  else searchCache.set(key, { at: Date.now(), repos: result.repos });
  return result;
}

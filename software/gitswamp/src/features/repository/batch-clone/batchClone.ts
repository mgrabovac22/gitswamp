import { joinDirectory } from "@/view/repository/repositoryDirectory";

export type OrganisationProvider = "github" | "gitlab" | "bitbucket" | "azure";
export type OrganisationViewerRole = "owner" | "admin" | "maintain" | "write" | "read" | "public";
export type OrganisationRoleFilter = "any" | "admin" | "contributor";
export type OrganisationVisibilityFilter = "all" | "private" | "public";
export type OrganisationSortMode = "relevance" | "stars-desc" | "name-asc";
export type CloneProtocol = "https" | "ssh";

export interface OrganisationRepoCandidate {
  id: string;
  provider: OrganisationProvider;
  fullName: string;
  ownerName: string;
  repoName: string;
  ownerType: "organization" | "user" | "project";
  accessSource: "connected" | "public";
  cloneUrlHttps: string;
  cloneUrlSsh: string;
  webUrl: string;
  description: string;
  isPrivate: boolean;
  stars: number;
  viewerRole: OrganisationViewerRole;
}

export interface OrganisationRepoGroup {
  key: string;
  provider: OrganisationProvider;
  ownerName: string;
  ownerType: OrganisationRepoCandidate["ownerType"];
  connectedCount: number;
  publicCount: number;
  adminCount: number;
  repos: OrganisationRepoCandidate[];
}

export function searchTerms(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[\s,;/]+/)
    .map(item => item.trim())
    .filter(Boolean);
}

export function repoMatchesTerms(repo: OrganisationRepoCandidate, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const haystack = `${repo.fullName} ${repo.ownerName} ${repo.repoName} ${repo.description} ${repo.provider}`.toLowerCase();
  return terms.every(term => haystack.includes(term));
}

export function viewerRoleRank(role: OrganisationViewerRole): number {
  switch (role) {
    case "owner": return 0;
    case "admin": return 1;
    case "maintain": return 2;
    case "write": return 3;
    case "read": return 4;
    default: return 5;
  }
}

export function viewerRoleLabel(role: OrganisationViewerRole): string {
  switch (role) {
    case "owner": return "owner";
    case "admin": return "admin";
    case "maintain": return "maintainer";
    case "write": return "contributor";
    case "read": return "member";
    default: return "public";
  }
}

export function roleFilterMatches(role: OrganisationViewerRole, filter: OrganisationRoleFilter): boolean {
  if (filter === "admin") return viewerRoleRank(role) <= viewerRoleRank("maintain");
  if (filter === "contributor") return viewerRoleRank(role) <= viewerRoleRank("write");
  return true;
}

/** GitHub `viewer_permission` / ownership mapped onto a single role. */
export function viewerRoleFromGithub(repo: {
  owner_login?: string;
  viewer_login?: string;
  viewer_permission?: string;
  is_public_search_result?: boolean;
}): OrganisationViewerRole {
  const owner = (repo.owner_login || "").toLowerCase();
  const viewer = (repo.viewer_login || "").toLowerCase();
  if (owner && viewer && owner === viewer) return "owner";
  const permission = (repo.viewer_permission || "").toLowerCase();
  if (permission === "admin") return "admin";
  if (permission === "maintain") return "maintain";
  if (permission === "push" || permission === "write") return "write";
  if (permission === "triage" || permission === "read") return "read";
  return repo.is_public_search_result ? "public" : "read";
}

/**
 * Lower is better. Exact organisation/owner matches come first, then
 * repositories whose name matches, then anything else that matched.
 */
export function relevanceRank(repo: OrganisationRepoCandidate, terms: string[]): number {
  if (terms.length === 0) return repo.accessSource === "connected" ? 2 : 5;
  const owner = repo.ownerName.toLowerCase();
  const name = repo.repoName.toLowerCase();
  const fullName = repo.fullName.toLowerCase();
  if (terms.some(term => owner === term) && terms.every(term => owner === term || name.includes(term) || fullName.includes(term))) return 0;
  if (terms.every(term => owner.includes(term))) return 1;
  if (terms.every(term => name.includes(term) || fullName.includes(term))) return 2;
  if (repoMatchesTerms(repo, terms)) return 3;
  return 6;
}

/**
 * Ranking used for every result list: relevant matches first; within the same
 * relevance, repositories you can push to (owner/admin/maintainer/contributor)
 * beat read-only and public ones, organisations beat personal accounts and
 * popular repositories beat quiet ones.
 */
export function compareCandidates(left: OrganisationRepoCandidate, right: OrganisationRepoCandidate, terms: string[]): number {
  const relevance = relevanceRank(left, terms) - relevanceRank(right, terms);
  if (relevance) return relevance;
  if (left.accessSource !== right.accessSource) return left.accessSource === "connected" ? -1 : 1;
  const role = viewerRoleRank(left.viewerRole) - viewerRoleRank(right.viewerRole);
  if (role) return role;
  const leftOrg = left.ownerType === "user" ? 1 : 0;
  const rightOrg = right.ownerType === "user" ? 1 : 0;
  if (leftOrg !== rightOrg) return leftOrg - rightOrg;
  if (right.stars !== left.stars) return right.stars - left.stars;
  return left.fullName.localeCompare(right.fullName);
}

export function sortCandidates(items: OrganisationRepoCandidate[], query: string, mode: OrganisationSortMode = "relevance"): OrganisationRepoCandidate[] {
  const terms = searchTerms(query);
  const sorted = [...items];
  if (mode === "name-asc") return sorted.sort((a, b) => a.fullName.localeCompare(b.fullName));
  if (mode === "stars-desc") {
    return sorted.sort((a, b) => (b.stars - a.stars) || compareCandidates(a, b, terms));
  }
  return sorted.sort((a, b) => compareCandidates(a, b, terms));
}

export function dedupeCandidates(items: OrganisationRepoCandidate[]): OrganisationRepoCandidate[] {
  const merged = new Map<string, OrganisationRepoCandidate>();
  for (const repo of items) {
    const existing = merged.get(repo.id);
    if (!existing) {
      merged.set(repo.id, repo);
      continue;
    }
    // Prefer the entry that carries the stronger access information.
    const better = existing.accessSource === "public" && repo.accessSource === "connected"
      || viewerRoleRank(repo.viewerRole) < viewerRoleRank(existing.viewerRole);
    if (better) merged.set(repo.id, { ...repo, stars: Math.max(repo.stars, existing.stars) });
  }
  return Array.from(merged.values());
}

export interface CandidateFilters {
  visibility: OrganisationVisibilityFilter;
  role: OrganisationRoleFilter;
  localFilter: string;
  connectedOnly?: boolean;
}

export function filterCandidates(items: OrganisationRepoCandidate[], filters: CandidateFilters): OrganisationRepoCandidate[] {
  const terms = searchTerms(filters.localFilter);
  return items.filter(repo => {
    if (filters.visibility === "private" && !repo.isPrivate) return false;
    if (filters.visibility === "public" && repo.isPrivate) return false;
    if (filters.connectedOnly && repo.accessSource !== "connected") return false;
    if (!roleFilterMatches(repo.viewerRole, filters.role)) return false;
    return repoMatchesTerms(repo, terms);
  });
}

export function groupCandidates(items: OrganisationRepoCandidate[]): OrganisationRepoGroup[] {
  const groups = new Map<string, OrganisationRepoGroup>();
  for (const repo of items) {
    const key = `${repo.provider}:${repo.ownerName.toLowerCase()}`;
    const group = groups.get(key) ?? {
      key,
      provider: repo.provider,
      ownerName: repo.ownerName,
      ownerType: repo.ownerType,
      connectedCount: 0,
      publicCount: 0,
      adminCount: 0,
      repos: [],
    };
    if (repo.accessSource === "connected") group.connectedCount += 1;
    else group.publicCount += 1;
    if (roleFilterMatches(repo.viewerRole, "admin")) group.adminCount += 1;
    group.repos.push(repo);
    groups.set(key, group);
  }
  // Groups keep the order of their best repository, so ranking stays visible.
  return Array.from(groups.values());
}

export function resolveCandidateCloneUrl(repo: Pick<OrganisationRepoCandidate, "cloneUrlHttps" | "cloneUrlSsh">, protocol: CloneProtocol): string {
  if (protocol === "ssh" && repo.cloneUrlSsh) return repo.cloneUrlSsh;
  return repo.cloneUrlHttps || repo.cloneUrlSsh;
}

export function isSshCloneUrl(url: string): boolean {
  return url.startsWith("git@") || url.startsWith("ssh://") || url.startsWith("git+ssh://");
}

/** Folder a repository is cloned into: `<destination>` or `<destination>/<owner>`. */
export function cloneParentFolder(destination: string, owner: string, groupByOwner: boolean): string {
  const base = destination.trim();
  if (!groupByOwner || !owner.trim()) return base;
  // Nested GitLab groups / Azure projects become nested folders.
  return joinDirectory(base, ...owner.split("/").filter(Boolean));
}

export type CloneItemStatus = "queued" | "cloning" | "done" | "skipped" | "failed";

export interface CloneQueueItem {
  id: string;
  label: string;
  url: string;
  parent: string;
  token: string | null;
  status: CloneItemStatus;
  percent: number;
  message: string;
  path?: string;
}

/** Turns raw git/libgit2 errors into a short, actionable message. */
export function describeCloneError(raw: unknown): { status: Extract<CloneItemStatus, "skipped" | "failed">; message: string } {
  const message = String(raw ?? "").replace(/^Error:\s*/i, "").trim();
  const lower = message.toLowerCase();
  if (lower.includes("already exists")) {
    return { status: "skipped", message: "Already cloned here — skipped." };
  }
  if (lower.includes("authentication") || lower.includes("401") || lower.includes("403") || lower.includes("credentials") || lower.includes("permission denied")) {
    return { status: "failed", message: "Authentication failed. Check the provider token in Integrations or switch to SSH." };
  }
  if (lower.includes("404") || lower.includes("not found") || lower.includes("does not exist")) {
    return { status: "failed", message: "Repository not found, or your account has no access to it." };
  }
  if (lower.includes("resolve") || lower.includes("network") || lower.includes("timed out") || lower.includes("connection")) {
    return { status: "failed", message: "Network error while contacting the server. Check your connection and retry." };
  }
  return { status: "failed", message: message || "Clone failed." };
}

/**
 * Runs `worker` over the queue with a fixed number of parallel workers. Items
 * are mutated in place (status/message/path) and `onChange` fires after every
 * transition so a reactive array re-renders.
 */
export async function runCloneQueue(
  items: CloneQueueItem[],
  concurrency: number,
  worker: (item: CloneQueueItem) => Promise<string>,
  onChange: () => void = () => {},
): Promise<{ done: number; skipped: number; failed: number }> {
  const pending = items.filter(item => item.status === "queued");
  let pointer = 0;
  const workers = Math.max(1, Math.min(Math.round(concurrency) || 1, 6, pending.length || 1));

  const run = async () => {
    while (pointer < pending.length) {
      const item = pending[pointer]!;
      pointer += 1;
      item.status = "cloning";
      item.percent = 0;
      item.message = "Cloning…";
      onChange();
      try {
        item.path = await worker(item);
        item.status = "done";
        item.percent = 100;
        item.message = item.path ? `Cloned to ${item.path}` : "Cloned.";
      } catch (error) {
        const described = describeCloneError(error);
        item.status = described.status;
        item.message = described.message;
      }
      onChange();
    }
  };

  await Promise.all(Array.from({ length: workers }, run));
  return {
    done: items.filter(item => item.status === "done").length,
    skipped: items.filter(item => item.status === "skipped").length,
    failed: items.filter(item => item.status === "failed").length,
  };
}

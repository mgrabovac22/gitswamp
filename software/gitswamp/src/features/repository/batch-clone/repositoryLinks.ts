/**
 * Parsing for repository links pasted by the user (batch clone "Paste links"
 * tab, clone dialog). Accepts browser links (including /tree/main, /-/blob,
 * /_git/ paths), git URLs, scp-style SSH, `owner/repo` shorthand and local
 * repository paths.
 */

export type RepositoryLinkProvider = "github" | "gitlab" | "bitbucket" | "azure" | "git" | "local";

export interface ParsedRepositoryLink {
  /** Stable identity used to de-duplicate the same repository pasted twice. */
  id: string;
  /** Human label, usually `owner/repo`. */
  label: string;
  owner: string;
  name: string;
  provider: RepositoryLinkProvider;
  host: string;
  cloneUrlHttps: string;
  cloneUrlSsh: string;
  webUrl: string;
}

export interface ParsedRepositoryLinks {
  links: ParsedRepositoryLink[];
  invalid: string[];
}

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const SCP_RE = /^([\w.-]+)@([\w.-]+):(?!\/\/)(.+)$/;
const SHORTHAND_RE = /^[\w.-]+\/[\w.-]+$/;
const KNOWN_HOST_RE = /^(?:www\.)?(github\.com|gitlab\.com|bitbucket\.org|dev\.azure\.com|[\w-]+\.visualstudio\.com)\//i;

/**
 * Mirrors the backend `normalize_clone_source`: remote URLs lose trailing
 * slashes (issue #27), local paths and URLs with a query stay untouched.
 */
export function normalizeCloneUrl(value: string): string {
  const trimmed = value.trim();
  const isRemote = SCHEME_RE.test(trimmed) && !/^file:\/\//i.test(trimmed);
  const isScp = !SCHEME_RE.test(trimmed) && SCP_RE.test(trimmed);
  if ((!isRemote && !isScp) || /[?#]/.test(trimmed)) return trimmed;
  const stripped = trimmed.replace(/\/+$/, "");
  if (!stripped || stripped.endsWith(":") || stripped.endsWith("://")) return trimmed;
  return stripped;
}

export function repositoryProviderFromHost(host: string): RepositoryLinkProvider {
  const normalised = host.toLowerCase().replace(/^www\./, "");
  if (normalised === "github.com") return "github";
  if (normalised === "gitlab.com") return "gitlab";
  if (normalised === "bitbucket.org") return "bitbucket";
  if (normalised === "dev.azure.com" || normalised === "ssh.dev.azure.com" || normalised.endsWith(".visualstudio.com")) return "azure";
  return "git";
}

function cleanPath(path: string): string {
  return path
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/g, "");
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Strips web-only suffixes (/tree/main, /-/blob/x, /pull/1 ...) from a repo path. */
export function repositoryPathFromWebPath(provider: RepositoryLinkProvider, rawPath: string): string {
  const path = cleanPath(rawPath.split(/[?#]/)[0] ?? "");
  const segments = path.split("/").filter(Boolean).map(decodeSegment);
  if (provider === "github" || provider === "bitbucket") {
    return segments.length >= 2 ? `${segments[0]}/${cleanPath(segments[1]!)}` : "";
  }
  if (provider === "gitlab") {
    // GitLab supports nested groups; web routes start at the "/-/" separator.
    const dash = segments.indexOf("-");
    const repoSegments = dash >= 0 ? segments.slice(0, dash) : segments;
    return repoSegments.length >= 2 ? repoSegments.map(cleanPath).join("/") : "";
  }
  return segments.length >= 2 ? segments.map(cleanPath).join("/") : "";
}

function azureLink(host: string, rawPath: string): ParsedRepositoryLink | null {
  const segments = cleanPath(rawPath.split(/[?#]/)[0] ?? "").split("/").filter(Boolean).map(decodeSegment);
  const gitIndex = segments.indexOf("_git");
  if (gitIndex < 1 || gitIndex + 1 >= segments.length) return null;
  const isLegacy = host.endsWith(".visualstudio.com");
  const organisation = isLegacy ? host.split(".")[0]! : segments[0]!;
  const project = segments[gitIndex - 1]!;
  const name = segments[gitIndex + 1]!;
  const prefix = segments.slice(0, gitIndex).join("/");
  const base = `https://${host}/${prefix}/_git/${encodeURIComponent(name)}`;
  return {
    id: `azure:${organisation}/${project}/${name}`.toLowerCase(),
    label: `${organisation}/${project}/${name}`,
    owner: `${organisation}/${project}`,
    name,
    provider: "azure",
    host,
    cloneUrlHttps: base,
    cloneUrlSsh: `git@ssh.dev.azure.com:v3/${organisation}/${project}/${name}`,
    webUrl: base,
  };
}

function hostedLink(host: string, rawPath: string, port?: string): ParsedRepositoryLink | null {
  const normalisedHost = host.toLowerCase().replace(/^www\./, "");
  const provider = repositoryProviderFromHost(normalisedHost);
  if (provider === "azure") {
    if (normalisedHost === "ssh.dev.azure.com") {
      // git@ssh.dev.azure.com:v3/org/project/repo
      const parts = cleanPath(rawPath).split("/").filter(Boolean);
      if (parts[0] === "v3" && parts.length >= 4) {
        return azureLink("dev.azure.com", `${parts[1]}/${parts[2]}/_git/${parts[3]}`);
      }
      return null;
    }
    return azureLink(normalisedHost, rawPath);
  }

  const repoPath = repositoryPathFromWebPath(provider, rawPath);
  if (!repoPath.includes("/")) return null;
  const segments = repoPath.split("/");
  const name = segments[segments.length - 1]!;
  const owner = segments.slice(0, -1).join("/");
  const hostWithPort = port ? `${normalisedHost}:${port}` : normalisedHost;
  const cloneUrlHttps = `https://${hostWithPort}/${repoPath}.git`;
  return {
    id: `${provider}:${normalisedHost}/${repoPath}`.toLowerCase(),
    label: repoPath,
    owner,
    name,
    provider,
    host: normalisedHost,
    cloneUrlHttps,
    cloneUrlSsh: `git@${normalisedHost}:${repoPath}.git`,
    webUrl: `https://${hostWithPort}/${repoPath}`,
  };
}

function isLocalPath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\") || value.startsWith("/") || value.startsWith("~/") || /^file:\/\//i.test(value);
}

function localLink(value: string): ParsedRepositoryLink | null {
  const path = value.replace(/^file:\/\//i, "").replace(/[\\/]+$/, "");
  const name = (path.split(/[\\/]/).pop() ?? "").replace(/\.git$/i, "");
  if (!name) return null;
  return {
    id: `local:${path}`.toLowerCase(),
    label: name,
    owner: "",
    name,
    provider: "local",
    host: "",
    cloneUrlHttps: value.replace(/[\\/]+$/, "") || value,
    cloneUrlSsh: "",
    webUrl: "",
  };
}

/** Parses one pasted token (a single link, URL, SSH remote, shorthand or path). */
export function parseRepositoryLink(token: string): ParsedRepositoryLink | null {
  const input = token.trim().replace(/^<|>$/g, "").replace(/^["']|["']$/g, "");
  if (!input) return null;

  if (/^file:\/\//i.test(input) || (isLocalPath(input) && !SCHEME_RE.test(input))) {
    return localLink(input);
  }

  const scp = input.match(SCP_RE);
  if (scp && !SCHEME_RE.test(input)) {
    const link = hostedLink(scp[2]!, scp[3]!);
    if (!link) return null;
    // Keep the SSH remote exactly as typed (custom users such as org-123@github.com).
    // An unknown server may not serve HTTPS at all, so do not invent an HTTPS URL for it.
    return { ...link, cloneUrlSsh: normalizeCloneUrl(input), cloneUrlHttps: link.provider === "git" ? "" : link.cloneUrlHttps };
  }

  if (SCHEME_RE.test(input)) {
    try {
      const url = new URL(input);
      if (!url.hostname) return null;
      const isSsh = url.protocol === "ssh:" || url.protocol === "git+ssh:";
      const link = hostedLink(url.hostname, url.pathname, isSsh ? undefined : url.port || undefined);
      if (!link) return null;
      if (isSsh) {
        // Keep custom SSH ports / users exactly as typed.
        return { ...link, cloneUrlSsh: normalizeCloneUrl(input), cloneUrlHttps: link.provider === "git" ? "" : link.cloneUrlHttps };
      }
      if (link.provider === "git") {
        // Unknown servers: clone exactly what was pasted (minus trailing slashes).
        return { ...link, cloneUrlHttps: normalizeCloneUrl(`${url.origin}${url.pathname}`) };
      }
      return link;
    } catch {
      return null;
    }
  }

  // "github.com/owner/repo" without a scheme.
  if (KNOWN_HOST_RE.test(input)) {
    return parseRepositoryLink(`https://${input}`);
  }

  if (SHORTHAND_RE.test(input)) {
    return hostedLink("github.com", input);
  }

  return null;
}

/**
 * Splits pasted text into candidate links: one per line, and lines that hold
 * several space/comma separated links are split further.
 */
/** A location that cannot be the tail of a path with spaces: a URL, SSH remote, absolute path or known host link. */
function isStandaloneLocation(part: string): boolean {
  return SCHEME_RE.test(part) || SCP_RE.test(part) || isLocalPath(part) || KNOWN_HOST_RE.test(part);
}

export function splitPastedRepositoryText(raw: string): string[] {
  const tokens: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/[\s,;]+/).filter(Boolean);
    // "a/b, c/d" is two links, but "/home/ana/My Repos/tool" is one path with a space in it:
    // a line that starts with a local path only splits into other full paths or URLs.
    const splitsCleanly = parts.length > 1
      && parts.every(part => parseRepositoryLink(part))
      && (!isLocalPath(trimmed) || parts.every(isStandaloneLocation));
    if (splitsCleanly) {
      tokens.push(...parts);
      continue;
    }
    if (parseRepositoryLink(trimmed)) {
      tokens.push(trimmed);
      continue;
    }
    tokens.push(...parts);
  }
  return tokens;
}

export function parseRepositoryLinks(raw: string): ParsedRepositoryLinks {
  const links: ParsedRepositoryLink[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const token of splitPastedRepositoryText(raw)) {
    const parsed = parseRepositoryLink(token);
    if (!parsed) {
      invalid.push(token);
      continue;
    }
    if (seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    links.push(parsed);
  }
  return { links, invalid };
}

export function resolveLinkCloneUrl(link: Pick<ParsedRepositoryLink, "cloneUrlHttps" | "cloneUrlSsh">, protocol: "https" | "ssh"): string {
  if (protocol === "ssh" && link.cloneUrlSsh) return link.cloneUrlSsh;
  return link.cloneUrlHttps || link.cloneUrlSsh;
}

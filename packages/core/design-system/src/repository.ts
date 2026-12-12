import identity from "./repository.json" with { type: "json" };

export interface RepositoryIdentity {
  readonly owner: string;
  readonly ownerId: number;
}

interface RepositoryFile {
  readonly name: string;
  readonly id: number;
  readonly canonical_owner: string;
  readonly owners: readonly { readonly owner: string; readonly owner_id: number }[];
}

const file = identity as RepositoryFile;

function requireOwner(owner: string, ownerId: number): RepositoryIdentity {
  if (!owner || owner.includes("/") || owner !== owner.trim()) {
    throw new Error("repository owner is invalid");
  }
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0) {
    throw new Error("repository owner id is invalid");
  }
  return { owner, ownerId };
}

const owners = file.owners.map((entry) => requireOwner(entry.owner, entry.owner_id));
if (new Set(owners.map((entry) => entry.owner)).size !== owners.length) {
  throw new Error("repository owners must be unique");
}
if (new Set(owners.map((entry) => entry.ownerId)).size !== owners.length) {
  throw new Error("repository owner ids must be unique");
}

export const REPO_NAME = file.name;
export const REPO_ID = file.id;
export const ACCEPTED_REPOSITORY_IDENTITIES: readonly RepositoryIdentity[] = owners;

if (!REPO_NAME || REPO_NAME.includes("/") || !Number.isSafeInteger(REPO_ID) || REPO_ID <= 0) {
  throw new Error("repository name or id is invalid");
}

const canonical = owners.find((entry) => entry.owner === file.canonical_owner);
if (!canonical) {
  throw new Error("canonical repository owner is not an accepted owner");
}

export const CANONICAL_REPOSITORY: RepositoryIdentity = canonical;
export const REPO_SLUG = `${CANONICAL_REPOSITORY.owner}/${REPO_NAME}`;
export const REPO_URL = `https://github.com/${REPO_SLUG}`;
export const REPO_GIT_URL = `${REPO_URL}.git`;
export const REPO_OWNER_URL = `https://github.com/${CANONICAL_REPOSITORY.owner}`;
export const REPO_API_ROOT = `https://api.github.com/repos/${REPO_SLUG}`;
export const REPO_ARCHIVE_ROOT = `https://codeload.github.com/${REPO_SLUG}/zip`;

export function repositorySlug(entry: RepositoryIdentity): string {
  return `${entry.owner}/${REPO_NAME}`;
}

export function repositoryUrl(entry: RepositoryIdentity): string {
  return `https://github.com/${repositorySlug(entry)}`;
}

export function repositoryOwnerUrl(entry: RepositoryIdentity): string {
  return `https://github.com/${entry.owner}`;
}

export function repositoryGitUrl(entry: RepositoryIdentity): string {
  return `${repositoryUrl(entry)}.git`;
}

function ownerIdText(ownerId: number | string): string | null {
  if (typeof ownerId === "number") {
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0) return null;
    return String(ownerId);
  }
  if (!/^[1-9]\d*$/.test(ownerId)) return null;
  return ownerId;
}

export function matchRepositoryIdentity(owner: string, ownerId: number | string): RepositoryIdentity | null {
  const text = ownerIdText(ownerId);
  if (text === null) return null;
  return ACCEPTED_REPOSITORY_IDENTITIES.find((entry) => entry.owner === owner && String(entry.ownerId) === text) ?? null;
}

export function acceptedGitUrls(): readonly string[] {
  return ACCEPTED_REPOSITORY_IDENTITIES.map((entry) => repositoryGitUrl(entry));
}

export function isAcceptedGitUrl(value: string): boolean {
  return acceptedGitUrls().includes(value);
}

export interface ReleaseDownload {
  readonly asset: string;
  readonly owner: string;
  readonly tag: string;
}

export function acceptedReleaseDownload(value: string): ReleaseDownload | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return null;
  }
  const parts = url.pathname.split("/");
  if (parts.length !== 7 || parts[0] !== "") return null;
  const owner = parts[1];
  const name = parts[2];
  const releases = parts[3];
  const download = parts[4];
  const tag = parts[5];
  const asset = parts[6];
  if (
    owner === undefined ||
    name !== REPO_NAME ||
    releases !== "releases" ||
    download !== "download" ||
    !tag ||
    !asset
  ) {
    return null;
  }
  if (!ACCEPTED_REPOSITORY_IDENTITIES.some((entry) => entry.owner === owner)) return null;
  if (url.pathname !== `/${owner}/${REPO_NAME}/releases/download/${tag}/${asset}`) return null;
  return { asset, owner, tag };
}

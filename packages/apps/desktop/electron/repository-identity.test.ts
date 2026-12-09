import { describe, expect, it } from "vitest";

import {
  ACCEPTED_REPOSITORY_IDENTITIES,
  CANONICAL_REPOSITORY,
  REPO_ID,
  REPO_NAME,
  acceptedReleaseDownload,
  isAcceptedGitUrl,
  matchRepositoryIdentity,
  repositoryGitUrl,
} from "../../../core/design-system/src/repository";

describe("repository identity", () => {
  it("keeps the canonical owner and the repository id", () => {
    expect(CANONICAL_REPOSITORY.owner).toBe("ChurtLabs");
    expect(CANONICAL_REPOSITORY.ownerId).toBe(367_113_466);
    expect(REPO_NAME).toBe("FlintTrade");
    expect(REPO_ID).toBe(1_182_820_588);
  });

  it.each([
    "churtlabs",
    "CHURTLABS",
    "ChurtLabs-evil",
    "xChurtLabs",
    "ChurtLab",
    "Churt-Labs",
    "navaneeshnagarajan2",
  ])("refuses lookalike owner %s", (owner) => {
    expect(matchRepositoryIdentity(owner, 367_113_466)).toBeNull();
    expect(isAcceptedGitUrl(`https://github.com/${owner}/${REPO_NAME}.git`)).toBe(false);
    expect(acceptedReleaseDownload(
      `https://github.com/${owner}/${REPO_NAME}/releases/download/v1.0.0/SHA256SUMS.txt`,
    )).toBeNull();
  });

  it.each([
    ["ChurtLabs", 259_833_042],
    ["navaneeshnagarajan", 367_113_466],
  ] as const)("refuses mixed owner pair %s %s", (owner, ownerId) => {
    expect(matchRepositoryIdentity(owner, ownerId)).toBeNull();
  });

  it("accepts both exact owner download paths and git origins", () => {
    for (const entry of ACCEPTED_REPOSITORY_IDENTITIES) {
      expect(matchRepositoryIdentity(entry.owner, entry.ownerId)).toEqual(entry);
      expect(isAcceptedGitUrl(repositoryGitUrl(entry))).toBe(true);
      expect(acceptedReleaseDownload(
        `https://github.com/${entry.owner}/${REPO_NAME}/releases/download/v1.2.3/SHA256SUMS.txt`,
      )).toEqual({
        asset: "SHA256SUMS.txt",
        owner: entry.owner,
        tag: "v1.2.3",
      });
    }
  });
});

#!/usr/bin/env bash
# release-tag-check.sh TAG SHA: refuse a release whose tag already exists on another commit.
# Called by release.yml ("compute release tags") for every version run (dispatch with a version, or a
# tag push), before anything is built or pushed. Without it, a second dispatch with the same version
# re-pushed :vX.Y.Z, :X.Y and :latest with other code and deployed it, while the git tag and the
# GitHub release still named the first commit (seen in pazka/datefinder on 2026-12-29 with v0.6.1,
# pazka/hosh-management#134). A re-run on the very commit of the tag stays allowed (retry after a
# failed deploy), and so does a tag push (its tag is on its own commit).
# RELEASE_REMOTE: git remote or path whose tags are checked (default: origin).
set -euo pipefail

tag="${1:?usage: release-tag-check.sh TAG SHA}"
sha="${2:?usage: release-tag-check.sh TAG SHA}"
remote="${RELEASE_REMOTE:-origin}"

if ! remote_tags="$(git ls-remote --tags "$remote")"; then
  echo "::error::cannot list the tags of $remote. Nothing was released." >&2
  exit 1
fi
# The commit the tag names: the peeled line (annotated tag) wins over the tag object itself.
tagged="$(printf '%s\n' "$remote_tags" | awk -v t="refs/tags/$tag" \
  '$2 == t "^{}" { p = $1 } $2 == t { c = $1 } END { print (p != "" ? p : c) }')"
if [ -n "$tagged" ] && [ "$tagged" != "$sha" ]; then
  echo "::error::tag $tag already exists on $tagged, not on the commit of this run ($sha). Pick the next version. Nothing was released." >&2
  exit 1
fi
echo "tag $tag: ${tagged:+already on this commit}${tagged:-new}"

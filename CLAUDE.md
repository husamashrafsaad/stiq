# STIQ — read this before you commit, push, or write anything down

## This project has TWO repositories

| | Repo | Where | Rule |
|---|---|---|---|
| **Private** | `husamashrafsaad/stiq` | `D:\stiq` (`origin`) | All work happens here. This is the only place you edit. |
| **Public** | `olightening/stiq-source` | `D:\stiq-public` | A **generated mirror**. Never edit it by hand. |

The two GitHub accounts are deliberately separate. The public mirror must carry **no trace of the
operator's personal identity** — not in file contents, not in test fixtures, not in a commit
message, and not in commit author *or* committer metadata.

## The mirror is generated, not forked

`D:\stiq-public` is rebuilt from scratch by **`scripts/export-public.ps1`**. Hand-editing it is
always wrong — the next run wipes it. To change what the public repo contains, change the source
repo or the export script.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\export-public.ps1 -Force
```

The script copies **only `git ls-files` output**, applies a denylist, rewrites deployment-specific
constants to placeholders, and **refuses to emit** if a secret-scan gate matches. Untracked
material cannot leak by construction. It denies itself, too — its sanitizer table holds the
production onions in cleartext.

### Publishing a change

1. Merge your work to `master` in `D:\stiq` (on a `claude/<slug>` worktree — never edit master
   directly).
2. Run the export. It must print `SCAN CLEAN`.
3. Commit in `D:\stiq-public` **as the mirror identity**, with no `Claude-Session:` trailer — that
   trailer links a public repo to a private session:

   ```powershell
   $env:GIT_AUTHOR_NAME='olightening'
   $env:GIT_AUTHOR_EMAIL='308966765+olightening@users.noreply.github.com'
   $env:GIT_COMMITTER_NAME='olightening'
   $env:GIT_COMMITTER_EMAIL='308966765+olightening@users.noreply.github.com'
   ```

4. Push `D:\stiq-public` to `origin main`.

Pushing the private repo is a separate step and the agent shell often cannot authenticate for it —
ask the user to run `! git push`.

### Two accounts, one host

Git Credential Manager keys credentials by **host**. Both remotes therefore name their user in the
URL (`https://husamashrafsaad@github.com/...`, `https://olightening@github.com/...`). Without
that, GitHub answers **404 "Repository not found"** — not 403 — when the wrong account is
authenticated, which reads like the repo was deleted. Do not "fix" a 404 by changing the URL to
the other account.

### The published README is not this repo's README

`scripts/public-assets/{README.md,LICENSE,SECURITY.md}` are overlaid onto the mirror at export
time. Editing the repo's own `README.md` changes nothing on the public repo.

## Documentation map

- **`PLAN.md`** — specification and architecture mandates. The contract the code is held to.
- **`BUILDING.md`** — how to build each component, and the traps. Read before a first client build.
- **`WHITELABEL.md`** — which `stiq` strings are branding and which are wire protocol.
- **`client/CLAUDE.md`** — client build specifics (`@noble/hashes` trap, release signing, R8).

All four ship publicly. Top-level `*.md` files other than those are denied from the export, so
handoffs, audits, and incident writeups stay private — put anything operator-specific in one of
those rather than in a shipped doc.

# CI/CD and repository hygiene

GitHub Actions runs automated tests, an HTTP MCP smoke test, brand SVG renders, and tag-driven releases for `adi-IL/t3-irc`. Workflows live in `.github/workflows/` and call the same scripts used locally.

## Workflows and triggers

| Workflow | File | Triggers | Concurrency | Default permissions |
| --- | --- | --- | --- | --- |
| CI | `.github/workflows/ci.yml` | `push` and `pull_request` on `master` | `${{ github.workflow }}-${{ github.ref }}`, `cancel-in-progress: true` | `contents: read` |
| Release | `.github/workflows/release.yml` | `push` tags matching glob `v[0-9]*.[0-9]*.[0-9]*` | `${{ github.workflow }}-${{ github.ref }}`, `cancel-in-progress: false` | `contents: read` (`contents: write` on `publish` only) |

GitHub Actions `tags` filters use glob syntax, not regular expressions, so `release.yml` triggers on `"v[0-9]*.[0-9]*.[0-9]*"` and enforces the strict regex `^v[0-9]+\.[0-9]+\.[0-9]+$` in the `publish` guard before creating a release.

Both workflows use only first-party actions (`actions/checkout@v4`, `actions/setup-node@v4`, `actions/upload-artifact@v4`) and the runner's built-in `gh` CLI.

## Jobs

| Job | Workflows | Runner | Needs | Timeout | What it does |
| --- | --- | --- | --- | --- | --- |
| `test` (`node: ["26", "22"]`) | CI, Release | `ubuntu-latest` | none | 15m | Installs dependencies with `npm ci` in `broker/` (npm cache keyed on `broker/package-lock.json`) and runs `npm run check` (`npm test`). `fail-fast: false` reports both Node versions independently. |
| `smoke` | CI, Release | `ubuntu-latest` | `test` | 15m | Runs on Node 26 with `T3_CLI_FALLBACK=1`, `BROKER_PORT=34567`, and `BROKER_DB_PATH=${{ runner.temp }}/t3-irc-smoke.db` via `npm run smoke`. Waits for the exact listening line (bounded 10s timeout), sends `initialize` and asserts `serverInfo.name === "t3-irc-broker"`, `serverInfo.version === broker/package.json` version, and a non-empty `mcp-session-id` header, sends `tools/list` and asserts all five tool names, and sends `SIGTERM` asserting exit code `0` and signal `null`. |
| `brand` | CI, Release | `ubuntu-24.04` | none | 15m | Installs `librsvg2-bin`, runs `.github/scripts/render-brand.sh` to render `assets/icon.svg`, `assets/favicon.svg`, and `assets/logo.svg` at heights 256, 64, and 16 (preserving `logo.svg`'s 880x256 aspect ratio), verifies PNG headers and exact dimensions, and uploads `brand-renders` with 7-day retention (`if-no-files-found: error`). |
| `publish` | Release | `ubuntu-latest` | `test`, `smoke`, `brand` | 10m | Checks `github.ref_name` matches `^v[0-9]+\.[0-9]+\.[0-9]+$`, verifies it matches `broker/package.json` `version`, extracts the matching section from `CHANGELOG.md` via `.github/scripts/extract-changelog.mjs`, and runs `gh release create` with `--draft=false`, `--generate-notes=false`, `--verify-tag`, and no attached files. |

### Matrix rationale

- Node `26` matches the runtime used for local development and live verification (`v26.15.1`).
- Node `22` covers the LTS baseline listed in [BLUEPRINT.md](../BLUEPRINT.md) for the T3 Code Pi provider (`22.19+`).

### Brand renderer note

`brand` pins the runner image to `ubuntu-24.04` and installs `librsvg2-bin` without an apt patch-revision pin because Ubuntu removes superseded `.deb` revisions after security updates. `.github/scripts/render-brand.sh` logs `rsvg-convert --version` on every run and verifies each PNG signature and IHDR width/height. `assets/logo.svg` uses vector paths only, so rendering does not depend on installed fonts.

## Release steps

1. Bump `"version"` in `broker/package.json` and the hardcoded server `version` in `broker/src/mcp.ts` (`createMcpServer`). The `smoke` job fails if those two values drift.
2. Add a `## X.Y.Z (YYYY-MM-DD)` section to `CHANGELOG.md` with release notes.
3. Run `npm run check` and `npm run smoke` in `broker/` locally.
4. Commit and merge the release prep commit to `master`.
5. Create and push an annotated tag: `git tag -a vX.Y.Z -m "t3-IRC vX.Y.Z"` and `git push origin vX.Y.Z`.
6. `release.yml` runs `test`, `smoke`, and `brand`, then `publish` creates the published GitHub Release (`t3-IRC vX.Y.Z`) from the extracted `CHANGELOG.md` section.

`publish` fails without creating a release if:

- The tag does not match `^v[0-9]+\.[0-9]+\.[0-9]+$`.
- The tag version differs from `broker/package.json` `version`.
- `CHANGELOG.md` has no matching `## X.Y.Z` section or the section is empty.

## Secret rules and permissions

- Neither workflow requires repository secrets. `release.yml` uses the automatic `github.token` (`GH_TOKEN`) only in the `publish` job.
- Workflow-level permissions are `contents: read`. Only `release.yml`'s `publish` job grants `contents: write`.
- Untrusted workflow values such as `github.ref_name` are passed through `env:` variables rather than interpolated directly into shell scripts.
- `smoke` runs offline with `T3_CLI_FALLBACK=1` and a temporary SQLite path. Never commit tokens, `.env` files, or `*.db` files.

## Dependency updates

`.github/dependabot.yml` configures weekly Monday grouped updates with `open-pull-requests-limit: 5` and label `dependencies`:

- `npm` in `/broker`, commit message prefix `fix`.
- `github-actions` in `/`, commit message prefix `chore`.

## Local reproduction

Run the same commands CI executes:

```sh
cd broker
npm run check
BROKER_PORT=34567 npm run smoke
```

Render brand SVGs to a temp folder (requires `librsvg2-bin`):

```sh
TMP="$(mktemp -d)"
bash .github/scripts/render-brand.sh "$TMP"
rm -rf "$TMP"
```

Test the changelog extractor (expect pass on `0.1.0`, clean failure on `9.9.9`):

```sh
node .github/scripts/extract-changelog.mjs 0.1.0 CHANGELOG.md
node .github/scripts/extract-changelog.mjs 9.9.9 CHANGELOG.md
```

Validate workflow and Dependabot YAML:

```sh
python3 -c "import yaml; [yaml.safe_load(open(p)) for p in ('.github/workflows/ci.yml', '.github/workflows/release.yml', '.github/dependabot.yml')]; print('YAML OK')"
actionlint .github/workflows/ci.yml .github/workflows/release.yml
```

## Branch protection (owner action required)

Branch protection is **not** currently enabled on `master`. As checked via the GitHub API on 2026-12-26, `GET /repos/adi-IL/t3-irc/branches/master/protection` returned `404 Branch not protected` and `GET /repos/adi-IL/t3-irc/rulesets` returned `[]`.

Enable these settings in GitHub under **Settings -> Branches -> Branch protection rules -> Add branch protection rule** (or the equivalent **Settings -> Rules -> Rulesets**):

- **Branch name pattern**: `master`
- **Require a pull request before merging**
  - **Require approvals** (at least `1`)
  - **Dismiss stale pull request approvals when new commits are pushed**
- **Require status checks to pass before merging**
  - **Require branches to be up to date before merging**
  - Add required checks: `test (26)`, `test (22)`, `smoke` (and optionally `brand`)

Also verify the `dependencies` label exists under **Issues -> Labels** (it was absent from the repository label list checked on 2026-12-26).

## Summary

<!-- Short description of what changed and why. -->

## Checks run

<!-- List exact commands and results. -->

## Checklist

- [ ] `npm run check` (`npm test`) in `broker/` is green (all tests pass).
- [ ] `npm run smoke` in `broker/` passes when transport, startup, or MCP tool schemas changed.
- [ ] Relevant docs match the code (`BLUEPRINT.md`, `docs/architecture.md`, `docs/tools.md`, `docs/development.md`, `docs/ci-cd.md`).
- [ ] `README.md` status and test count match this commit.
- [ ] No Vercel Board code or dependency enters `broker/`.
- [ ] Live checks are stated plainly when transport, delivery, or T3 client behavior changed.
- [ ] No secrets, tokens, `.env` files, SQLite database files, or attribution trailers are included.

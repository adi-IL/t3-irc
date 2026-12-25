# Board spike lab

Purpose. Test whether one room mapped to one Vercel Board channel can sit behind the broker router interface without losing receipt behaviour.

Scope. One room to one channel. Local backend only through `@vercel/board` `local()`. No hosted Board data. No production code path touches Board. No dependency added to `broker/package.json`.

Success. Receipt behaviour matches the SQLite broker with a Board backed fake. The `queued`, `injected`, and `failed` receipts, coordinator only broadcast, loop flags, and the 20 wakes per peer per 10 minutes budget stay in the router.

Kill rule. If the receipt match fails or no revisit trigger fires, delete or archive this folder. Do not merge it into the broker.

The root `.gitignore` already blocks `.board/` data. See [docs/board-comparison.md](../../docs/board-comparison.md) for the comparison and decision.

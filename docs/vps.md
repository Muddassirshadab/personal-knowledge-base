# Private VPS setup and cross-device Intelligence sync

PKB runs as a Node application with a persistent local Markdown vault. The web app is for one trusted owner, not a multi-tenant service. Do not expose the Node listener publicly.

## 1. Deploy privately with HTTPS

1. Use a dedicated non-root service user. Keep the checkout and writable persistent vault separate, for example `/srv/pkb` and `/srv/pkb-vault`. Install Node 24 and pnpm 9; in the checkout run `pnpm install --frozen-lockfile` and `pnpm build`.
2. Configure credentials in a mode-0600 service environment file (or a secrets manager), not in Git, command-line arguments, browser code, or chat. Set:

   ```dotenv
   KB_ROOT=/srv/pkb-vault
   PKB_REQUIRE_AUTH=1
   PKB_PUBLIC_ORIGIN=https://kb.example.com
   PKB_AUTH_PASSWORD_HASH=<salted scrypt verifier>
   PKB_AUTH_SESSION_SECRET=<64 random hex characters>
   ```

   Generate the verifier in Bash. Enter a long, unique password; it is not echoed or passed as a process argument.

   ```bash
   read -rsp 'Owner password: ' pw; printf '\n'
   printf '%s' "$pw" | node -e 'const c=require("node:crypto"), p=require("node:fs").readFileSync(0), s=c.randomBytes(16); if (p.length<16||p.length>1024) { console.error("Use 16–1024 password bytes"); process.exit(1); } console.log("scrypt:"+s.toString("hex")+":"+c.scryptSync(p,s,32,{N:32768,r:8,p:1,maxmem:64*1024*1024}).toString("hex"))'
   unset pw
   openssl rand -hex 32
   ```

3. With those settings passed to the process, run `node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3000` under your service manager. Point an HTTPS reverse proxy at `127.0.0.1:3000` and allow only proxy traffic through the firewall. Do not cache authenticated responses. Rate-limit login attempts at the proxy before exposing it; built-in limits are per process, not a cluster-wide defense. For greatest protection, put the site behind a private network or a separate identity-aware access gateway.
4. Sign in at `/login`. In a private browser window check that a protected page redirects to login, a protected API returns 401, and login succeeds only through the configured origin. Web sessions expire after eight hours. Rotating the verifier or signing secret invalidates existing sessions; logout only clears that browser's cookie. Never enable the insecure loopback test option on a VPS.

The browser login does not authenticate the local stdio MCP process. If an agent is not trusted with the whole vault, assign it a different `KB_ROOT`. The new project-pinned tools and Soul allowlists are not a substitute for process or tenant isolation.

## 2. Enable optional Intelligence sync

If all devices use the same VPS browser app, the vault already lives in one place: you do not need this feature. For separate local clients, use one private Amazon S3 bucket/object scope and the same encryption key on each trusted device. The snapshot includes only append-only Soul revisions and Intelligence memory, not ordinary notes or credentials.

- Use an Amazon S3 general-purpose bucket. Set `PKB_INTELLIGENCE_S3_BUCKET`, `PKB_INTELLIGENCE_SYNC_ID` (one stable slug such as `my-vault`), `AWS_REGION`, and `PKB_INTELLIGENCE_KEY` (a 32-byte base64url key). Generate the key once with `node -p 'require("node:crypto").randomBytes(32).toString("base64url")'`. Keep a secure backup of it; PKB cannot recover an encrypted snapshot without it.
- Grant only the necessary S3 permissions for `_pkb-intelligence/<sync-id>.pkbenc` using the normal AWS credential chain. To initialize an empty bucket, S3 may also require the operator to have `s3:ListBucket` to distinguish a missing object from access denied; use a dedicated bucket if granting that permission. Turn on public-access blocking and bucket versioning. Use a dedicated bucket or disjoint prefix; ordinary note mirror sync must not touch the intelligence object. Use this trusted bucket only: clients with its key and write credentials share the same vault trust boundary.
- Run `node bin/kb.mjs intelligence sync --dry-run` from the checkout, then omit `--dry-run` when counts look right. Copies are merged additively, never deleted or overwritten. Divergent contents under the same immutable path stop as a conflict; preserve both originals and resolve the conflicting Soul revision explicitly. If another device advances the remote object, retry. S3 conditional writes and AES-256-GCM authenticate the encrypted snapshot; an old valid snapshot could still be replayed by a party with bucket write access, so keep bucket history and restrict writers.
- For periodic sync on Linux, configure a systemd **oneshot** service under the dedicated user with `WorkingDirectory=/srv/pkb`, `EnvironmentFile=/etc/pkb/intelligence-sync.env`, and `ExecStart=/usr/bin/node /srv/pkb/bin/kb.mjs intelligence sync`. Pair it with a timer such as `OnBootSec=2m` and `OnUnitActiveSec=5m`. Check the first dry-run and inspect service logs before enabling the timer. Use separate timers per trusted vault; no timer or bucket is provisioned by PKB.
- This is not a live CRDT. Changes travel with the next successful sync; the encrypted snapshot is capped at 16 MiB. Offline edits to the same Soul revision need manual conflict resolution. Back up the whole local vault independently.

No provider account or production host is configured by these instructions. A private account, compatible Amazon S3 bucket and a test against that bucket are still needed for deployment.

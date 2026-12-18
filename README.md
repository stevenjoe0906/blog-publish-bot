# Blog Publish Bot

An independent, headless TypeScript bot that publishes Markdown articles through a Quiet conversation. It runs on the blog server and connects to Quiet like a regular Nostr account, through its relay and authenticated media download endpoint. No Quiet source checkout, database, internal media directory, AI API, SDK, public port, or Quiet server modification is required. The Quiet host may be remote.

The bot uses a locally embedded wire adapter compatible with Quiet's NIP-59/NIP-44 messages and AES-GCM attachments, based on the existing nostr-chat-bot and current Quiet message/file types. This is application code, not a shared protocol or library. It preserves decrypted image bytes and names, supports Quiet's chunked (8 MiB parts) attachments, and stores drafts, event IDs and outgoing replies in a private local SQLite database. Only one owner account is permitted, and only one publishing task at a time.

## Requirements

- Linux with Git, Bash, util-linux `flock`, Node.js 24+ (Node.js 25.2.1 for the supplied service), pnpm 11.25.0 and systemd.
- Existing clean blog Git checkout with a configured remote upstream and noninteractive push/pull authentication.
- A working deploy script and the host prerequisites it expects (NVM, pnpm, Docker Compose, running IPFS container).
- A reachable Quiet relay and media endpoint; ordinary access token if Quiet has its access gate enabled. No server administrator credentials are needed by the bot. Your personal Quiet account must already be authorized to upload files if server upload admission is restricted.

Default source checkout: `/home/steven/dev/blog`. The build/deployment script owns the generated website at `/home/steven/docker/ipfs/data/blog`; the bot never writes there directly.

## Install

Extract or clone the project to `/home/steven/dev/blog-publish-bot`, as user steven:

```sh
cd /home/steven/dev/blog-publish-bot
nvm use 25.2.1
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
cp -n .env.example .env
chmod 600 .env
mkdir -p secrets
chmod 700 secrets
pnpm keys:generate --out secrets/bot.nsec
vim .env
```

The generated npub is the bot's address. Back up the nsec privately. Never use your personal nsec for the bot.

Set `BOT_ALLOWED_PUBKEYS` to your personal npub, `BOT_INBOX_RELAY_URL` to the relay URL selected by your Quiet client, `NOSTR_RELAY_URL` to the reachable relay and `QUIET_APP_URL` to the reachable Quiet application's origin. Set `DEPLOY_SCRIPT_PATH` to the absolute path of your existing deployment script. If the Quiet access gate is enabled, put the ordinary shared access token into `secrets/quiet-access-token` (mode 600); if disabled, remove/comment out QUIET_ACCESS_TOKEN_FILE. Public remote connections should use HTTPS/WSS.

The bot automatically registers its inbox on the relay. You do not need to sign into the bot account in a browser. Test direct execution before enabling the service:

```sh
pnpm start
```

Wait for `bot-relay-ready`, add the bot's npub in Quiet, and send Help.

## Conversation

Commands are whole-message, case-insensitive, and do not require a slash.

| Command | Behavior |
|---|---|
| New Blog | Start a new draft |
| Deploy | Sync and publish existing source |
| Yes | Begin image uploads |
| No | Publish without images |
| Image Sent | Finish image uploads and publish |
| Status | Show state, current article, image count and errors |
| Cancel | Discard a draft before publishing begins |
| Retry | Resume the failed stage (see recovery below) |
| Help | Show commands |

1. Send `New Blog`.
2. Reply `title: Blog Migration; tag: Tech; path: blog_migration`.
3. Send Markdown text (Quiet's 8,000-character message limit) or a UTF-8 attachment named `blog.md` (up to 2 MiB).
4. Send `No`, or send `Yes` and images one by one, followed by `Image Sent`. The first image may also be sent directly without Yes.
5. The bot replies with the result.

The UTC metadata is captured once, when metadata is accepted. The bot prepends the new metadata to `content/index.json`, creates `content/<UTC year>/<path>/blog.md`, and saves images beside it under their original names. If missing, it inserts the creation date immediately below the first H1 (or adds an H1 if there isn't one). Existing creation dates and the article body are preserved.

Path slugs use letters, numbers, underscores, and hyphens. Image filenames permit letters (including Unicode), numbers, dots, spaces, underscores, and hyphens; unsafe paths, duplicates and mismatched image signatures are rejected. Supported extensions: JPG/JPEG, PNG, GIF, WebP, AVIF. The total image limit is 200 MiB per draft. Normal relative Markdown image references are checked before publishing; complex Markdown/HTML and reference-style images are not fully parsed. Do not send sensitive material you do not intend to make public.

## Publishing and recovery

For a new article, the bot waits until the draft is complete before changing the source checkout. It checks for a clean working tree, pulls fast-forward-only, refuses existing article directories or metadata paths, writes files and metadata, commits and pushes the source, then runs your configured script. After successful deployment, only `public/rss.xml` is committed (if changed) with subject `Updated rss.xml` and pushed. `Deploy` performs sync, deployment and RSS synchronization without creating a new article.

The job ID, durable publishing checkpoints, deduplicated incoming IDs and exact outgoing signed events survive restarts. SQLite is local; keep the data directory private and backed up. Drafts remain available after a failed operation. If Git push fails after IPFS publication, Retry only repeats the pending Git step. If a deployment was interrupted or exited unsuccessfully, Retry reruns the script: check its log first, because a crash may occur after IPNS publication but before a success checkpoint is saved. The supplied deploy.sh prints a Step 9 marker only after IPNS publication; the bot reports cleanup failures after that marker as a publication success with a warning. A changed deployment script may require updating that detection. The existing script's own Git pull is retained.

The bot fails closed on unrelated dirty files, unexpected HEAD changes and unsafe paths. Resolve these manually rather than using destructive reset commands. Cancel is available only before any publication work; once source changes can have been made, use Status and Retry to avoid inadvertently losing or republishing an article.

The bot acquires `DEPLOY_LOCK_PATH` for the entire Git/build/RSS operation. **For the lock to protect against Telegram or manual deployments, those callers must use the same lock**. Do not put an inner acquisition of the same lock in deploy.sh when the Quiet bot invokes it. Example manual command:

```sh
flock -n /home/steven/dev/blog/.git/quiet-blog-deploy.lock /bin/bash /absolute/path/to/deploy.sh
```

Stop the old Telegram bot if it cannot be updated to take the same lock. Do not edit the source checkout or run another deploy while the bot publishes. Configure Git credentials and upstream for the service user; the bot never force pushes. No real deployment is performed by tests.

## systemd

The supplied unit uses the host user steven and Node.js 25.2.1 installed via NVM. Verify the unit's Node binary, working directory, HOME and PATH before installing. The deploy script loads its own NVM environment. If you use another Node installation, adjust the service accordingly. The default 1,900-second stop timeout exceeds the default script timeout; adjust if increasing the script timeout.

```sh
sudo install -m 644 blog-publish-bot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now blog-publish-bot
systemctl status blog-publish-bot
journalctl -u blog-publish-bot -f
```

Restart after changes to .env or rebuilding: `sudo systemctl restart blog-publish-bot`.

## Tests

`pnpm typecheck && pnpm test && pnpm build` uses temporary Git repositories, a local bare remote, real Nostr/NIP-59 encryption, encrypted multipart data and mocked deployment scripts. It does not publish to IPFS or contact your live Quiet relay. The actual server's relay, credentials, deploy script, IPFS and systemd environment still need a smoke test.

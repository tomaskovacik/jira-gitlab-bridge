# jira-gitlab-bridge

A small, hardened container that shows your GitLab **commits, branches, merge requests, pipelines, deployments and feature flags** on Jira Cloud issues. It runs next to your GitLab container, and **all traffic flows outbound**: Jira never connects to GitLab or to the bridge.

```
┌──────────── your host / network ─────────────┐
│                                              │
│  GitLab ──webhook──▶ jira-gitlab-bridge ─────┼──HTTPS──▶ api.atlassian.com
│          (private Docker network,            │          (Jira DevOps APIs)
│           no published ports)                │
└──────────────────────────────────────────────┘
```

It's an alternative to Atlassian Connect/Forge-based integrations, which need Jira Cloud to reach into your GitLab instance.

> This project is not affiliated with or endorsed by GitLab Inc. or Atlassian. GitLab and Jira are trademarks of their respective owners.

## Network paths

| Path | Needed? |
|---|---|
| Jira Cloud → GitLab | **No** |
| Jira Cloud → bridge | **No.** The bridge publishes no ports. |
| GitLab → bridge | Yes: webhooks over the private Docker network, authenticated with a shared secret |
| Bridge → `api.atlassian.com:443` | Yes: Jira DevOps APIs, using OAuth 2.0 client credentials |
| Bridge → `<site>.atlassian.net:443` | Once at startup, only if `JIRA_CLOUD_ID` is unset |

The credentials are narrow:
- The Jira credential is write-only. Atlassian's [OAuth credentials for on-premises tools](https://developer.atlassian.com/cloud/jira/software/integrate-jsw-cloud-with-onpremises-tools/) can only send dev-info, builds, deployments, feature-flag and remote-link data. They cannot read issues.
- The bridge holds **no GitLab token**.

## Quick start

### 1. Create Jira OAuth credentials

As a Jira site admin, go to **Jira settings → Apps → OAuth credentials → Create credentials**:

- App name: `GitLab`. Server base URL: your GitLab URL.
- Permissions: **Deployments, Builds, Development information, Feature flags**

### 2. Start the bridge next to GitLab

```bash
git clone https://github.com/tomaskovacik/jira-gitlab-bridge.git
cd jira-gitlab-bridge
cp .env.example .env            # set JIRA_SITE, JIRA_PROJECT_KEYS, GITLAB_NETWORK
./scripts/create-secrets.sh     # prompts for the Jira credentials and prints the webhook secret
docker compose up -d
docker compose logs -f          # expect "jira-gitlab-bridge listening"
```

Set `GITLAB_NETWORK` to the Docker network your GitLab container is on:

```bash
docker inspect <gitlab-container> -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'
```

If you're starting from scratch, [`examples/gitlab-and-bridge.compose.yaml`](examples/gitlab-and-bridge.compose.yaml) runs GitLab CE and the bridge together.

### 3. Let GitLab reach the bridge

GitLab blocks webhooks to local addresses by default. Go to **Admin → Settings → Network → Outbound requests**. Add `jira-gitlab-bridge` to **Local IP addresses and domain names that hooks and integrations can access**. This allows only the bridge, not the whole local network.

### 4. Add the webhook

Add the webhook in the project (or group, on Premium/Ultimate) under **Settings → Webhooks**:

- URL: `http://jira-gitlab-bridge:8080/webhook`
- Secret token: the value printed by `create-secrets.sh`
- Triggers: **Push events, Merge request events, Pipeline events, Deployment events, Feature flag events**

To test, push a branch named `ABC-1-test` (with an existing Jira issue key) and open that issue in Jira. Webhook deliveries are listed in GitLab under **Webhooks → Edit → Recent events**.

## Configuration

Non-secret settings go in `.env` and are read by `docker compose`:

| Variable | Default | Description |
|---|---|---|
| `JIRA_SITE` | | Jira site, e.g. `acme.atlassian.net`. Used once at startup to look up the cloud ID. |
| `JIRA_CLOUD_ID` | | Set this instead of `JIRA_SITE` to skip the lookup |
| `JIRA_PROJECT_KEYS` | *(all)* | Comma-separated allowlist of Jira project keys. **Recommended:** prevents strings like `UTF-8` from being treated as issue keys. |
| `GITLAB_ALLOWED_PROJECTS` | *(all)* | Comma-separated GitLab project paths, or group prefixes ending in `/` |
| `GITLAB_NETWORK` | `gitlab_default` | Docker network shared with GitLab |
| `BRIDGE_VERSION` | `latest` | Image tag |
| `DRY_RUN` | `false` | Log the Jira payloads instead of sending them |

Secrets live in `./secrets/` and are mounted as files, so they never appear in environment variables:

| File | Variable read by the app |
|---|---|
| `secrets/jira_client_id` | `JIRA_CLIENT_ID_FILE` |
| `secrets/jira_client_secret` | `JIRA_CLIENT_SECRET_FILE` |
| `secrets/gitlab_webhook_secret` | `GITLAB_WEBHOOK_SECRET_FILE` |

If GitLab runs on a different host, you need to expose the bridge over the network. Either put it behind a reverse proxy that terminates TLS, or mount certificates at `/certs` and set `TLS_CERT_FILE` and `TLS_KEY_FILE`.

## How issues get linked

The bridge looks for issue keys such as `ABC-123`, case-insensitively, in:

| Jira entity | Source |
|---|---|
| Commit | commit message |
| Branch | branch name and head commit message |
| Pull request | MR title, source branch, description |
| Build | pipeline ref, head commit message, MR title, and keys from earlier pushes that contained the commit |
| Deployment | ref, commit title, and **every key pushed to that ref since the last successful deploy to that environment** |
| Feature flag | flag name and description |

Deleting a branch in GitLab also removes it from Jira.

The `/data` volume keeps a small state file: the issue keys of the last 500 pushes per branch, and the last deployment per environment. It's needed for deployment linking. If you delete it, the next deployment to each environment links only the keys from its own ref and commit title.

## Security hardening

| Layer | Measure |
|---|---|
| Image | Distroless Node 24 LTS runtime (Debian 13): no shell, package manager or coreutils. Base images and CI actions are pinned by digest and updated by Dependabot. Zero npm dependencies. Tests run in the build stage. Multi-arch images ship with an SBOM and build provenance. |
| Filesystem | App code is root-owned and read-only. The root filesystem is mounted read-only. The only writable path is the `/data` volume (mode 700). |
| User | Non-root uid 65532, all Linux capabilities dropped, `no-new-privileges`. |
| Node runtime | The `--permission` model limits reads to `/app`, `/data`, `/run/secrets` and `/certs`, and writes to `/data`. It blocks child processes, worker threads, native addons and WASI. `eval`/`new Function` are disabled. `__proto__` access throws. The heap is capped. |
| Network | No published ports. Webhooks are authenticated with a constant-time secret check. Request bodies are capped at 10 MB. Optional project allowlist. |
| Secrets | Docker secrets, mounted read-only and owned by the container user |
| Resources | Limits on PIDs, memory, CPU and file descriptors. Logs are rotated. |

**Recommended on the host:** firewall the bridge's egress to `api.atlassian.com:443` and DNS. Node's permission model does not restrict network access.

## Limitations

- **No "Create branch" button and no repository search in Jira.** Both features require Jira to call GitLab, which this design deliberately rules out.
- **No backfill.** Only events after the webhook is installed get synced.
- GitLab push webhooks include at most 20 commits per push. Branch linking still works for larger pushes.
- Deployments of **tags** only pick up keys from the tag name and commit title.
- MR comment counts and reviewer approval state are not synced.
- Events are queued in memory after a `202` response. If the container crashes, queued events are lost. You can resend them from GitLab's **Recent events** view.

## Development

The project needs Node.js 24 and has no npm dependencies.

```bash
npm test
DRY_RUN=true JIRA_CLOUD_ID=x JIRA_CLIENT_ID=x JIRA_CLIENT_SECRET=x GITLAB_WEBHOOK_SECRET=s node src/server.js
```

## License

[GPL-3.0-or-later](LICENSE)

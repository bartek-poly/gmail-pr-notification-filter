<!-- Improved compatibility of back to top link: See: https://github.com/othneildrew/Best-README-Template/pull/73 -->
<a name="readme-top"></a>

<!-- PROJECT LOGO -->
<br />
<div align="center">
  <h3 align="center">📨 gh-email-filter</h3>

  <p align="center">
    A Cloudflare Email Worker that filters GitHub notification emails so only the ones that actually matter reach your inbox.
    <br />
    <a href="#getting-started"><strong>Explore the docs »</strong></a>
    <br />
    <br />
    <a href="https://github.com/bartek-poly/gmail-pr-notification-filter/issues">Report Bug</a>
    ·
    <a href="https://github.com/bartek-poly/gmail-pr-notification-filter/issues">Request Feature</a>
  </p>
</div>

<!-- TABLE OF CONTENTS -->
<details>
  <summary>Table of Contents</summary>
  <ol>
    <li>
      <a href="#about-the-project">About The Project</a>
      <ul>
        <li><a href="#how-it-works">How It Works</a></li>
        <li><a href="#built-with">Built With</a></li>
      </ul>
    </li>
    <li>
      <a href="#getting-started">Getting Started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#installation">Installation</a></li>
        <li><a href="#deployment">Deployment</a></li>
      </ul>
    </li>
    <li><a href="#usage">Usage</a></li>
    <li><a href="#configuration">Configuration</a></li>
    <li><a href="#roadmap">Roadmap</a></li>
    <li><a href="#contributing">Contributing</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#contact">Contact</a></li>
    <li><a href="#acknowledgments">Acknowledgments</a></li>
  </ol>
</details>

<!-- ABOUT THE PROJECT -->
## About The Project

If you're in a busy org's `CODEOWNERS`, GitHub requests your review on **every** PR — which subscribes you to each one and floods your inbox with comments, pushes, CI runs, and other people's reviews on PRs you never touched.

`gh-email-filter` sits in front of your inbox as a Cloudflare Email Worker and forwards only what's actually aimed at you:

| ✅ Forwarded | ❌ Dropped |
|------|---------|
| New PRs (the "opened" email) | Follow-up activity on PRs you've never participated in |
| PRs you authored, commented on, or reviewed | CI / push / state-change noise on those |
| Anything where you're `@mentioned` (and all later activity on that PR) | |

CI/Actions emails have no PR number, so they're resolved to their PR (via the check-suite ID in the Message-ID) and filtered by the **same** rule. A per-PR **mute** kill switch (by email) lets you silence any thread. Anything the Worker is unsure about **fails open** (forwards), so a real email is never lost.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### How It Works

```
GitHub (your org)  ──notifications──▶  github@<your-domain>
                                              │  (Cloudflare Email Routing → Worker)
                                              ▼
                                     ┌──────────────────┐
                                     │   Email Worker   │
                                     └──────────────────┘
                                       │ keep        │ drop
                                       ▼             ▼
                                   your inbox     discarded
                                  (native push)
```

Decision order (`src/index.ts`):

1. CI/Actions mail (check-suite Message-ID) → resolve its PR via the API, then apply the rules below
2. `muted:<repo#pr>` set → **drop** (kill switch, wins over everything)
3. New PR (Message-ID is the thread root, `/pull/`) → **forward**
4. `relevant:<repo#pr>` cached → **forward**
5. GitHub GraphQL: did you author/comment/review, or are you `@mentioned`? → **forward** + cache; else **drop**
6. Any parse / API / timeout error → **forward** (fail-open)

Relevance is resolved with a single GraphQL call and cached permanently in Workers KV, so a PR you're engaged with only ever costs one API lookup.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Built With

<div align="center">
  <a href="https://workers.cloudflare.com/">
    <img src="https://img.shields.io/badge/Cloudflare%20Workers-F38020?style=flat&logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
  </a>
  <a href="https://www.typescriptlang.org/">
    <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white" alt="TypeScript" />
  </a>
  <a href="https://docs.github.com/en/graphql">
    <img src="https://img.shields.io/badge/GitHub%20GraphQL%20API-181717?style=flat&logo=github&logoColor=white" alt="GitHub GraphQL API" />
  </a>
</div>

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- GETTING STARTED -->
## Getting Started

### Prerequisites

* **Node.js** 22+ and **pnpm** (`npm install -g pnpm`)
* A **Cloudflare account** with a domain (or subdomain) on it — Email Routing is free
* A **GitHub fine-grained PAT**, created with:
  * **Resource owner** = the org/account whose notifications you filter — **not** your personal account, or the token can't see private org repos (you'll get `NOT_FOUND`).
  * **Repository access** = the repos you're notified about (or all).
  * **Permissions** (read-only): *Pull requests: Read*, *Issues: Read*, *Checks: Read* (*Checks* is what resolves CI emails to their PR; *Metadata: Read* is added automatically).
  * ⚠️ If the org enforces it, an admin must approve the token before it works.

### Installation

1. Clone the repo
   ```sh
   git clone https://github.com/bartek-poly/gmail-pr-notification-filter.git
   cd gmail-pr-notification-filter
   ```
2. Install dependencies
   ```sh
   pnpm install
   ```
3. Create your config from the template and edit it
   ```sh
   cp wrangler.jsonc.example wrangler.jsonc
   ```
   Set `GH_LOGIN` (your GitHub login) and `OWNER_EMAIL` (your inbox — also the `send_email` `destination_address`). You'll paste the KV id in the next section.
4. Verify it builds
   ```sh
   pnpm run typecheck && pnpm test
   ```

### Deployment

Run from the project root. The ordering matters — it avoids an email-verification chicken-and-egg.

1. **Authenticate**
   ```sh
   pnpm wrangler login
   ```
2. **Create the KV namespace** and paste the printed `id` into `wrangler.jsonc` → `kv_namespaces[0].id`
   ```sh
   pnpm wrangler kv namespace create PR_FLAGS
   ```
3. **Set up Email Routing** in the Cloudflare dashboard → **Email → Email Routing**:
   1. Enable it on your domain/subdomain (this adds the required MX/SPF records).
   2. **Verify your destination** address (`OWNER_EMAIL`) — click the link Cloudflare emails you.
   3. Create a route `github@<your-domain>` → **plain forward** to your inbox (temporary; lets the next step's verification email through).
4. **Point GitHub at it**
   1. GitHub → **Settings → Emails** → add `github@<your-domain>` and verify it (the email forwards through from step 3).
   2. GitHub → **Settings → Notifications → Custom routing** → route your org's notifications to `github@<your-domain>`.
5. **Add the token secret** (after the first deploy, or wrangler says "Worker not found" — so deploy first in step 6 if needed)
   ```sh
   pnpm wrangler secret put GITHUB_TOKEN
   ```
6. **Deploy**
   ```sh
   pnpm run deploy
   ```
7. **Wire the routes to the Worker** — dashboard → Email Routing → **Routing rules**, set each to **Send to a Worker → `gh-email-filter`**:
   - `github@<your-domain>` (replace the temporary plain-forward from step 3)
   - `mute@<your-domain>`
   - `unmute@<your-domain>`
8. **Watch it run**
   ```sh
   pnpm run tail
   ```
   You'll see one `[forward] …` / `[drop] …` / `[ci] …` / `[mute] …` line per email.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- USAGE EXAMPLES -->
## Usage

Once deployed and wired up, it just works in the background — kept emails land in your inbox and buzz natively; the rest is silently dropped.

**Mute a PR** — forward the unwanted notification to `mute@<your-domain>`. You'll get a `🔇 Muted owner/repo #123` confirmation. Muting wins over everything, and commenting on a muted PR won't un-mute it.

**Unmute** — forward it to `unmute@<your-domain>` (the only way to lift a mute).

Mute/unmute are only honored from `OWNER_EMAIL`, so nobody else can silence your PRs.

**Inspect the flags** it's stored:
```sh
pnpm wrangler kv key list --namespace-id <your-kv-id>
```

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Configuration

| Setting | Where | Description |
|---------|-------|-------------|
| `GH_LOGIN` | `wrangler.jsonc` › `vars` | Your GitHub login (matches `X-GitHub-Recipient`). |
| `OWNER_EMAIL` | `wrangler.jsonc` › `vars` | Forward destination + the only address allowed to mute. Must be a verified Email Routing destination. |
| `destination_address` | `wrangler.jsonc` › `send_email` | Same as `OWNER_EMAIL` (where confirmations are sent). |
| `PR_FLAGS` id | `wrangler.jsonc` › `kv_namespaces` | Your KV namespace id. |
| `GITHUB_TOKEN` | secret | Fine-grained PAT (`pnpm wrangler secret put GITHUB_TOKEN`). |

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ROADMAP -->
## Roadmap

- [ ] Configurable relevance rules without editing code
- [ ] Optional digest mode instead of per-email forwarding
- [ ] Support multiple recipients / shared deployments

See the [open issues](https://github.com/bartek-poly/gmail-pr-notification-filter/issues) for a full list of proposed features (and known issues).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTRIBUTING -->
## Contributing

Contributions are what make the open source community such an amazing place to learn, inspire, and create. Any contributions you make are **greatly appreciated**.

If you have a suggestion that would make this better, please fork the repo and create a pull request. You can also simply open an issue with the tag "enhancement". Don't forget to give the project a star! Thanks again!

1. Fork the Project
2. Create your Feature Branch (`git checkout -b feature/AmazingFeature`)
3. Commit your Changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the Branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request

Run `pnpm run typecheck && pnpm test` before opening a PR.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- LICENSE -->
## License

Distributed under the MIT License. See `LICENSE.txt` for more information.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTACT -->
## Contact

Bartosz Legięć — [@bartek-poly](https://github.com/bartek-poly)

Project Link: [https://github.com/bartek-poly/gmail-pr-notification-filter](https://github.com/bartek-poly/gmail-pr-notification-filter)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ACKNOWLEDGMENTS -->
## Acknowledgments

* [Cloudflare Email Workers](https://developers.cloudflare.com/email-routing/email-workers/)
* [postal-mime](https://github.com/postalsys/postal-mime) & [mimetext](https://github.com/muratgozel/MIMEText)
* [Best-README-Template](https://github.com/othneildrew/Best-README-Template)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

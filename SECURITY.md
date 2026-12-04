# Security policy

## Reporting a vulnerability

Please **don't open a public issue** for security problems.

Report them privately through GitHub's private vulnerability reporting:

**[Report a vulnerability](https://github.com/nishankk18/qrforge/security/advisories/new)**
(or go to the repository's **Security** tab and select **Report a vulnerability**).

Please include:

- what the issue is and what an attacker could do with it
- the steps or a small proof of concept to reproduce it
- the affected part (for example the worker API, the scan path, uploads, sign-in or the dashboard) and the commit
  or version you tested
- any ideas you have for a fix

You'll get an acknowledgement as soon as possible. We'll keep you updated while the fix is worked on, and we'll
credit you in the advisory unless you prefer to stay anonymous.

## Supported versions

QRForge is released from the `main` branch. Security fixes go into `main`. If you self-host, update to the latest
`main` to get them.

## Scope

In scope: the code in this repository, for example authentication and sessions, access between workspaces, the scan
and redirect path, hosted landing pages, file uploads and serving, billing webhooks and the admin area.

Out of scope: vulnerabilities in third-party services QRForge integrates with (Cloudflare, Resend, Polar, Google) and
problems that only affect a deployment's own configuration. Report those to the provider or fix them in your setup.

Please test only against your own local or self-hosted instance. Don't access other people's data, don't degrade
someone else's service, and give us reasonable time to fix an issue before you publish details.

# How Claude Code behaves differently through session-xray

When you run Claude Code through session-xray, it doesn't behave exactly as
it does when it talks to the Anthropic API directly. This page explains why,
what changes, and what a fix might look like.

## What you see

When you start Claude Code with `ANTHROPIC_BASE_URL` pointing at session-xray,
Claude Code reports lines like these:

```
Managed settings (remote):  not fetched — not available with a custom ANTHROPIC_BASE_URL
Organization policy:        not fetched with a custom ANTHROPIC_BASE_URL
```

## Why it happens

session-xray is a reverse proxy. You point Claude Code at it with
`ANTHROPIC_BASE_URL=http://localhost:8787`, and it forwards requests to
`https://api.anthropic.com` over its own HTTPS connection. Claude Code sends
plain HTTP to the proxy, so session-xray can read the traffic without
decrypting anything.

Claude Code checks whether `ANTHROPIC_BASE_URL` points at an Anthropic host.
`localhost` doesn't count, so Claude Code treats session-xray like any other
custom gateway. It deliberately stops sending your credentials to endpoints
that only Anthropic's API serves, so that a gateway run by someone else can't
collect them. As a result, it skips some calls entirely.

We don't know of a setting that turns this check off.

## What changes

The following list comes from messages in the Claude Code binary (version
2.1.339), not from documentation. It might be incomplete, and it can change
between versions.

- Remote managed settings aren't fetched.
- Organization policy isn't fetched.
- Artifacts can't check organization settings.
- Message Threads is turned off.
- The organization's Claude in Chrome policy isn't read.
- Some uploads are turned off.

Most of these affect only Team and Enterprise accounts. The conversation
traffic itself, which is what session-xray is for, isn't affected: the
requests to `/v1/messages` are the same ones Claude Code sends without the
proxy.

Because these calls are skipped, they also never appear in session-xray's
capture.

## A possible fix: transparent mode

To make Claude Code behave identically, it must believe it's talking to
`api.anthropic.com` directly. That means using `HTTPS_PROXY` instead of
`ANTHROPIC_BASE_URL`:

```sh
HTTPS_PROXY=http://localhost:8787 NODE_EXTRA_CA_CERTS=~/.session-xray/ca.pem claude
```

With `HTTPS_PROXY`, Claude Code opens an encrypted tunnel through the proxy,
so session-xray would have to decrypt the traffic to see it. This requires
the following:

- **A local certificate authority (CA).** session-xray creates a CA, and
  Claude Code trusts it through `NODE_EXTRA_CA_CERTS`. session-xray then
  issues its own certificate for `api.anthropic.com` and decrypts only that
  host's traffic. Traffic to other hosts passes through the tunnel unread.
- **A way to create certificates.** Node's built-in modules can't create
  X.509 certificates, so this needs the `openssl` command or a dependency.
  Either one breaks the project's no-dependencies rule.
- **Careful handling of the CA's private key.** Anyone who steals that key
  can impersonate websites to programs that trust the CA. Restrict the CA
  with X.509 name constraints so that it's only valid for `anthropic.com`
  hosts, and keep the key file readable only by you.

Transparent mode still wouldn't be perfectly identical:

- Claude Code marks some API errors as coming from Anthropic only when the
  connection's certificate was verified without an extra CA in
  `NODE_EXTRA_CA_CERTS`. Through transparent mode, those errors lose that
  mark.
- If Claude Code requires a specific Anthropic certificate (certificate
  pinning), it refuses the decrypted connection, and transparent mode can't
  work at all. We haven't tested this yet.

Transparent mode has one extra benefit: the settings and policy calls would
show up in the capture, which is useful in a teaching tool.

## Status

v0 keeps the `ANTHROPIC_BASE_URL` approach because it's simple and needs no
certificates. Transparent mode is listed as a later, optional feature in
[`ROADMAP.md`](ROADMAP.md). Before planning it, run a short experiment to
confirm that Claude Code accepts the decrypted connection.

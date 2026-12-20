# Security Policy

## Supported Versions

<!-- No version number belongs in this section. A hardcoded minor here has no gate behind it:
     nothing in CI reads it, so it silently rots every release and then reads as an abandoned
     policy to the one auditor it exists for. State the rule instead; the releases page is the
     source of truth. Pinned by tests/security/vulnerability-disclosure.test.ts. -->

Security fixes are released against the **latest published release only**. There is no long-term
support branch and no backport policy: if you are running an older version, the upgrade path to a
fix is the current release.

The releases page is the authority on what that currently is:
<https://github.com/libredb/libredb-studio/releases>

## Reporting a Vulnerability

We take the security of LibreDB Studio seriously. If you believe you have found a security vulnerability, please report it to us as described below.

### How to Report

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, report them privately through GitHub private vulnerability reporting: <https://github.com/libredb/libredb-studio/security/advisories/new>

If you cannot use GitHub, report them via email to:

**Email:** info@sekoya.tech

Reports are handled by SEKOYA GRUP BİLİŞİM VE TEKNOLOJİ LİMİTED ŞİRKETİ, the
maintainer of LibreDB Studio.

### What to Include

When reporting a security vulnerability, please include the following information:

- **Type of issue** (e.g., buffer overflow, SQL injection, cross-site scripting, etc.)
- **Full paths of source file(s) related to the manifestation of the issue**
- **The location of the affected source code** (tag/branch/commit or direct URL)
- **Step-by-step instructions to reproduce the issue**
- **Proof-of-concept or exploit code** (if possible)
- **Impact of the issue**, including how an attacker might exploit the issue

This information will help us triage your report more quickly.

### What to Expect

- **Acknowledgment**: We will acknowledge receipt of your vulnerability report within **48 hours**
- **Initial Assessment**: We will provide an initial assessment within **7 days**
- **Updates**: We will keep you informed of our progress every 7-10 days
- **Resolution**: We will work with you to understand and resolve the issue quickly

A fix ships in a release, a patch release for a critical issue.
Each fixed vulnerability is published as a security advisory in the repository's Security tab.

### Disclosure Policy

- We will coordinate with you to fix the vulnerability before public disclosure
- We will credit you for the discovery (unless you prefer to remain anonymous)
- We will not take legal action against security researchers who:
  - Act in good faith
  - Do not access more data than necessary
  - Do not modify or delete data
  - Do not disrupt our services
  - Report vulnerabilities promptly

If you plan a security audit or a penetration test, contact us in advance at info@sekoya.tech so your testing does not affect other users.

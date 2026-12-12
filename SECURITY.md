# Security

## Report a vulnerability

Please report it privately. Do not open a public issue or pull request.

Go to the [Security tab](https://github.com/elyesghazel/perch/security) and choose **Report a vulnerability**, or open https://github.com/elyesghazel/perch/security/advisories/new. Say what you found, how to reproduce it and which version you used (`perch --version`). Remove tokens and pairing codes from anything you send.

You will get a reply once the report has been read, and a fix is prepared in private before it is announced.

## What is in scope

- Pairing and device tokens: getting access without a valid pairing code, or keeping access after a device is revoked.
- The daemon's web client, API and listener: anything that lets a page or another origin act as a paired device, or reach a listener that should be loopback only.
- Approvals: running an agent step without the person's approval, or an unattended run with more permission than it was set up with.
- Secrets handled by perch: a value from the private secret card ending up in a thread, log or export.
- The desktop app, the installer (`get.sh`) and the published Docker images.

## What is not

- Anything that needs you to already control the machine or account perch runs as. Agents run with your account's access by design: see the [security model](docs/security.md).
- Problems in the agent programs perch runs, or in services you put in front of it. Report those to their authors.
- Missing hardening that has no way to be exploited.

For how perch protects itself, read the [security model](docs/security.md).

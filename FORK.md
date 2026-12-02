# About this fork

This is an **unofficial fork** of the T3 Code source code. It is not affiliated with, endorsed by
or maintained by T3 Tools, Inc. The official project is
[github.com/pingdotgg/t3code](https://github.com/pingdotgg/t3code); see [TRADEMARK.md](./TRADEMARK.md).

The fork tracks upstream `main` and adds operations material for running T3 Code on a small fleet
of Linux hosts:

- [`docs/user/fleet-hosts.md`](./docs/user/fleet-hosts.md): a service user per host, listening only
  on the Tailscale address, pairing without showing the token, and health checks. Written to
  upstream's documentation rules so it can be offered upstream if the maintainers want it.
- [`contrib/checkmk/`](./contrib/checkmk/README.md): a Checkmk local check for T3 Code hosts.
  Fork-only.

The fork does not publish builds, packages or apps.

# Checkmk local check for T3 Code hosts

> Part of an unofficial fork. Not affiliated with, endorsed by or maintained by T3 Tools, Inc.

[`t3code`](./t3code) is a [Checkmk local check](https://docs.checkmk.com/latest/en/localchecks.html)
for Linux hosts that run the T3 Code background service, set up as in
[Run T3 Code on several Linux hosts](../../docs/user/fleet-hosts.md). It finds every user with a
`t3code.service` systemd user unit and reports four services per user:

| Service                  | OK when                                                           | WARN                                                                                                                | CRIT                                                              |
| ------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `t3code_<user>`          | the unit is active, enabled at boot, and the user lingers         | not enabled, lingering off, restart pending, `RESTARTS_WARN` restarts                                               | not active (names `start-limit-hit`), user manager unreachable    |
| `t3code_<user>_endpoint` | `/.well-known/t3/environment` answers with a server version       | slower than `RESPONSE_WARN` seconds                                                                                 | no answer, or the port answers with something that is not T3 Code |
| `t3code_<user>_exposure` | the server listens only on loopback, tailnet or private addresses | all interfaces, a bind that differs from `T3CODE_HOST`, another process on the port, a world-readable `service.env` | a public address                                                  |
| `t3code_<user>_memory`   | memory protection is on                                           | protection off (names the cgroup that grants none) or the memory controller is off                                  | —                                                                 |

Metrics: `restarts`, `uptime`, `response_time` and `mem_used` (the service cgroup's
`memory.current`).

It reads systemd, `/proc`, `/sys` and the server's descriptor endpoint directly. It never starts
the `t3` CLI and never opens the T3 Code database, so it costs a few milliseconds per run on a busy
host. The memory protection walk is the same one `t3 service status` makes
(`apps/server/src/cloud/serviceProtection.ts`), so the two agree.

## Install

On each host, as root:

```sh
install -m 0755 contrib/checkmk/t3code /usr/lib/check_mk_agent/local/t3code
/usr/lib/check_mk_agent/local/t3code      # prints one line per service
```

Then run service discovery for the host in Checkmk. To run it every 5 minutes instead of on every
agent poll, install it as `/usr/lib/check_mk_agent/local/300/t3code`.

From a workstation, for several hosts:

```sh
for host in host-1 host-2 host-3; do
  scp contrib/checkmk/t3code "$host:/tmp/t3code" &&
    ssh "$host" 'sudo install -m 0755 /tmp/t3code /usr/lib/check_mk_agent/local/t3code && rm /tmp/t3code'
done
```

Requirements: Python 3.8 or newer, systemd 248 or newer (for `systemctl --user -M <user>@`), `ss`
from iproute2, and the Checkmk agent running as root.

## Configure

Optional `KEY=VALUE` lines in `/etc/check_mk/t3code.cfg` (`$MK_CONFDIR/t3code.cfg`). Values are
literal; the file is never executed.

| Key                 | Default | Meaning                                                                            |
| ------------------- | ------- | ---------------------------------------------------------------------------------- |
| `USERS`             | auto    | Space-separated service users. A listed user without the unit is reported as CRIT. |
| `WILDCARD_STATE`    | `1`     | State when the server listens on all interfaces. `0` accepts `t3 up --lan`.        |
| `PUBLIC_STATE`      | `2`     | State when it listens on a public address.                                         |
| `UNPROTECTED_STATE` | `1`     | State when memory protection is off or unavailable.                                |
| `RESTARTS_WARN`     | `3`     | Restarts since the unit was loaded before WARN.                                    |
| `RESTARTS_CRIT`     | `10`    | Restarts before CRIT.                                                              |
| `RESPONSE_WARN`     | `1.0`   | Descriptor response time (seconds) before WARN.                                    |
| `RESPONSE_CRIT`     | `3.0`   | Response time before CRIT.                                                         |
| `TIMEOUT`           | `5`     | Seconds to wait for the descriptor endpoint.                                       |

Auto-detection picks every user with UID 1000 or higher whose home holds
`~/.config/systemd/user/t3code.service`.

## Test

```sh
python3 -I -m unittest discover -s contrib/checkmk
```

The tests replace every read of the machine with a fake host, so they need neither root, systemd
nor a running server.

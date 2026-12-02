# Run T3 Code on several Linux hosts

Run a T3 Code server on each of a few always-on Linux machines (cloud VMs, a home lab) and drive all of them from one desktop app. Each host runs the [background service](./background-service.md) under a user of its own, listens only on its [Tailscale](https://tailscale.com) address, and is paired with the desktop app once.

Every step ends with a check. Run it before you move on, and run it from outside the thing it checks when you can: a port is closed when another machine cannot reach it, not when a config file says so.

## Before you start

- Tailscale on every host and on the computer that runs the desktop app, all in one tailnet.
- An account with `sudo` on each host, for the one-time setup.
- The provider CLIs you want to use, installed on each host ([Install T3 Code](./install.md)).

## 1. Create a service user

Agents run with the permissions of the user that runs T3 Code, and that user's home holds the T3 Code database and the provider sign-ins. Give T3 Code a user of its own on each host:

```sh
sudo adduser --disabled-password --gecos "" agents
sudo loginctl enable-linger agents
```

Lingering starts the user's services at boot and keeps them running after you log out. Never run T3 Code as root.

**Check:** `loginctl show-user agents --property=Linger` prints `Linger=yes`.

## 2. Install T3 Code and sign in providers

Switch to the service user and run everything below as that user:

```sh
sudo -iu agents
curl -fsSL https://t3.codes/install.sh | sh
exit
sudo -iu agents   # a new login shell puts ~/.local/bin on PATH
```

Sign in each provider CLI as this user, on this host (for example `claude auth login` or `codex login`). Sign in on every host instead of copying sign-in files between machines or users.

**Check:** as the service user, `t3 --version` and each provider CLI's `--version` print a version.

## 3. Listen on the Tailscale address only

Put the host's Tailscale address in `service.env`, then install the service:

```sh
mkdir -p ~/.t3
printf 'T3CODE_HOST=%s\nT3CODE_PORT=3773\n' "$(tailscale ip -4)" > ~/.t3/service.env
chmod 600 ~/.t3/service.env
t3 service install
```

`T3CODE_HOST` overrides LAN access, so the server listens on that one address and nothing listens on the host's public or LAN interfaces. A host keeps its Tailscale address while it stays in the tailnet. If the service is already installed, run `t3 service restart` instead of `t3 service install`.

**Check:** on the host, `ss -ltn 'sport = :3773'` lists the Tailscale address and nothing else. From a machine outside the tailnet, the host's public address must not answer:

```sh
nc -vz -w 5 203.0.113.7 3773   # the host's public IP: must time out or be refused
```

From a machine in the tailnet, the server answers with its version:

```sh
curl -s http://100.101.102.103:3773/.well-known/t3/environment
```

### Start the service before Tailscale is up

At boot the service can start before Tailscale has given the host its address. The server cannot listen on an address the host does not have yet, and after a few quick retries the service stays stopped until someone restarts it. Let the server listen on the address before it exists (run this from your admin account):

```sh
echo 'net.ipv4.ip_nonlocal_bind = 1' | sudo tee /etc/sysctl.d/60-t3code-nonlocal-bind.conf
sudo sysctl --system
```

**Check:** after a reboot, `t3 service status` shows the service running and lists no problems.

## 4. Protect the server under memory pressure

Busy agents can run a host out of memory. Once per host, as the service user:

```sh
t3 service protect
t3 service restart
```

`t3 service protect` asks for `sudo`, so the service user needs sudo rights while you run it. The restart stops running agent turns.

**Check:** `t3 service status` shows `Memory protection: on`.

## 5. Pair each host with the desktop app

On the computer with the desktop app, mint a one-time link on the host and hand its App link straight to the app. The token never appears on screen or in your terminal history:

```sh
open "$(ssh agents@host-1 '~/.local/bin/t3 pair --ttl 10m --label laptop' | sed -n 's/^App link: //p')"
```

The `t3code://pair` link opens in the desktop app, which adds the host and pairs with it. On Linux, use `xdg-open` instead of `open`. If you sign in to the host with an admin account, run `sudo -iu agents t3 pair --ttl 10m --label laptop` there instead. Treat a pairing link like a password: never paste it into a chat, an issue or a log.

**Check:** the host appears in **Settings → Environments**, and on the host `t3 auth pairing list` prints `No active pairing credentials.` A link that was never used stays on that list until it expires. Revoke it with `t3 auth pairing revoke <id>`. `t3 auth session list` shows the clients paired with the host, and `t3 auth session revoke <id>` removes one.

## 6. Keep the hosts healthy

- **Update** each host with `t3 update --yes`. The restart stops running agent turns, so update a host while it is idle.
- **Watch** `t3 service status`, which names each problem and its fix ([troubleshooting](./background-service.md#troubleshooting)). For a monitoring tool, `/.well-known/t3/environment` on the host's address answers without signing in and reports the server's version, and `t3 status --json` prints the service and access settings.
- **Review access** now and then with `t3 auth pairing list` and `t3 auth session list` on each host.

"""Tests for the t3code Checkmk local check. Run: python3 -I -m unittest discover -s contrib/checkmk"""

import importlib.machinery
import importlib.util
import os
import pwd
import sys
import unittest

_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "t3code")
_LOADER = importlib.machinery.SourceFileLoader("t3code_check", _PATH)
_SPEC = importlib.util.spec_from_loader("t3code_check", _LOADER)
check = importlib.util.module_from_spec(_SPEC)
sys.modules["t3code_check"] = check  # dataclasses look their module up here
_LOADER.exec_module(check)

HOME = "/home/agents"
UNIT_PATH = HOME + "/.config/systemd/user/t3code.service"
CGROUP = "/user.slice/user-1001.slice/user@1001.service/app.slice/t3code.service"
TAILNET_IP = "100.101.102.103"
DESCRIPTOR = b'{"serverVersion":"0.1.13","orchestrationProtocolVersion":2,"databaseMigration":119,"label":"x"}'


def passwd(name, uid, home):
    return pwd.struct_passwd((name, "x", uid, uid, "", home, "/bin/bash"))


class FakeHost(check.Host):
    cgroup_root = "/cg"
    linger_dir = "/linger"

    def __init__(self):
        self.files = {
            UNIT_PATH: "[Service]\nEnvironment=T3CODE_HOME=/home/agents/.t3\nExecStart=/x/t3 __service-launcher\n",
            HOME + "/.t3/service.env": f"T3CODE_HOST={TAILNET_IP}\nT3CODE_PORT=3773\n",
            "/linger/agents": "",
            "/cg/cgroup.controllers": "cpuset cpu io memory pids\n",
            "/cg/user.slice/memory.low": "2147483648\n",
            "/cg/user.slice/user-1001.slice/memory.low": "2147483648\n",
            "/cg/user.slice/user-1001.slice/user@1001.service/memory.low": "0\n",
            "/cg/user.slice/user-1001.slice/user@1001.service/memory.min": "268435456\n",
            "/cg/user.slice/user-1001.slice/user@1001.service/app.slice/memory.low": "1610612736\n",
            "/cg" + CGROUP + "/memory.low": "1610612736\n",
            "/cg" + CGROUP + "/memory.current": "524288000\n",
            "/proc/4242/oom_score_adj": "100\n",
            "/proc/uptime": "7200.00 100.00\n",
        }
        self.modes = {HOME + "/.t3/service.env": 0o100600}
        self.show = {
            "LoadState": "loaded",
            "ActiveState": "active",
            "SubState": "running",
            "Result": "success",
            "UnitFileState": "enabled",
            "NRestarts": "0",
            "MainPID": "4242",
            "ControlGroup": CGROUP,
            "ActiveEnterTimestampMonotonic": str(3600 * 1_000_000),
        }
        self.show_code = 0
        self.ss = f"LISTEN 0 511 {TAILNET_IP}:3773 0.0.0.0:* users:((\"t3\",pid=4243,fd=21))\n"
        self.pids = {4242, 4243}
        self.http = (DESCRIPTOR, 0.012)
        self.passwd = [passwd("root", 0, "/root"), passwd("agents", 1001, HOME), passwd("dev", 1002, "/home/dev")]
        self.requested_urls = []

    def users(self):
        return self.passwd

    def read(self, path):
        return self.files.get(path)

    def mode(self, path):
        return self.modes.get(path)

    def exists(self, path):
        return path in self.files

    def run(self, argv, timeout=10):
        if argv[0] == "systemctl":
            if self.show_code != 0:
                return self.show_code, "", "Failed to connect to bus: No medium found\n"
            return 0, "".join(f"{key}={value}\n" for key, value in self.show.items()), ""
        if argv[0] == "ss":
            return 0, self.ss, ""
        raise AssertionError(argv)

    def http_get(self, url, timeout):
        self.requested_urls.append(url)
        if isinstance(self.http, Exception):
            raise self.http
        return self.http

    def pids_in(self, cgroup_dir):
        return set(self.pids)


def run_check(host, config_text=""):
    if config_text:
        host.files["/etc/check_mk/t3code.cfg"] = config_text
    lines = []
    check.main(host, {}, lines.append)
    return {line.split(" ", 2)[1]: line for line in lines}


def state(line):
    return int(line.split(" ", 1)[0])


class HealthyHost(unittest.TestCase):
    def test_reports_four_ok_services_for_the_detected_user_only(self):
        host = FakeHost()
        results = run_check(host)
        self.assertEqual(
            sorted(results),
            ["t3code_agents", "t3code_agents_endpoint", "t3code_agents_exposure", "t3code_agents_memory"],
        )
        for line in results.values():
            self.assertEqual(state(line), 0, line)
        self.assertIn("running for 1h 0m", results["t3code_agents"])
        self.assertIn("t3@0.1.13, protocol 2, database 119", results["t3code_agents_endpoint"])
        self.assertIn("(tailnet)", results["t3code_agents_exposure"])
        self.assertIn("memory protection on; using 500.0 MiB; OOM score 100", results["t3code_agents_memory"])
        self.assertEqual(host.requested_urls, [f"http://{TAILNET_IP}:3773/.well-known/t3/environment"])

    def test_metrics_follow_the_checkmk_local_check_format(self):
        results = run_check(FakeHost())
        self.assertEqual(results["t3code_agents"].split(" ")[2], "restarts=0;3;10;0|uptime=3600")
        self.assertTrue(results["t3code_agents_endpoint"].split(" ")[2].startswith("response_time=0.0120;1.0;3.0;0"))


class ServiceState(unittest.TestCase):
    def test_a_unit_that_hit_the_start_limit_is_critical_with_the_cause(self):
        host = FakeHost()
        host.show.update(ActiveState="failed", SubState="failed", Result="start-limit-hit")
        line = run_check(host)["t3code_agents"]
        self.assertEqual(state(line), 2)
        self.assertIn("failed (failed, result start-limit-hit)", line)
        self.assertIn("bound address missing at boot", line)

    def test_lingering_off_and_disabled_unit_warn(self):
        host = FakeHost()
        del host.files["/linger/agents"]
        host.show["UnitFileState"] = "disabled"
        line = run_check(host)["t3code_agents"]
        self.assertEqual(state(line), 1)
        self.assertIn("lingering off", line)
        self.assertIn("not enabled at boot (disabled)", line)
        self.assertIn("sudo loginctl enable-linger agents", line)

    def test_restart_thresholds_and_pending_restart(self):
        host = FakeHost()
        host.show["NRestarts"] = "4"
        self.assertEqual(state(run_check(host)["t3code_agents"]), 1)
        host.show["NRestarts"] = "12"
        self.assertEqual(state(run_check(host)["t3code_agents"]), 2)
        host.show["NRestarts"] = "0"
        host.files[HOME + "/.t3/runtime/.restart-pending"] = "0.1.14"
        line = run_check(host)["t3code_agents"]
        self.assertEqual(state(line), 1)
        self.assertIn("restart pending", line)

    def test_unreachable_user_manager_is_critical(self):
        host = FakeHost()
        host.show_code = 1
        line = run_check(host)["t3code_agents"]
        self.assertEqual(state(line), 2)
        self.assertIn("Failed to connect to bus", line)

    def test_a_configured_user_without_the_unit_is_reported(self):
        host = FakeHost()
        host.show["LoadState"] = "not-found"
        results = run_check(host, "USERS=dev\n")
        self.assertIn("t3code_dev", results)
        self.assertEqual(state(results["t3code_dev"]), 2)
        self.assertIn("not installed", results["t3code_dev"])


class Endpoint(unittest.TestCase):
    def test_no_answer_is_critical(self):
        host = FakeHost()
        host.http = OSError("Connection refused")
        line = run_check(host)["t3code_agents_endpoint"]
        self.assertEqual(state(line), 2)
        self.assertIn("Connection refused", line)

    def test_something_else_on_the_port_is_not_a_t3_server(self):
        host = FakeHost()
        host.http = (b"<html>hello</html>", 0.01)
        line = run_check(host)["t3code_agents_endpoint"]
        self.assertEqual(state(line), 2)

    def test_slow_answers_warn(self):
        host = FakeHost()
        host.http = (DESCRIPTOR, 1.5)
        self.assertEqual(state(run_check(host)["t3code_agents_endpoint"]), 1)

    def test_a_wildcard_bind_is_probed_on_loopback(self):
        host = FakeHost()
        host.files[HOME + "/.t3/service.env"] = "T3CODE_LAN=true\n"
        host.ss = 'LISTEN 0 511 0.0.0.0:3773 0.0.0.0:* users:(("t3",pid=4243,fd=21))\n'
        run_check(host)
        self.assertEqual(host.requested_urls, ["http://127.0.0.1:3773/.well-known/t3/environment"])


class Exposure(unittest.TestCase):
    def exposure(self, host, config_text=""):
        return run_check(host, config_text)["t3code_agents_exposure"]

    def test_all_interfaces_warns_and_can_be_accepted(self):
        host = FakeHost()
        host.files[HOME + "/.t3/service.env"] = ""
        host.ss = 'LISTEN 0 511 *:3773 *:* users:(("t3",pid=4243,fd=21))\n'
        line = self.exposure(host)
        self.assertEqual(state(line), 1)
        self.assertIn("(all interfaces)", line)
        self.assertEqual(state(self.exposure(host, "WILDCARD_STATE=0\n")), 0)

    def test_a_public_address_is_critical(self):
        host = FakeHost()
        host.files[HOME + "/.t3/service.env"] = "T3CODE_HOST=8.8.8.8\n"
        host.ss = 'LISTEN 0 511 8.8.8.8:3773 0.0.0.0:* users:(("t3",pid=4243,fd=21))\n'
        line = self.exposure(host)
        self.assertEqual(state(line), 2)
        self.assertIn("(public)", line)
        self.assertIn("Tailscale address", line)

    def test_listener_not_matching_t3code_host_warns(self):
        host = FakeHost()
        host.ss = 'LISTEN 0 511 127.0.0.1:3773 0.0.0.0:* users:(("t3",pid=4243,fd=21))\n'
        line = self.exposure(host)
        self.assertEqual(state(line), 1)
        self.assertIn(f"T3CODE_HOST is {TAILNET_IP}", line)

    def test_another_process_on_the_port_warns(self):
        host = FakeHost()
        host.ss += 'LISTEN 0 4096 127.0.0.1:3773 0.0.0.0:* users:(("nginx",pid=99,fd=6))\n'
        line = self.exposure(host)
        self.assertEqual(state(line), 1)
        self.assertIn("also held by another process (127.0.0.1:3773)", line)

    def test_world_readable_service_env_warns(self):
        host = FakeHost()
        host.modes[HOME + "/.t3/service.env"] = 0o100644
        line = self.exposure(host)
        self.assertEqual(state(line), 1)
        self.assertIn("chmod 600 /home/agents/.t3/service.env", line)

    def test_not_listening(self):
        host = FakeHost()
        host.ss = ""
        self.assertIn("not listening on port 3773", self.exposure(host))


class Memory(unittest.TestCase):
    def test_off_names_the_first_level_without_protection(self):
        host = FakeHost()
        host.files["/cg/user.slice/memory.low"] = "0\n"
        line = run_check(host)["t3code_agents_memory"]
        self.assertEqual(state(line), 1)
        self.assertIn("memory protection off: user.slice grants none", line)
        self.assertIn("t3 service protect", line)

    def test_controller_unavailable_warns(self):
        host = FakeHost()
        host.files["/cg/cgroup.controllers"] = "cpu io pids\n"
        self.assertIn("unavailable", run_check(host)["t3code_agents_memory"])

    def test_state_is_configurable(self):
        host = FakeHost()
        host.files["/cg/user.slice/memory.low"] = "0\n"
        self.assertEqual(state(run_check(host, "UNPROTECTED_STATE=2\n")["t3code_agents_memory"]), 2)


class Parsing(unittest.TestCase):
    def test_classify(self):
        cases = {
            "127.0.0.1": "loopback",
            "::1": "loopback",
            "100.101.102.103": "tailnet",
            "fd7a:115c:a1e0::1": "tailnet",
            "192.168.1.20": "private",
            "10.0.0.5": "private",
            "fe80::1": "private",
            "0.0.0.0": "all interfaces",
            "::": "all interfaces",
            "*": "all interfaces",
            "8.8.8.8": "public",
            "2606:4700:4700::1111": "public",
        }
        for host, kind in cases.items():
            self.assertEqual(check.classify(host), kind, host)

    def test_parse_ss_handles_ipv6_and_interface_suffixes(self):
        listeners = check.parse_ss(
            'LISTEN 0 511 [fd7a:115c:a1e0::5]:3773 [::]:* users:(("t3",pid=7,fd=3))\n'
            'LISTEN 0 511 100.64.0.9%tailscale0:3773 0.0.0.0:* users:(("t3",pid=8,fd=3))\n'
        )
        self.assertEqual([(l.host, l.port, l.pids) for l in listeners], [("fd7a:115c:a1e0::5", 3773, {7}), ("100.64.0.9", 3773, {8})])
        self.assertEqual(check.descriptor_url("fd7a:115c:a1e0::5", 3773), "http://[fd7a:115c:a1e0::5]:3773/.well-known/t3/environment")

    def test_parse_kv_keeps_values_literal(self):
        self.assertEqual(
            check.parse_kv('# comment\nT3CODE_HOST="100.1.2.3"\nA=b=c\n\nNOEQUALS\n'),
            {"T3CODE_HOST": "100.1.2.3", "A": "b=c"},
        )

    def test_unit_t3_home_falls_back_to_the_default(self):
        self.assertEqual(check.unit_t3_home("", "/home/x"), "/home/x/.t3")
        self.assertEqual(check.unit_t3_home("Environment=T3CODE_HOME=/srv/t3\n", "/home/x"), "/srv/t3")

    def test_output_is_one_line_with_escaped_details(self):
        result = check.Result(1, "t3code_a", "two\nlines", ["m=1"], ["detail one", "detail\ttwo"])
        self.assertEqual(result.line(), "1 t3code_a m=1 two lines\\ndetail one\\ndetail two")


if __name__ == "__main__":
    unittest.main()

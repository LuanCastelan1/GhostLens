import importlib.util
import os
import sys
import threading
import time
import types
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def load_gateway_module():
    os.environ.setdefault("GHOSTPHONE_VIEWER_ORIGIN", "https://android-hd.ghostlens.cloud")
    os.environ.setdefault("GHOSTPHONE_VIEWER_SECRET", "x" * 32)
    os.environ.setdefault("GHOSTPHONE_NODE_ID", "hetzner-hel1-1")

    # Stub worker import so gateway loads offline without Docker/ADB.
    dummy_worker = types.ModuleType("worker")
    sys.modules["worker"] = dummy_worker
    spec = importlib.util.spec_from_file_location("gw_mod", ROOT / "cloud" / "ghostphone-hd-gateway.py")
    # Provide dummy spec loader for ghostphone-cloud-worker.py if needed by importlib
    worker_spec = importlib.util.spec_from_file_location("worker", ROOT / "cloud" / "ghostphone-cloud-worker.py")
    if worker_spec:
        pass
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def load_client_module():
    spec = importlib.util.spec_from_file_location("gt_client", ROOT / "tools" / "ghosttunnel-4g-client.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class GhostTunnelSecurityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.gw = load_gateway_module()
        cls.client = load_client_module()

    def test_ticket_jti_anti_replay(self):
        entry = {"jti": "jti-unique-1", "exp": time.time() + 60}
        self.assertTrue(self.gw._consume_ticket_jti(entry))
        self.assertFalse(self.gw._consume_ticket_jti(entry))
        self.assertFalse(self.gw._consume_ticket_jti({"exp": time.time() + 60}))

    def test_tunnel_auth_requires_matching_secret(self):
        tid = "tid-test-1"
        self.gw.TUNNELS[tid] = {"alive": True, "secret": "secret-abc"}
        try:
            fake = types.SimpleNamespace(headers={"X-Tunnel-Auth": "wrong"})
            t, err = self.gw.Handler._tunnel_auth(fake, tid)
            self.assertIsNone(t)
            self.assertEqual(err[0], 401)

            good = types.SimpleNamespace(headers={"X-Tunnel-Auth": "secret-abc"})
            t2, err2 = self.gw.Handler._tunnel_auth(good, tid)
            self.assertIsNone(err2)
            self.assertEqual(t2["secret"], "secret-abc")
        finally:
            self.gw.TUNNELS.pop(tid, None)

    def test_client_multi_session_isolation_and_account_reset(self):
        p1 = "11111111-1111-4111-8111-111111111111"
        p2 = "22222222-2222-4222-8222-222222222222"
        with self.client.SESSIONS_LOCK:
            self.client.SESSIONS.clear()
            self.client.SESSIONS[p1] = {
                "persona": p1, "persona_name": "P1", "account_id": "acc-A",
                "state": "connected", "ok": True, "mobile_4g": True,
                "tunnel_connected": True, "android_verified": True,
                "isp": "Vivo", "ip_masked": "177.***.***.1", "city": "SP",
                "error": "", "updated_at": time.time(),
                "stop_event": threading.Event(), "local_conns": {},
            }
            self.client.SESSIONS[p2] = {
                "persona": p2, "persona_name": "P2", "account_id": "acc-A",
                "state": "connected", "ok": True, "mobile_4g": True,
                "tunnel_connected": True, "android_verified": True,
                "isp": "Vivo", "ip_masked": "177.***.***.1", "city": "SP",
                "error": "", "updated_at": time.time(),
                "stop_event": threading.Event(), "local_conns": {},
            }
            # Stopping P1 must leave P2 connected.
            self.client._stop_session_locked(p1, "Queda individual")
            self.assertFalse(self.client.SESSIONS[p1]["tunnel_connected"])
            self.assertTrue(self.client.SESSIONS[p2]["tunnel_connected"])
            self.assertTrue(self.client.SESSIONS[p2]["ok"])

            # Account switch to acc-B must stop acc-A sessions.
            for pid, sess in list(self.client.SESSIONS.items()):
                if sess.get("account_id") != "acc-B":
                    self.client._stop_session_locked(pid, "Troca de conta")
                    self.client.SESSIONS.pop(pid, None)
            self.assertEqual(len(self.client.SESSIONS), 0)

    def test_client_ip_masking_and_cors_allowlist(self):
        self.assertEqual(self.client.mask_ip("177.22.33.44"), "177.***.***.44")
        self.assertEqual(self.client.mask_ip("2804:14d:1234::1"), "2804:***:1")
        self.assertIn("https://www.ghostlens.cloud", self.client.ALLOWED_ORIGINS)
        self.assertNotIn("*", self.client.ALLOWED_ORIGINS)


if __name__ == "__main__":
    unittest.main()

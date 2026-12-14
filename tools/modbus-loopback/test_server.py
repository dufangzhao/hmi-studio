"""Network, control and fault-recovery tests for the loopback server."""

from __future__ import annotations

import json
import os
import queue
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import server  # noqa: E402

HOST = server.HOST


def next_log(prefix: str = ".test-log") -> Path:
    # The harness or CLI test removes only its own file, including in parallel runs.
    return Path(tempfile.gettempdir()) / f"{prefix}-{os.getpid()}-{time.time_ns()}.jsonl"


def read_exact(connection: socket.socket, size: int) -> bytes:
    data = bytearray()
    while len(data) < size:
        chunk = connection.recv(size - len(data))
        if not chunk:
            raise ConnectionError("connection closed")
        data.extend(chunk)
    return bytes(data)


def transact(connection: socket.socket, transaction: int, unit: int, pdu: bytes):
    connection.sendall(server.mbap_frame(transaction, unit, pdu))
    header = read_exact(connection, 7)
    tid, protocol, length, response_unit = struct.unpack(">HHHB", header)
    body = read_exact(connection, length - 1)
    return tid, protocol, response_unit, body


def read_pdu(function: int, start: int, quantity: int) -> bytes:
    return struct.pack(">BHH", function, start, quantity)


class Harness:
    def __init__(self, profile: str = "bench-1"):
        self.log_path = next_log()
        self.server = server.LoopbackServer(
            profile, port=0, log_path=self.log_path, quiet=True,
        )
        try:
            self.port = self.server.start()
        except Exception:
            self.log_path.unlink(missing_ok=True)
            raise

    def connect(self, timeout: float = 2.0) -> socket.socket:
        return socket.create_connection((HOST, self.port), timeout=timeout)

    def records(self) -> list[dict]:
        text = self.log_path.read_text(encoding="utf-8")
        return [json.loads(line) for line in text.splitlines() if line.strip()]

    def close(self) -> None:
        self.server.stop()
        self.log_path.unlink(missing_ok=True)


class NetworkTests(unittest.TestCase):
    def setUp(self):
        self.harness = Harness("bench-1")
        self.addCleanup(self.harness.close)

    def test_exact_baseline_and_request_log(self):
        with self.harness.connect() as connection:
            tid, protocol, unit, pdu = transact(connection, 7, 1, read_pdu(4, 32768, 2))
        self.assertEqual(tid, 7)
        self.assertEqual(protocol, 0)
        self.assertEqual(unit, 1)
        self.assertEqual(pdu, bytes.fromhex("04 04 41 C8 00 00"))

        request = [item for item in self.harness.records() if item["event"] == "request"][-1]
        self.assertEqual(request["function"], 4)
        self.assertEqual(request["unit"], 1)
        self.assertEqual(request["area"], "inputRegister")
        self.assertEqual(request["start"], 32768)
        self.assertEqual(request["quantity"], 2)
        self.assertEqual(request["result"], "ok")
        self.assertEqual(request["dataHex"], "41 c8 00 00")
        self.assertTrue(request["peer"].startswith("127.0.0.1:"))

    def test_binds_loopback_only(self):
        address = self.harness.server._listener.getsockname()
        self.assertEqual(address[0], "127.0.0.1")
        self.assertGreater(address[1], 0)

    def test_fragmented_request_and_transaction_echo(self):
        with self.harness.connect() as connection:
            frame = server.mbap_frame(0xFFFF, 1, read_pdu(4, 32768, 2))
            connection.sendall(frame[:4])
            time.sleep(0.05)
            connection.sendall(frame[4:])
            header = read_exact(connection, 7)
            tid, protocol, length, unit = struct.unpack(">HHHB", header)
            body = read_exact(connection, length - 1)
        self.assertEqual((tid, protocol, unit), (0xFFFF, 0, 1))
        self.assertEqual(body, bytes.fromhex("04 04 41 C8 00 00"))

    def test_partial_request_then_close_does_not_break_server(self):
        connection = self.harness.connect()
        connection.sendall(b"\x00\x01\x02")
        connection.close()
        time.sleep(0.05)
        with self.harness.connect() as recovered:
            self.assertEqual(transact(recovered, 1, 1, read_pdu(4, 32770, 1))[3],
                             bytes.fromhex("04 02 05 DC"))

    def test_control_changes_every_signal(self):
        server_api = self.harness.server
        self.assertTrue(server_api.execute("temp 90")["ok"])
        self.assertTrue(server_api.execute("run on")["ok"])
        self.assertTrue(server_api.execute("speed 1800")["ok"])
        self.assertTrue(server_api.execute("count 42")["ok"])
        self.assertTrue(server_api.execute("ready off")["ok"])
        self.assertTrue(server_api.execute("scaled 700")["ok"])

        with self.harness.connect() as connection:
            self.assertEqual(transact(connection, 1, 1, read_pdu(4, 32768, 2))[3],
                             bytes.fromhex("04 04 42 B4 00 00"))
            self.assertEqual(transact(connection, 2, 1, read_pdu(2, 32768, 1))[3],
                             bytes.fromhex("02 01 01"))
            self.assertEqual(transact(connection, 3, 1, read_pdu(4, 32770, 1))[3],
                             bytes.fromhex("04 02 07 08"))
            self.assertEqual(transact(connection, 4, 1, read_pdu(4, 32771, 2))[3],
                             bytes.fromhex("04 04 00 00 00 2A"))
            self.assertEqual(transact(connection, 5, 1, read_pdu(1, 32768, 1))[3],
                             bytes.fromhex("01 01 00"))
            self.assertEqual(transact(connection, 6, 1, read_pdu(3, 32768, 1))[3],
                             bytes.fromhex("03 02 02 BC"))

        status = server_api.execute("status")
        self.assertEqual(status["temperature"], 90.0)
        self.assertTrue(status["run"])
        self.assertEqual(status["speed"], 1800)
        self.assertEqual(status["count"], 42)
        self.assertFalse(status["ready"])
        self.assertEqual(status["scaledRaw"], 700)

    def test_write_is_rejected_and_never_changes_state(self):
        with self.harness.connect() as connection:
            tid, protocol, unit, pdu = transact(
                connection, 9, 1, struct.pack(">BHH", 6, 32768, 999),
            )
            self.assertEqual((tid, protocol, unit), (9, 0, 1))
            self.assertEqual(pdu, bytes.fromhex("86 01"))
            self.assertEqual(transact(connection, 10, 1, read_pdu(3, 32768, 1))[3],
                             bytes.fromhex("03 02 02 70"))
        request = [item for item in self.harness.records()
                   if item["event"] == "request" and item["function"] == 6][-1]
        self.assertTrue(request["write"])
        self.assertFalse(request["executed"])
        self.assertEqual(request["result"], "exception_01")

    def test_control_ack_and_ready_log_are_deterministic(self):
        result = self.harness.server.execute("temp 90")
        self.assertTrue(result["ok"])
        self.assertIn("seq", result)
        self.assertEqual(result["state"], "serving")
        self.assertEqual(result["effective"], "next_request")
        ready = self.harness.records()[0]
        self.assertEqual(ready["event"], "ready")
        self.assertEqual(ready["host"], "127.0.0.1")
        self.assertEqual(ready["unit"], 1)
        self.assertEqual(ready["port"], self.harness.port)
        control = [item for item in self.harness.records() if item["event"] == "control"][-1]
        self.assertEqual(control["action"], "temp")
        self.assertEqual(control["readback"], 90.0)
        self.assertEqual(control["state"], "serving")

    def test_invalid_values_are_rejected_without_state_change(self):
        for command in ("temp 24", "temp 91", "speed 65536", "count -1",
                        "scaled 70000", "run maybe"):
            with self.subTest(command=command):
                self.assertFalse(self.harness.server.execute(command)["ok"])
        snapshot = self.harness.server.device.snapshot()
        self.assertEqual(snapshot["temperature"], 25.0)
        self.assertEqual(snapshot["speed"], 1500)
        self.assertEqual(snapshot["count"], 123456)
        self.assertEqual(snapshot["scaledRaw"], 624)
        self.assertFalse(snapshot["run"])

    def test_profile_specific_commands_are_rejected(self):
        self.assertFalse(self.harness.server.execute("ref 1600")["ok"])
        self.assertEqual(self.harness.server.device.snapshot()["speed"], 1500)

    def test_help_status_and_quit(self):
        help_result = self.harness.server.execute("help")
        self.assertTrue(help_result["ok"])
        self.assertIn("temp", help_result["message"])
        status = self.harness.server.execute("status")
        self.assertEqual(status["action"], "status")
        self.assertEqual(status["profile"], "bench-1")
        quit_result = self.harness.server.execute("quit")
        self.assertTrue(quit_result["quit"])


class FaultRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.harness = Harness("bench-1")
        self.addCleanup(self.harness.close)

    def test_no_response_then_resume_on_same_connection(self):
        self.harness.server.execute("temp 90")
        self.harness.server.execute("no-response")
        with self.harness.connect() as connection:
            connection.settimeout(0.8)
            connection.sendall(server.mbap_frame(1, 1, read_pdu(4, 32768, 2)))
            with self.assertRaises(socket.timeout):
                connection.recv(1)

            self.harness.server.execute("resume")
            connection.settimeout(2.0)
            tid, protocol, unit, pdu = transact(connection, 2, 1, read_pdu(4, 32768, 2))
            self.assertEqual((tid, protocol, unit), (2, 0, 1))
            self.assertEqual(pdu, bytes.fromhex("04 04 42 B4 00 00"))

        discarded = [item for item in self.harness.records()
                     if item["event"] == "request" and item["result"] == "no_response"]
        self.assertEqual(len(discarded), 1)
        self.assertEqual(discarded[0]["start"], 32768)
        self.assertEqual(discarded[0]["quantity"], 2)

    def test_disconnect_closes_connections_and_refuses_then_resume(self):
        connection = self.harness.connect()
        self.addCleanup(connection.close)
        result = self.harness.server.execute("disconnect")
        self.assertTrue(result["ok"])
        self.assertEqual(result["state"], "paused")
        self.assertFalse(result["listening"])
        self.assertEqual(result["effective"], "now")
        connection.settimeout(1.0)
        try:
            self.assertEqual(connection.recv(1), b"")
        except OSError:
            pass

        with self.assertRaises(OSError):
            socket.create_connection((HOST, self.harness.port), timeout=0.5)

        self.assertTrue(self.harness.server.execute("resume")["ok"])
        with self.harness.connect() as recovered:
            self.assertEqual(transact(recovered, 3, 1, read_pdu(4, 32768, 2))[3],
                             bytes.fromhex("04 04 41 C8 00 00"))

    def test_freeze_keeps_connection_open_but_silent(self):
        with self.harness.connect() as connection:
            self.harness.server.execute("no-response")
            self.assertEqual(self.harness.server.state, "frozen")
            connection.settimeout(0.6)
            connection.sendall(server.mbap_frame(1, 1, read_pdu(4, 32770, 1)))
            with self.assertRaises(socket.timeout):
                connection.recv(1)
            self.harness.server.execute("resume")
            self.assertEqual(transact(connection, 2, 1, read_pdu(4, 32770, 1))[3],
                             bytes.fromhex("04 02 05 DC"))


class TwoProfileTests(unittest.TestCase):
    def test_profiles_are_independent(self):
        bench1 = Harness("bench-1")
        self.addCleanup(bench1.close)
        bench2 = Harness("bench-2")
        self.addCleanup(bench2.close)

        with bench1.connect() as connection:
            self.assertEqual(transact(connection, 1, 1, read_pdu(4, 32770, 1))[3],
                             bytes.fromhex("04 02 05 DC"))
        with bench2.connect() as connection:
            self.assertEqual(transact(connection, 1, 1, read_pdu(4, 32770, 1))[3],
                             bytes.fromhex("04 02 05 AA"))

        self.assertTrue(bench2.server.execute("ref 1600")["ok"])
        with bench2.connect() as connection:
            self.assertEqual(transact(connection, 2, 1, read_pdu(4, 32770, 1))[3],
                             bytes.fromhex("04 02 06 40"))
        with bench1.connect() as connection:
            self.assertEqual(transact(connection, 2, 1, read_pdu(4, 32770, 1))[3],
                             bytes.fromhex("04 02 05 DC"))

        self.assertTrue(bench1.server.execute("speed 1800")["ok"])
        with bench2.connect() as connection:
            self.assertEqual(transact(connection, 3, 1, read_pdu(4, 32770, 1))[3],
                             bytes.fromhex("04 02 06 40"))

        self.assertFalse(bench2.server.execute("temp 90")["ok"])


class CliTests(unittest.TestCase):
    def test_help_lists_options(self):
        result = subprocess.run(
            [sys.executable, "-B", str(Path(server.__file__)), "--help"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=10,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        for option in ("--profile", "--port", "--log"):
            self.assertIn(option, result.stdout)

    def test_invalid_port_is_rejected(self):
        result = subprocess.run(
            [sys.executable, "-B", str(Path(server.__file__)), "--port", "70000"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=10,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("port", result.stderr.lower())

    def test_cli_ready_status_and_quit(self):
        log_path = next_log(".test-cli")
        self.addCleanup(log_path.unlink, True)
        process = subprocess.Popen(
            [sys.executable, "-B", str(Path(server.__file__)),
             "--profile", "bench-1", "--port", "0", "--log", str(log_path)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", errors="replace", bufsize=1,
        )
        self.addCleanup(self._stop_process, process)
        lines: queue.Queue = queue.Queue()

        def read_lines():
            try:
                for line in process.stdout:
                    lines.put(line)
            finally:
                lines.put(None)

        threading.Thread(target=read_lines, daemon=True).start()
        ready = self._wait_for(lines, "[READY]")
        self.assertIn("profile=bench-1", ready)
        self.assertIn("host=127.0.0.1", ready)

        process.stdin.write("status\n")
        process.stdin.flush()
        status = self._wait_for(lines, "[CTRL]")
        self.assertIn("action=status", status)
        self.assertIn("temperature=25.0", status)

        process.stdin.write("quit\n")
        process.stdin.flush()
        self.assertEqual(process.wait(timeout=10), 0)

        records = [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(records[0]["event"], "ready")
        self.assertTrue(any(item["event"] == "control" and item["action"] == "status"
                            for item in records))
        self.assertEqual(records[-1]["event"], "stop")

    @staticmethod
    def _wait_for(lines: queue.Queue, prefix: str) -> str:
        deadline = time.monotonic() + 10.0
        seen = []
        while time.monotonic() < deadline:
            try:
                line = lines.get(timeout=0.2)
            except queue.Empty:
                continue
            if line is None:
                break
            seen.append(line)
            if line.startswith(prefix):
                return line
        raise AssertionError(f"did not see {prefix}; output: {''.join(seen)}")

    @staticmethod
    def _stop_process(process):
        if process.poll() is None:
            process.kill()
        process.wait(timeout=10)
        for stream in (process.stdin, process.stdout, process.stderr):
            try:
                stream.close()
            except (AttributeError, OSError):
                pass


if __name__ == "__main__":
    unittest.main()

"""Protocol and fixed-data tests for the local Modbus TCP loopback device."""

from __future__ import annotations

import struct
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import server  # noqa: E402


def read_request(function: int, start: int, quantity: int) -> bytes:
    return struct.pack(">BHH", function, start, quantity)


def write_single(function: int, address: int, value: int) -> bytes:
    return struct.pack(">BHH", function, address, value)


class SyntheticDataTests(unittest.TestCase):
    def test_bench1_initial_values(self):
        snapshot = server.SyntheticDevice("bench-1").snapshot()
        self.assertEqual(snapshot["temperature"], 25.0)
        self.assertFalse(snapshot["run"])
        self.assertEqual(snapshot["speed"], 1500)
        self.assertEqual(snapshot["count"], 123456)
        self.assertTrue(snapshot["ready"])
        self.assertEqual(snapshot["scaledRaw"], 624)
        self.assertEqual(snapshot["scaled"], 62.4)

    def test_bench2_initial_reference(self):
        snapshot = server.SyntheticDevice("bench-2").snapshot()
        self.assertEqual(snapshot["refSpeed"], 1450)
        self.assertNotIn("temperature", snapshot)

    def test_unknown_profile_rejected(self):
        with self.assertRaises(ValueError):
            server.SyntheticDevice("bench-9")

    def test_control_ranges(self):
        device = server.SyntheticDevice("bench-1")
        with self.assertRaises(ValueError):
            device.set_speed(65536)
        with self.assertRaises(ValueError):
            device.set_count(-1)
        with self.assertRaises(ValueError):
            device.set_scaled_raw(65536)
        with self.assertRaises(ValueError):
            device.set_temperature(float("nan"))
        with self.assertRaises(ValueError):
            device.set_speed(True)


class ExactBaselineTests(unittest.TestCase):
    def setUp(self):
        self.device = server.SyntheticDevice("bench-1")

    def read(self, function: int, start: int, quantity: int) -> tuple[bytes, dict]:
        return server.handle_pdu(self.device, 1, read_request(function, start, quantity))

    def test_temperature_is_25_celsius_on_the_wire(self):
        response, info = self.read(4, 32768, 2)
        self.assertEqual(response, bytes.fromhex("04 04 41 C8 00 00"))
        self.assertEqual(info["dataHex"], "41 c8 00 00")
        self.assertEqual(info["result"], "ok")
        self.assertEqual(info["area"], "inputRegister")
        self.assertEqual(info["start"], 32768)
        self.assertEqual(info["quantity"], 2)

    def test_speed_is_1500_rpm(self):
        response, _ = self.read(4, 32770, 1)
        self.assertEqual(response, bytes.fromhex("04 02 05 DC"))

    def test_count_is_123456(self):
        response, _ = self.read(4, 32771, 2)
        self.assertEqual(response, bytes.fromhex("04 04 00 01 E2 40"))

    def test_run_discrete_input_is_false(self):
        response, info = self.read(2, 32768, 1)
        self.assertEqual(response, bytes.fromhex("02 01 00"))
        self.assertEqual(info["area"], "discreteInput")

    def test_ready_coil_is_true(self):
        response, info = self.read(1, 32768, 1)
        self.assertEqual(response, bytes.fromhex("01 01 01"))
        self.assertEqual(info["area"], "coil")

    def test_scaled_raw_624_is_62_4_after_scale(self):
        response, info = self.read(3, 32768, 1)
        self.assertEqual(response, bytes.fromhex("03 02 02 70"))
        self.assertEqual(info["area"], "holdingRegister")
        self.assertEqual(self.device.snapshot()["scaled"], 62.4)

    def test_bench2_reference_is_1450_rpm(self):
        device = server.SyntheticDevice("bench-2")
        response, _ = server.handle_pdu(device, 1, read_request(4, 32770, 1))
        self.assertEqual(response, bytes.fromhex("04 02 05 AA"))

    def test_temperature_90_encodes_to_known_bytes(self):
        self.device.set_temperature(90.0)
        response, _ = self.read(4, 32768, 2)
        self.assertEqual(response, bytes.fromhex("04 04 42 B4 00 00"))

    def test_speed_change_is_visible(self):
        self.device.set_speed(1800)
        response, _ = self.read(4, 32770, 1)
        self.assertEqual(response, bytes.fromhex("04 02 07 08"))

    def test_count_change_is_visible(self):
        self.device.set_count(42)
        response, _ = self.read(4, 32771, 2)
        self.assertEqual(response, bytes.fromhex("04 04 00 00 00 2A"))

    def test_scaled_raw_change_is_visible(self):
        self.device.set_scaled_raw(700)
        response, _ = self.read(3, 32768, 1)
        self.assertEqual(response, bytes.fromhex("03 02 02 BC"))
        self.assertEqual(self.device.snapshot()["scaled"], 70.0)

    def test_run_and_ready_changes_are_visible(self):
        self.device.set_run(True)
        self.device.set_ready(False)
        self.assertEqual(self.read(2, 32768, 1)[0], bytes.fromhex("02 01 01"))
        self.assertEqual(self.read(1, 32768, 1)[0], bytes.fromhex("01 01 00"))

    def test_undefined_addresses_read_as_zero(self):
        # A legal block that starts inside a defined area may include gaps.
        self.assertEqual(self.read(4, 32769, 2)[0], bytes.fromhex("04 04 00 00 05 DC"))
        self.assertEqual(self.read(4, 40000, 2)[0], bytes.fromhex("04 04 00 00 00 00"))
        self.assertEqual(self.read(2, 40000, 1)[0], bytes.fromhex("02 01 00"))


class ReadValidationTests(unittest.TestCase):
    def setUp(self):
        self.device = server.SyntheticDevice("bench-1")

    def test_zero_quantity_is_exception_03(self):
        response, info = server.handle_pdu(self.device, 1, read_request(4, 32768, 0))
        self.assertEqual(response, bytes.fromhex("84 03"))
        self.assertEqual(info["exception"], 3)

    def test_register_quantity_over_125_is_exception_03(self):
        response, _ = server.handle_pdu(self.device, 1, read_request(4, 0, 126))
        self.assertEqual(response, bytes.fromhex("84 03"))
        response, _ = server.handle_pdu(self.device, 1, read_request(4, 0, 125))
        self.assertEqual(response[0], 4)
        self.assertEqual(response[1], 250)

    def test_bit_quantity_over_2000_is_exception_03(self):
        response, _ = server.handle_pdu(self.device, 1, read_request(1, 0, 2001))
        self.assertEqual(response, bytes.fromhex("81 03"))
        response, _ = server.handle_pdu(self.device, 1, read_request(1, 0, 2000))
        self.assertEqual(response[0], 1)
        self.assertEqual(response[1], 250)

    def test_address_overflow_is_exception_02(self):
        response, _ = server.handle_pdu(self.device, 1, read_request(4, 65535, 2))
        self.assertEqual(response, bytes.fromhex("84 02"))

    def test_unit_mismatch_is_exception_0b(self):
        response, info = server.handle_pdu(self.device, 2, read_request(4, 32768, 2))
        self.assertEqual(response, bytes.fromhex("84 0B"))
        self.assertEqual(info["result"], "exception_0b")

    def test_malformed_read_is_exception_03(self):
        response, _ = server.handle_pdu(self.device, 1, b"\x04\x00")
        self.assertEqual(response, bytes.fromhex("84 03"))


class WriteRejectionTests(unittest.TestCase):
    def setUp(self):
        self.device = server.SyntheticDevice("bench-1")
        self.before = self.device.snapshot()

    def assert_rejected(self, pdu: bytes, function: int):
        response, info = server.handle_pdu(self.device, 1, pdu)
        self.assertEqual(response, bytes([function | 0x80, 0x01]))
        self.assertTrue(info["write"])
        self.assertFalse(info["executed"])
        self.assertEqual(info["result"], "exception_01")
        self.assertEqual(self.device.snapshot(), self.before)

    def test_write_single_coil_is_rejected(self):
        self.assert_rejected(write_single(5, 32768, 0xFF00), 5)

    def test_write_single_register_is_rejected(self):
        self.assert_rejected(write_single(6, 32768, 999), 6)

    def test_write_multiple_coils_is_rejected(self):
        pdu = struct.pack(">BHHB", 15, 32768, 1, 1) + b"\x01"
        self.assert_rejected(pdu, 15)

    def test_write_multiple_registers_is_rejected(self):
        pdu = struct.pack(">BHHB", 16, 32768, 1, 2) + b"\x00\x01"
        self.assert_rejected(pdu, 16)

    def test_unsupported_function_is_exception_01(self):
        response, info = server.handle_pdu(self.device, 1, b"\x07")
        self.assertEqual(response, bytes.fromhex("87 01"))
        self.assertFalse(info["write"])


class FrameTests(unittest.TestCase):
    def test_mbap_frame_header(self):
        frame = server.mbap_frame(0x1234, 1, bytes.fromhex("04 02 05 DC"))
        self.assertEqual(frame, bytes.fromhex("12 34 00 00 00 05 01 04 02 05 DC"))

    def test_default_ports(self):
        self.assertEqual(server.DEFAULT_PORTS, {"bench-1": 15020, "bench-2": 15021})

    def test_server_has_no_outbound_connection_code(self):
        source = Path(server.__file__).read_text(encoding="utf-8")
        self.assertIn('HOST = "127.0.0.1"', source)
        self.assertNotIn(".connect(", source)
        self.assertNotIn("create_connection", source)


if __name__ == "__main__":
    unittest.main()

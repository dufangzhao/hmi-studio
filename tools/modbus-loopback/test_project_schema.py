"""Validate the independent loopback HMI project against the shared schemas."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

try:
    from jsonschema import Draft202012Validator
except ImportError:  # The rest of the suite must stay standard-library only.
    Draft202012Validator = None

ROOT = Path(__file__).resolve().parents[2]
PROJECT_DIR = ROOT / "tools" / "modbus-loopback" / "project"
SCHEMAS = ROOT / "schemas"
# The first screen is read at 100% zoom in a 1100×800 browser window. This box
# keeps the readings clear of the top bar, the zoom bar and the alarm banner.
FIRST_SCREEN_BOUNDS = {"left": 24, "top": 20, "right": 1044, "bottom": 640}


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def schema(name: str) -> dict:
    return load_json(SCHEMAS / name)


@unittest.skipUnless(Draft202012Validator is not None, "jsonschema is not installed")
class ProjectSchemaTests(unittest.TestCase):
    def assert_schema(self, schema_name: str, document: dict) -> None:
        validator_schema = schema(schema_name)
        Draft202012Validator.check_schema(validator_schema)
        Draft202012Validator(validator_schema).validate(document)

    def test_project_document(self):
        project = load_json(PROJECT_DIR / "project.json")
        self.assert_schema("project.schema.json", project)
        self.assertEqual(project["dataSourceMode"], "live")
        self.assertEqual(project["defaultScreen"], "bench-overview")
        self.assertEqual([screen["id"] for screen in project["screens"]], ["bench-overview"])
        self.assertTrue((PROJECT_DIR / project["screens"][0]["file"]).is_file())

    def test_tags_document(self):
        self.assert_schema("tags.schema.json", load_json(PROJECT_DIR / "tags.json"))

    def test_screen_document(self):
        screen = load_json(PROJECT_DIR / "screens" / "bench-overview.json")
        self.assert_schema("screen.schema.json", screen)
        ids = [node["id"] for node in screen["nodes"]]
        self.assertEqual(len(ids), len(set(ids)), "screen node IDs must be unique")

    def test_two_explicit_loopback_devices(self):
        catalog = load_json(PROJECT_DIR / "tags.json")
        devices = {device["id"]: device for device in catalog["devices"]}
        self.assertEqual(set(devices), {"bench-1", "bench-2"})
        expected = {"bench-1": 15020, "bench-2": 15021}
        for device_id, port in expected.items():
            device = devices[device_id]
            self.assertEqual(device["protocol"], "modbus-tcp")
            self.assertTrue(device["enabled"])
            self.assertEqual(device["pollIntervalMs"], 500)
            self.assertEqual(device["modbus"], {
                "host": "127.0.0.1", "port": port, "unitId": 1,
            })

    def test_seven_read_only_signals_with_exact_addresses(self):
        catalog = load_json(PROJECT_DIR / "tags.json")
        tags = {tag["id"]: tag for tag in catalog["tags"]}
        self.assertEqual(len(tags), 7)
        expected = {
            "BCDEMO.Run": ("bench-1", "bool", "discreteInput", 32768, None, 1),
            "BCDEMO.Temp": ("bench-1", "float32", "inputRegister", 32768, "float32", 1),
            "BCDEMO.Speed": ("bench-1", "uint16", "inputRegister", 32770, "uint16", 1),
            "BCDEMO.Count": ("bench-1", "uint32", "inputRegister", 32771, "uint32", 1),
            "BCDEMO.Ready": ("bench-1", "bool", "coil", 32768, None, 1),
            "BCDEMO.Scaled": ("bench-1", "float32", "holdingRegister", 32768, "uint16", 0.1),
            "REF.Speed": ("bench-2", "uint16", "inputRegister", 32770, "uint16", 1),
        }
        for tag_id, (device, data_type, area, offset, raw_type, scale) in expected.items():
            with self.subTest(tag=tag_id):
                tag = tags[tag_id]
                self.assertEqual(tag["access"], "ro")
                self.assertEqual(tag["deviceId"], device)
                self.assertEqual(tag["dataType"], data_type)
                address = tag["address"]["modbus"]
                self.assertEqual(address["area"], area)
                self.assertEqual(address["offset"], offset)
                self.assertEqual(address["scale"], scale)
                self.assertEqual(address.get("rawType"), raw_type)
                self.assertNotIn("writeFunc", address)
        self.assertEqual(tags["BCDEMO.Temp"]["address"]["modbus"]["byteOrder"], "ABCD")
        self.assertEqual(tags["BCDEMO.Count"]["address"]["modbus"]["byteOrder"], "ABCD")
        self.assertEqual(tags["BCDEMO.Temp"]["initialValue"], 25.0)
        self.assertEqual(tags["BCDEMO.Scaled"]["initialValue"], 62.4)
        self.assertEqual(tags["REF.Speed"]["initialValue"], 1450)
        self.assertEqual(tags["BCDEMO.Temp"]["unit"], "℃")
        self.assertEqual(tags["BCDEMO.Scaled"]["unit"], "℃")
        self.assertEqual(tags["BCDEMO.Speed"]["unit"], "rpm")
        self.assertEqual(tags["BCDEMO.Count"]["unit"], "件")
        self.assertEqual(tags["REF.Speed"]["unit"], "rpm")

    def test_all_four_read_function_areas_are_covered(self):
        catalog = load_json(PROJECT_DIR / "tags.json")
        areas = {tag["address"]["modbus"]["area"] for tag in catalog["tags"]}
        self.assertEqual(areas, {"coil", "discreteInput", "holdingRegister", "inputRegister"})

    def test_temperature_alarm_and_long_interval_history(self):
        catalog = load_json(PROJECT_DIR / "tags.json")
        temp = next(tag for tag in catalog["tags"] if tag["id"] == "BCDEMO.Temp")
        alarm = temp["alarm"]
        self.assertTrue(alarm["enabled"])
        self.assertEqual(alarm["h"], 80)
        self.assertEqual(alarm["delaySec"], 3)
        self.assertEqual(alarm["deadband"], 1)
        self.assertEqual(alarm["priority"], "high")
        self.assertNotIn("hh", alarm)
        history = temp["history"]
        self.assertTrue(history["enabled"])
        self.assertEqual(history["mode"], "interval")
        self.assertEqual(history["intervalSec"], 5)
        self.assertEqual(history["retentionDays"], 30)

    def test_screen_is_display_only_and_shows_all_signals(self):
        screen = load_json(PROJECT_DIR / "screens" / "bench-overview.json")
        catalog = load_json(PROJECT_DIR / "tags.json")
        tags = {tag["id"]: tag for tag in catalog["tags"]}
        widgets = {node["widgetId"] for node in screen["nodes"]}
        self.assertLessEqual(widgets, {
            "text-label", "group-frame", "numeric-box", "status-badge", "trend-sparkline",
        })
        bindings = {
            tag_id
            for node in screen["nodes"]
            for tag_id in node["tagBindings"].values()
        }
        self.assertEqual(bindings, set(tags))
        for tag in tags.values():
            self.assertEqual(tag["access"], "ro")
            self.assertNotIn("writeFunc", tag.get("address", {}).get("modbus", {}))

        numeric = [node for node in screen["nodes"] if node["widgetId"] == "numeric-box"]
        self.assertEqual(len(numeric), 5)
        for node in numeric:
            tag = tags[node["tagBindings"]["value"]]
            self.assertEqual(node["props"]["unit"], tag["unit"])

        badges = [node for node in screen["nodes"] if node["widgetId"] == "status-badge"]
        self.assertEqual({node["tagBindings"]["state"] for node in badges},
                         {"BCDEMO.Run", "BCDEMO.Ready"})

        self.assertTrue(any(node["widgetId"] == "numeric-box"
                            and node["tagBindings"].get("value") == "BCDEMO.Temp"
                            for node in screen["nodes"]),
                        "temperature history opens from a numeric-box")
        self.assertTrue(any(node["widgetId"] == "trend-sparkline"
                            and node["tagBindings"].get("value") == "BCDEMO.Temp"
                            for node in screen["nodes"]))

    def test_screen_nodes_stay_inside_the_canvas(self):
        screen = load_json(PROJECT_DIR / "screens" / "bench-overview.json")
        canvas = screen["canvas"]
        for node in screen["nodes"]:
            with self.subTest(node=node["id"]):
                self.assertGreaterEqual(node["x"], 0)
                self.assertGreaterEqual(node["y"], 0)
                self.assertLessEqual(node["x"] + node["width"], canvas["width"])
                self.assertLessEqual(node["y"] + node["height"], canvas["height"])

    def test_first_screen_fits_1100_800_at_default_zoom(self):
        screen = load_json(PROJECT_DIR / "screens" / "bench-overview.json")
        for node in screen["nodes"]:
            with self.subTest(node=node["id"]):
                self.assertGreaterEqual(node["x"], FIRST_SCREEN_BOUNDS["left"])
                self.assertGreaterEqual(node["y"], FIRST_SCREEN_BOUNDS["top"])
                self.assertLessEqual(
                    node["x"] + node["width"], FIRST_SCREEN_BOUNDS["right"])
                self.assertLessEqual(
                    node["y"] + node["height"], FIRST_SCREEN_BOUNDS["bottom"])

    def test_device_caption_does_not_promise_a_fixed_poll_interval(self):
        screen = load_json(PROJECT_DIR / "screens" / "bench-overview.json")
        for node in screen["nodes"]:
            if node["widgetId"] == "group-frame":
                # Editing the device changes the point table only.
                self.assertNotRegex(node["props"]["subtitle"], r"\d+\s*(?:ms|毫秒)")

    def test_project_text_contains_no_site_samples(self):
        text = "\n".join(
            path.read_text(encoding="utf-8")
            for path in PROJECT_DIR.rglob("*.json")
        )
        for marker in ("东方电气", "12MW", "FameView", "海上风电"):
            self.assertNotIn(marker, text)


if __name__ == "__main__":
    unittest.main()

"""本机倍福只读试验材料的自检。

只读取 tools/twincat-readonly/hmi 下的工程文件、共享 Schema 与控件清单，
不连接设备、不启动服务、不写入任何工程文件。
"""

from __future__ import annotations

import json
import os
import subprocess
import unittest
from pathlib import Path

try:
    from jsonschema import Draft202012Validator
except ImportError:  # 其余用例仍应只用标准库运行。
    Draft202012Validator = None

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
TRIAL = HERE / "project"
START = HERE / "start"
SCHEMAS = ROOT / "schemas"
BUNDLE = SCHEMAS / "widget-manifests.bundle.json"

# 与 design.md 的期望值逐项对应；不是实测记录。
EXPECTED = {
    "HmiTrial.Run": ("bool", False),
    "HmiTrial.SignedValue": ("int16", -1234),
    "HmiTrial.Speed": ("uint16", 1500),
    "HmiTrial.NetCount": ("int32", -1234567),
    "HmiTrial.Count": ("uint32", 305419896),
    "HmiTrial.Temp": ("float32", 25.0),
}

# 1100×800 窗口在 100% 缩放下扣掉顶栏、缩放条和报警条后的安全区。
SAFE_BOUNDS = {"left": 24, "top": 20, "right": 1044, "bottom": 640}


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def load_widgets() -> dict[str, dict]:
    return {widget["id"]: widget for widget in load_json(BUNDLE)["widgets"]}


def overlaps(first: dict, second: dict) -> bool:
    return (first["x"] < second["x"] + second["width"] and second["x"] < first["x"] + first["width"]
            and first["y"] < second["y"] + second["height"] and second["y"] < first["y"] + first["height"])


class TrialProjectTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = load_json(TRIAL / "tags.json")
        cls.project = load_json(TRIAL / "project.json")
        cls.screen = load_json(TRIAL / cls.project["screens"][0]["file"])
        cls.widgets = load_widgets()

    # ---------- Schema ----------

    @unittest.skipUnless(Draft202012Validator is not None, "jsonschema is not installed")
    def test_documents_match_shared_schemas(self):
        for directory in (TRIAL, START):
            project = load_json(directory / "project.json")
            with self.subTest(directory=directory.name, document="project.json"):
                self.validate("project.schema.json", project)
            with self.subTest(directory=directory.name, document="tags.json"):
                self.validate("tags.schema.json", load_json(directory / "tags.json"))
            for entry in project["screens"]:
                with self.subTest(directory=directory.name, screen=entry["id"]):
                    self.validate("screen.schema.json", load_json(directory / entry["file"]))

    def validate(self, schema_name: str, document: dict) -> None:
        schema = load_json(SCHEMAS / schema_name)
        Draft202012Validator.check_schema(schema)
        Draft202012Validator(schema).validate(document)

    # ---------- 工程与设备 ----------

    def test_project_is_live_named_trial_and_index_is_consistent(self):
        self.assertEqual(self.project["dataSourceMode"], "live")
        self.assertIn("本机倍福只读试验", self.project["name"])
        ids = [entry["id"] for entry in self.project["screens"]]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertIn(self.project["defaultScreen"], ids)
        for entry in self.project["screens"]:
            path = TRIAL / entry["file"]
            self.assertTrue(path.is_file(), entry["file"])
            self.assertEqual(load_json(path)["id"], entry["id"])

    def test_single_dedicated_loopback_device_stays_disabled(self):
        devices = self.catalog["devices"]
        self.assertEqual(len(devices), 1)
        device = devices[0]
        self.assertEqual(device["id"], "tc-local")
        self.assertEqual(device["protocol"], "modbus-tcp")
        self.assertIs(device["enabled"], False)
        self.assertEqual(device["modbus"]["host"], "127.0.0.1")
        # 端口与站号只是新建设备的预填占位，不是实测配置；不得占用既有预览或回环试验端口。
        self.assertNotIn(device["modbus"]["port"], {5187, 5188, 5189, 15020, 15021})
        self.assertTrue(0 <= device["modbus"]["unitId"] <= 255)

    # ---------- 六个标量 ----------

    def test_six_scalars_use_full_qualified_ids_and_designed_types(self):
        tags = {tag["id"]: tag for tag in self.catalog["tags"]}
        self.assertEqual(set(tags), set(EXPECTED))
        for tag_id, (data_type, initial) in EXPECTED.items():
            with self.subTest(tag=tag_id):
                tag = tags[tag_id]
                self.assertTrue(tag_id.startswith("HmiTrial."))
                self.assertEqual(tag["dataType"], data_type)
                self.assertEqual(tag["deviceId"], "tc-local")
                self.assertEqual(tag["group"], "HmiTrial")
                self.assertEqual(tag["initialValue"], initial)
                self.assertEqual(tag["initialQuality"], "bad")

    def test_every_signal_is_read_only_without_guessed_address(self):
        for tag in self.catalog["tags"]:
            with self.subTest(tag=tag["id"]):
                self.assertEqual(tag["access"], "ro")
                # 未核实前不得写入任何寄存器或位地址，也不得出现写功能码。
                self.assertNotIn("address", tag)
                self.assertNotIn("writeFunc", json.dumps(tag))

    def test_temperature_has_history_and_high_alarm(self):
        temp = next(tag for tag in self.catalog["tags"] if tag["id"] == "HmiTrial.Temp")
        self.assertEqual(temp["unit"], "℃")
        self.assertEqual(temp["alarm"], {
            "enabled": True, "h": 80, "deadband": 1, "delaySec": 3, "priority": "high",
        })
        self.assertEqual(temp["history"], {
            "enabled": True, "mode": "interval", "intervalSec": 5, "retentionDays": 30,
        })
        for tag in self.catalog["tags"]:
            if tag["id"] != "HmiTrial.Temp":
                self.assertNotIn("alarm", tag)
                self.assertNotIn("history", tag)

    # ---------- 画面 ----------

    def test_screen_is_display_only_with_read_bindings(self):
        self.assertEqual(self.screen["edges"], [])
        tags = {tag["id"] for tag in self.catalog["tags"]}
        bound: set[str] = set()
        for node in self.screen["nodes"]:
            with self.subTest(node=node["id"]):
                manifest = self.widgets.get(node["widgetId"])
                self.assertIsNotNone(manifest, node["widgetId"])
                self.assertNotIn("faceplate", manifest)
                self.assertNotIn("faceplateOverride", node)
                for slot, tag_id in node["tagBindings"].items():
                    self.assertIn(tag_id, tags)
                    self.assertEqual(manifest["tagSlots"][slot]["direction"], "read")
                    bound.add(tag_id)
        self.assertEqual(bound, set(EXPECTED))

    def test_screen_shows_numbers_badge_and_temperature_trend(self):
        nodes = self.screen["nodes"]
        numeric = [node for node in nodes if node["widgetId"] == "numeric-box"]
        self.assertEqual(
            {node["tagBindings"]["value"] for node in numeric},
            {"HmiTrial.SignedValue", "HmiTrial.Speed", "HmiTrial.NetCount", "HmiTrial.Count", "HmiTrial.Temp"},
        )
        temp_box = next(node for node in numeric if node["tagBindings"]["value"] == "HmiTrial.Temp")
        self.assertEqual(temp_box["props"]["unit"], "℃")
        self.assertEqual(temp_box["props"]["decimals"], 1)
        # 数值框在运行态点击可打开历史弹窗；温度趋势用小趋势控件。
        self.assertTrue(any(node["widgetId"] == "trend-sparkline" and
                            node["tagBindings"].get("value") == "HmiTrial.Temp" for node in nodes))
        # 开关状态用状态徽标：质量不可靠时统一显示「未知」，不会画成「停止」。
        badges = [node for node in nodes if node["widgetId"] == "status-badge"]
        self.assertEqual([node["tagBindings"]["state"] for node in badges], ["HmiTrial.Run"])

    def test_nodes_stay_inside_canvas_and_1100_800_safe_area(self):
        canvas = self.screen["canvas"]
        self.assertEqual((canvas["width"], canvas["height"]), (1440, 900))
        ids = [node["id"] for node in self.screen["nodes"]]
        self.assertEqual(len(ids), len(set(ids)))
        for node in self.screen["nodes"]:
            with self.subTest(node=node["id"]):
                self.assertGreaterEqual(node["x"], SAFE_BOUNDS["left"])
                self.assertGreaterEqual(node["y"], SAFE_BOUNDS["top"])
                self.assertLessEqual(node["x"] + node["width"], SAFE_BOUNDS["right"])
                self.assertLessEqual(node["y"] + node["height"], SAFE_BOUNDS["bottom"])
                self.assertLessEqual(node["x"] + node["width"], canvas["width"])
                self.assertLessEqual(node["y"] + node["height"], canvas["height"])

    def test_reading_widgets_do_not_overlap_each_other(self):
        # 分组框只是背景容器，内部控件与其重叠是设计意图；这里只比较同为前景的控件。
        foreground = [node for node in self.screen["nodes"] if node["widgetId"] != "group-frame"]
        for index, first in enumerate(foreground):
            for second in foreground[index + 1:]:
                with self.subTest(first=first["id"], second=second["id"]):
                    self.assertFalse(overlaps(first, second), f"{first['id']} 与 {second['id']} 重叠")


    def test_screen_text_does_not_hardcode_port_period_or_success(self):
        texts = [
            str(value)
            for node in self.screen["nodes"]
            for value in node["props"].values()
            if isinstance(value, str)
        ]
        joined = "\n".join(texts)
        for pattern in (r"\d+\s*ms\b", r"\d+\s*毫秒", r"端口\s*\d", r":\d{2,5}\b",
                        r"已连接", r"连接成功", r"通信正常", r"读取成功"):
            with self.subTest(pattern=pattern):
                self.assertNotRegex(joined, pattern)
        # 必须明确区分测试值与真实设备读数。
        self.assertIn("测试值", joined)
        self.assertIn("非现场读数", joined)

    def test_screen_uses_theme_tokens_instead_of_color_literals(self):
        # 两个主题共用同一组 --hmi-* Token；画面里出现色值字面量就会在其中一个主题下失真。
        raw = (TRIAL / "screens" / "trial-overview.json").read_text(encoding="utf-8")
        self.assertNotRegex(raw, r"#[0-9a-fA-F]{3,8}\b")
        self.assertNotRegex(raw, r"\brgba?\(")
        self.assertNotRegex(raw, r"\bhsla?\(")
        self.assertIn("--hmi-bg-canvas", raw)
        self.assertIn(self.project["defaultTheme"], {"engineering-light", "control-dark"})


    # ---------- 导入起始副本 ----------

    def test_start_copy_has_no_signals_and_no_dangling_reference(self):
        catalog = load_json(START / "tags.json")
        project = load_json(START / "project.json")
        screen = load_json(START / project["screens"][0]["file"])
        self.assertEqual(catalog["tags"], [])
        self.assertEqual(project["dataSourceMode"], "live")
        self.assertIn("本机倍福只读试验", project["name"])
        self.assertEqual([device["id"] for device in catalog["devices"]], ["tc-local"])
        self.assertIs(catalog["devices"][0]["enabled"], False)
        self.assertEqual(screen["edges"], [])
        self.assertEqual((screen["canvas"]["width"], screen["canvas"]["height"]), (1440, 900))
        for node in screen["nodes"]:
            with self.subTest(node=node["id"]):
                self.assertEqual(node["tagBindings"], {})
                self.assertIn(node["widgetId"], {"text-label", "group-frame"})
                self.assertGreaterEqual(node["x"], SAFE_BOUNDS["left"])
                self.assertGreaterEqual(node["y"], SAFE_BOUNDS["top"])
                self.assertLessEqual(node["x"] + node["width"], SAFE_BOUNDS["right"])
                self.assertLessEqual(node["y"] + node["height"], SAFE_BOUNDS["bottom"])

    # ---------- 可选：正式 CLI ----------

    def test_cli_accepts_both_projects_when_dll_is_available(self):
        dll = os.environ.get("HMI_TEST_CLI_DLL")
        if not dll or not Path(dll).is_file():
            self.skipTest("HMI_TEST_CLI_DLL is not set to a built hmi.dll")
        for directory in (TRIAL, START):
            with self.subTest(directory=directory.name):
                result = subprocess.run(
                    ["dotnet", dll, "check", str(directory), "--manifests", str(BUNDLE)],
                    capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
                )
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn("0 error(s), 0 warning(s)", result.stdout)


if __name__ == "__main__":
    unittest.main()

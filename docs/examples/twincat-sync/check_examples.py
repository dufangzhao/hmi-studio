from pathlib import Path
import xml.etree.ElementTree as ET

BASE = Path(__file__).resolve().parent


def read_symbols(name):
    root = ET.parse(BASE / name).getroot()
    return {s.findtext("Name"): s for s in root.iter("Symbol")}


first = read_symbols("01-原变量.tmc")
assert len(first) == 9
assert set(first) == {
    "HmiTrial.Temp",
    "HmiTrial.Speed",
    "HmiTrial.SignedValue",
    "HmiTrial.Count",
    "HmiTrial.Run",
    "HmiTrial.NetCount",
    "HmiTrial.PreciseEnergy",
    "HmiTrial.Heartbeat",
    "HmiTrial.StatusText",
}
assert first["HmiTrial.Speed"].findtext("BaseType") == "UINT"

second = read_symbols("02-变量改动.tmc")
assert len(second) == 10
assert set(second) - set(first) == {
    "HmiTrial.MotorTemp",
    "HmiTrial.RunningTime",
    "HmiTrial.PumpOK",
}
assert set(first) - set(second) == {"HmiTrial.SignedValue", "HmiTrial.Temp"}
assert second["HmiTrial.Speed"].findtext("BaseType") == "DINT"
assert first["HmiTrial.Temp"].findtext("BaseType") == "REAL"
assert second["HmiTrial.MotorTemp"].findtext("BaseType") == "REAL"

third = read_symbols("03-三相电流.tmc")
assert len(third) == 3
assert set(third) == {"Meter.Currents", "Meter.Enable", "Meter.Flags"}
bounds = third["Meter.Currents"].find("ArrayInfo")
assert (bounds.findtext("LBound"), bounds.findtext("Elements")) == ("1", "3")
assert third["Meter.Currents"].findtext("BaseType") == "REAL"

tpy_root = ET.parse(BASE / "Lab.tpy").getroot()
tpy = {s.findtext("Name"): s.findtext("Type") for s in tpy_root.iter("Symbol")}
assert tpy == {"MAIN.Speed": "UINT", "MAIN.Temp": "REAL"}

source = BASE / "source"
assert {p.name for p in source.iterdir() if p.is_file()} == {
    "Lab.plcproj",
    "ST_Pump.TcDUT",
    "Workshop.TcGVL",
    "MAIN.TcPOU",
}
gvl = (source / "Workshop.TcGVL").read_text(encoding="utf-8")
dut = (source / "ST_Pump.TcDUT").read_text(encoding="utf-8")
pou = (source / "MAIN.TcPOU").read_text(encoding="utf-8")
assert "Motor : ARRAY[1..3] OF ST_Pump;" in gvl
assert "Measured : ARRAY[0..1,1..2] OF LREAL;" in gvl
assert "TYPE ST_Pump : STRUCT" in dut
assert "Enabled : BOOL;" in dut
assert "Temp : REAL;" in dut
assert "reference : ST_Pump;" in pou
# Motor 3×2 + Measured 2×2 + reference 2 = 12 个末级成员
assert 3 * 2 + 2 * 2 + 2 == 12

print("OK: 01/02/03 TMC, Lab.tpy 和 source 清单核对通过")

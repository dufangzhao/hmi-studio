using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime;

// An opt-in training model only. No protocol client, physical address or timer.
internal static class DriveSimulation
{
    private enum State { Stopped, Running, Tripped, Emergency, InvalidInput }

    internal static string? Evaluate(DriveModel drive, InMemoryTagStore store, long now,
        List<TagRuntimeValue> changes, string? action = null, bool initialize = false)
    {
        TagRuntimeValue? Read(string slot) =>
            changes.FirstOrDefault(c => c.Id == drive[slot]) ?? store.Get(drive[slot]);
        var word = Read("simFaultWord");
        var reference = Read("simReference");
        var previous = Read("simState");
        var state = !initialize && previous is not null && previous.Value.ValueKind == JsonValueKind.Number &&
            previous.Value.TryGetInt32(out var code) && code is >= 0 and <= 4 ? (State)code : State.Stopped;
        double hz = 0;
        var wordKnown = word is not null && HmiJson.IsUsableQuality(word.Quality) &&
            HmiJson.IsCompatible("uint16", word.Value);
        var fault = wordKnown && word!.Value.GetDouble() != 0;
        var valid = wordKnown && reference is not null && HmiJson.IsUsableQuality(reference.Quality) &&
            reference.Value.ValueKind == JsonValueKind.Number && reference.Value.TryGetDouble(out hz) &&
            double.IsFinite(hz) && hz >= 0 && hz <= drive.MaxHz;

        if (action == "simEmergency") state = State.Emergency;
        else if (action == "simReset")
        {
            if (!valid || fault) return "请先恢复故障字和给定信号，并排除当前故障。";
            if (state == State.Running) return "请先停止模拟变频器。";
            state = State.Stopped;
        }
        else if (action == "simStart")
        {
            if (!valid || fault || state is State.Tripped or State.Emergency or State.InvalidInput)
                return "故障或输入异常尚未解除，请核对故障字和给定，排除原因并复位。";
            if (hz == 0) return "请先设置大于零的模拟频率。";
            state = State.Running;
        }
        else if (state != State.Emergency)
        {
            if (fault) state = State.Tripped;
            else if (!valid && state != State.Tripped) state = State.InvalidInput;
            else if (state == State.Running && (action == "simStop" || hz == 0)) state = State.Stopped;
        }
        var running = state == State.Running;
        var ratio = running ? hz / drive.MaxHz : 0;
        void Output<T>(string role, T value)
        {
            if (!drive.Node.TagBindings.TryGetValue(role, out var id)) return;
            var unknown = !valid && role != "simState";
            changes.Add(new(id, unknown ? HmiJson.Null : JsonSerializer.SerializeToElement(value),
                unknown ? "bad" : "simulated", now));
        }
        Output("simState", (int)state);
        Output("running", running);
        Output("fault", state is State.Tripped or State.Emergency or State.InvalidInput);
        Output("frequency", running ? hz : 0);
        Output("simVoltage", drive.Volts * ratio);
        Output("simCurrent", drive.Amps * ratio);
        Output("simPower", drive.Power * ratio);
        return null;
    }
}

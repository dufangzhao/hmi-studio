using System.Text.Json;
using Hmi.Core;

var usage = "Usage: hmi check <projectDir> [--json] [--manifests <path>] | hmi refs <projectDir> <tagId> [--json]";
if (args.Length < 2 || args[0] is not ("check" or "refs") || args[0] == "refs" && args.Length < 3)
    return Usage();

var check = args[0] == "check";
var json = false;
string? manifests = null;
for (var i = check ? 2 : 3; i < args.Length; i++)
{
    if (args[i] == "--json" && !json) json = true;
    else if (check && manifests is null && args[i] == "--manifests" && i + 1 < args.Length &&
             !args[i + 1].StartsWith("--", StringComparison.Ordinal))
        manifests = args[++i];
    else return Usage();
}

ProjectLoad load;
try { load = ProjectLoader.Load(args[1], manifests); }
catch (Exception error) when (error is ArgumentException or IOException or UnauthorizedAccessException)
{
    load = new(null, new([Diagnostic.Error("HMI001", args[1], "", error.Message)]));
}
if (check || load.Snapshot is null)
{
    if (json) PrintJson(load.Report);
    else
    {
        foreach (var diagnostic in load.Report.Diagnostics)
            Console.WriteLine($"{diagnostic.File}{diagnostic.Path} {diagnostic.Severity} {diagnostic.Code} {diagnostic.Message}");
        Console.WriteLine($"{load.Report.ErrorCount} error(s), {load.Report.WarningCount} warning(s)");
    }
    return load.Report.Valid ? 0 : 1;
}

var references = TagRefFinder.Find(load.Snapshot, args[2]);
if (json) PrintJson(references);
else
{
    Console.WriteLine($"{references.TagId}  {references.NodeRefs.Count} node reference(s)  " +
        $"alarm configured: {references.AlarmConfigured}, enabled: {references.AlarmEnabled}");
    foreach (var reference in references.NodeRefs)
        Console.WriteLine($"{reference.ScreenId} ({reference.ScreenTitle}) / {reference.NodeId} ({reference.Label}) / {reference.SlotKey}");
}
return 0;

int Usage()
{
    Console.Error.WriteLine(usage);
    return 1;
}

static void PrintJson<T>(T result) =>
    Console.WriteLine(JsonSerializer.Serialize(result, new JsonSerializerOptions(HmiJson.Options) { WriteIndented = true }));

using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Core;
using Microsoft.Data.Sqlite;

namespace Hmi.Core.Tests;

internal sealed class SampleProject : IDisposable
{
    public const string Status = "3AH.1QF.status";
    public const string Close = "3AH.1QF.cmdClose";
    public const string Open = "3AH.1QF.cmdOpen";
    public const string Interlock = "3AH.1QF.interlock";
    public const string ScreenFile = "screens/main.json";
    public const string BundleFile = "widget-manifests.bundle.json";
    private const string Version = HmiJson.SchemaVersion;

    public SampleProject()
    {
        Root = Directory.CreateDirectory(Path.Combine(AppContext.BaseDirectory, "hmi-tests-" + Guid.NewGuid().ToString("N"))).FullName;
        Directory.CreateDirectory(Path.Combine(Root, "screens"));
        Directory.CreateDirectory(Path.Combine(Root, "assets"));
        File.WriteAllText(Path.Combine(Root, "assets", "device.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
        Save("project.json", new ProjectDefinition(Version, "demo", "Demo", "main", "engineering-light", "simulator",
            [new("main", "Main", ScreenFile)]));
        var catalog = new TagCatalog(Version, [new("sim", "simulator", true)],
        [
            new(Status, "Switch status", "bool", "ro", "sim", Group: "power", InitialValue: ToJson(false),
                Alarm: new(true, OnState: true, Priority: "critical"), History: new(true, "cov")),
            new(Close, "Close", "bool", "wo", "sim", InitialValue: ToJson(false)),
            new(Open, "Open", "bool", "wo", "sim", InitialValue: ToJson(false)),
            new(Interlock, "Interlock", "bool", "ro", "sim", InitialValue: ToJson(false)),
            new("temperature", "Temperature", "float64", "ro", "sim", InitialValue: ToJson(20.0), InitialQuality: "uncertain",
                Alarm: new(true, 100, 80, 20, 10, DelaySec: 1, Priority: "medium"),
                History: new(true, "interval", 5))
        ]);
        Save("tags.json", catalog);
        Save(BundleFile, Bundle);
        Save(ScreenFile, Screen);
    }

    public string Root { get; }
    public string Manifests => Path.Combine(Root, BundleFile);
    public string AuditPath => Path.Combine(Root, "run", "audit.jsonl");
    public string DatabasePath => Path.Combine(Root, ".hmi-runtime", "hmi.db");
    public string PathFor(string path) => Path.Combine(Root, path);
    public ProjectLoad Load() => ProjectLoader.Load(Root, Manifests);
    public ProjectSnapshot Snapshot() => Load().Snapshot ?? throw new InvalidOperationException("Invalid test project.");

    public string[] ServerArgs(string mode) =>
    [
        "--urls", "http://127.0.0.1:0", "--contentRoot", Root, "--HMI_PROJECT_DIR", Root,
        "--HMI_MANIFESTS_PATH", Manifests, "--HMI_DB_PATH", DatabasePath, "--HMI_MODE", mode,
        "--Logging:EventLog:LogLevel:Default", "None"
    ];

    public SqliteConnection OpenDatabase()
    {
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = DatabasePath, Pooling = false
        }.ToString());
        connection.Open();
        return connection;
    }

    public void ExecuteSql(string sql)
    {
        using var connection = OpenDatabase();
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        command.ExecuteNonQuery();
    }

    public void Save<T>(string path, T value) => File.WriteAllBytes(PathFor(path),
        JsonSerializer.SerializeToUtf8Bytes(value, HmiJson.Options));

    public void Edit(string path, Action<JsonObject> edit)
    {
        var json = JsonNode.Parse(File.ReadAllText(PathFor(path)))!.AsObject();
        edit(json);
        Save(path, json);
    }

    public void Dispose()
    {
        var target = Path.GetFullPath(Root);
        var expected = Path.Combine(AppContext.BaseDirectory, Path.GetFileName(Root));
        if (ProjectPaths.Comparer.Equals(target, expected) && Path.GetFileName(target).StartsWith("hmi-tests-", StringComparison.Ordinal))
            Directory.Delete(target, recursive: true);
    }

    public static readonly WidgetBundle Bundle = new(Version,
    [
        Widget("power", "source", [new("out", "bottom", 0.5, true)]),
        Widget("busbar", "conductor", [], dynamic: true),
        Widget("breaker", "switch", [new("top", "top", 0.5, true), new("bottom", "bottom", 0.5, true)],
            new("conditional", "status", ToJson(true), [["top", "bottom"]]),
            new Dictionary<string, TagSlot>
            {
                ["status"] = new("Status", ["bool"], "read", true),
                ["cmdClose"] = new("Close", ["bool"], "write", false),
                ["cmdOpen"] = new("Open", ["bool"], "write", false),
                ["interlock"] = new("Interlock", ["bool"], "read", false)
            }),
        Widget("equipment-image", "none", [new("in", "top", 0.5, true), new("out", "bottom", 0.5, true)]) with
        {
            PropsSchema = new Dictionary<string, WidgetProperty> { ["image"] = new("asset", "Image") },
            DynamicSlots = new Dictionary<string, TagSlot> { ["^temp[1-6]$"] = new("Temperature", ["float64"], "read", false) }
        }
    ]);

    public static readonly ScreenDefinition Screen = new(Version, "main", "Main", 7,
        new(1000, 700, 10, "--hmi-bg-canvas"),
        [
            Node("source", "power"),
            Node("qf", "breaker", new Dictionary<string, string>
            {
                ["status"] = Status, ["cmdClose"] = Close, ["cmdOpen"] = Open, ["interlock"] = Interlock
            }, new Dictionary<string, JsonElement> { ["label"] = ToJson("1QF") }),
            Node("bus", "busbar", props: new Dictionary<string, JsonElement> { ["portCount"] = ToJson(3) }),
            Node("image", "equipment-image", new Dictionary<string, string> { ["temp1"] = "temperature" },
                new Dictionary<string, JsonElement> { ["image"] = ToJson("assets/device.svg"), ["topologyRole"] = ToJson("terminal") })
        ],
        [
            Edge("up", "source", "out", "qf", "top"),
            Edge("down", "qf", "bottom", "bus", "p1"),
            Edge("fanout", "bus", "p20", "image", "in")
        ]);

    public static ScreenNode Node(string id, string widget, IReadOnlyDictionary<string, string>? bindings = null,
        IReadOnlyDictionary<string, JsonElement>? props = null) =>
        new(id, widget, 10, 10, 20, 20, props ?? new Dictionary<string, JsonElement>(),
            bindings ?? new Dictionary<string, string>());

    public static ScreenEdge Edge(string id, string from, string fromPort, string to, string toPort) =>
        new(id, new(from, fromPort), new(to, toPort), "cable");

    public static JsonElement ToJson<T>(T value) => JsonSerializer.SerializeToElement(value);

    public static TagRuntimeValue Value(string tag, bool value, string quality = "simulated") => new(tag, ToJson(value), quality, 1);

    private static WidgetManifest Widget(string id, string role, IReadOnlyList<WidgetPort> ports,
        Conduction? conduction = null, IReadOnlyDictionary<string, TagSlot>? slots = null, bool dynamic = false) =>
        new(Version, id, "1.0.0", id, "electrical", "svg", new(20, 20), true, true,
            new Dictionary<string, WidgetProperty>(), slots ?? new Dictionary<string, TagSlot>(), ports,
            new(role, conduction), [], dynamic);
}

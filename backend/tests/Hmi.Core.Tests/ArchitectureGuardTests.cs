using System.Text.Json;
using System.Xml.Linq;
using Hmi.Core;
using Hmi.Runtime.Ads;

namespace Hmi.Core.Tests;

public sealed class ArchitectureGuardTests
{
    private static string FindRepoRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "backend", "HmiPlatform.sln")) &&
                Directory.Exists(Path.Combine(dir.FullName, "schemas")))
            {
                return dir.FullName;
            }
        }
        throw new DirectoryNotFoundException("Unable to locate repository root.");
    }

    [Fact]
    public void HmiAiProjectOnlyReferencesHmiCore()
    {
        var csprojPath = Path.Combine(FindRepoRoot(), "backend", "Hmi.Ai", "Hmi.Ai.csproj");
        var doc = XDocument.Load(csprojPath);
        var refs = doc.Descendants("ProjectReference")
            .Select(e => (e.Attribute("Include")?.Value ?? "").Replace('\\', '/'))
            .OrderBy(v => v, StringComparer.Ordinal)
            .ToArray();

        Assert.Equal(["../Hmi.Core/Hmi.Core.csproj"], refs);
    }

    [Fact]
    public void AdsReadOnlyClientExposesOnlyReadOnlyOperations()
    {
        var methods = typeof(IAdsReadOnlyClient)
            .GetMethods()
            .Select(m => m.Name)
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToArray();

        string[] expected =
        [
            "ConnectAsync",
            "CreateVariableHandlesAsync",
            "LoadSymbolsAsync",
            "ReadStateAsync",
            "ReleaseVariableHandlesAsync",
            "SumHandleReadAsync",
        ];

        Assert.Equal(expected, methods);
    }

    [Fact]
    public void SchemasParseAndDeclareDraft202012()
    {
        var schemasDir = Path.Combine(FindRepoRoot(), "schemas");
        string[] expectedFiles =
        [
            "project.schema.json",
            "screen.schema.json",
            "tags.schema.json",
            "widget-manifest.schema.json",
        ];

        foreach (var file in expectedFiles)
        {
            var path = Path.Combine(schemasDir, file);
            Assert.True(File.Exists(path), $"Missing schema file: {file}");
            using var doc = JsonDocument.Parse(File.ReadAllText(path));
            var schemaUri = doc.RootElement.GetProperty("$schema").GetString();
            Assert.Contains("2020-12", schemaUri);
        }
    }

    [Fact]
    public void WidgetManifestBundleMatchesDiskWidgets()
    {
        var root = FindRepoRoot();
        var bundlePath = Path.Combine(root, "schemas", "widget-manifests.bundle.json");
        var widgetsDir = Path.Combine(root, "frontend", "src", "widgets");

        var bundle = JsonSerializer.Deserialize<WidgetBundle>(File.ReadAllText(bundlePath), HmiJson.Options);
        Assert.NotNull(bundle);

        var bundleIds = bundle.Widgets.Select(w => w.Id).OrderBy(id => id, StringComparer.Ordinal).ToArray();
        var diskIds = Directory.GetDirectories(widgetsDir)
            .Select(Path.GetFileName)
            .Where(name => !string.IsNullOrEmpty(name) && name != "_shared")
            .OrderBy(id => id, StringComparer.Ordinal)
            .ToArray();

        Assert.Equal(diskIds, bundleIds);
    }

    [Fact]
    public void BlankDefaultProjectPassesValidationWithZeroErrorsAndWarnings()
    {
        var root = FindRepoRoot();
        var blankDir = Path.Combine(root, "projects", "blank");
        var bundlePath = Path.Combine(root, "schemas", "widget-manifests.bundle.json");

        var load = ProjectLoader.Load(blankDir, bundlePath);
        Assert.NotNull(load.Snapshot);
        Assert.True(load.Report.Valid, string.Join(Environment.NewLine, load.Report.Diagnostics.Select(d => $"{d.Code}:{d.Message}")));
        Assert.Empty(load.Report.Diagnostics);
    }

    [Fact]
    public void LiveWriteOperationsAreExplicitlyDisposedWhereCreated()
    {
        var runtimeDir = Path.Combine(FindRepoRoot(), "backend", "Hmi.Runtime");
        var files = Directory.GetFiles(runtimeDir, "*.cs", SearchOption.AllDirectories)
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}")
                && !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}"));

        var creatorFiles = 0;
        foreach (var file in files)
        {
            var text = File.ReadAllText(file);
            if (!text.Contains("AdsWriteDriver.Create(", StringComparison.Ordinal) &&
                !text.Contains("S7WriteDriver.Create(", StringComparison.Ordinal) &&
                !text.Contains("ModbusWriteDriver.Create(", StringComparison.Ordinal))
            {
                continue;
            }
            creatorFiles++;
            var hasDisposal = text.Contains("await using", StringComparison.Ordinal) ||
                text.Contains(".DisposeAsync()", StringComparison.Ordinal);
            Assert.True(hasDisposal, $"{Path.GetFileName(file)} creates a LiveWriteOperation without awaiting DisposeAsync / await using.");
        }
        Assert.True(creatorFiles > 0, "Expected at least one runtime file creating LiveWriteOperation.");
    }
}

using System.Text;

namespace Hmi.Core.Tests;

public sealed class ProjectLoaderConcurrencyTests
{
    private const string CatalogFile = "tags.json";

    [Fact]
    public async Task ConcurrentParsesPreserveCatalogValidationAndDiagnostics()
    {
        var valid = Catalog(""" "rawType": "float32", """);
        var legacy = Catalog("");
        var invalid = new[]
        {
            (Catalog(""" "rawType": "float64", """), "rawType"),
            (Catalog(""" "rawType": null, """), "rawType"),
            (Catalog(""" "byteOrder": "ABDC", """), "byteOrder")
        };
        var expectedFailures = invalid.Select(input =>
        {
            var (bytes, field) = input;
            var expected = Rejection(bytes);
            Assert.Contains(expected, diagnostic =>
                diagnostic is { Code: "HMI011", Severity: "error", File: CatalogFile } &&
                diagnostic.Path == $"/tags/0/address/modbus/{field}");
            return (bytes, expected);
        }).ToArray();

        const int workerCount = 8;
        var ct = TestContext.Current.CancellationToken;
        using var start = new Barrier(workerCount);
        // Give each worker a thread so the concurrent start does not depend on the thread pool.
        await Task.WhenAll(Enumerable.Range(0, workerCount).Select(_ => Task.Factory.StartNew(() =>
        {
            start.SignalAndWait(ct);
            for (var iteration = 0; iteration < 64; iteration++)
            {
                ct.ThrowIfCancellationRequested();
                Assert.Equal("float32", Address(valid).RawType);
                var legacyAddress = Address(legacy);
                Assert.Null(legacyAddress.RawType);
                Assert.Equal("ABCD", legacyAddress.ByteOrder);

                foreach (var (bytes, expected) in expectedFailures)
                    Assert.Equal<Diagnostic>(expected, Rejection(bytes));
            }
        }, ct, TaskCreationOptions.LongRunning, TaskScheduler.Default)));
    }

    private static ModbusAddress Address(byte[] bytes) =>
        ProjectLoader.Parse<TagCatalog>(bytes, CatalogFile).Data.Tags[0].Address!.Modbus!;

    private static IReadOnlyList<Diagnostic> Rejection(byte[] bytes) =>
        Assert.Throws<ProjectFileException>(() => ProjectLoader.Parse<TagCatalog>(bytes, CatalogFile)).Diagnostics;

    private static byte[] Catalog(string mappingProperties) => Encoding.UTF8.GetBytes($$"""
        {
          "schemaVersion": "1.0",
          "devices": [{"id": "sim", "protocol": "simulator", "enabled": true}],
          "tags": [{
            "id": "temperature", "name": "Temperature", "deviceId": "sim", "dataType": "float32", "access": "ro",
            "address": {"modbus": { {{mappingProperties}} "area": "inputRegister", "offset": 32768 } }
          }]
        }
        """);
}

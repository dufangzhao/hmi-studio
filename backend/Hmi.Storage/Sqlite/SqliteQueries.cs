using System.Text.Json;
using Hmi.Core;
using Microsoft.Data.Sqlite;

namespace Hmi.Storage.Sqlite;

internal static class SqliteQueries
{
    public static SqliteCommand Command(SqliteConnection connection, string sql, SqliteTransaction? transaction = null,
        params (string Name, object? Value)[] parameters)
    {
        var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = sql;
        foreach (var (name, value) in parameters)
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        return command;
    }

    public static string? Text(this SqliteDataReader row, int index) => row.IsDBNull(index) ? null : row.GetString(index);
    public static long? Integer(this SqliteDataReader row, int index) => row.IsDBNull(index) ? null : row.GetInt64(index);
    public static double? Real(this SqliteDataReader row, int index) => row.IsDBNull(index) ? null : row.GetDouble(index);

    public static string JsonText(JsonElement value) => value.ValueKind == JsonValueKind.Undefined ? "null" : value.GetRawText();
    public static JsonElement Json(this SqliteDataReader row, int index) =>
        row.Text(index) is { } json ? JsonSerializer.Deserialize<JsonElement>(json) : HmiJson.Null;
}

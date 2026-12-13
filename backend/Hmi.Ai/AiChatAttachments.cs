using System.Text;
using Hmi.Core;

namespace Hmi.Ai;

// Attachments travel with one chat request only. The browser sends plain Base64 and a file name; neither is
// ever resolved as a local path, stored, logged, or merged into the system prompt.
public sealed record AiChatAttachment(string? Name = null, string? MediaType = null, string? DataBase64 = null);

internal enum AiAttachmentKind
{
    Image,
    Pdf,
    Text
}

internal sealed record PreparedAttachment(string Name, string MediaType, AiAttachmentKind Kind,
    string? DataBase64, string? Text);

internal static class AiAttachments
{
    public const int MaxCount = 4;
    public const int MaxFileBytes = 5 * 1024 * 1024;
    public const int MaxTotalBytes = 10 * 1024 * 1024;
    public const int MaxTextBytes = 256 * 1024;
    public const int MaxNameLength = 255;

    private const string SupportedNames =
        ".png, .jpg, .jpeg, .webp, .pdf, .txt, .md, .csv, .json, and .log";

    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false,
        throwOnInvalidBytes: true);

    private static readonly Dictionary<string, (string MediaType, AiAttachmentKind Kind)> Types =
        new(StringComparer.OrdinalIgnoreCase)
        {
            [".png"] = ("image/png", AiAttachmentKind.Image),
            [".jpg"] = ("image/jpeg", AiAttachmentKind.Image),
            [".jpeg"] = ("image/jpeg", AiAttachmentKind.Image),
            [".webp"] = ("image/webp", AiAttachmentKind.Image),
            [".pdf"] = ("application/pdf", AiAttachmentKind.Pdf),
            [".txt"] = ("text/plain", AiAttachmentKind.Text),
            [".md"] = ("text/markdown", AiAttachmentKind.Text),
            [".csv"] = ("text/csv", AiAttachmentKind.Text),
            [".json"] = ("application/json", AiAttachmentKind.Text),
            [".log"] = ("text/plain", AiAttachmentKind.Text)
        };

    public static IReadOnlyList<PreparedAttachment> Validate(AiChatAttachment?[]? attachments)
    {
        if (attachments is not { Length: > 0 }) return [];
        if (attachments.Length > MaxCount)
            throw Invalid($"attachments must contain at most {MaxCount} files.");

        var result = new List<PreparedAttachment>(attachments.Length);
        var totalBytes = 0;
        for (var index = 0; index < attachments.Length; index++)
        {
            var label = $"attachments[{index}]";
            if (attachments[index] is not { } attachment) throw Invalid($"{label} must be an object.");

            var name = HmiJson.TrimEditorText(attachment.Name ?? "");
            if (name.Length == 0) throw Invalid($"{label}.name is required.");
            if (name.Length > MaxNameLength)
                throw Invalid($"{label}.name must be at most {MaxNameLength} characters.");
            if (name is "." or ".." || name.Any(ch => ch is '/' or '\\' or ':' || char.IsControl(ch)))
                throw Invalid($"{label}.name must be a plain file name without a directory path or control characters.");

            // The extension selects the wire format. Only these formats are forwarded to the provider.
            if (!Types.TryGetValue(Path.GetExtension(name), out var type))
                throw Invalid($"{label}.name must end with one of {SupportedNames}.");

            var mediaType = (attachment.MediaType ?? "").Trim().ToLowerInvariant();
            if (mediaType.Length == 0) throw Invalid($"{label}.mediaType is required.");
            if (!string.Equals(mediaType, type.MediaType, StringComparison.Ordinal))
                throw Invalid($"{label}.mediaType must be {type.MediaType} for a {Path.GetExtension(name)} file.");

            var encoded = attachment.DataBase64;
            if (string.IsNullOrEmpty(encoded)) throw Invalid($"{label}.dataBase64 is required.");
            if (encoded.StartsWith("data:", StringComparison.OrdinalIgnoreCase) ||
                encoded.Any(char.IsWhiteSpace))
                throw Invalid($"{label}.dataBase64 must be standard Base64 without a data URL prefix or whitespace.");
            if (encoded.Length % 4 != 0) throw Invalid(Base64Message(label));

            var padding = encoded.EndsWith("==", StringComparison.Ordinal) ? 2 :
                encoded.EndsWith('=') ? 1 : 0;
            var length = encoded.Length / 4 * 3 - padding;
            if (length <= 0) throw Invalid($"{label} must not be empty.");
            if (length > MaxFileBytes) throw Invalid($"{label} must be at most 5 MiB.");
            totalBytes += length;
            if (totalBytes > MaxTotalBytes) throw Invalid("attachments must total at most 10 MiB.");
            if (type.Kind == AiAttachmentKind.Text && length > MaxTextBytes)
                throw Invalid($"{label} must be at most 256 KiB as a text file.");

            var bytes = new byte[length];
            if (!Convert.TryFromBase64String(encoded, bytes, out var written) || written != length)
                throw Invalid(Base64Message(label));

            if (type.Kind != AiAttachmentKind.Text)
            {
                if (!MatchesHeader(type.MediaType, bytes))
                    throw Invalid($"{label} content does not match its file type.");
                result.Add(new(name, type.MediaType, type.Kind, encoded, null));
                continue;
            }

            string text;
            try { text = StrictUtf8.GetString(bytes); }
            catch (DecoderFallbackException) { throw Invalid($"{label} must be a valid UTF-8 text file."); }
            if (text.Length > 0 && text[0] == '\uFEFF') text = text[1..];
            result.Add(new(name, type.MediaType, type.Kind, null, text));
        }

        return result;
    }

    private static bool MatchesHeader(string mediaType, ReadOnlySpan<byte> data) => mediaType switch
    {
        "image/png" => data is [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ..],
        "image/jpeg" => data is [0xFF, 0xD8, 0xFF, ..],
        "image/webp" => data.Length >= 12 && data.StartsWith("RIFF"u8) && data[8..].StartsWith("WEBP"u8),
        "application/pdf" => data.StartsWith("%PDF-"u8),
        _ => false
    };

    // The final user message carries every attachment once. Images and PDFs stay inline data URLs; UTF-8
    // text is passed as plain user data with its file name, never as a system or tool message.
    public static object BuildUserContent(string text, IReadOnlyList<PreparedAttachment> attachments)
    {
        if (attachments.Count == 0) return text;
        var parts = new List<object>(attachments.Count + 1);
        if (!string.IsNullOrWhiteSpace(text)) parts.Add(new ProviderContentPart("text", Text: text));
        foreach (var attachment in attachments)
        {
            parts.Add(attachment.Kind switch
            {
                AiAttachmentKind.Image => new ProviderContentPart("image_url",
                    ImageUrl: new ProviderImageUrl(
                        $"data:{attachment.MediaType};base64,{attachment.DataBase64}")),
                AiAttachmentKind.Pdf => new ProviderContentPart("file",
                    File: new ProviderFile(attachment.Name,
                        $"data:{attachment.MediaType};base64,{attachment.DataBase64}")),
                _ => new ProviderContentPart("text", Text: $"File: {attachment.Name}\n{attachment.Text}")
            });
        }
        return parts;
    }

    private static string Base64Message(string label) => $"{label}.dataBase64 must be valid Base64.";
    private static AiChatInputException Invalid(string message) => new(message);
}

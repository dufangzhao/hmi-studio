using System.Text.Json;

namespace Hmi.Core;

public sealed record NodeRef(string ScreenId, string ScreenTitle, string NodeId, string WidgetId, string Label, string SlotKey);
public sealed record TagRefs(string TagId, IReadOnlyList<NodeRef> NodeRefs, bool AlarmConfigured, bool AlarmEnabled);

public static class TagRefFinder
{
    public static TagRefs Find(ProjectSnapshot project, string tagId)
    {
        var references = new List<NodeRef>();
        foreach (var screen in project.Screens.Values.Select(file => file.Data))
        foreach (var node in screen.Nodes)
        foreach (var (slot, boundId) in node.TagBindings)
        {
            if (boundId != tagId) continue;
            var label = node.Props.TryGetValue("label", out var prop) && prop.ValueKind == JsonValueKind.String
                ? prop.GetString()! : node.Id;
            references.Add(new(screen.Id, project.ScreenTitle(screen), node.Id, node.WidgetId, label, slot));
        }

        var alarm = project.Tags.Data.Tags.FirstOrDefault(tag => tag.Id == tagId)?.Alarm;
        return new(tagId, references, alarm is not null, alarm?.Enabled == true);
    }
}

using System.Reflection;
using Hmi.Core;
using Hmi.Runtime;

namespace Hmi.AdsBench;

/// <summary>
/// Bridges the benchmark harness to the real production <see cref="InMemoryTagStore"/>.
/// The backend exposes <c>Apply</c> as internal (used by ProjectSession); reflection invokes that exact
/// production method so the benchmark exercises the real continuity-id and quality behavior without
/// changing backend visibility or code.
/// </summary>
public static class StoreBridge
{
    private static readonly MethodInfo ApplyMethod = typeof(InMemoryTagStore)
        .GetMethod("Apply", BindingFlags.Instance | BindingFlags.NonPublic)
        ?? throw new InvalidOperationException("InMemoryTagStore.Apply was not found.");

    public static IReadOnlyList<TagRuntimeValue> Apply(
        InMemoryTagStore store,
        IReadOnlyList<TagRuntimeValue> changes,
        IReadOnlyCollection<string>? removed = null)
    {
        try
        {
            return (IReadOnlyList<TagRuntimeValue>)ApplyMethod.Invoke(store, [changes, removed])!;
        }
        catch (TargetInvocationException error) when (error.InnerException is not null)
        {
            throw error.InnerException;
        }
    }
}

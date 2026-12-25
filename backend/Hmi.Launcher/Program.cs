using System.Text;
using Hmi.Core;
using Hmi.Server;

namespace Hmi.Launcher;

internal sealed record LaunchStartupOptions(string? ProfileQuery, bool AutoStart, bool StartMinimized);

internal static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        if (args.Length > 0 && string.Equals(args[0], "--serve", StringComparison.Ordinal))
            return RunHeadlessServer(args[1..]);

        var options = ParseGuiArgs(args);
        var app = new App(options);
        app.InitializeComponent();
        return app.Run();
    }

    private static int RunHeadlessServer(string[] serverArgs)
    {
        try
        {
            Console.OutputEncoding = Encoding.UTF8;
            Console.Error.Write("");
        }
        catch { }

        try
        {
            var webApp = HmiApplication.Build(serverArgs);
            webApp.Run();
            return 0;
        }
        catch (ProjectFileException ex)
        {
            Console.Error.WriteLine("ProjectFileException: 工程校验未通过，无法启动服务。");
            foreach (var diag in ex.Diagnostics)
                Console.Error.WriteLine($"  [{diag.Severity}] {diag.Code} {diag.File}{diag.Path}: {diag.Message}");
            return 2;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.ToString());
            return 1;
        }
    }

    private static LaunchStartupOptions ParseGuiArgs(string[] args)
    {
        string? profile = null;
        var autoStart = false;
        var minimized = false;

        for (var i = 0; i < args.Length; i++)
        {
            var arg = args[i];
            if (string.Equals(arg, "--autostart", StringComparison.OrdinalIgnoreCase))
            {
                autoStart = true;
            }
            else if (string.Equals(arg, "--minimized", StringComparison.OrdinalIgnoreCase))
            {
                minimized = true;
            }
            else if (arg.StartsWith("--profile=", StringComparison.OrdinalIgnoreCase))
            {
                profile = arg["--profile=".Length..].Trim();
            }
            else if (string.Equals(arg, "--profile", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
            {
                profile = args[++i].Trim();
            }
        }

        return new LaunchStartupOptions(profile, autoStart, minimized);
    }
}

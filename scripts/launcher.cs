using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

internal static class MydexLauncher
{
    // A release may opt in to one existing local profile without relocating it.
    // An explicit environment override always wins, including QA profiles.
    private static string SelectDataDirectory(string root, out bool useFreshAppDataDefault)
    {
        useFreshAppDataDefault = false;
        string value = Environment.GetEnvironmentVariable("MYDEX_DATA_DIR");
        if (!String.IsNullOrWhiteSpace(value)) return Path.GetFullPath(value);
        string sidecar = Path.Combine(root, "Mydex.default-data-dir");
        string sidecarFile = MydexProfileImport.ExtendedLocalPath(sidecar);
        if (!File.Exists(sidecarFile))
        {
            useFreshAppDataDefault = true;
            value = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (String.IsNullOrWhiteSpace(value)) value = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (String.IsNullOrWhiteSpace(value)) throw new IOException("Windows did not provide a local application data directory.");
            return Path.GetFullPath(Path.Combine(value, "Mydex", "data"));
        }
        EnsureSafePath(sidecar);
        if (new FileInfo(sidecarFile).Length > 8192) throw new IOException("The default profile path is too large.");
        value = File.ReadAllText(sidecarFile).Trim();
        if (String.IsNullOrWhiteSpace(value) || value.IndexOfAny(new char[] { '\r', '\n', '\0', '"' }) >= 0 || !Path.IsPathRooted(value) || value.Length < 3 || value[1] != ':' || (value[2] != '\\' && value[2] != '/'))
            throw new IOException("The default profile must be one absolute local directory path.");
        string data = Path.GetFullPath(value);
        EnsureSafePath(data);
        // A missing shared profile must not silently become a fresh profile.
        if (!Directory.Exists(MydexProfileImport.ExtendedLocalPath(data))) throw new DirectoryNotFoundException("The configured Mydex profile is missing: " + data);
        return data;
    }

    private static void EnsureSafePath(string value)
    {
        string full = Path.GetFullPath(value);
        if (full.StartsWith("\\\\") || full.IndexOf('"') >= 0) throw new IOException("Mydex requires a local directory path.");
        foreach (string part in full.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar))
            if (String.Equals(part, ".codex", StringComparison.OrdinalIgnoreCase) || String.Equals(part, "WindowsApps", StringComparison.OrdinalIgnoreCase))
                throw new IOException("Mydex cannot use a protected installation or authentication directory.");
        string current = MydexProfileImport.ExtendedLocalPath(full);
        while (!String.IsNullOrEmpty(current))
        {
            try
            {
                if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("Mydex does not follow profile or runtime reparse points.");
            }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
            current = Path.GetDirectoryName(current);
        }
    }

    [STAThread]
    private static int Main()
    {
        try
        {
            string root = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            string executable = Path.Combine(root, "ChatGPT.exe");
            EnsureSafePath(executable);
            if (!File.Exists(MydexProfileImport.ExtendedLocalPath(executable))) throw new FileNotFoundException("The Mydex runtime is missing.", executable);
            bool useFreshAppDataDefault;
            string data = SelectDataDirectory(root, out useFreshAppDataDefault);
            EnsureSafePath(data);
            if (useFreshAppDataDefault) MydexProfileImport.Prepare(root, data);
            string chromium = Path.Combine(data, "chromium-native");
            EnsureSafePath(chromium);
            Directory.CreateDirectory(MydexProfileImport.ExtendedLocalPath(chromium));
            var start = new ProcessStartInfo();
            start.FileName = executable;
            start.WorkingDirectory = root;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.WindowStyle = ProcessWindowStyle.Normal;
            start.Arguments = "\"--user-data-dir=" + chromium + "\" --disable-background-networking --disable-component-update --disable-sync --no-first-run";
            start.EnvironmentVariables["MYDEX_DATA_DIR"] = data;
            start.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
            bool qa = Environment.GetEnvironmentVariable("MYDEX_LAUNCHER_QA") == "1" && !String.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("MYDEX_DATA_DIR"));
            if (!qa)
            {
                start.EnvironmentVariables.Remove("MYDEX_BROWSER_TEST_ORIGIN");
                start.EnvironmentVariables.Remove("MYDEX_TEST_MARKER");
            }
            start.EnvironmentVariables.Remove("MYDEX_LAUNCHER_QA");
            Process.Start(start);
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show("Mydex could not start.\n\n" + error.Message, "Mydex", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}

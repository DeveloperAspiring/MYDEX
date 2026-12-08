using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

// The inbox csc.exe otherwise emits an unversioned executable that uses legacy
// MAX_PATH normalization, including for temporary files during profile import.
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.6.2")]

// Imports only the Mydex conversation data needed to carry a user's history
// from an earlier portable release into a new standard AppData profile.
internal static class MydexProfileImport
{
    private const int ReparsePoint = 0x400;
    private static readonly string[] LegacyNames = new string[] {
        "Mydex-0.17.0-Desktop", "Qwen-Mydex", "Mydex-0.16.2-Desktop"
    };
    private static readonly string[] NativeDatabases = new string[] {
        "state_5.sqlite", "thread_history_1.sqlite"
    };

    [StructLayout(LayoutKind.Sequential)]
    private struct ByHandleFileInformation
    {
        public uint FileAttributes;
        public uint CreationTimeLow, CreationTimeHigh;
        public uint LastAccessTimeLow, LastAccessTimeHigh;
        public uint LastWriteTimeLow, LastWriteTimeHigh;
        public uint VolumeSerialNumber;
        public uint FileSizeHigh, FileSizeLow;
        public uint NumberOfLinks;
        public uint FileIndexHigh, FileIndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(IntPtr handle, out ByHandleFileInformation information);

    private sealed class CopyEntry
    {
        internal string Source;
        internal string Relative;
        internal FileStream Input;
        internal long Length;
        internal DateTime LastWriteUtc;
        internal string SanitizedText;
    }

    internal static void Prepare(string runtimeRoot, string destination)
    {
        if (String.IsNullOrWhiteSpace(runtimeRoot)) throw new ArgumentException("런타임 경로가 비어 있습니다.", "runtimeRoot");
        if (String.IsNullOrWhiteSpace(destination)) throw new ArgumentException("프로필 경로가 비어 있습니다.", "destination");
        string runtime = ExtendedLocalPath(runtimeRoot);
        string target = ExtendedLocalPath(destination);
        EnsureNoReparseAncestors(runtime);
        EnsureNoReparseAncestors(Path.GetDirectoryName(target));

        using (Mutex mutex = new Mutex(false, MutexName(Path.GetFullPath(destination))))
        {
            bool acquired = false;
            try
            {
                try { acquired = mutex.WaitOne(); }
                catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) throw new IOException("프로필 가져오기 잠금을 얻지 못했습니다.");

                if (Directory.Exists(target))
                {
                    EnsureDirectory(target);
                    if (Directory.GetFileSystemEntries(target).Length != 0) return;
                }
                else if (File.Exists(target))
                    throw new IOException("프로필 경로에 파일이 있습니다: " + target);

                string parent = Path.GetDirectoryName(target);
                if (!Directory.Exists(parent)) Directory.CreateDirectory(parent);
                EnsureNoReparseAncestors(parent);

                string source = FindLegacy(runtime);
                if (source == null)
                {
                    if (!Directory.Exists(target)) Directory.CreateDirectory(target);
                    return;
                }
                List<FileStream> heldLocks = new List<FileStream>();
                List<CopyEntry> inventory = new List<CopyEntry>();
                string stage = Path.Combine(parent, ".mydex-profile-import-" + Guid.NewGuid().ToString("N"));
                bool targetWasEmpty = Directory.Exists(target);
                bool stageOwned = false;
                try
                {
                    if (source != null)
                    {
                        LockLegacyChromium(source, heldLocks);
                        inventory = BuildInventory(source);
                        if (!ContainsEssentialHistory(inventory)) throw new IOException("이전 프로필의 대화 기록을 확인할 수 없습니다.");
                        OpenStableInputs(inventory, heldLocks);
                        VerifyInventoryStable(source, inventory);
                    }

                    Directory.CreateDirectory(stage);
                    stageOwned = true;
                    if (source != null) CopyInventory(inventory, stage);

                    if (targetWasEmpty)
                    {
                        EnsureDirectory(target);
                        if (Directory.GetFileSystemEntries(target).Length != 0)
                            throw new IOException("프로필 폴더에 가져오기 중 새 파일이 생겼습니다. 해당 파일을 확인한 뒤 다시 실행하세요.");
                        Directory.Delete(target, false);
                    }
                    try
                    {
                        Directory.Move(stage, target);
                        stageOwned = false;
                    }
                    catch
                    {
                        if (targetWasEmpty && !Directory.Exists(target)) Directory.CreateDirectory(target);
                        throw;
                    }
                }
                finally
                {
                    for (int i = heldLocks.Count - 1; i >= 0; i--) heldLocks[i].Dispose();
                    if (stageOwned) DeleteOwnedTree(stage);
                }
            }
            finally { if (acquired) mutex.ReleaseMutex(); }
        }
    }

    // Use extended paths only inside file APIs. Electron and the user's
    // environment continue to receive regular absolute drive paths.
    internal static string ExtendedLocalPath(string path)
    {
        string full = Path.GetFullPath(path);
        if (full.Length < 3 || full[1] != ':' || full[2] != '\\')
            throw new IOException("Mydex requires a local directory path.");
        return @"\\?\" + full;
    }

    private static string MutexName(string target)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(target.ToUpperInvariant());
        using (SHA256 sha = SHA256.Create())
        {
            byte[] digest = sha.ComputeHash(bytes);
            StringBuilder name = new StringBuilder("Local\\MydexProfileImport-");
            for (int i = 0; i < digest.Length; i++) name.Append(digest[i].ToString("x2"));
            return name.ToString();
        }
    }

    private static void EnsureNoReparseAncestors(string path)
    {
        string current = path;
        while (!String.IsNullOrEmpty(current))
        {
            if (Directory.Exists(current) || File.Exists(current))
            {
                if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("프로필 가져오기는 링크 또는 재분석 지점을 따라가지 않습니다: " + current);
            }
            string parent = Path.GetDirectoryName(current);
            if (String.IsNullOrEmpty(parent) || String.Equals(parent, current, StringComparison.OrdinalIgnoreCase)) break;
            current = parent;
        }
    }

    private static void EnsureDirectory(string path)
    {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0 || !Directory.Exists(path))
            throw new IOException("일반 디렉터리 프로필이 필요합니다: " + path);
    }

    private static string FindLegacy(string runtime)
    {
        List<string> roots = new List<string>();
        roots.Add(Path.Combine(runtime, "data"));
        string parent = Path.GetDirectoryName(runtime);
        if (!String.IsNullOrEmpty(parent))
        {
            for (int i = 0; i < LegacyNames.Length; i++)
                roots.Add(Path.Combine(parent, LegacyNames[i], "data"));
        }
        for (int i = 0; i < roots.Count; i++)
        {
            string candidate = roots[i];
            if (!Directory.Exists(candidate)) continue;
            EnsureNoReparseAncestors(candidate);
            EnsureDirectory(candidate);
            string conversations = Path.Combine(candidate, "conversations.json");
            if (File.Exists(conversations)) return candidate;
        }
        return null;
    }

    private static void LockLegacyChromium(string source, List<FileStream> locks)
    {
        string[] names = new string[] {
            Path.Combine(source, "chromium-native", "lockfile"),
            Path.Combine(source, "chromium", "lockfile")
        };
        for (int i = 0; i < names.Length; i++)
        {
            string path = names[i];
            EnsureNoReparseAncestors(path);
            if (!File.Exists(path)) continue;
            try
            {
                if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("잠금 파일이 링크입니다.");
                locks.Add(new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.None));
            }
            catch (Exception error)
            {
                throw new IOException("이전 Mydex가 실행 중이거나 Chromium 잠금 파일을 확인할 수 없습니다. 이전 앱을 완전히 닫고 다시 실행하세요. (" + path + ")", error);
            }
        }
    }

    private static List<CopyEntry> BuildInventory(string source)
    {
        List<CopyEntry> entries = new List<CopyEntry>();
        AddFile(source, "conversations.json", "conversations.json", true, entries);
        AddTree(source, "private-attachments", "private-attachments", entries);
        AddTree(source, Path.Combine("engine", "sessions"), Path.Combine("engine", "sessions"), entries);
        AddTree(source, Path.Combine("engine", "archived_sessions"), Path.Combine("engine", "archived_sessions"), entries);

        string engine = Path.Combine(source, "engine");
        EnsureNoReparseAncestors(engine);
        for (int i = 0; i < NativeDatabases.Length; i++)
        {
            string name = NativeDatabases[i];
            string db = Path.Combine(engine, name);
            AddFile(engine, name, Path.Combine("engine", name), true, entries);
            AddFile(engine, name + "-wal", Path.Combine("engine", name + "-wal"), true, entries);
            // A shared memory sidecar is transient and is rebuilt by SQLite.
        }
        AddSanitizedSettings(source, entries);
        entries.Sort(delegate(CopyEntry a, CopyEntry b) { return String.CompareOrdinal(a.Relative, b.Relative); });
        return entries;
    }

    private static void AddTree(string root, string relative, string outputRelative, List<CopyEntry> entries)
    {
        string path = Path.Combine(root, relative);
        EnsureNoReparseAncestors(path);
        if (!Directory.Exists(path)) return;
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) return;
        foreach (string child in Directory.GetFileSystemEntries(path))
        {
            string name = Path.GetFileName(child);
            string childRelative = Path.Combine(relative, name);
            string childOutput = Path.Combine(outputRelative, name);
            FileAttributes attributes = File.GetAttributes(child);
            if ((attributes & FileAttributes.ReparsePoint) != 0) continue;
            if ((attributes & FileAttributes.Directory) != 0) AddTree(root, childRelative, childOutput, entries);
            else if ((attributes & FileAttributes.Device) == 0 && AllowedTreeFile(outputRelative, name))
                AddFile(root, childRelative, childOutput, false, entries);
        }
    }

    private static bool AllowedTreeFile(string directory, string name)
    {
        string ext = Path.GetExtension(name);
        if (String.Equals(directory, "private-attachments", StringComparison.OrdinalIgnoreCase))
            return System.Text.RegularExpressions.Regex.IsMatch(name, "^(img-[a-f0-9]{64}\\.json|[a-f0-9]{64}\\.bin)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        return System.Text.RegularExpressions.Regex.IsMatch(name, "^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\\.jsonl$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    }

    private static void AddFile(string root, string relative, string outputRelative, bool essential, List<CopyEntry> entries)
    {
        string path = Path.Combine(root, relative);
        EnsureNoReparseAncestors(path);
        if (!File.Exists(path)) return;
        FileAttributes attributes = File.GetAttributes(path);
        if ((attributes & FileAttributes.ReparsePoint) != 0)
        {
            if (essential) throw new IOException("필수 이전 기록 파일이 링크입니다: " + path);
            return;
        }
        entries.Add(new CopyEntry { Source = path, Relative = outputRelative });
    }

    private static void AddSanitizedSettings(string source, List<CopyEntry> entries)
    {
        string path = Path.Combine(source, "settings.json");
        if (!File.Exists(path)) return;
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) return;
        try
        {
            FileInfo info = new FileInfo(path);
            if (info.Length > 1024 * 1024) return;
            Dictionary<string, object> original;
            using (FileStream input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (LinkCount(input) != 1) return;
                using (StreamReader reader = new StreamReader(input, Encoding.UTF8, true))
                    original = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
            }
            if (original == null) return;
            Dictionary<string, object> clean = new Dictionary<string, object>();
            CopyModel(original, clean);
            CopyApiKeyName(original, clean);
            CopyChoice(original, clean, "reasoningEffort", new string[] { "default", "none", "low", "medium", "high" });
            CopyChoice(original, clean, "reasoningSupport", new string[] { "unverified", "strata" });
            CopyNumber(original, clean, "timeoutMs", 1000, 300000);
            CopyNumber(original, clean, "contextWindow", 1024, 262144);
            object baseUrl;
            if (original.TryGetValue("baseUrl", out baseUrl) && baseUrl is string)
            {
                Uri uri;
                if (Uri.TryCreate((string)baseUrl, UriKind.Absolute, out uri) &&
                    (uri.Scheme == "http" || uri.Scheme == "https") &&
                    (uri.Host == "127.0.0.1" || uri.Host == "localhost" || uri.Host == "::1" || uri.Host == "[::1]") &&
                    String.IsNullOrEmpty(uri.UserInfo) && String.IsNullOrEmpty(uri.Query) && String.IsNullOrEmpty(uri.Fragment) &&
                    !System.Text.RegularExpressions.Regex.IsMatch((string)baseUrl, "%(2f|5c|2e|00)", System.Text.RegularExpressions.RegexOptions.IgnoreCase) &&
                    !ContainsControl((string)baseUrl))
                    clean["baseUrl"] = (string)baseUrl;
            }
            object protocol;
            if (original.TryGetValue("protocol", out protocol) && protocol is string && (string)protocol == "responses") clean["protocol"] = "responses";
            if (clean.Count == 0) return;
            string text = new JavaScriptSerializer().Serialize(clean);
            entries.Add(new CopyEntry { Source = path, Relative = "settings.json", SanitizedText = text });
        }
        catch { /* Invalid/unsupported settings are safely omitted. */ }
    }

    private static void CopyString(Dictionary<string, object> from, Dictionary<string, object> to, string key, int max)
    {
        object value;
        if (from.TryGetValue(key, out value) && value is string && ((string)value).Length <= max && !ContainsControl((string)value))
            to[key] = value;
    }

    private static bool ContainsControl(string value)
    {
        for (int i = 0; i < value.Length; i++) if (Char.IsControl(value[i])) return true;
        return false;
    }

    private static void CopyModel(Dictionary<string, object> from, Dictionary<string, object> to)
    {
        object value;
        if (from.TryGetValue("model", out value) && value is string && ((string)value).Length <= 256 && !ContainsControl((string)value)) to["model"] = value;
    }

    private static void CopyApiKeyName(Dictionary<string, object> from, Dictionary<string, object> to)
    {
        object value;
        if (from.TryGetValue("apiKeyEnv", out value) && value is string && System.Text.RegularExpressions.Regex.IsMatch((string)value, "^[A-Za-z_][A-Za-z0-9_]{0,127}$")) to["apiKeyEnv"] = value;
    }

    private static void CopyChoice(Dictionary<string, object> from, Dictionary<string, object> to, string key, string[] allowed)
    {
        object value;
        if (!from.TryGetValue(key, out value) || !(value is string)) return;
        for (int i = 0; i < allowed.Length; i++) if ((string)value == allowed[i]) { to[key] = value; return; }
    }

    private static void CopyNumber(Dictionary<string, object> from, Dictionary<string, object> to, string key, int min, int max)
    {
        object value;
        if (!from.TryGetValue(key, out value) || value == null) return;
        try
        {
            long number = Convert.ToInt64(value);
            if (number >= min && number <= max) to[key] = number;
        }
        catch { }
    }

    private static void OpenStableInputs(List<CopyEntry> entries, List<FileStream> locks)
    {
        for (int i = 0; i < entries.Count; i++)
        {
            CopyEntry entry = entries[i];
            FileAttributes attributes = File.GetAttributes(entry.Source);
            if ((attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("입력 파일이 링크로 변경되었습니다: " + entry.Source);
            FileStream stream = new FileStream(entry.Source, FileMode.Open, FileAccess.Read, FileShare.Read);
            try
            {
                if (LinkCount(stream) != 1) throw new IOException("하드 링크 입력 파일은 가져오지 않습니다: " + entry.Source);
                FileInfo info = new FileInfo(entry.Source);
                entry.Length = info.Length;
                entry.LastWriteUtc = info.LastWriteTimeUtc;
                entry.Input = stream;
                locks.Add(stream);
            }
            catch { stream.Dispose(); throw; }
        }
    }

    private static bool ContainsEssentialHistory(List<CopyEntry> entries)
    {
        for (int i = 0; i < entries.Count; i++) if (entries[i].Relative == "conversations.json") return true;
        return false;
    }

    private static void VerifyInventoryStable(string source, List<CopyEntry> original)
    {
        List<CopyEntry> current = BuildInventory(source);
        if (!ContainsEssentialHistory(current) || current.Count != original.Count)
            throw new IOException("가져올 이전 프로필 파일 목록이 바뀌었습니다. 앱을 닫고 다시 시도하세요.");
        HashSet<string> expected = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (int i = 0; i < original.Count; i++) expected.Add(original[i].Relative);
        for (int i = 0; i < current.Count; i++) if (!expected.Contains(current[i].Relative))
            throw new IOException("가져올 이전 프로필 파일 목록이 바뀌었습니다. 앱을 닫고 다시 시도하세요.");
    }

    private static uint LinkCount(FileStream stream)
    {
        ByHandleFileInformation info;
        if (!GetFileInformationByHandle(stream.SafeFileHandle.DangerousGetHandle(), out info))
            throw new IOException("Windows 파일 핸들 정보를 확인할 수 없습니다.", Marshal.GetExceptionForHR(Marshal.GetHRForLastWin32Error()));
        return info.NumberOfLinks;
    }

    private static void CopyInventory(List<CopyEntry> entries, string stage)
    {
        byte[] buffer = new byte[64 * 1024];
        for (int i = 0; i < entries.Count; i++)
        {
            CopyEntry entry = entries[i];
            string destination = Path.Combine(stage, entry.Relative);
            string directory = Path.GetDirectoryName(destination);
            if (!Directory.Exists(directory)) Directory.CreateDirectory(directory);
            if (entry.SanitizedText != null)
            {
                File.WriteAllText(destination, entry.SanitizedText, new UTF8Encoding(false));
                continue;
            }
            entry.Input.Position = 0;
            using (FileStream output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                int read;
                while ((read = entry.Input.Read(buffer, 0, buffer.Length)) > 0) output.Write(buffer, 0, read);
                output.Flush(true);
            }
            FileInfo info = new FileInfo(entry.Source);
            if (info.Length != entry.Length || info.LastWriteTimeUtc != entry.LastWriteUtc)
                throw new IOException("이전 프로필 파일이 복사 중 변경되었습니다. 앱을 닫고 다시 시도하세요: " + entry.Source);
        }
    }

    private static void DeleteOwnedTree(string path)
    {
        try
        {
            if (!Directory.Exists(path) && !File.Exists(path)) return;
            FileAttributes attr = File.GetAttributes(path);
            if ((attr & FileAttributes.ReparsePoint) != 0)
            {
                if ((attr & FileAttributes.Directory) != 0) Directory.Delete(path, false);
                else File.Delete(path);
                return;
            }
            if ((attr & FileAttributes.Directory) != 0)
            {
                foreach (string child in Directory.GetFileSystemEntries(path)) DeleteOwnedTree(child);
                Directory.Delete(path, false);
            }
            else File.Delete(path);
        }
        catch { /* A failed cleanup is harmless; leave only the owned staging path. */ }
    }
}

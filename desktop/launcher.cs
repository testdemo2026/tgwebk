using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

internal static class PortableLauncher {
  private static string Quote(string value) {
    var result = new StringBuilder("\"");
    int slashes = 0;
    foreach(char character in value) {
      if(character == '\\') { slashes++; continue; }
      if(character == '"') result.Append('\\', slashes * 2 + 1);
      else result.Append('\\', slashes);
      result.Append(character);
      slashes = 0;
    }
    result.Append('\\', slashes * 2);
    return result.Append('"').ToString();
  }

  [STAThread]
  private static int Main(string[] args) {
    try {
      string root = AppDomain.CurrentDomain.BaseDirectory;
      string data = Path.Combine(root, "TWeb Desktop Data");
      string temp = Path.Combine(data, "Temp");
      string roaming = Path.Combine(data, "System", "Roaming");
      string local = Path.Combine(data, "System", "Local");
      string home = Path.Combine(data, "System", "Profile");
      string logs = Path.Combine(data, "Logs");
      string logFile = Path.Combine(logs, "chromium.log");
      string dumps = Path.Combine(data, "CrashDumps");
      string cache = Path.Combine(data, "Cache");
      foreach(string directory in new[] {data, Path.Combine(data, "System"), temp, roaming, local, home, logs, dumps, cache, Path.Combine(root, "Downloads")}) {
        var info = Directory.CreateDirectory(directory);
        if((info.Attributes & FileAttributes.ReparsePoint) != 0)
          throw new IOException("Portable storage cannot use directory links: " + directory);
      }
      var start = new ProcessStartInfo(Path.Combine(root, "app", "tgwebk.exe"));
      start.UseShellExecute = false;
      start.WorkingDirectory = root;
      // Chromium can initialize storage before main.cjs runs.
      var paths = new[] {"--user-data-dir=" + data, "--disk-cache-dir=" + cache,
        "--crash-dumps-dir=" + dumps, "--log-file=" + logFile};
      start.Arguments = string.Join(" ", Array.ConvertAll(paths, Quote)) + " " +
        string.Join(" ", Array.ConvertAll(args, Quote));
      start.EnvironmentVariables["TEMP"] = temp;
      start.EnvironmentVariables["TMP"] = temp;
      start.EnvironmentVariables["TMPDIR"] = temp;
      start.EnvironmentVariables["APPDATA"] = roaming;
      start.EnvironmentVariables["LOCALAPPDATA"] = local;
      start.EnvironmentVariables["HOME"] = home;
      start.EnvironmentVariables["USERPROFILE"] = home;
      string drive = Path.GetPathRoot(home).TrimEnd('\\');
      start.EnvironmentVariables["HOMEDRIVE"] = drive;
      start.EnvironmentVariables["HOMEPATH"] = home.Substring(drive.Length);
      start.EnvironmentVariables["CHROME_LOG_FILE"] = logFile;
      start.EnvironmentVariables["ELECTRON_LOG_FILE"] = logFile;
      start.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
      using(var process = Process.Start(start)) {
        process.WaitForExit();
        return process.ExitCode;
      }
    } catch(Exception error) {
      MessageBox.Show("Please fully extract the application into a writable folder.\n" + error.Message,
        "tgwebk", MessageBoxButtons.OK, MessageBoxIcon.Error);
      return 1;
    }
  }
}

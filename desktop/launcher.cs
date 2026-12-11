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
      string logs = Path.Combine(data, "Logs");
      foreach(string directory in new[] {temp, roaming, local, logs}) Directory.CreateDirectory(directory);
      var start = new ProcessStartInfo(Path.Combine(root, "app", "TWeb Desktop.exe"));
      start.UseShellExecute = false;
      start.WorkingDirectory = root;
      start.Arguments = string.Join(" ", Array.ConvertAll(args, Quote));
      start.EnvironmentVariables["TEMP"] = temp;
      start.EnvironmentVariables["TMP"] = temp;
      start.EnvironmentVariables["TMPDIR"] = temp;
      start.EnvironmentVariables["APPDATA"] = roaming;
      start.EnvironmentVariables["LOCALAPPDATA"] = local;
      start.EnvironmentVariables["CHROME_LOG_FILE"] = Path.Combine(logs, "chromium.log");
      start.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
      using(var process = Process.Start(start)) {
        process.WaitForExit();
        return process.ExitCode;
      }
    } catch(Exception error) {
      MessageBox.Show("Please fully extract the application into a writable folder.\n" + error.Message,
        "TWeb Desktop", MessageBoxButtons.OK, MessageBoxIcon.Error);
      return 1;
    }
  }
}

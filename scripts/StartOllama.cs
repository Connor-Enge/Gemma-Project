using System;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;

static class Launcher {
    static int Main() {
        if (IsServerUp()) return 0;

        string ollama = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs", "Ollama", "ollama.exe");
        if (!File.Exists(ollama)) return 2;

        string logDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Ollama", "logs");
        Directory.CreateDirectory(logDir);

        var psi = new ProcessStartInfo(ollama, "serve") {
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
            RedirectStandardOutput = false,
            RedirectStandardError = false,
        };
        psi.EnvironmentVariables["OLLAMA_HOST"] = "127.0.0.1:11434";
        Process.Start(psi);

        for (int i = 0; i < 40; i++) {
            if (IsServerUp()) return 0;
            System.Threading.Thread.Sleep(250);
        }
        return 3;
    }

    static bool IsServerUp() {
        try {
            using (var c = new TcpClient()) {
                var task = c.ConnectAsync("127.0.0.1", 11434);
                return task.Wait(500) && c.Connected;
            }
        } catch { return false; }
    }
}

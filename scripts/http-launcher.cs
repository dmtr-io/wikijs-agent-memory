// Windowless launcher for the Wiki.js MCP HTTP service.
// Runs as a GUI-subsystem process, starts node.exe with CREATE_NO_WINDOW and keeps the child in a
// Job Object with KILL_ON_JOB_CLOSE so stopping the scheduled task never leaves an orphaned server.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class HttpLauncher
{
    private const int JobObjectExtendedLimitInformationClass = 9;
    private const uint JobObjectLimitKillOnJobClose = 0x2000;

    [StructLayout(LayoutKind.Sequential)]
    private struct JobObjectBasicLimitInformation
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobObjectExtendedLimitInformation
    {
        public JobObjectBasicLimitInformation BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr jobAttributes, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint infoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    private static string logFile;

    private static bool IsEnvironmentName(string name)
    {
        if (name.Length == 0) return false;
        for (int i = 0; i < name.Length; i++)
        {
            char c = name[i];
            bool allowed = (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
            if (!allowed) return false;
        }
        return true;
    }

    private static void Log(string line)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(logFile));
            string stamp = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
            File.AppendAllText(logFile, "[" + stamp + "] " + line + "\n", new UTF8Encoding(false));
        }
        catch
        {
            // The launcher is windowless: a logging failure must not open a dialog or block the server.
        }
    }

    private static int Main(string[] args)
    {
        try
        {
            string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
            logFile = Path.Combine(root, "logs", "http-service.log");
            if (args.Length < 2)
            {
                Log("launcher error: usage: wikijs-agent-memory-http.exe <node.exe> <http-service.js>");
                return 2;
            }
            string nodeExe = args[0];
            string entry = args[1];
            if (!File.Exists(nodeExe))
            {
                Log("launcher error: node.exe not found: " + nodeExe);
                return 3;
            }
            if (!File.Exists(entry))
            {
                Log("launcher error: service entry not found: " + entry);
                return 4;
            }

            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero)
            {
                Log("launcher error: CreateJobObject failed: " + Marshal.GetLastWin32Error());
                return 5;
            }
            try
            {
                JobObjectExtendedLimitInformation info = new JobObjectExtendedLimitInformation();
                info.BasicLimitInformation.LimitFlags = JobObjectLimitKillOnJobClose;
                int length = Marshal.SizeOf(typeof(JobObjectExtendedLimitInformation));
                IntPtr buffer = Marshal.AllocHGlobal(length);
                try
                {
                    Marshal.StructureToPtr(info, buffer, false);
                    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformationClass, buffer, (uint)length))
                    {
                        Log("launcher error: SetInformationJobObject failed: " + Marshal.GetLastWin32Error());
                        return 6;
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(buffer);
                }

                ProcessStartInfo startInfo = new ProcessStartInfo();
                startInfo.FileName = nodeExe;
                startInfo.Arguments = "\"" + entry + "\"";
                startInfo.WorkingDirectory = root;
                startInfo.UseShellExecute = false;
                startInfo.CreateNoWindow = true;
                int overrides = 0;
                for (int index = 2; index < args.Length; index++)
                {
                    string assignment = args[index];
                    int separator = assignment.IndexOf('=');
                    if (separator <= 0)
                    {
                        Log("launcher error: expected WIKIJS_* environment assignment, got an invalid argument");
                        return 10;
                    }
                    string name = assignment.Substring(0, separator);
                    string value = assignment.Substring(separator + 1);
                    if (!name.StartsWith("WIKIJS_", StringComparison.Ordinal) || !IsEnvironmentName(name))
                    {
                        Log("launcher error: only WIKIJS_* environment variables are allowed, got " + name);
                        return 11;
                    }
                    startInfo.EnvironmentVariables[name] = value;
                    overrides++;
                }

                int restarts = 0;
                while (true)
                {
                    Process child;
                    try
                    {
                        child = Process.Start(startInfo);
                    }
                    catch (Exception error)
                    {
                        Log("launcher error: cannot start node: " + error.Message);
                        return 7;
                    }
                    if (child == null)
                    {
                        Log("launcher error: Process.Start returned no process");
                        return 8;
                    }
                    using (child)
                    {
                        if (!AssignProcessToJobObject(job, child.Handle))
                        {
                            Log("launcher error: AssignProcessToJobObject failed: " + Marshal.GetLastWin32Error());
                            try { child.Kill(); } catch { }
                            return 9;
                        }
                        Log("launcher: node started, pid=" + child.Id + ", hidden console, env overrides=" + overrides);
                        child.WaitForExit();
                        int code = child.ExitCode;
                        Log("launcher: node exited, pid=" + child.Id + ", code=0x" + unchecked((uint)code).ToString("X8"));
                        if (code == 0)
                        {
                            return 0;
                        }
                        restarts++;
                        int delayMs = Math.Min(30000, 2000 << Math.Min(restarts - 1, 4));
                        Log("launcher: unexpected exit, restarting node in " + delayMs + " ms, attempt=" + restarts);
                        System.Threading.Thread.Sleep(delayMs);
                    }
                }
            }
            finally
            {
                CloseHandle(job);
            }
        }
        catch (Exception error)
        {
            Log("launcher fatal: " + error);
            return 1;
        }
    }
}

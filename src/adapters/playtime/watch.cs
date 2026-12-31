using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal static class PlaytimeWatcher
{
    [DllImport("kernel32.dll")]
    private static extern bool QueryUnbiasedInterruptTime(out ulong time);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool MoveFileEx(string source, string destination, int flags);

    private sealed class Interval
    {
        public long start;
        public long end;
    }

    private static bool IsSameGame(Process process, int pid, string tag)
    {
        // Obtain and retain the handle first. A reused PID cannot replace the process it refers to.
        if (process.Handle == IntPtr.Zero) return false;
        using (var searcher = new ManagementObjectSearcher(
            "root\\CIMV2", "SELECT CommandLine FROM Win32_Process WHERE ProcessId = " + pid,
            new EnumerationOptions { Timeout = TimeSpan.FromSeconds(10), ReturnImmediately = true }))
        using (var result = searcher.Get())
        {
            foreach (ManagementObject entry in result)
            {
                using (entry)
                {
                    var command = entry["CommandLine"] as string;
                    return !process.HasExited && command != null &&
                        Regex.IsMatch(command, @"(^|[\s""])" + Regex.Escape(tag) + @"([\s""]|$)");
                }
            }
        }
        return false;
    }

    private static void Save(string file, string json)
    {
        string temporary = file + ".tmp";
        try
        {
            using (var stream = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                var bytes = Encoding.UTF8.GetBytes(json);
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush(true);
            }
            const int replaceExisting = 1, writeThrough = 8;
            MoveFileEx(temporary, file, replaceExisting | writeThrough);
        }
        catch (IOException) { /* Another checkpoint can succeed after a transient sharing or disk error. */ }
        catch (UnauthorizedAccessException) { }
        finally
        {
            try { File.Delete(temporary); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    private static int Main(string[] args)
    {
        if (args.Length != 6) return 2;
        try
        {
            int pid = int.Parse(args[0], CultureInfo.InvariantCulture);
            string tag = "-Dmcworld.playtime.id=" + Guid.Parse(args[1]).ToString();
            int checkpoint = int.Parse(args[3], CultureInfo.InvariantCulture);
            int maxGap = int.Parse(args[4], CultureInfo.InvariantCulture);
            int tolerance = int.Parse(args[5], CultureInfo.InvariantCulture);
            using (var game = Process.GetProcessById(pid))
            {
                if (!IsSameGame(game, pid, tag)) return 0;
                var intervals = new List<Interval>();
                var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                long previousWall = 0, previousAwake = 0;
                do
                {
                    if (game.HasExited) break;
                    long wall = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    ulong ticks;
                    if (!QueryUnbiasedInterruptTime(out ticks)) return 2;
                    long awake = (long)(ticks / 10000);
                    long wallDelta = wall - previousWall, awakeDelta = awake - previousAwake;
                    if (intervals.Count == 0 || wallDelta < 0 || awakeDelta < 0 ||
                        awakeDelta > maxGap || Math.Abs(wallDelta - awakeDelta) > tolerance)
                    {
                        intervals.Add(new Interval { start = wall, end = wall });
                    }
                    else
                    {
                        intervals[intervals.Count - 1].end = wall;
                    }
                    previousWall = wall;
                    previousAwake = awake;
                    Save(args[2], serializer.Serialize(intervals));
                } while (!game.WaitForExit(checkpoint));
            }
            return 0;
        }
        catch (ArgumentException) { return 0; } // The PID can disappear before the watcher opens it.
        catch (Exception) { return 2; }
    }
}

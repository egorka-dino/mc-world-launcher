# The launcher puts only base64 JSON arguments ahead of this script, and invokes Windows PowerShell with no profile.
$ErrorActionPreference = 'Stop'
$gamePid, $id, $file, $checkpoint, $maxGap, $tolerance = $settings
function trace($message) {
    if ($env:MCWL_PLAYTIME_TEST_TRACE) {
        [IO.File]::AppendAllText($env:MCWL_PLAYTIME_TEST_TRACE, "$message`n")
    }
}
trace 'Watcher executing.'
$game = [Diagnostics.Process]::GetProcessById([int]$gamePid)
try {
    # Acquire and retain the handle before checking the command line. It remains bound to this process even after exit.
    $null = $game.Handle
    $identity = Get-CimInstance Win32_Process -Filter "ProcessId = $gamePid" -OperationTimeoutSec 10
    $tag = [regex]::Escape("-Dmcworld.playtime.id=$id")
    if (!$identity -or $game.HasExited -or $identity.CommandLine -cnotmatch "(^|[\s\x22])$tag([\s\x22]|$)") {
        trace "Process identity did not match (lookup=$([bool]$identity), exited=$($game.HasExited))."
        return
    }
    trace 'Process identity confirmed.'

    Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class PlaytimeClock {
    [DllImport("kernel32.dll")]
    public static extern bool QueryUnbiasedInterruptTime(out ulong time);

    // Rename within the same directory, replacing the destination without truncating it.
    [DllImport("kernel32.dll", EntryPoint = "MoveFileExW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool MoveFileEx(string source, string destination, int flags);
    public static bool ReplaceCheckpoint(string source, string destination) {
        const int replaceExisting = 1, writeThrough = 8;
        return MoveFileEx(source, destination, replaceExisting | writeThrough);
    }
}
'@

    $intervals = [Collections.Generic.List[object]]::new()
    $previousWall = 0L
    $previousAwake = 0L
    do {
        if ($game.HasExited) { break }
        $wall = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $ticks = [uint64]0
        if (![PlaytimeClock]::QueryUnbiasedInterruptTime([ref]$ticks)) { break }
        $awake = [long][Math]::Floor($ticks / 10000)
        $wallDelta = $wall - $previousWall
        $awakeDelta = $awake - $previousAwake
        if (!$intervals.Count -or $wallDelta -lt 0 -or $awakeDelta -lt 0 -or
            $awakeDelta -gt $maxGap -or [Math]::Abs($wallDelta - $awakeDelta) -gt $tolerance) {
            $intervals.Add(@{ start = $wall; end = $wall })
        } else {
            $intervals[$intervals.Count - 1].end = $wall
        }
        $previousWall = $wall
        $previousAwake = $awake

        $tmp = "$file.tmp"
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject ($intervals.ToArray()) -Compress))
            $stream = [IO.File]::Open($tmp, 'Create', 'Write', 'None')
            try {
                $stream.Write($bytes, 0, $bytes.Length)
                $stream.Flush($true)
            } finally { $stream.Dispose() }
            if (![PlaytimeClock]::ReplaceCheckpoint($tmp, $file)) {
                trace "Could not replace the checkpoint (Win32 $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))."
            } else {
                trace "Checkpoint saved (wall delta $wallDelta, awake delta $awakeDelta)."
            }
        } catch [IO.IOException], [UnauthorizedAccessException] {
            # For example, an antivirus may briefly lock the destination. Retry on the next checkpoint.
            trace $_.Exception.GetType().Name
        } finally {
            if ([IO.File]::Exists($tmp)) {
                try { [IO.File]::Delete($tmp) } catch [IO.IOException], [UnauthorizedAccessException] {}
            }
        }
    } while (!$game.WaitForExit([int]$checkpoint))
} finally { $game.Dispose() }

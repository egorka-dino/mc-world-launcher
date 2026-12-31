// Pass the bundled script as data to avoid command-line limits and quoting of PowerShell syntax.
export function windowsObserverCommand(script, values, options) {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '$settings = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MCWL_PLAYTIME_ARGS)))',
    '& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MCWL_PLAYTIME_SOURCE))))',
  ].join('; ')
  return [
    ['-NoProfile', '-NonInteractive', '-Command', command],
    {
      ...options,
      env: {
        ...process.env,
        ...options.env,
        MCWL_PLAYTIME_ARGS: Buffer.from(JSON.stringify(values), 'utf8').toString('base64'),
        MCWL_PLAYTIME_SOURCE: Buffer.from(script, 'utf8').toString('base64'),
      },
    },
  ]
}

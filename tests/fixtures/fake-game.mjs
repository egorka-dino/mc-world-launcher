// Stand-in for the Minecraft process in tests.
//   --exit=N        exit with code N after printing
//   --ignore-term   ignore SIGTERM (only SIGKILL ends it)
//   --xml           print a log4j XML event the way the real game does
// Without --exit it keeps running until SIGTERM, then exits 143 (like a JVM); it prints `ready` once its SIGTERM handler is installed.
const args = process.argv.slice(2)
const flag = (name) => args.find((a) => a.startsWith(`--${name}`))
const exitArg = flag('exit')

process.stdout.write('out-1\n')
process.stderr.write('err-1\n')
process.stdout.write('part')
process.stdout.write('ial\r\n')
process.stdout.write('out-3\n')
if (flag('xml')) {
  process.stdout.write('<log4j:Event logger="net.minecraft.client.Minecraft" timestamp="1" level="INFO" thread="Render thread">\n')
  process.stdout.write('  <log4j:Message><![CDATA[Sound engine started]]></log4j:Message>\n')
  process.stdout.write('</log4j:Event>\n')
}

if (exitArg) {
  process.exitCode = Number(exitArg.split('=')[1])
} else {
  if (flag('ignore-term')) process.on('SIGTERM', () => process.stdout.write('ignoring SIGTERM\n'))
  else process.on('SIGTERM', () => process.exit(143))
  setInterval(() => undefined, 1000)
  process.stdout.write('ready\n')
}

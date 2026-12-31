/* global $, ObjC */
// JXA uses Foundation only. The system interpreter has no Dock item and needs no app files after launch.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- osascript calls run.
function run(args) {
  ObjC.import('Foundation')
  const [pid, id, file, checkpoint, maxGap, tolerance] = args
  const prefix = '-Dmcworld.playtime.id=' + id
  const tag = new RegExp('(^|\\s)' + prefix.replace(/[.]/g, '\\.') + '(\\s|$)')
  const intervals = []
  let previous

  function sameGame() {
    const task = $.NSTask.alloc.init
    const output = $.NSPipe.pipe
    task.launchPath = '/bin/ps'
    task.arguments = ['-ww', '-p', pid, '-o', 'state=', '-o', 'command=']
    task.standardOutput = output
    void task.launch
    const data = output.fileHandleForReading.readDataToEndOfFile
    void task.waitUntilExit
    if (task.terminationStatus !== 0) return false
    const status = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding))
    return typeof status === 'string' && !/^\s*Z/.test(status) && tag.test(status)
  }

  while (sameGame()) {
    const now = { wall: Date.now(), awake: $.NSProcessInfo.processInfo.systemUptime * 1000 }
    const wall = previous ? now.wall - previous.wall : 0
    const awake = previous ? now.awake - previous.awake : 0
    if (!previous || wall < 0 || awake < 0 || awake > Number(maxGap) || Math.abs(wall - awake) > Number(tolerance)) {
      intervals.push({ start: now.wall, end: now.wall })
    } else {
      intervals[intervals.length - 1].end = now.wall
    }
    previous = now
    const data = $.NSString.alloc.initWithUTF8String(JSON.stringify(intervals))
    data.writeToFileAtomicallyEncodingError(file, true, $.NSUTF8StringEncoding, null)
    $.NSThread.sleepForTimeInterval(Number(checkpoint) / 1000)
  }
}

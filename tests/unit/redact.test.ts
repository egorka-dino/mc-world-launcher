import { describe, expect, it } from 'vitest'
import { createRedactor } from '../../src/shared/redact'
import { summarizeLaunchCommand } from '../../src/adapters/xmcl/launcher'

const HOME = '/Users/kid'
const redact = createRedactor({ home: HOME })
// Realistic but fake values.
const JWT = 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c'

describe('redact', () => {
  it('removes a JWT', () => {
    const out = redact(`token is ${JWT} ok`)
    expect(out).not.toContain('eyJ')
    expect(out).toContain('<redacted>')
  })

  it('removes the --accessToken argument value in a launch command line', () => {
    const cmd = `java -Xmx2G net.minecraft.client.main.Main --username Steve --accessToken eyJhbGciOi.abc.def --uuid 5627dd98 --userType legacy`
    const out = redact(cmd)
    expect(out).toContain('--accessToken <redacted>')
    expect(out).not.toContain('eyJ')
    expect(out).toContain('--username Steve')
    expect(out).toContain('--userType legacy')
    expect(redact('--accessToken plain-token-123 --x')).toBe('--accessToken <redacted> --x')
    expect(redact('--accessToken=plain-token-123')).toBe('--accessToken=<redacted>')
  })

  it('removes the key of the pictures of the MC World catalog', () => {
    expect(createRedactor()('GET https://mc-world.egorka.fun/api/plugins/images/a.png?ticket=abc.DEF-1&x=2 404')).toBe('GET https://mc-world.egorka.fun/api/plugins/images/a.png?ticket=<redacted>&x=2 404')
  })

  it('removes secret values in JSON by key name', () => {
    const out = redact('{"refresh_token":"M.R3_BAY.abcdef","access_token":"at-123","user_code":"ABCD-EFGH","name":"Steve","n":5}')
    expect(out).not.toMatch(/M\.R3_BAY|at-123|ABCD-EFGH/)
    expect(out).toContain('"name":"Steve"')
    expect(out).toContain('"n":5')
  })

  it('removes Authorization headers', () => {
    expect(redact('Authorization: Bearer abcdef0123456789xyz')).toBe('Authorization: Bearer <redacted>')
    expect(redact('authorization=Bearer abcdef0123456789xyz')).not.toContain('abcdef0123456789xyz')
    expect(redact('Basic dXNlcjpwYXNz')).toBe('Basic <redacted>')
  })

  it('removes a device user code written as text and key=value secrets in URLs', () => {
    expect(redact('user_code: ABCD-EFGH, verification at microsoft.com/link')).not.toContain('ABCD-EFGH')
    expect(redact('GET /oauth?client_secret=s3cr3t&access_token=abc123&x=1')).toBe('GET /oauth?client_secret=<redacted>&access_token=<redacted>&x=1')
    expect(redact('password=hunter2')).toBe('password=<redacted>')
  })

  it('replaces the home directory with ~', () => {
    expect(redact('/Users/kid/Library/Application Support/MC World Launcher/game')).toBe('~/Library/Application Support/MC World Launcher/game')
    expect(redact(`open ${HOME}/a and ${HOME}/b`)).toBe('open ~/a and ~/b')
  })

  it('leaves non-secret text unchanged', () => {
    for (const s of [
      '[INFO] net.minecraft.client.Minecraft: Sound engine started',
      'java.version = 21.0.13.1',
      'Downloaded 312 of 604 MB, 1840 files',
      '{"level":"info","msg":"game exited","data":{"code":0}}'.replace('"code":0', '"exitCode":0'),
      'Setting user: Steve',
      '{"versionId":"1.21.1","code":"CANCELLED"}',
      '-cp /g/libraries/commons-codec/commons-codec/1.16.0/commons-codec-1.16.0.jar:/g/libraries/x.jar net.minecraft.client.main.Main',
      'HTTP 503 from https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
    ]) expect(redact(s)).toBe(s)
  })

  it('without a home option it only redacts secrets, and a root home is ignored', () => {
    expect(createRedactor()('/Users/kid/x')).toBe('/Users/kid/x')
    expect(createRedactor({ home: '/' })('/etc/hosts')).toBe('/etc/hosts')
  })

  it('is idempotent', () => {
    const once = redact(`--accessToken abc ${JWT} Authorization: Bearer abcdefghijkl`)
    expect(redact(once)).toBe(once)
  })
})

describe('redaction of text formats and the launch command (review finding 11)', () => {
  const SECRET = 'SYNTH-SECRET-9f3a'
  const formats = [
    `accessToken="${SECRET}"`,
    `accessToken='${SECRET}'`,
    `access_token = "${SECRET} with spaces"`,
    `password: '${SECRET}'`,
    `{'refresh_token': '${SECRET}'}`,
    `{"access_token":"${SECRET}"}`,
    `--accessToken "${SECRET}"`,
    `--accessToken '${SECRET} x'`,
    `--accessToken ${SECRET}`,
    `--accessToken=${SECRET}`,
    `GET /x?client_secret=${SECRET}&a=1`,
    `Authorization: Bearer ${SECRET}`,
    `{"command":"java --accessToken \\"${SECRET} y\\" --uuid 1"}`,
    `token: "${SECRET}"`,
    `user_code: ${SECRET}`,
  ]
  it.each(formats)('no secret survives in %s', (input) => {
    const out = redact(input)
    expect(out).not.toContain(SECRET)
    expect(out).not.toContain('with spaces')
    expect(out).toContain('<redacted>')
  })

  it('the logged launch command is an allow-list: no classpath, no credentials-shaped arguments', () => {
    const args = ['/rt/bin/java', '-Xdock:name=Minecraft', '-Xms1024M', '-Xmx4096M', '-XstartOnFirstThread', '-Djava.library.path=/g/natives', '-Dminecraft.launcher.brand=mc-world-launcher', '-cp', '/g/libraries/a.jar:/g/libraries/b.jar', '-Dlog4j.configurationFile=/g/x.xml', 'net.minecraft.client.main.Main', '--username', 'Steve', '--version', '1.21.1', '--gameDir', '/g', '--uuid', 'u-u-i-d', '--accessToken', SECRET, '--clientId', 'CID-123', '--xuid', 'XUID-9', '--userType', 'legacy']
    const out = summarizeLaunchCommand(args)
    for (const bad of [SECRET, 'CID-123', 'XUID-9', '/g/libraries/a.jar', 'natives']) expect(out).not.toContain(bad)
    expect(out).toContain('/rt/bin/java')
    expect(out).toContain('-Xmx4096M')
    expect(out).toContain('net.minecraft.client.main.Main')
    expect(out).toContain('--username Steve')
    expect(out).toContain('--gameDir /g')
    expect(out).toContain('--accessToken <omitted>')
    expect(out).toContain('--clientId <omitted>')
  })
})

/**
 * The game writes its log to stdout as log4j XML events (docs/SPIKE.md, problem 6):
 *
 *   <log4j:Event logger="net.minecraft.X" timestamp="..." level="INFO" thread="Render thread">
 *     <log4j:Message><![CDATA[text, possibly several lines]]></log4j:Message>
 *     <log4j:Throwable><![CDATA[stack trace]]></log4j:Throwable>
 *   </log4j:Event>
 *
 * This parser turns a byte stream into readable lines: `[LEVEL] logger: message` for events, everything
 * else (stderr, JVM errors, anything not XML) passes through unchanged. Chunks may split lines anywhere.
 */
export class GameLogLineParser {
  private partial = ''
  private event: string[] | null = null

  constructor(private readonly emit: (line: string) => void) {}

  push(chunk: string): void {
    const text = this.partial + chunk
    const parts = text.split('\n')
    this.partial = parts.pop() ?? ''
    for (const raw of parts) this.line(raw.endsWith('\r') ? raw.slice(0, -1) : raw)
  }

  /** Flush a trailing line without newline and an unfinished event. */
  end(): void {
    if (this.partial !== '') this.line(this.partial.endsWith('\r') ? this.partial.slice(0, -1) : this.partial)
    this.partial = ''
    if (this.event) {
      for (const l of this.event) this.emit(l)
      this.event = null
    }
  }

  private line(line: string): void {
    if (this.event) {
      this.event.push(line)
      if (line.includes('</log4j:Event>')) this.finishEvent()
      return
    }
    if (line.trimStart().startsWith('<log4j:Event ')) {
      this.event = [line]
      if (line.includes('</log4j:Event>')) this.finishEvent()
      return
    }
    this.emit(line)
  }

  private finishEvent(): void {
    const xml = (this.event ?? []).join('\n')
    this.event = null
    const attr = (name: string): string => new RegExp(`${name}="([^"]*)"`).exec(xml.slice(0, xml.indexOf('>') + 1))?.[1] ?? ''
    const cdata = (tag: string): string | undefined => {
      const m = new RegExp(`<log4j:${tag}>([\\s\\S]*?)</log4j:${tag}>`).exec(xml)
      if (!m) return undefined
      const body = m[1] ?? ''
      const sections = [...body.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)].map((s) => s[1] ?? '')
      return sections.length > 0 ? sections.join('') : body
    }
    const message = (cdata('Message') ?? '').replace(/\r\n/g, '\n')
    const [first = '', ...rest] = message.split('\n')
    this.emit(`[${attr('level') || 'INFO'}] ${attr('logger')}: ${first}`)
    for (const l of rest) this.emit(l)
    const throwable = cdata('Throwable')
    if (throwable) for (const l of throwable.replace(/\r\n/g, '\n').split('\n')) this.emit(l)
  }
}

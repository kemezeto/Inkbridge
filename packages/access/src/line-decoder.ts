import { StringDecoder } from 'node:string_decoder'

/** Incremental newline-delimited UTF-8 line decoder with a maximum line size guard. */
export class LineDecoder {
  private readonly decoder = new StringDecoder('utf8')
  private buffer = ''
  private readonly maxLineBytes: number
  private readonly onLine: (line: string) => void
  private readonly onError: (error: Error) => void

  constructor(
    maxLineBytes: number,
    onLine: (line: string) => void,
    onError: (error: Error) => void,
  ) {
    this.maxLineBytes = maxLineBytes
    this.onLine = onLine
    this.onError = onError
  }

  push(chunk: Buffer | string): void {
    this.buffer += typeof chunk === 'string' ? chunk : this.decoder.write(chunk)
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '')
      this.buffer = this.buffer.slice(index + 1)
      if (line.length > 0) {
        if (Buffer.byteLength(line, 'utf8') > this.maxLineBytes) {
          this.buffer = ''
          this.onError(new Error('Message exceeds maximum line size'))
          return
        }
        this.onLine(line)
      }
      index = this.buffer.indexOf('\n')
    }
    if (Buffer.byteLength(this.buffer, 'utf8') > this.maxLineBytes) {
      this.buffer = ''
      this.onError(new Error('Message exceeds maximum line size'))
    }
  }
}

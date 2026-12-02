/**
 * A big-endian reader over one AMQP 0-9-1 frame payload, for the tests that read a captured close: the one part of
 * the test AMQP client (tests/helpers/rabbitmq-test-amqp091.ts, which the seed publishes with) the package's suites
 * use, copied when that client was still Studio's.
 */

/** A big-endian reader over one frame payload. */
export class ByteReader {
  private at = 0;
  private readonly view: DataView;
  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  skip(count: number): this {
    this.at += count;
    return this;
  }
  u8(): number {
    return this.view.getUint8(this.at++);
  }
  u16(): number {
    const value = this.view.getUint16(this.at);
    this.at += 2;
    return value;
  }
  u32(): number {
    const value = this.view.getUint32(this.at);
    this.at += 4;
    return value;
  }
  u64(): bigint {
    const value = this.view.getBigUint64(this.at);
    this.at += 8;
    return value;
  }
  shortstr(): Uint8Array {
    const length = this.u8();
    const value = this.bytes.slice(this.at, this.at + length);
    this.at += length;
    return value;
  }
  longstr(): Uint8Array {
    const length = this.u32();
    const value = this.bytes.slice(this.at, this.at + length);
    this.at += length;
    return value;
  }
}

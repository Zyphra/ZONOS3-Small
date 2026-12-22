/** Little-endian signed 16-bit PCM → float samples in [-1, 1), carrying an odd trailing byte to the next push. */
export class S16Decoder {
  private carry = -1;

  push(bytes: Uint8Array): Float32Array {
    let src = bytes;
    if (this.carry >= 0) {
      src = new Uint8Array(bytes.length + 1);
      src[0] = this.carry;
      src.set(bytes, 1);
      this.carry = -1;
    }
    const n = src.length >> 1;
    if (src.length & 1) this.carry = src[src.length - 1];
    const out = new Float32Array(n);
    const view = new DataView(src.buffer, src.byteOffset, n * 2);
    for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, true) / 32768;
    return out;
  }

  reset() {
    this.carry = -1;
  }
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

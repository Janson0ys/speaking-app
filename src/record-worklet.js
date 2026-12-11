// Runs on the audio thread while a recording is made: hands the microphone's sound to the page as
// plain numbers, about a tenth of a second at a time. Sent any message, it hands over what it
// still holds, marked as the last, and stops.
class TakeDown extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(4096);
    this.filled = 0;
    this.ended = false;
    this.port.onmessage = () => {
      this.ended = true;
      this.handOver(true);
    };
  }

  handOver(last) {
    this.port.postMessage({ samples: this.block.slice(0, this.filled), last });
    this.filled = 0;
  }

  process([[heard]]) {
    if (this.ended) return false;
    for (let taken = 0; heard && taken < heard.length; ) {
      const room = Math.min(heard.length - taken, this.block.length - this.filled);
      this.block.set(heard.subarray(taken, taken + room), this.filled);
      this.filled += room;
      taken += room;
      if (this.filled === this.block.length) this.handOver(false);
    }
    return true;
  }
}

registerProcessor("take-down", TakeDown);

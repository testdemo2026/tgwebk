// Count only contiguous cloud receipts. Large jumps after a hole closes should
// not cause an unbounded burst of Telegram requests.
export function transferReadWindow(uploadPart: number, width: number) {
  let position = 0, sampledAt = -1, rate = 0;
  return (uploaded: number, now: number, aheadParts = 0) => {
    const elapsed = now - sampledAt;
    if(sampledAt < 0 || uploaded < position) {
      position = uploaded;
      sampledAt = now;
      rate = 0;
    } else if(uploaded > position && elapsed >= 1000) {
      const sample = (uploaded - position) * 1000 / elapsed;
      rate = rate ? (rate * 2 + sample) / 3 : sample;
      position = uploaded;
      sampledAt = now;
    }
    // Keep a full PUT window plus roughly 1.25 seconds of supply. When
    // receipts stop, only fill the existing slots until progress resumes.
    const supply = now - sampledAt >= 4000 ? 0 : Math.max(1, Math.round(rate * 1.25 / uploadPart));
    // A late earlier part can hide successful PUTs. Refill vacated slots
    // without adding a second allowance on top of the normal read-ahead.
    const spare = Math.min(3, Math.max(supply, aheadParts));
    return uploaded + (width + spare) * uploadPart;
  };
}

// Keep Telegram connections busy even if an earlier part is slow. Like the
// regular parallel downloader, buffer at most one extra window out of order.
export function transferReads(start: number, size: number, part: number, read: (offset: number) => Promise<Uint8Array>, active: () => boolean, extra = Infinity) {
  const pending = new Map<number, Promise<Uint8Array>>();
  let next = start, outstanding = 0, depth = 0, end = size;
  function fill() {
    const capacity = depth === 1 ? 1 : depth + Math.min(depth, extra);
    while(next < end && outstanding < depth && pending.size < capacity && active()) {
      const position = next;
      next += part;
      ++outstanding;
      const request = read(position).catch((): Uint8Array => undefined).then(bytes => {
        --outstanding;
        if(bytes?.length) fill();
        return bytes;
      });
      pending.set(position, request);
    }
  }
  return {
    has: (offset: number) => pending.has(offset),
    async take(offset: number, limit: number, through = size) {
      depth = limit;
      end = Math.min(size, through);
      fill();
      const bytes = await pending.get(offset);
      pending.delete(offset);
      return bytes;
    }
  };
}

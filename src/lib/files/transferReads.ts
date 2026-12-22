// Keep Telegram connections busy even if an earlier part is slow. Like the
// regular parallel downloader, buffer at most one extra window out of order.
export function transferReads(start: number, size: number, part: number, read: (offset: number) => Promise<Uint8Array>, active: () => boolean) {
  const pending = new Map<number, Promise<Uint8Array>>();
  let next = start, outstanding = 0, depth = 0;
  function fill() {
    const capacity = depth === 1 ? 1 : 2 * depth;
    while(next < size && outstanding < depth && pending.size < capacity && active()) {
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
    async take(offset: number, limit: number) {
      depth = limit;
      fill();
      const bytes = await pending.get(offset);
      pending.delete(offset);
      return bytes;
    }
  };
}

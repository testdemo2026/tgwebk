import ListLoader from '@helpers/listLoader';
import deferredPromise from '@helpers/cancellablePromise';

type Item = {mid: number};

describe('ListLoader', () => {
  test('reset drops an outstanding page without dropping its replacement', async() => {
    const old = deferredPromise<{count: number, items: Item[]}>();
    const fresh = deferredPromise<{count: number, items: Item[]}>();
    const loadMore = vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(fresh);
    const loader = new ListLoader<Item, Item>({loadMore});
    const first = loader.load(true);
    loader.reset();
    const second = loader.load(true);
    old.resolve({count: 15, items: [{mid: 4}]});
    await first;
    expect(loader.next).toEqual([]);
    expect(loader.load(true)).toBe(second);
    fresh.resolve({count: 1, items: [{mid: 3}]});
    await second;
    expect(loader.next).toEqual([{mid: 3}]);
    expect(loader.count).toBe(1);
  });

  test('skips holes instead of passing them to processItem', async() => {
    const processed: number[] = [];
    const loader = new ListLoader<Item, Item>({
      loadCount: 10,
      loadMore: async() => ({count: 3, items: [{mid: 1}, undefined, {mid: 3}]}),
      processItem: (item) => {
        processed.push(item.mid);
        return item;
      }
    });

    await loader.load(true);

    expect(processed).toEqual([1, 3]);
    expect(loader.next).toEqual([{mid: 1}, {mid: 3}]);
  });

  test('skips holes without processItem too', async() => {
    const loader = new ListLoader<Item, Item>({
      loadCount: 10,
      loadMore: async() => ({count: 2, items: [undefined, {mid: 2}]})
    });

    await loader.load(true);

    expect(loader.next).toEqual([{mid: 2}]);
  });
});

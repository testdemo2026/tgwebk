import {createSignal, For, JSX, Show} from 'solid-js';
import Button from '@components/buttonTsx';

// Mount only the requested page of avatars or message previews. Stable IDs
// keep existing rows and their media alive as counts change.
export default function AdFilterList<T>(props: {
  items: T[],
  pageSize: number,
  fallback?: JSX.Element,
  children: (item: T) => JSX.Element
}) {
  const [limit, setLimit] = createSignal(props.pageSize);
  return (
    <>
      <For each={props.items.slice(0, limit())} fallback={props.fallback}>{props.children}</For>
      <Show when={props.items.length > limit()}>
        <Button primaryTransparent text="Community.LoadMore" onClick={() => setLimit(limit() + props.pageSize)} />
      </Show>
    </>
  );
}

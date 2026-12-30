import cancelClickOrNextIfNotClick from '@helpers/dom/cancelClickOrNextIfNotClick';

// A press that is no click (a touch screen's `mousedown`) has the click after it cancelled - and only that one: a press
// that ends in no click (a drag) leaves the next press's click alone.

function click(target: Element) {
  const event = new MouseEvent('click', {bubbles: true, cancelable: true});
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

afterEach(() => {
  document.body.textContent = '';
});

test('cancels the click after the press', () => {
  const target = document.body.appendChild(document.createElement('a'));
  cancelClickOrNextIfNotClick(new MouseEvent('mousedown'));
  expect(click(target)).toBe(true);
  expect(click(target)).toBe(false);
});

test('stops mousedown from reaching child touch-click listeners', () => {
  const parent = document.body.appendChild(document.createElement('div'));
  const child = parent.appendChild(document.createElement('div'));
  let childFired = false;
  parent.addEventListener('mousedown', (e) => cancelClickOrNextIfNotClick(e), {capture: true});
  child.addEventListener('mousedown', () => {
    childFired = true;
  });

  const down = new MouseEvent('mousedown', {bubbles: true, cancelable: true});
  child.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  expect(childFired).toBe(false);
  expect(click(child)).toBe(true);
});

test('leaves the click of the next press alone when its own never came', () => {
  const target = document.body.appendChild(document.createElement('button'));
  cancelClickOrNextIfNotClick(new MouseEvent('mousedown'));
  // the press was a drag: no click; the next one starts
  target.dispatchEvent(new Event('pointerdown', {bubbles: true}));
  expect(click(target)).toBe(false);
});

test('leaves the click of a key\'s press alone when its own never came', () => {
  const target = document.body.appendChild(document.createElement('button'));
  cancelClickOrNextIfNotClick(new MouseEvent('mousedown'));
  // the press was a drag; then a focused control is pressed with Enter
  target.dispatchEvent(new KeyboardEvent('keydown', {bubbles: true, key: 'Enter'}));
  expect(click(target)).toBe(false);
});

import {getStar3DFieldWidth, getStar3DLook, getStar3DMotion} from '@components/star3D/policy';
import {getStar3DPoster} from '@components/star3D/assets';
import {projection} from '@components/star3D/renderer';
import {computeFinalBackgroundColor} from '@components/messageSpoilerOverlay/utils';

describe('Star3D', () => {
  test('the animation level decides what the star does, never the OS preference by itself', () => {
    expect(getStar3DMotion(0)).toBeUndefined();
    expect(getStar3DMotion(1)).toEqual({interactive: false});
    expect(getStar3DMotion(2)).toEqual({interactive: true});
  });

  test('the field is as wide as its clip, and never reaches past either edge of it', () => {
    expect(getStar3DFieldWidth(420, 0)).toBe(420);
    expect(getStar3DFieldWidth(420, 3)).toBe(414);
    expect(getStar3DFieldWidth(420, -3)).toBe(414);
    expect(getStar3DFieldWidth(420, 0.5)).toBe(419);
    expect(getStar3DFieldWidth(100, 80)).toBe(0);
  });

  test('quarter turns expose the thickness and a full turn restores the face', () => {
    const side = projection(Math.PI / 2, 0);
    expect(side.xx).toBeCloseTo(0);
    expect(side.zx).toBeCloseTo(1);
    expect(projection(Math.PI, 0).xx).toBeCloseTo(-1);
    expect(projection(2 * Math.PI, 0).xx).toBeCloseTo(1);
  });

  test('both colorways have self-contained scalable fallbacks for each theme', () => {
    const images = new Set<string>();
    for(const kind of ['premium', 'stars'] as const) {
      for(const theme of ['light', 'dark'] as const) {
        const poster = getStar3DPoster(kind, theme);
        const svg = decodeURIComponent(poster.split(',')[1]);
        expect(svg).toContain('viewBox="-30 -30 180 180"');
        expect(svg).not.toMatch(/href=|<image/);
        images.add(poster);
      }
    }
    expect(images.size).toBe(4);
  });

  test('the look follows the luminance of what is painted behind it', () => {
    expect(getStar3DLook('rgb(255, 255, 255)', true)).toEqual({theme: 'light', background: '#ffffff'});
    expect(getStar3DLook('rgb(33, 33, 33)', false)).toEqual({theme: 'dark', background: '#212121'});
    expect(getStar3DLook('rgb(24, 37, 51)', false)).toEqual({theme: 'dark', background: '#182533'});
  });

  test('with no opaque colour behind it, the theme\'s page colour', () => {
    expect(getStar3DLook(undefined, true)).toEqual({theme: 'dark', background: '#212121'});
    expect(getStar3DLook(undefined, false)).toEqual({theme: 'light', background: '#ffffff'});
  });

  test('the painted colour is found however deep the star is, through transparent boxes', () => {
    const painted = document.createElement('div');
    painted.style.backgroundColor = 'rgb(24, 37, 51)';
    let element = painted;
    for(let i = 0; i < 15; ++i) {
      const child = document.createElement('div');
      if(i === 3) child.style.backgroundColor = 'transparent';
      element.append(child);
      element = child;
    }

    document.body.append(painted);
    try {
      expect(computeFinalBackgroundColor(element, Infinity)).toBe('rgb(24, 37, 51)');
      // * the spoilers' own walk keeps its limit
      expect(computeFinalBackgroundColor(element)).toBeUndefined();
    } finally {
      painted.remove();
    }
  });
});

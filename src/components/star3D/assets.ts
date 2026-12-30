// SPDX-License-Identifier: GPL-3.0-only
// Quadratic outlines in a 120-unit design space. Each row is control x/y, end x/y.
// The two raised folds meet at the left-hand notch. No external images or model.
export type StarKind = 'premium' | 'stars';
export type StarTheme = 'dark' | 'light';

function panel(x: number, y: number, curves: number[][]) {
  const outline = [[x, y]];
  const path = 'M' + x + ' ' + y + curves.map(([cx, cy, endX, endY]) => {
    // Sample the perimeter once for the walls of the extrusion.
    for(let i = 1; i <= 6; i++) {
      const t = i / 6, u = 1 - t;
      outline.push([
        u * u * x + 2 * u * t * cx + t * t * endX,
        u * u * y + 2 * u * t * cy + t * t * endY
      ]);
    }
    x = endX;
    y = endY;
    return 'Q' + [cx, cy, x, y].join(' ');
  }).join('') + 'Z';
  return {path, outline};
}

export const crown = panel(33, 44, [
  [42, 29, 53, 8], [60, -4, 67, 8], [77, 28, 87, 44], [60, 49, 33, 44]
]);
export const tail = panel(53, 98, [
  [70, 81, 92, 66], [97, 84, 99, 105], [100, 121, 87, 115], [70, 107, 53, 98]
]);
export const ribbon = panel(9, 41, [
  [60, 32, 111, 41], [124, 43, 116, 54], [93, 83, 35, 114],
  [19, 123, 22, 104], [23, 90, 29, 85], [35, 80, 62, 67],
  [70, 63, 61, 64], [37, 69, 26, 68], [16, 68, 4, 54], [-4, 44, 9, 41]
]);

export function starColors(kind: StarKind, theme: StarTheme) {
  const dark = theme === 'dark';
  if(kind === 'stars') {
    return {
      shadow: '#ffaa20', base: '#ffbf28', tip: '#ffc636',
      shine: dark ? '#fff990' : '#fffa53', face: '#ffeb3a', edge: '#ffbc25', dust: '#ffb52a'
    };
  }
  return dark ? {
    shadow: '#5769eb', base: '#718eff', tip: '#c7ceff',
    shine: '#d5efff', face: '#b5d3ff', edge: '#7f99ff', dust: '#8fcaff'
  } : {
    shadow: '#5437eb', base: '#6853fb', tip: '#5a87ff',
    shine: '#abbcff', face: '#998bff', edge: '#7456fa', dust: '#8562ff'
  };
}

// A resolution-independent fallback, including when canvas is unavailable.
export function getStar3DPoster(kind: StarKind, theme: StarTheme) {
  const c = starColors(kind, theme);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-30 -30 180 180">
    <defs>
      <linearGradient id="b" x2="0%" y2="100%">
        <stop stop-color="${c.tip}"/><stop offset="1" stop-color="${c.base}"/>
      </linearGradient>
      <radialGradient id="f" cx="38%" cy="27%" r="80%">
        <stop stop-color="${c.shine}"/><stop offset=".55" stop-color="${c.face}"/><stop offset="1" stop-color="${c.edge}"/>
      </radialGradient>
    </defs>
    <path d="${crown.path}${tail.path}" fill="url(#b)"/>
    <path d="${ribbon.path}" fill="url(#f)" stroke="${c.edge}" stroke-width=".7"/>
  </svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

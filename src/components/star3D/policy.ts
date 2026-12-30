import type {AnimationLevel} from '@helpers/liteMode';
import {LIGHT_LUMINANCE, relativeLuminance, rgbaToHexa, type ColorRgb} from '@helpers/color';
import type {StarTheme} from '@components/star3D/assets';

export type Look = {theme: StarTheme, background: string};

export function getStar3DMotion(level: AnimationLevel) {
  if(level) return {interactive: level === 2};
}

export function getStar3DLook(background: string | undefined, isNight: boolean): Look {
  const channels = background?.match(/[\d.]+/g);
  if(!channels || channels.length < 3) {
    return isNight ? {theme: 'dark', background: '#212121'} : {theme: 'light', background: '#ffffff'};
  }
  const rgb = channels.slice(0, 3).map((value) => Math.round(+value)) as ColorRgb;
  return {theme: relativeLuminance(rgb) > LIGHT_LUMINANCE ? 'light' : 'dark', background: rgbaToHexa(rgb)};
}

/**
 * The particle field's width: the visible width of the box that clips it, less twice the star's distance from that
 * box's middle, so that the field, centred on the star, never reaches past either of its edges
 */
export function getStar3DFieldWidth(clipWidth: number, starOffset: number): number {
  return Math.max(0, Math.floor(clipWidth - 2 * Math.abs(starOffset)));
}

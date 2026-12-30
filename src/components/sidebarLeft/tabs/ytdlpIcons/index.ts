import bilibiliIcon from '@components/sidebarLeft/tabs/ytdlpIcons/bilibili.png';
import denoIcon from '@components/sidebarLeft/tabs/ytdlpIcons/deno.svg';
import douyinIcon from '@components/sidebarLeft/tabs/ytdlpIcons/douyin.png';
import facebookIcon from '@components/sidebarLeft/tabs/ytdlpIcons/facebook.png';
import ffmpegIcon from '@components/sidebarLeft/tabs/ytdlpIcons/ffmpeg.png';
import instagramIcon from '@components/sidebarLeft/tabs/ytdlpIcons/instagram.png';
import niconicoIcon from '@components/sidebarLeft/tabs/ytdlpIcons/niconico.png';
import redditIcon from '@components/sidebarLeft/tabs/ytdlpIcons/reddit.png';
import tiktokIcon from '@components/sidebarLeft/tabs/ytdlpIcons/tiktok.png';
import twitchIcon from '@components/sidebarLeft/tabs/ytdlpIcons/twitch.png';
import vimeoIcon from '@components/sidebarLeft/tabs/ytdlpIcons/vimeo.png';
import weiboIcon from '@components/sidebarLeft/tabs/ytdlpIcons/weibo.svg';
import xIcon from '@components/sidebarLeft/tabs/ytdlpIcons/x.png';
import xiaohongshuIcon from '@components/sidebarLeft/tabs/ytdlpIcons/xiaohongshu.png';
import youtubeIcon from '@components/sidebarLeft/tabs/ytdlpIcons/youtube.png';
import ytdlpIcon from '@components/sidebarLeft/tabs/ytdlpIcons/ytdlp.png';

export interface SiteIconAsset {
  src: string;
  bleed?: boolean;
}

export const YTDLP_TOOL_ICON = ytdlpIcon;
export const FFMPEG_TOOL_ICON = ffmpegIcon;
export const DENO_TOOL_ICON = denoIcon;

export const YTDLP_SITE_ICONS: Readonly<Record<string, SiteIconAsset>> = {
  youtube: {src: youtubeIcon},
  bilibili: {src: bilibiliIcon},
  douyin: {src: douyinIcon, bleed: true},
  xiaohongshu: {src: xiaohongshuIcon, bleed: true},
  instagram: {src: instagramIcon, bleed: true},
  x: {src: xIcon, bleed: true},
  tiktok: {src: tiktokIcon},
  facebook: {src: facebookIcon},
  weibo: {src: weiboIcon},
  twitch: {src: twitchIcon, bleed: true},
  niconico: {src: niconicoIcon},
  reddit: {src: redditIcon},
  vimeo: {src: vimeoIcon, bleed: true}
};

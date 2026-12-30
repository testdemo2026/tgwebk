import Row from '@components/rowTsx';
import Section from '@components/section';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {YtDlpIcon} from '@components/sidebarLeft/tabs/ytdlp';
import styles from '@components/sidebarLeft/tabs/ytdlp.module.scss';
import {i18n} from '@lib/langPack';

export default function Tools() {
  const [tab] = useSuperTab();
  return (
    <Section name="Tools.SectionAvailable" caption="Tools.SectionCaption">
      <Row clickable={() => {
        const middleware = tab.middlewareHelper.get();
        void import('@components/sidebarLeft/tabs/ytdlpWindow').then(({openYtDlpTool}) => {
          if(middleware()) openYtDlpTool(tab.managers);
        });
      }}>
        <Row.Media size="40">
          <span class={styles.toolBadge}><YtDlpIcon /></span>
        </Row.Media>
        <Row.Title>{i18n('Tools.YtDlp')}</Row.Title>
        <Row.Subtitle>{i18n('Tools.YtDlpSubtitle')}</Row.Subtitle>
      </Row>
    </Section>
  );
}

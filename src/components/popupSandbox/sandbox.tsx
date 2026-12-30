import {Show} from 'solid-js';
import classNames from '@helpers/string/classNames';
import SandboxPanel, {createStoryList, SandboxLog} from './panel';
import {getStories, PopupStory} from './registry';
import {createCheckedStories} from './checkedStories';
import {isChineseDocumentLang} from '@/langZh/detect';
import styles from './sandbox.module.scss';

const checked = createCheckedStories('popup-sandbox-checked');

export type SandboxProps = {
  onOpen: (story: PopupStory) => void,
  /** Set only when the sandbox is an overlay over a running app — closing it restores the app. */
  onClose?: () => void,
  activeId: () => string,
  unhandled: () => string[],
  /** Whether this session has real data to offer. */
  canGoLive: boolean,
  /** Only the standalone sandbox owns the theme (see SandboxPanel). */
  canSetTheme: boolean,
  dataSource: () => 'fixtures' | 'live',
  setDataSource: (source: 'fixtures' | 'live') => void,
  /** Peer kinds the account has none of; those stories fall back to fixtures. */
  liveGaps: () => string[],
  /** The open story had fixture manager answers that live mode does not apply. */
  droppedOverrides: () => boolean,
  allowWrites: () => boolean,
  setAllowWrites: (value: boolean) => void
};

export default function PopupSandboxPanel(props: SandboxProps) {
  const list = createStoryList(getStories, checked);
  const isZh = () => isChineseDocumentLang();

  return (
    <SandboxPanel
      title={isZh() ? '弹窗沙盒' : 'Popup sandbox'}
      searchPlaceholder={isZh() ? '筛选弹窗…' : 'Filter popups…'}
      list={list}
      checked={checked}
      onOpen={props.onOpen}
      activeId={props.activeId}
      onClose={props.onClose}
      canSetTheme={props.canSetTheme}
      itemNote={(story) => (
        <Show when={props.dataSource() === 'live' && story.fixtureOnly}>
          {isZh() ? ' · 模拟数据' : ' · fixtures'}
        </Show>
      )}
      footer={
        <SandboxLog title={isZh() ? '未响应的管理器调用' : 'Unanswered manager calls'} entries={props.unhandled}>
          {(call) => call}
        </SandboxLog>
      }
    >
      <Show when={props.canGoLive}>
        <div class={styles.Source}>
          <label>
            <input
              type="radio"
              name="popup-sandbox-source"
              checked={props.dataSource() === 'fixtures'}
              onChange={() => props.setDataSource('fixtures')}
            />
            {isZh() ? '模拟数据' : 'Fixtures'}
          </label>
          <label>
            <input
              type="radio"
              name="popup-sandbox-source"
              checked={props.dataSource() === 'live'}
              onChange={() => props.setDataSource('live')}
            />
            {isZh() ? '我的真实数据' : 'My data'}
          </label>
        </div>
      </Show>

      <Show when={props.dataSource() === 'live'}>
        <label class={classNames(styles.Notice, props.allowWrites() && styles.Danger)}>
          <input
            type="checkbox"
            checked={props.allowWrites()}
            onChange={(e) => props.setAllowWrites(e.currentTarget.checked)}
          />
          {' '}{isZh() ? '允许弹窗执行写操作' : 'Let popups write'}
          <div>
            {props.allowWrites() ?
              (isZh() ? '确认按钮将执行真实操作（删除、退出、支付），且无法撤销。' : 'Confirm buttons do the real thing — delete, leave, pay. There is no undo.') :
              (isZh() ? '仅限只读。确认按钮不会生效，调用记录会列在下方。' : 'Reads only. Confirm buttons resolve to nothing and are listed below.')}
          </div>
          <Show when={props.liveGaps().length}>
            <div>{isZh() ? `当前账号缺少 ${props.liveGaps().join('、')}，相关用例将回退为模拟数据。` : `No ${props.liveGaps().join(', ')} in this account — those stories use fixtures.`}</div>
          </Show>
          <Show when={props.droppedOverrides()}>
            <div>{isZh() ? '此用例预置的模拟返回值未生效，当前读取的是真实管理器数据。' : 'This story\'s canned manager answers are not applied here — it reads the real ones.'}</div>
          </Show>
        </label>
      </Show>

      <Show when={props.onClose && props.dataSource() === 'fixtures'}>
        <div class={styles.Notice}>
          {isZh() ? '此面板打开期间弹窗层使用模拟数据，关闭即可恢复应用原有管理器。' : 'The popup layer is on mock data while this is open. Close it to give the app its managers back.'}
        </div>
      </Show>
    </SandboxPanel>
  );
}

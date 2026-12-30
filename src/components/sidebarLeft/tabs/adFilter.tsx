import {createMemo, createSignal, For, Show} from 'solid-js';
import Section from '@components/section';
import Row from '@components/rowTsx';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import RadioFormTsx from '@components/radioFormTsx';
import {ButtonIconTsx} from '@components/buttonIconTsx';
import {IconTsx} from '@components/iconTsx';
import {AvatarNewTsx} from '@components/avatarNew';
import {PeerTitleTsx} from '@components/peerTitleTsx';
import showPickUserPopup from '@components/popups/pickUser';
import {getAdFilterRuleIcon, getAdFilterRuleTypeLangKey} from '@components/popups/markAsAd';
import confirmationPopup from '@components/confirmationPopup';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import apiManagerProxy from '@lib/apiManagerProxy';
import {i18n} from '@lib/langPack';
import getPeerTitle from '@components/wrappers/getPeerTitle';
import {parseUnifiedRuleInput} from '@lib/adFilter/engine';
import {
  addAdFilterRules,
  addAdFilterWhitelistPeer,
  clearMarkedAdMessages,
  removeAdFilterRule,
  removeAdFilterWhitelistPeer,
  resetAdFilterSettings,
  setAdFilterDisplayMode,
  setAdFilterEnabled,
  toggleAdFilterRule,
  useAdFilterSettings
} from '@lib/adFilter/store';
import type {AdFilterDisplayMode, AdFilterRule} from '@lib/adFilter/types';
import styles from '@components/sidebarLeft/tabs/adFilter.module.scss';

function formatRuleDisplay(rule: AdFilterRule): string {
  return rule.type === 'mention' ? '@' + rule.value : rule.value;
}

export default function AdFilterTab() {
  const {toastNew} = useHotReloadGuard();
  const settings = useAdFilterSettings();
  const [ruleInput, setRuleInput] = createSignal('');

  const parsedInput = createMemo(() => parseUnifiedRuleInput(ruleInput()));
  const detectedNonKeyword = createMemo(() => {
    const parsed = parsedInput();
    return parsed && parsed.type !== 'keyword' ? parsed : undefined;
  });
  const ruleIds = createMemo(() => settings().rules.map((rule) => rule.id));
  const whitelistPeerIds = createMemo(() => settings().whitelist.map((entry) => entry.peerId));

  const handleAddRule = () => {
    const parsed = parsedInput();
    if(!parsed) return;
    const {added, reactivated} = addAdFilterRules([parsed]);
    if(added > 0) {
      setRuleInput('');
    } else if(reactivated > 0) {
      setRuleInput('');
      toastNew({langPackKey: 'AdFilter.RuleReactivated'});
    } else {
      toastNew({langPackKey: 'AdFilter.ToastRuleExists'});
    }
  };

  const handlePickWhitelist = () => {
    const existing = new Set<PeerId>(settings().whitelist.map((entry) => entry.peerId));
    showPickUserPopup({
      titleLangKey: 'AdFilter.WhitelistAddTitle',
      placeholder: 'Search',
      peerType: ['dialogs'],
      multiSelect: true,
      excludePeerIds: existing,
      footerButtonProps: {langKey: 'Apply'},
      onSelect: async(chosen) => {
        if(!chosen.length) return;
        for(const item of chosen) {
          let title = '';
          try {
            title = await getPeerTitle({peerId: item.peerId, plainText: true}) || '';
          } catch{}
          void addAdFilterWhitelistPeer(item.peerId, title);
        }
        toastNew({
          langPackKey: 'AdFilter.WhitelistAddedCount',
          langPackArguments: [String(chosen.length)]
        });
      }
    });
  };

  const handleClearMarked = async() => {
    if(!settings().markedMessages.length) return;
    try {
      await confirmationPopup({
        titleLangKey: 'AdFilter.ClearMarkedConfirmTitle',
        descriptionLangKey: 'AdFilter.ClearMarkedConfirmText',
        button: {langKey: 'Clear', isDanger: true}
      });
      void clearMarkedAdMessages();
      toastNew({langPackKey: 'AdFilter.ToastMarkedCleared'});
    } catch{}
  };

  const handleReset = async() => {
    try {
      await confirmationPopup({
        titleLangKey: 'AdFilter.ResetConfirmTitle',
        descriptionLangKey: 'AdFilter.ResetConfirmText',
        button: {langKey: 'Reset', isDanger: true}
      });
      void resetAdFilterSettings();
      toastNew({langPackKey: 'AdFilter.ToastReset'});
    } catch{}
  };

  return (
    <>
      <Section caption="AdFilter.ComplianceCaption">
        <Row>
          <Row.Icon icon="shield" />
          <Row.CheckboxFieldToggle>
            <CheckboxFieldTsx
              toggle
              checked={settings().enabled}
              onChange={(checked) => void setAdFilterEnabled(checked)}
            />
          </Row.CheckboxFieldToggle>
          <Row.Title>{i18n('AdFilter.Enable')}</Row.Title>
          <Row.Subtitle>{i18n('AdFilter.EnableSubtitle')}</Row.Subtitle>
        </Row>
      </Section>

      <div classList={{[styles.pausedContent]: !settings().enabled}}>
        <Section name="AdFilter.SectionDisplay">
          <RadioFormTsx<AdFilterDisplayMode>
            name="ad-filter-display-mode"
            selected={settings().displayMode}
            onChange={(mode) => void setAdFilterDisplayMode(mode)}
            values={[
              {
                value: 'collapse',
                langPackKey: 'AdFilter.DisplayCollapse',
                subtitle: i18n('AdFilter.DisplayCollapseSubtitle')
              },
              {
                value: 'hide',
                langPackKey: 'AdFilter.DisplayHide',
                subtitle: i18n('AdFilter.DisplayHideSubtitle')
              }
            ]}
          />
        </Section>

        <Section name="AdFilter.SectionRules" caption="AdFilter.RulesCaption">
          <div class={styles.composer}>
            <div class={styles.inputRow}>
              <div class={styles.inputBox}>
                <input
                  type="text"
                  class={styles.input}
                  maxLength={200}
                  value={ruleInput()}
                  placeholder={i18n('AdFilter.RuleInputPlaceholder').textContent || ''}
                  onInput={(e) => setRuleInput(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if(e.key === 'Enter' && !e.isComposing) {
                      e.preventDefault();
                      handleAddRule();
                    }
                  }}
                />
                <Show when={ruleInput().length > 0}>
                  <button
                    type="button"
                    class={styles.clearBtn}
                    onClick={() => setRuleInput('')}
                    aria-label="Clear"
                  >
                    <IconTsx icon="close" />
                  </button>
                </Show>
              </div>
              <button
                type="button"
                class={styles.addBtn}
                disabled={!parsedInput()}
                onClick={handleAddRule}
              >
                <IconTsx icon="plus" />
                <span>{i18n('AdFilter.AddRule')}</span>
              </button>
            </div>

            <Show when={detectedNonKeyword()}>
              {(parsed) => (
                <div class={styles.detectedHint}>
                  {i18n('AdFilter.RuleDetectedHint', [
                    i18n(getAdFilterRuleTypeLangKey(parsed().type)),
                    parsed().type === 'mention' ? '@' + parsed().value : parsed().value
                  ])}
                </div>
              )}
            </Show>
          </div>

          <Show
            when={ruleIds().length > 0}
            fallback={<div class={styles.emptyState}>{i18n('AdFilter.RulesEmpty')}</div>}
          >
            <div class={styles.ruleList}>
              <For each={ruleIds()}>{(ruleId) => {
                const rule = createMemo(() => settings().rules.find((item) => item.id === ruleId));
                return (
                  <Show when={rule()}>{(current) => (
                    <div class={current().enabled ? styles.ruleCard : `${styles.ruleCard} ${styles.ruleCardDisabled}`}>
                      <div class={styles.ruleTypeIcon}>
                        <IconTsx icon={getAdFilterRuleIcon(current().type)} />
                      </div>
                      <div class={styles.ruleMain}>
                        <div class={styles.ruleTitle}>{formatRuleDisplay(current())}</div>
                        <div class={styles.ruleMeta}>{i18n(getAdFilterRuleTypeLangKey(current().type))}</div>
                      </div>
                      <div class={styles.ruleControls}>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={current().enabled}
                          aria-label={formatRuleDisplay(current())}
                          class={current().enabled ? `${styles.switchBtn} ${styles.switchBtnOn}` : styles.switchBtn}
                          onClick={() => void toggleAdFilterRule(ruleId, !current().enabled)}
                        >
                          <span class={styles.switchThumb} />
                        </button>
                        <ButtonIconTsx
                          icon="delete"
                          class={`${styles.iconActionBtn} ${styles.iconActionDanger}`}
                          title={i18n('AdFilter.DeleteRule').textContent || ''}
                          onClick={() => void removeAdFilterRule(ruleId)}
                        />
                      </div>
                    </div>
                  )}</Show>
                );
              }}</For>
            </div>
          </Show>
        </Section>

        <Section name="AdFilter.SectionWhitelist" caption="AdFilter.WhitelistCaption">
          <Row clickable={handlePickWhitelist} color="primary">
            <Row.Icon icon="add" />
            <Row.Title>{i18n('AdFilter.WhitelistAdd')}</Row.Title>
          </Row>

          <Show
            when={whitelistPeerIds().length > 0}
            fallback={<div class={styles.emptyState}>{i18n('AdFilter.WhitelistEmpty')}</div>}
          >
            <For each={whitelistPeerIds()}>{(peerId) => {
              const entry = createMemo(() => settings().whitelist.find((item) => item.peerId === peerId));
              return (
                <Show when={entry()}>{(current) => (
                  <Row>
                    <Row.Media size="40">
                      <AvatarNewTsx peerId={peerId} size={40} />
                    </Row.Media>
                    <Row.Title>
                      <Show
                        when={apiManagerProxy.getPeer(peerId)}
                        fallback={<span>{current().title || String(peerId)}</span>}
                      >
                        <PeerTitleTsx peerId={peerId} />
                      </Show>
                    </Row.Title>
                    <Row.RightContent>
                      <ButtonIconTsx
                        icon="close"
                        class={`${styles.iconActionBtn} ${styles.iconActionDanger}`}
                        title={i18n('AdFilter.RemoveWhitelist').textContent || ''}
                        onClick={() => {
                          void removeAdFilterWhitelistPeer(peerId);
                          toastNew({langPackKey: 'AdFilter.ToastWhitelistRemoved'});
                        }}
                      />
                    </Row.RightContent>
                  </Row>
                )}</Show>
              );
            }}</For>
          </Show>
        </Section>

        <Section>
          <Show when={settings().markedMessages.length > 0}>
            <Row clickable={handleClearMarked}>
              <Row.Icon icon="eye" />
              <Row.Title>{i18n('AdFilter.ClearMarked')}</Row.Title>
              <Row.RightContent>
                <span class={styles.countBadge}>{settings().markedMessages.length}</span>
              </Row.RightContent>
            </Row>
          </Show>
          <Row clickable={handleReset} color="danger">
            <Row.Icon icon="delete" />
            <Row.Title>{i18n('AdFilter.ResetAll')}</Row.Title>
          </Row>
        </Section>
      </div>
    </>
  );
}

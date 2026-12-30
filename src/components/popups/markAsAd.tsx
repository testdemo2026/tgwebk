import {createMemo, createSignal, For, Show} from 'solid-js';
import type {Message} from '@layer';
import PopupElement, {createPopup} from '@components/popups/indexTsx';
import Row from '@components/rowTsx';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import {IconTsx} from '@components/iconTsx';
import {i18n, type LangPackKey} from '@lib/langPack';
import {toastNew} from '@components/toast';
import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {
  buildMessagePreview,
  extractAdFilterCandidates,
  getRuleDedupKey,
  isEligibleForAdFilter,
  isPeerWhitelisted,
  parseUnifiedRuleInput,
  willRulesPurifyInline,
  type AdFilterMessageContext
} from '@lib/adFilter/engine';
import {
  getAdFilterSettings,
  markMessageAsAd,
  type NewAdFilterRuleInput
} from '@lib/adFilter/store';
import type {AdFilterRuleType} from '@lib/adFilter/types';
import styles from '@components/popups/markAsAd.module.scss';

export function getAdFilterRuleIcon(type: AdFilterRuleType): Icon {
  switch(type) {
    case 'domain':
      return 'link';
    case 'mention':
      return 'mention';
    case 'keyword':
    default:
      return 'tag';
  }
}

export function getAdFilterRuleTypeLangKey(type: AdFilterRuleType): LangPackKey {
  switch(type) {
    case 'domain':
      return 'AdFilter.RuleType.domain';
    case 'mention':
      return 'AdFilter.RuleType.mention';
    case 'keyword':
    default:
      return 'AdFilter.RuleType.keyword';
  }
}

export function showMarkAsAdPopup(options: {
  context: AdFilterMessageContext,
  onMarked?: () => void
}) {
  const {context} = options;
  if(!isEligibleForAdFilter(context.message)) return;

  const managers = bindManagersToSession(rootScope.managers);
  const currentSettings = getAdFilterSettings();
  const candidates = extractAdFilterCandidates(currentSettings, context);
  const preview = buildMessagePreview(context.message as Message.message, context.groupedMessages);
  const wasDisabled = !currentSettings.enabled;
  const wasWhitelisted = isPeerWhitelisted(currentSettings, context.peerId);

  // Auto-select up to 2 high-confidence suggestions so one tap confirms common cases.
  const initialSelected = new Set<string>(
    candidates
    .filter((c) => c.recommended && !c.alreadyExists)
    .slice(0, 2)
    .map((c) => c.key)
  );

  const [selectedKeys, setSelectedKeys] = createSignal<Set<string>>(initialSelected);
  const [customInput, setCustomInput] = createSignal('');
  const [enableWhenSaving, setEnableWhenSaving] = createSignal(true);
  const [removeWhitelist, setRemoveWhitelist] = createSignal(true);

  const toggleKey = (key: string) => {
    const next = new Set(selectedKeys());
    if(next.has(key)) next.delete(key);
    else next.add(key);
    setSelectedKeys(next);
  };

  const chosenRules = createMemo<NewAdFilterRuleInput[]>(() => {
    const rules: NewAdFilterRuleInput[] = [];
    const seen = new Set<string>();
    const selected = selectedKeys();

    for(const c of candidates) {
      if(c.alreadyExists || !selected.has(c.key) || seen.has(c.key)) continue;
      seen.add(c.key);
      rules.push({type: c.type, value: c.value});
    }

    const parsed = parseUnifiedRuleInput(customInput());
    if(parsed) {
      const key = getRuleDedupKey(parsed.type, parsed.value);
      if(key && !seen.has(key)) {
        seen.add(key);
        rules.push(parsed);
      }
    }

    return rules;
  });

  const handleConfirm = () => {
    const chosen = chosenRules();
    const inlineOnly = willRulesPurifyInline(context, currentSettings.rules, chosen);
    const message = context.message as Message.message;

    const {addedRules, reactivatedRules} = markMessageAsAd({
      peerId: context.peerId,
      mid: message.mid,
      groupedId: message.grouped_id ? String(message.grouped_id) : undefined,
      rules: chosen,
      onlyRules: inlineOnly,
      enableFilterIfOff: wasDisabled && enableWhenSaving(),
      removeFromWhitelist: wasWhitelisted && removeWhitelist()
    });

    const totalRules = addedRules + reactivatedRules;
    if(inlineOnly) {
      toastNew({
        langPackKey: 'AdFilter.ToastPurifiedWithRules',
        langPackArguments: [String(Math.max(totalRules, chosen.length))]
      });
    } else if(totalRules > 0) {
      toastNew({
        langPackKey: 'AdFilter.ToastMarkedWithRules',
        langPackArguments: [String(totalRules)]
      });
    } else {
      toastNew({langPackKey: 'AdFilter.ToastMarked'});
    }

    options.onMarked?.();
    return true;
  };

  createPopup(() => (
    <PopupElement managers={managers} class={styles.popup} closable>
      <PopupElement.Header>
        <PopupElement.CloseButton />
        <PopupElement.Title title="AdFilter.Popup.Title" />
      </PopupElement.Header>
      <PopupElement.Scrollable>
        <PopupElement.Body>
          <div class={styles.body}>
            <div class={styles.preview}>
              <IconTsx icon="ads" class={styles.previewIcon} />
              <div class={styles.previewText}>
                {preview || i18n('AdFilter.Popup.PreviewMedia')}
              </div>
            </div>

            <Show when={wasDisabled}>
              <Row class={styles.toggleRow}>
                <Row.CheckboxFieldToggle>
                  <CheckboxFieldTsx toggle checked={enableWhenSaving()} onChange={setEnableWhenSaving} />
                </Row.CheckboxFieldToggle>
                <Row.Title>{i18n('AdFilter.Popup.EnableNow')}</Row.Title>
              </Row>
            </Show>

            <Show when={wasWhitelisted}>
              <Row class={styles.toggleRow}>
                <Row.CheckboxFieldToggle>
                  <CheckboxFieldTsx toggle checked={removeWhitelist()} onChange={setRemoveWhitelist} />
                </Row.CheckboxFieldToggle>
                <Row.Title>{i18n('AdFilter.Popup.RemoveWhitelist')}</Row.Title>
              </Row>
            </Show>

            <Show when={candidates.length > 0}>
              <div class={styles.sectionTitle}>{i18n('AdFilter.Popup.SuggestedRules')}</div>
              <div class={styles.chips}>
                <For each={candidates}>{(c) => {
                  const checked = createMemo(() => c.alreadyExists || selectedKeys().has(c.key));
                  return (
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={checked()}
                      disabled={c.alreadyExists}
                      class={
                        c.alreadyExists ?
                          `${styles.chip} ${styles.chipExisting}` :
                          (checked() ? `${styles.chip} ${styles.chipActive}` : styles.chip)
                      }
                      onClick={() => !c.alreadyExists && toggleKey(c.key)}
                    >
                      <IconTsx icon={checked() ? 'check' : getAdFilterRuleIcon(c.type)} class={styles.chipIcon} />
                      <span class={styles.chipLabel}>{c.label}</span>
                    </button>
                  );
                }}</For>
              </div>
            </Show>

            <div class={styles.inputBox}>
              <input
                type="text"
                class={styles.input}
                maxLength={120}
                value={customInput()}
                placeholder={i18n('AdFilter.Popup.InputPlaceholder').textContent || ''}
                onInput={(e) => setCustomInput(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if(e.key === 'Enter' && !e.isComposing) e.preventDefault();
                }}
              />
              <Show when={customInput().length > 0}>
                <button
                  type="button"
                  class={styles.clearBtn}
                  onClick={() => setCustomInput('')}
                  aria-label="Clear"
                >
                  <IconTsx icon="close" />
                </button>
              </Show>
            </div>

            <div class={styles.notice}>{i18n('AdFilter.Popup.ComplianceNote')}</div>
          </div>
        </PopupElement.Body>
      </PopupElement.Scrollable>
      <PopupElement.Buttons>
        <PopupElement.Button langKey="Cancel" cancel />
        <PopupElement.Button langKey="AdFilter.Popup.Confirm" callback={handleConfirm} />
      </PopupElement.Buttons>
    </PopupElement>
  ));
}

export default showMarkAsAdPopup;

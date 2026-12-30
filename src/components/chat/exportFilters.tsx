import {createSignal, For} from 'solid-js';
import {render} from 'solid-js/web';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import {DownloadField, DownloadSelect} from '@components/downloadControls';
import {IconTsx} from '@components/iconTsx';
import showDatePickerPopup from '@components/popups/datePicker';
import Row from '@components/rowTsx';
import {fileKinds, type FileKind} from '@appManagers/utils/messages/exportChat';
import {i18n, type LangPackKey} from '@lib/langPack';
import styles from '@components/chat/exportJson.module.scss';

export default function exportFilters(invalidate: () => void) {
  const form = document.createElement('div');
  form.className = styles.filters;
  const [unit, setUnit] = createSignal('MB');
  const [from, setFrom] = createSignal<Date>();
  const [through, setThrough] = createSignal<Date>();
  const kinds = new Set<FileKind>();
  const units = ['KB', 'MB', 'GB'];
  let min: HTMLInputElement, max: HTMLInputElement;
  let include: HTMLInputElement, exclude: HTMLInputElement, extensions: HTMLInputElement;
  let unique = false;

  function DateField(props: {label: LangPackKey, date: Date, set: (date: Date) => void}) {
    function open() {
      showDatePickerPopup({
        initDate: props.date ? new Date(props.date) : new Date(),
        btnConfirmLangKey: 'Done',
        btnDangerLangKey: props.date ? 'Clear' : undefined,
        onPick: (timestamp) => {
          const date = timestamp == null ? undefined : new Date(timestamp * 1000);
          date?.setHours(0, 0, 0, 0);
          props.set(date);
          invalidate();
        }
      });
    }
    return (
      <Row clickable={open} tabIndex={0}>
        <Row.Title>{i18n(props.label)}</Row.Title>
        <Row.RightContent>
          {props.date?.toLocaleDateString()} <IconTsx icon="calendar" />
        </Row.RightContent>
      </Row>
    );
  }

  const dispose = render(() => (
    <>
      <div class={styles.heading}>{i18n('Downloads.Types')}</div>
      <div class={styles.types}>
        <For each={fileKinds}>{(kind) => (
          <Row>
            <Row.CheckboxField>
              <CheckboxFieldTsx onChange={(checked) => {
                if(checked) kinds.add(kind);
                else kinds.delete(kind);
              }} />
            </Row.CheckboxField>
            <Row.Title>{i18n(`Downloads.${kind}`)}</Row.Title>
          </Row>
        )}</For>
      </div>
      <div class={styles.range}>
        <DownloadField ref={(input) => min = input} numeric label="Downloads.Larger" />
        <DownloadField ref={(input) => max = input} numeric label="Downloads.Smaller" />
        <DownloadSelect
          value={unit()}
          options={units.map((value) => ({value, label: () => value}))}
          onChange={(value) => {
            setUnit(value);
            invalidate();
          }}
        />
      </div>
      <details>
        <summary>{i18n('Downloads.MoreFilters')}<IconTsx icon="down" /></summary>
        <DateField label="Downloads.From" date={from()} set={setFrom} />
        <DateField label="Downloads.Through" date={through()} set={setThrough} />
        <div class={styles.grid}>
          <DownloadField ref={(input) => include = input} label="Downloads.Contains" />
          <DownloadField ref={(input) => exclude = input} label="Downloads.Omits" />
          <DownloadField ref={(input) => extensions = input} label="Downloads.Formats" />
        </div>
        <Row>
          <Row.CheckboxField>
            <CheckboxFieldTsx onChange={(checked) => unique = checked} />
          </Row.CheckboxField>
          <Row.Title>{i18n('Downloads.Unique')}</Row.Title>
        </Row>
      </details>
    </>
  ), form);

  function read() {
    const multiplier = 1024 ** (units.indexOf(unit()) + 1);
    const start = from();
    const end = through() && new Date(through());
    if(end) end.setDate(end.getDate() + 1);
    if(!min.validity.valid || !max.validity.valid ||
      min.valueAsNumber >= max.valueAsNumber || (start && end && start >= end)) return;
    return {
      kinds: [...kinds],
      min: min.value ? min.valueAsNumber * multiplier : undefined,
      max: max.value ? max.valueAsNumber * multiplier : undefined,
      from: start ? start.getTime() / 1000 : undefined,
      until: end ? end.getTime() / 1000 : undefined,
      include: include.value.trim().toLowerCase(),
      exclude: exclude.value.trim().toLowerCase(),
      extensions: extensions.value.toLowerCase().split(/[,，\s]+/).map((ext) => ext.replace(/^\./, '')).filter(Boolean),
      unique
    };
  }
  return {form, read, dispose};
}

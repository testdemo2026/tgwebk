import {Show} from 'solid-js';
import Row from '@components/rowTsx';
import Section from '@components/section';
import createTransferOptions, {Choice} from '@components/sidebarLeft/tabs/transferOptions';
import {uploadOptionDefaults} from '@lib/files/downloadPreferences';
import {i18n, type LangPackKey} from '@lib/langPack';
import {sendOrders, type SendOrder} from '@lib/files/exportSettings';

const orderLabels: Record<SendOrder, LangPackKey> = {
  completion: 'Drive.OrderCompletion',
  ascending: 'Drive.OrderAscending',
  descending: 'Drive.OrderDescending',
  selection: 'Drive.OrderSelection'
};

export default function Uploads() {
  const {prefs, update, Option, Setting} = createTransferOptions('upload');

  return (
    <Show when={prefs()}>
      <Section name="Transfers.Upload" caption="Transfers.MediaHint">
        <Option name="uploadMedia" title="Transfers.Media" />
        <Choice title="Drive.ExportOrder" options={sendOrders.map(value => ({value, label: () => i18n(orderLabels[value])}))}
          selected={prefs().uploadOrder} change={uploadOrder => update({uploadOrder})} />
        <Option name="uploadCaption" title="Drive.ExportCaption" />
        <Show when={prefs().uploadMedia}>
          <Option name="uploadPoster" title="Drive.ExportPoster" />
        </Show>
        <Option name="fastUpload" title="Transfers.Fast" />
        <Show when={prefs().fastUpload}>
          <Setting title="Transfers.Files" name="uploadFiles" />
          <Setting title="Transfers.Threads" name="uploadThreads" />
          <Setting title="Transfers.Pool" name="uploadPool" />
        </Show>
        <Setting title="Transfers.Rate" name="uploadRate" />
        <Setting title="Transfers.Retries" name="uploadRetries" />
      </Section>
      <Section>
        <Row clickable={() => update(uploadOptionDefaults, true)}>
          <Row.Title>{i18n('Transfers.ResetUpload')}</Row.Title>
        </Row>
      </Section>
    </Show>
  );
}

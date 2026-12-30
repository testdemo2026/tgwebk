import {createSignal, type JSX} from 'solid-js';
import {IconTsx} from '@components/iconTsx';
import {InputFieldTsx} from '@components/inputFieldTsx';
import InlineSelect from '@components/sidebarLeft/tabs/passcodeLock/inlineSelect';
import RippleElement from '@components/rippleElement';
import Row from '@components/rowTsx';
import type {LangPackKey} from '@lib/langPack';
import styles from '@components/downloadControls.module.scss';

export function DownloadSelect<T>(props: {
  value: T,
  options: {value: T, label: () => JSX.Element}[],
  onChange: (value: T) => void
}) {
  const [open, setOpen] = createSignal(false);
  const [parent, setParent] = createSignal<HTMLElement>();
  return (
    <Row ref={setParent} class={styles.select} clickable={() => setOpen(true)} tabIndex={0}>
      <Row.Title>
        <InlineSelect
          value={props.value}
          options={props.options}
          parent={parent()}
          isOpen={open()}
          onClose={() => setOpen(false)}
          onChange={(value: T) => {
            setOpen(false);
            props.onChange(value);
          }}
        />
        <IconTsx icon="down" />
      </Row.Title>
    </Row>
  );
}

export function DownloadField(props: {
  label: LangPackKey,
  numeric?: boolean,
  onInput?: (value: string) => void,
  ref?: (input: HTMLInputElement) => void
}) {
  return (
    <InputFieldTsx
      plainText
      label={props.label}
      class={styles.field}
      onRawInput={props.onInput}
      instanceRef={({input}) => {
        const field = input as HTMLInputElement;
        if(props.numeric) {
          field.type = 'number';
          field.inputMode = 'decimal';
          field.min = '0';
          field.step = 'any';
          field.required = false;
        }
        props.ref?.(field);
      }}
    />
  );
}

export function DownloadButton(props: {
  children: JSX.Element,
  disabled?: boolean,
  primary?: boolean,
  danger?: boolean,
  onClick: () => void
}) {
  return (
    <RippleElement
      component="button"
      type="button"
      class={props.primary ? 'btn-primary btn-color-primary' : 'btn-primary btn-transparent ' + (props.danger ? 'danger' : 'primary')}
      classList={{[styles.action]: !props.primary}}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </RippleElement>
  );
}

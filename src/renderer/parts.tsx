import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { renderForScreen } from '../core/render.ts';
import type { HistoryEntry } from '../shared/api.ts';
import { bridge, formatNumber, formatTime, useApp, useTexts } from './context.ts';

const ICONS = {
  file: 'M4.5 2h6l3.5 3.5V16h-9.5zM10.5 2v3.5H14',
  copy: 'M6.5 6.5h8v9h-8zM11.5 6.5v-4h-8v9h3',
  check: 'M3.5 9.5l4 4 7-9',
  search: 'M8 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM11.7 11.7l3.8 3.8',
} as const;

export function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg class="icon" viewBox="0 0 18 18" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

export function CopyButton({ text }: { text: string }) {
  const { ui } = useTexts();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button class="quiet" onClick={() => void bridge.copy(text).then(() => setCopied(true))}>
      <Icon name={copied ? 'check' : 'copy'} />
      <span aria-live="polite">{copied ? ui.copied : ui.copy}</span>
    </button>
  );
}

export function Notice({ children, action }: { children: ComponentChildren; action?: { label: string; run(): void } }) {
  return (
    <div class="notice" role="alert">
      <span>{children}</span>
      {action && (
        <button class="notice-action" onClick={action.run}>
          {action.label}
        </button>
      )}
    </div>
  );
}

function FileButton({ entry }: { entry: HistoryEntry }) {
  const { ui } = useTexts();
  const { snapshot } = useApp();
  const { name, location } = entry.file!;
  const onMoodle = snapshot.site !== null && location.startsWith(new URL(snapshot.site.wwwroot).origin);
  const online = /^https?:/.test(location);
  return (
    <button class="file" title={online ? ui.openFile : ui.showFile} onClick={() => void bridge.openFile(entry.id)}>
      <Icon name="file" />
      <span class="file-name">{name}</span>
      <span class="muted">{onMoodle ? ui.fileOnMoodle : online ? ui.filePublic : ui.fileOnPc}</span>
    </button>
  );
}

export function Exchange({ entry, isNew = false }: { entry: HistoryEntry; isNew?: boolean }) {
  const { ui } = useTexts();
  const { language } = useApp().snapshot.settings;
  return (
    <article class={isNew ? 'exchange arriving' : 'exchange'}>
      <aside>
        <b>{formatTime(entry.at, language)}</b>
        {entry.problem ? <span class="bad">{ui.failedMark}</span> : ui.seconds(formatNumber(entry.durationMs / 1000, language, 1))}
      </aside>
      <h3>{entry.question}</h3>
      {/* renderForScreen escapes all text and drops unsafe links. */}
      <div class="answer" dangerouslySetInnerHTML={{ __html: renderForScreen(entry.answer) }} />
      {entry.file && <FileButton entry={entry} />}
      <div class="exchange-actions">
        <CopyButton text={entry.answer} />
      </div>
    </article>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ComponentChildren; action?: { label: string; run(): void } }) {
  return (
    <div class="empty">
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action && (
        <button class="secondary" onClick={action.run}>
          {action.label}
        </button>
      )}
    </div>
  );
}

interface ConfirmProps {
  title: string;
  text: string;
  label: string;
  /** For a choice that deletes nothing. */
  harmless?: boolean;
  children?: ComponentChildren;
  onConfirm(): void;
  onClose(): void;
}

export function Confirm({ title, text, label, harmless = false, children, onConfirm, onClose }: ConfirmProps) {
  const { ui } = useTexts();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => dialog.current!.showModal(), []);
  return (
    <dialog ref={dialog} class="confirm" onClose={onClose} aria-labelledby="confirm-title">
      <h2 id="confirm-title">{title}</h2>
      <p>{text}</p>
      {children}
      <div class="row end">
        <button class="secondary" onClick={() => dialog.current!.close()}>
          {ui.cancel}
        </button>
        <button
          class={harmless ? 'primary' : 'danger'}
          onClick={() => {
            onConfirm();
            dialog.current!.close();
          }}
        >
          {label}
        </button>
      </div>
    </dialog>
  );
}

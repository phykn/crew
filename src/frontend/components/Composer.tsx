import { memo, useRef, useState } from 'react';
import { IMAGE_TYPES, type Image, MAX_MESSAGE, type Mode } from '../../shared';
import { readDraft, useDraft, writeDraft } from '../drafts';
import { modeLabels } from '../locale';
import { withKey } from '../keys';
import { type Key, t } from '../lang';
import { Button } from '../ui/Button';
import { Choice } from '../ui/Choice';
import { FileInput, TextArea } from '../ui/Field';
import { ListMenu, ListOption } from '../ui/Menu';

// The window's own commands: typed after a slash, they act here and never reach 통역
// The label says it in the window's language, since the names are English
export type Command = { name: string; label: string; run: () => void };
// What each approval mode lets a member do without asking
const MODE_HINTS: Record<Mode, Key> = {
  manual: 'mode.manual.hint',
  auto: 'mode.auto.hint',
  bypass: 'mode.bypass.hint',
};

// Claude takes up to five pictures of about 5MB each in one message
const MAX_IMAGES = 5;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function readImage(file: File): Promise<Image | null> {
  const type = IMAGE_TYPES.find((t) => t === file.type);
  if (!type || file.size > MAX_IMAGE_BYTES) return Promise.resolve(null);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ mediaType: type, data: String(reader.result).split(',')[1] });
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

export const imageSrc = (i: Image) => `data:${i.mediaType};base64,${i.data}`;

// The message box: what is typed lives with its session, so typing redraws only this
export const Composer = memo(function Composer({
  sessionId,
  busy,
  mode,
  commands,
  onMode,
  onSend,
  onStop,
}: {
  sessionId: number;
  // 통역 is answering, so a message may wait in line and the answer can be stopped
  busy: boolean;
  mode: Mode;
  commands: Command[];
  lang: string;
  onMode: (m: Mode) => void;
  onSend: (text: string, images: Image[], later: boolean) => void;
  onStop: () => void;
}) {
  const { text: draft, images, note } = useDraft(sessionId);
  const picker = useRef<HTMLInputElement>(null);
  const [pick, setPick] = useState(0);
  // A lone word after a slash lists the commands it could start
  const matches = /^\/\S*$/.test(draft) ? commands.filter((c) => `/${c.name}`.startsWith(draft)) : [];
  const picked = matches[Math.min(pick, matches.length - 1)];
  const text = draft.trim();
  const long = text.length > MAX_MESSAGE;
  const ready = (!!text || images.length > 0) && !long;
  const notice = long
    ? t('chat.tooLong', { n: text.length.toLocaleString(), max: MAX_MESSAGE.toLocaleString() })
    : note && t(note.key, note.vars);

  function runCommand(command: Command) {
    writeDraft(sessionId, { text: '' });
    command.run();
  }

  // Now joins 통역's answer at once; later waits in line while 통역 is answering
  function send(later = false) {
    if (!ready) return;
    const command = !images.length && commands.find((c) => `/${c.name}` === text);
    if (command) return runCommand(command);
    writeDraft(sessionId, { text: '', images: [], note: null });
    onSend(text, images, later);
  }

  async function attach(files: Iterable<File>) {
    const list = [...files];
    const read = (await Promise.all(list.map(readImage))).filter((i): i is Image => i !== null);
    // Read again, since others may have joined while these were being read
    const have = readDraft(sessionId).images;
    const kept = read.slice(0, Math.max(0, MAX_IMAGES - have.length));
    const left = list.length - kept.length;
    writeDraft(sessionId, {
      images: [...have, ...kept],
      note: left ? { key: 'chat.badImages', vars: { left, mb: MAX_IMAGE_BYTES / 1024 / 1024, max: MAX_IMAGES } } : null,
    });
  }

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        if (picked) runCommand(picked);
        else send();
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void attach(e.dataTransfer.files);
      }}
    >
      {notice && (
        <p className="composer-notice" role="status">
          {notice}
        </p>
      )}
      {images.length > 0 && (
        <ul className="attachments" aria-label={t('chat.attached')}>
          {images.map((img, n) => (
            <li key={n}>
              <img src={imageSrc(img)} alt={t('chat.picture', { n: n + 1 })} />
              <Button
                size="sm"
                iconOnly
                className="attachment-remove"
                aria-label={t('chat.removePicture', { n: n + 1 })}
                onClick={() => writeDraft(sessionId, { images: images.filter((_, k) => k !== n) })}
              >
                ×
              </Button>
            </li>
          ))}
        </ul>
      )}
      {picked && (
        <ListMenu label={t('chat.commands')} className="slash-menu">
          {matches.map((m) => (
            <ListOption key={m.name} selected={m === picked} id={`command-${m.name}`} onPick={() => runCommand(m)}>
              <b>/{m.name}</b> <span className="muted">{m.label}</span>
            </ListOption>
          ))}
        </ListMenu>
      )}
      <TextArea
        // Where the window puts the focus after a session is picked
        id="composer-text"
        bare
        className="composer-text"
        value={draft}
        placeholder={busy ? t('chat.queueHint') : t('chat.placeholder')}
        aria-label={t('chat.message')}
        title={withKey(t('chat.message'), 'message')}
        aria-activedescendant={picked && `command-${picked.name}`}
        rows={1}
        onChange={(e) => {
          writeDraft(sessionId, { text: e.target.value });
          setPick(0);
        }}
        onPaste={(e) => {
          const files = [...e.clipboardData.files].filter((x) => x.type.startsWith('image/'));
          if (!files.length) return;
          e.preventDefault();
          void attach(files);
        }}
        onKeyDown={(e) => {
          // Keys that end a Korean syllable still being composed belong to the input method
          if (e.nativeEvent.isComposing) return;
          if (picked) {
            const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (move) {
              e.preventDefault();
              return setPick((pick + move + matches.length) % matches.length);
            }
            // Tab completes the picked command; Enter runs it at once
            if (e.key === 'Tab' || e.key === 'Enter') {
              e.preventDefault();
              if (e.key === 'Tab') return writeDraft(sessionId, { text: `/${picked.name}` });
              return runCommand(picked);
            }
            if (e.key === 'Escape') return writeDraft(sessionId, { text: '' });
          }
          // Enter sends now, Ctrl+Enter waits for the answer, Shift+Enter breaks the line
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send(e.ctrlKey || e.metaKey);
          }
        }}
      />
      {/* Under the words, one row: attach on the left, the mode and send on the right */}
      <div className="composer-tools">
        <Button
          variant="quiet"
          size="lg"
          iconOnly
          aria-label={t('chat.attach')}
          title={t('chat.attach')}
          disabled={images.length >= MAX_IMAGES}
          onClick={() => picker.current?.click()}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M10 4v12M4 10h12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </Button>
        <FileInput
          ref={picker}
          accept={IMAGE_TYPES.join(',')}
          multiple
          aria-label={t('chat.pictureFile')}
          onChange={(e) => {
            void attach(e.target.files ?? []);
            e.target.value = '';
          }}
        />
        <span className="composer-send">
          <Choice
            label={t('chat.mode')}
            size="lg"
            // The closed picker shows only a word, so pointing at it says what that word lets the crew do
            title={`${t('chat.mode')}: ${t(MODE_HINTS[mode])}`}
            value={mode}
            options={Object.entries(modeLabels()).map(([value, label]) => ({
              value,
              label,
              hint: t(MODE_HINTS[value as Mode]),
            }))}
            onChange={(m) => onMode(m as Mode)}
          />
          {busy && (
            <Button
              variant="primary"
              tone="danger"
              size="lg"
              iconOnly
              aria-label={t('chat.stop')}
              title={t('chat.stop')}
              onClick={onStop}
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <rect x="5" y="5" width="10" height="10" rx="1.5" fill="currentColor" />
              </svg>
            </Button>
          )}
          {/* Words typed while an answer comes in can still go by the mouse */}
          {(!busy || ready) && (
            <Button
              type="submit"
              variant="primary"
              size="lg"
              iconOnly
              aria-label={t('chat.send')}
              title={t('chat.send')}
              disabled={!ready}
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M3 3l15 7-15 7 2.5-7z" fill="currentColor" />
              </svg>
            </Button>
          )}
        </span>
      </div>
    </form>
  );
});

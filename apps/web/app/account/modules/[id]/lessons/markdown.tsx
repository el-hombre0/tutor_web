import { useId, useState } from 'react';
import Markdown from 'react-markdown';
import { Button } from '@/components/ui/button';

/** Displays Markdown with HTML and remote images disabled. */
export function MarkdownText({ text }: { text: string }) {
  return (
    <div className="min-w-0 space-y-3 break-words text-sm [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_code]:rounded [&_code]:bg-muted [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_ul]:list-disc [&_ul]:pl-5">
      <Markdown skipHtml disallowedElements={['img']}>{text}</Markdown>
    </div>
  );
}

/** Edits Markdown with formatting shortcuts and a local preview. */
export function MarkdownEditor({ name, label, initial = '' }: { name: string; label: string; initial?: string }) {
  const id = useId();
  const [value, setValue] = useState(initial);
  const [preview, setPreview] = useState(false);

  function format(field: HTMLTextAreaElement, prefix: string, suffix: string) {
    const { selectionStart: start, selectionEnd: end } = field;
    if (value.length + prefix.length + suffix.length > 40000) return;
    setValue(value.slice(0, start) + prefix + value.slice(start, end) + suffix + value.slice(end));
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(start + prefix.length, end + prefix.length);
    });
  }

  return (
    <div className="space-y-2">
      <label id={`${id}-label`} htmlFor={id} className="block text-sm font-medium">{label}</label>
      <div className="flex flex-wrap gap-1">
        {!preview && [
          ['Заголовок', '## ', ''], ['Жирный', '**', '**'], ['Курсив', '*', '*'], ['Список', '- ', ''], ['Код', '`', '`'],
        ].map(([label, prefix, suffix]) => (
          <Button key={label} type="button" size="sm" variant="ghost" onClick={event => {
            const field = event.currentTarget.form?.elements.namedItem(name);
            if (field instanceof HTMLTextAreaElement) format(field, prefix, suffix);
          }}>{label}</Button>
        ))}
        <Button type="button" size="sm" variant="ghost" className="border border-[#d8ded5]" onClick={() => setPreview(!preview)}>
          {preview ? 'К редактированию' : 'Предпросмотр'}
        </Button>
      </div>
      <textarea id={id} name={name} hidden={preview} rows={7} maxLength={40000}
        className="w-full resize-y rounded-md border border-[#d8ded5] bg-white p-3 font-mono text-sm"
        value={value} onChange={event => setValue(event.target.value)} />
      {preview && <div aria-labelledby={`${id}-label`} className="min-h-24 rounded-md border border-[#d8ded5] bg-white p-3">
        {value.trim() ? <MarkdownText text={value} /> : <p className="text-sm text-[#50655b]">Пока нет текста.</p>}
      </div>}
    </div>
  );
}

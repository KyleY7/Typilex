import { tr } from '../../shared/i18n';
import { EditorView } from '@codemirror/view';
import { closeCompletion } from '@codemirror/autocomplete';
import { inputOptions, setInputOptions, type InputOptions } from './input-options';
import type { SmartPunctuationMode } from '../../shared/markdown/smart-punctuation';

export function inputControls(view: EditorView, blocked: () => boolean) {
  const dom = view.dom.ownerDocument.createElement('details'),
    summary = view.dom.ownerDocument.createElement('summary'),
    content = view.dom.ownerDocument.createElement('div');
  dom.className = 'cm-input-options';
  dom.name = 'editor-options';
  summary.textContent = tr('输入辅助');
  content.className = 'cm-input-options-content';
  content.setAttribute('role', 'group');
  content.setAttribute('aria-label', tr('输入辅助选项'));
  dom.append(summary, content);
  const controls: Array<{
    input: HTMLInputElement;
    key: Exclude<keyof InputOptions, 'smartPunctuation'>;
  }> = [];
  let previousOptions: Readonly<InputOptions> | undefined, previousDisabled: boolean | undefined;
  for (const [key, text] of [
    ['emojiAutomatic', tr('自动显示 Emoji 建议')],
    ['bracketPairs', tr('括号与引号配对')],
    ['markdownPairs', tr('Markdown 符号配对')],
    ['listAssist', tr('列表续行与缩进')],
  ] as const) {
    const label = view.dom.ownerDocument.createElement('label'),
      input = view.dom.ownerDocument.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('aria-label', text);
    label.append(input, text);
    content.append(label);
    controls.push({ input, key });
    input.addEventListener('change', () => {
      if (!dom.isConnected || !view.dom.contains(dom) || blocked()) {
        sync(true);
        return;
      }
      view.dispatch({ effects: setInputOptions.of({ [key]: input.checked }) });
      closeCompletion(view);
      sync();
    });
  }
  const modeLabel = view.dom.ownerDocument.createElement('label'),
    mode = view.dom.ownerDocument.createElement('select');
  mode.setAttribute('aria-label', tr('智能标点'));
  for (const [value, label] of [
    ['off', tr('关闭')],
    ['input', tr('输入时转换')],
    ['render', tr('仅预览转换')],
  ] as const) {
    const option = view.dom.ownerDocument.createElement('option');
    option.value = value;
    option.textContent = label;
    mode.append(option);
  }
  modeLabel.append(tr('智能标点 '), mode);
  content.append(modeLabel);
  mode.addEventListener('change', () => {
    if (
      !dom.isConnected ||
      !view.dom.contains(dom) ||
      blocked() ||
      !['off', 'input', 'render'].includes(mode.value)
    ) {
      sync(true);
      return;
    }
    view.dispatch({
      effects: setInputOptions.of({ smartPunctuation: mode.value as SmartPunctuationMode }),
    });
    closeCompletion(view);
    sync();
  });
  const help = view.dom.ownerDocument.createElement('small');
  help.textContent = tr('Ctrl+Space 可手动补全 Emoji');
  content.append(help);
  dom.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      dom.open = false;
      view.focus();
      event.stopPropagation();
      event.preventDefault();
    }
  });
  function sync(force = false) {
    const options = view.state.field(inputOptions),
      disabled = blocked();
    if (!force && options === previousOptions && disabled === previousDisabled) return;
    previousOptions = options;
    previousDisabled = disabled;
    mode.value = options.smartPunctuation;
    mode.disabled = disabled;
    for (const { input, key } of controls) {
      input.checked = options[key];
      input.disabled = disabled;
    }
  }
  sync();
  return { dom, update: sync };
}

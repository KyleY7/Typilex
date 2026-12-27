import { tr } from '../../shared/i18n';
import { closeCompletion } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import {
  syntaxFeatures,
  type SyntaxFeature,
  type SyntaxOptions,
} from '../../shared/markdown/syntax-options';
import { setSyntaxOptions, syntaxOptions } from './syntax-options';
import {
  formattingFeatures,
  type FormattingOptions,
} from '../../shared/markdown/formatting-options';
import { formattingOptions, setFormattingOptions } from './formatting-options';
import { captureLayoutAnchor } from './layout-anchor';
import { generationOptions, setGenerationOptions } from './generation-options';
import {
  generationChoices,
  type GenerationOptions,
} from '../../shared/markdown/generation-options';

export function syntaxControls(view: EditorView, blocked: () => boolean) {
  const document = view.dom.ownerDocument,
    dom = document.createElement('details'),
    summary = document.createElement('summary'),
    content = document.createElement('div');
  dom.className = 'cm-syntax-options';
  dom.name = 'editor-options';
  summary.textContent = tr('语法');
  content.className = 'cm-input-options-content cm-syntax-options-content';
  content.setAttribute('role', 'group');
  content.setAttribute('aria-label', tr('Markdown 语法选项'));
  dom.append(summary, content);
  const controls: Array<{ input: HTMLInputElement; key: SyntaxFeature }> = [];
  const formattingControls: Array<{ input: HTMLInputElement; key: keyof FormattingOptions }> = [];
  const generationControls: Array<{ input: HTMLSelectElement; key: keyof GenerationOptions }> = [];
  let layoutSession: ReturnType<typeof captureLayoutAnchor> | undefined;
  let sessionDoc = view.state.doc,
    sessionSelection = view.state.selection;
  const clearLayoutSession = () => {
    layoutSession = undefined;
  };
  const controlAnchor = () => {
    // Consecutive choices in one open popover are one layout interaction.
    // Retain its original glyph instead of choosing a different wrapped glyph
    // after each intermediate preference has changed the line contents.
    sessionDoc = view.state.doc;
    sessionSelection = view.state.selection;
    return (layoutSession ??= captureLayoutAnchor(view));
  };
  const beginLayoutSession = () => {
    clearLayoutSession();
    if (!dom.isConnected || !view.dom.contains(dom) || blocked()) return;
    const effects = controlAnchor();
    if (effects.length) view.dispatch({ effects });
  };
  summary.addEventListener('pointerdown', () => {
    if (dom.open) clearLayoutSession();
    else beginLayoutSession();
  });
  summary.addEventListener('keydown', (event) => {
    if (!dom.open && (event.key === 'Enter' || event.key === ' ')) beginLayoutSession();
  });
  summary.addEventListener('click', () => {
    if (dom.open) clearLayoutSession();
    else if (!layoutSession) beginLayoutSession();
  });
  dom.addEventListener('toggle', () => {
    if (!dom.open) clearLayoutSession();
  });
  const resetEvents = ['keydown', 'pointerdown', 'wheel', 'touchmove'];
  for (const type of resetEvents)
    view.scrollDOM.addEventListener(type, clearLayoutSession, { capture: true, passive: true });
  let previous: SyntaxOptions | undefined,
    previousFormatting: Readonly<FormattingOptions> | undefined,
    previousGeneration: Readonly<GenerationOptions> | undefined,
    previousDisabled: boolean | undefined;
  const formatting = document.createElement('fieldset'),
    legend = document.createElement('legend');
  formatting.className = 'cm-formatting-options';
  legend.textContent = tr('解析与排版');
  formatting.append(legend);
  for (const [key, label] of formattingFeatures) {
    const wrapper = document.createElement('label'),
      input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('aria-label', tr(label));
    wrapper.append(input, tr(label));
    formatting.append(wrapper);
    formattingControls.push({ input, key });
    input.addEventListener('change', () => {
      if (!dom.isConnected || !view.dom.contains(dom) || blocked()) {
        sync(true);
        return;
      }
      closeCompletion(view);
      view.dispatch({
        effects: [...controlAnchor(), setFormattingOptions.of({ [key]: input.checked })],
      });
      sync();
    });
  }
  const hint = document.createElement('small');
  hint.textContent = tr('关闭严格模式后，#标题 也可作为标题。');
  formatting.append(hint);
  content.append(formatting);
  const generation = document.createElement('fieldset'),
    generationLegend = document.createElement('legend');
  generation.className = 'cm-formatting-options';
  generationLegend.textContent = tr('生成样式');
  generation.append(generationLegend);
  for (const [key, label] of [
    ['headingStyle', tr('标题生成样式')],
    ['bulletMarker', tr('无序列表符号')],
    ['orderedStyle', tr('有序列表编号')],
  ] as const) {
    const wrapper = document.createElement('label'),
      input = document.createElement('select');
    input.setAttribute('aria-label', tr(label));
    for (const [value, text] of generationChoices[key]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = tr(text);
      input.append(option);
    }
    wrapper.append(label + ' ', input);
    generation.append(wrapper);
    generationControls.push({ input, key });
    input.addEventListener('change', () => {
      if (
        !dom.isConnected ||
        !view.dom.contains(dom) ||
        blocked() ||
        !generationChoices[key].some((choice) => choice[0] === input.value)
      ) {
        sync(true);
        return;
      }
      closeCompletion(view);
      view.dispatch({ effects: setGenerationOptions.of({ [key]: input.value }) });
      sync();
    });
  }
  const generationHelp = document.createElement('small');
  generationHelp.textContent = tr('段落菜单使用所选样式。续行保留当前列表符号；编号使用所选策略。');
  generation.append(generationHelp);
  content.append(generation);
  for (const [key, label] of syntaxFeatures) {
    const wrapper = document.createElement('label'),
      input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('aria-label', tr(label));
    wrapper.append(input, tr(label));
    content.append(wrapper);
    controls.push({ input, key });
    input.addEventListener('change', () => {
      if (!dom.isConnected || !view.dom.contains(dom) || blocked()) {
        sync(true);
        return;
      }
      closeCompletion(view);
      view.dispatch({
        effects: [...controlAnchor(), setSyntaxOptions.of({ [key]: input.checked })],
      });
      sync();
    });
  }
  dom.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      clearLayoutSession();
      dom.open = false;
      view.focus();
      event.preventDefault();
      event.stopPropagation();
    }
  });
  function sync(force = false) {
    if (view.state.doc !== sessionDoc || !view.state.selection.eq(sessionSelection, true))
      clearLayoutSession();
    const options = view.state.facet(syntaxOptions),
      format = view.state.facet(formattingOptions),
      generated = view.state.facet(generationOptions),
      disabled = blocked();
    if (
      !force &&
      options === previous &&
      format === previousFormatting &&
      generated === previousGeneration &&
      disabled === previousDisabled
    )
      return;
    previous = options;
    previousFormatting = format;
    previousGeneration = generated;
    previousDisabled = disabled;
    for (const { input, key } of controls) {
      if (input.checked !== options[key]) input.checked = options[key];
      if (input.disabled !== disabled) input.disabled = disabled;
    }
    for (const { input, key } of formattingControls) {
      if (input.checked !== format[key]) input.checked = format[key];
      if (input.disabled !== disabled) input.disabled = disabled;
    }
    for (const { input, key } of generationControls) {
      if (input.value !== generated[key]) input.value = generated[key];
      if (input.disabled !== disabled) input.disabled = disabled;
    }
  }
  sync();
  return {
    dom,
    update: sync,
    destroy() {
      clearLayoutSession();
      for (const type of resetEvents)
        view.scrollDOM.removeEventListener(type, clearLayoutSession, { capture: true });
    },
  };
}

import { Extension, type Command } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';

export type DocumentFlowControl =
  | 'column-break'
  | 'region-break'
  | 'keep-with-next'
  | 'keep-lines-together';

export const DOCUMENT_FLOW_CONTROL_ATTRIBUTES = [
  'documentColumnBreakBefore',
  'documentRegionBreakBefore',
  'documentKeepWithNext',
  'documentKeepLinesTogether',
] as const;

type DocumentFlowControlAttribute =
  typeof DOCUMENT_FLOW_CONTROL_ATTRIBUTES[number];

const CONTROL_BY_KIND: Record<DocumentFlowControl, DocumentFlowControlAttribute> = {
  'column-break': 'documentColumnBreakBefore',
  'region-break': 'documentRegionBreakBefore',
  'keep-with-next': 'documentKeepWithNext',
  'keep-lines-together': 'documentKeepLinesTogether',
};

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    documentFlowControl: {
      toggleDocumentColumnBreak: () => ReturnType;
      toggleDocumentRegionBreak: () => ReturnType;
      toggleDocumentKeepWithNext: () => ReturnType;
      toggleDocumentKeepLinesTogether: () => ReturnType;
      setDocumentColumnBreak: (enabled: boolean) => ReturnType;
      setDocumentRegionBreak: (enabled: boolean) => ReturnType;
      setDocumentKeepWithNext: (enabled: boolean) => ReturnType;
      setDocumentKeepLinesTogether: (enabled: boolean) => ReturnType;
    };
  }
}

/**
 * Small model-backed paragraph controls used by the deterministic structured
 * layout. They are deliberately attributes on existing paragraphs, so a
 * column break never requires filler text or a second editor node type.
 */
export const DocumentFlowControlExtension = Extension.create({
  name: 'documentFlowControl',

  addGlobalAttributes() {
    return [{
      types: ['paragraph'],
      attributes: {
        documentColumnBreakBefore: {
          default: false,
          keepOnSplit: false,
          parseHTML: (element: HTMLElement) =>
            element.getAttribute('data-document-column-break-before') === 'true',
          renderHTML: (attributes: Record<string, unknown>) => (
            attributes.documentColumnBreakBefore === true
              ? { 'data-document-column-break-before': 'true' }
              : {}
          ),
        },
        documentRegionBreakBefore: {
          default: false,
          keepOnSplit: false,
          parseHTML: (element: HTMLElement) =>
            element.getAttribute('data-document-region-break-before') === 'true',
          renderHTML: (attributes: Record<string, unknown>) => (
            attributes.documentRegionBreakBefore === true
              ? { 'data-document-region-break-before': 'true' }
              : {}
          ),
        },
        documentKeepWithNext: {
          default: false,
          parseHTML: (element: HTMLElement) =>
            element.getAttribute('data-document-keep-with-next') === 'true',
          renderHTML: (attributes: Record<string, unknown>) => (
            attributes.documentKeepWithNext === true
              ? { 'data-document-keep-with-next': 'true' }
              : {}
          ),
        },
        documentKeepLinesTogether: {
          default: false,
          parseHTML: (element: HTMLElement) =>
            element.getAttribute('data-document-keep-lines-together') === 'true',
          renderHTML: (attributes: Record<string, unknown>) => (
            attributes.documentKeepLinesTogether === true
              ? { 'data-document-keep-lines-together': 'true' }
              : {}
          ),
        },
      },
    }];
  },

  addProseMirrorPlugins() {
    return [new Plugin({
      appendTransaction(transactions, _oldState, newState) {
        const correction = newState.tr;
        transactions.forEach((transaction, transactionIndex) => {
          transaction.steps.forEach((step, stepIndex) => {
            // A depth-one paragraph split inserts two empty paragraph
            // boundaries. Do not treat a paste or an arbitrary replacement
            // containing independently authored paragraphs as Enter.
            if (
              !(step instanceof ReplaceStep)
              || step.from !== step.to
              || step.slice.openStart !== 1
              || step.slice.openEnd !== 1
              || step.slice.size !== 2
              || step.slice.content.firstChild?.type.name !== 'paragraph'
              || step.slice.content.lastChild?.type.name !== 'paragraph'
            ) return;
            const original = transaction.docs[stepIndex].resolve(step.from).parent;
            if (original.type.name !== 'paragraph'
              || (!original.attrs.documentColumnBreakBefore
                && !original.attrs.documentRegionBreakBefore)) return;

            // Resolve the new paragraph in the final document, including
            // any additional steps in the same transaction or batch.
            let position = transaction.mapping.slice(stepIndex).map(step.from, 1);
            for (let index = transactionIndex + 1; index < transactions.length; index += 1) {
              position = transactions[index].mapping.map(position, 1);
            }
            if (position < 0 || position > correction.doc.content.size) return;
            const resolved = correction.doc.resolve(position);
            if (resolved.parent.type.name !== 'paragraph' || resolved.depth === 0) return;
            const paragraph = resolved.parent;
            if (!paragraph.attrs.documentColumnBreakBefore
              && !paragraph.attrs.documentRegionBreakBefore) return;
            correction.setNodeMarkup(resolved.before(), undefined, {
              ...paragraph.attrs,
              documentColumnBreakBefore: false,
              documentRegionBreakBefore: false,
            });
          });
        });
        // ProseMirror groups an appended correction with its initiating
        // edit in history. The original paragraph and other styles survive.
        return correction.docChanged ? correction : null;
      },
    })];
  },

  addCommands() {
    const controlAttributes = (kind: DocumentFlowControl, enabled: boolean) => ({
      [CONTROL_BY_KIND[kind]]: enabled,
      ...(enabled && kind === 'column-break' ? { documentRegionBreakBefore: false } : {}),
      ...(enabled && kind === 'region-break' ? { documentColumnBreakBefore: false } : {}),
    });

    const toggleControl = (kind: DocumentFlowControl): Command => ({
      commands,
      state,
    }) => {
      const paragraph = state.selection.$from.parent;
      const attribute = CONTROL_BY_KIND[kind];
      return commands.updateAttributes('paragraph', controlAttributes(kind, paragraph.attrs[attribute] !== true));
    };

    const setControl = (
      kind: DocumentFlowControl,
      enabled: boolean
    ): Command => ({ commands }) => commands.updateAttributes('paragraph', controlAttributes(kind, enabled));

    return {
      toggleDocumentColumnBreak: () => toggleControl('column-break'),
      toggleDocumentRegionBreak: () => toggleControl('region-break'),
      toggleDocumentKeepWithNext: () => toggleControl('keep-with-next'),
      toggleDocumentKeepLinesTogether: () =>
        toggleControl('keep-lines-together'),
      setDocumentColumnBreak: (enabled) =>
        setControl('column-break', enabled),
      setDocumentRegionBreak: (enabled) =>
        setControl('region-break', enabled),
      setDocumentKeepWithNext: (enabled) =>
        setControl('keep-with-next', enabled),
      setDocumentKeepLinesTogether: (enabled) =>
        setControl('keep-lines-together', enabled),
    };
  },
});

import { Extension, type Command } from '@tiptap/core';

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

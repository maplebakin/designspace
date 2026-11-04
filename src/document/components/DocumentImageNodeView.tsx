import {
  useEffect,
  useState,
  useRef,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  NodeViewWrapper,
  type ReactNodeViewProps,
} from '@tiptap/react';
import type {
  DocumentImageAttributes,
  DocumentImageExtensionOptions,
  DocumentImageNodeName,
} from '../extensions/DocumentImageExtension';
import {
  calculateDocumentImageHeight,
  calculateDocumentImageFrameHeight,
  calculateDocumentImageResizeWidth,
  clampDocumentImageWidth,
  getDocumentImageAspectRatio,
  selectDocumentImageById,
  normalizeDocumentImageAttributes,
} from '../extensions/DocumentImageExtension';

type ResizeSession = {
  pointerId: number;
  startClientX: number;
  startWidth: number;
  moved: boolean;
};

/** Pointer-driven repositioning of a flow-anchored image within the body text. */
type ImageMoveDragSession = {
  pointerId: number;
  ghost: HTMLElement;
  indicator: HTMLElement;
  dispose?: () => void;
};

const IMAGE_MOVE_DRAG_THRESHOLD_PX = 6;

export const DocumentImageNodeView = ({
  node,
  editor,
  extension,
  selected,
  updateAttributes,
}: ReactNodeViewProps) => {
  const options = extension.options as DocumentImageExtensionOptions;
  const nodeType = node.type.name as DocumentImageNodeName;
  const attributes = normalizeDocumentImageAttributes(
    node.attrs as Partial<DocumentImageAttributes>,
    nodeType === 'documentInlineImage' ? 'inline' : 'float-left'
  );
  const source = options.resolveAssetSource(attributes.assetId);
  const multiSelected = options.isImageSelected?.(attributes.id) === true;
  const resizeSessionRef = useRef<ResizeSession | null>(null);
  const pointerSelectionPendingRef = useRef<{
    pointerId: number;
    phase: 'pressed' | 'released';
    startClientX: number;
    startClientY: number;
  } | null>(null);
  const wrapperRef = useRef<HTMLElement | null>(null);
  const moveDragSessionRef = useRef<ImageMoveDragSession | null>(null);
  const previewWidthRef = useRef<number | null>(null);
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const [sourceFailed, setSourceFailed] = useState(false);

  useEffect(() => {
    setSourceFailed(false);
  }, [source]);

  useEffect(() => {
    setPreviewWidth(null);
    previewWidthRef.current = null;
    resizeSessionRef.current = null;
  }, [attributes.widthPx]);

  const aspectRatio = getDocumentImageAspectRatio(attributes);
  const renderedWidth = previewWidth ?? attributes.widthPx;
  const renderedHeight = calculateDocumentImageFrameHeight(
    attributes,
    renderedWidth
  );
  const captionStyle = {
    ...(attributes.captionAlignment === 'inherit'
      ? {}
      : {
          '--document-caption-alignment': attributes.captionAlignment,
        }),
    ...(attributes.captionItalic === 'inherit'
      ? {}
      : {
          '--document-caption-font-style':
            attributes.captionItalic ? 'italic' : 'normal',
        }),
    ...(attributes.captionSpacingPx === 'inherit'
      ? {}
      : {
          '--document-caption-spacing':
            `${attributes.captionSpacingPx}px`,
        }),
  } as CSSProperties;

  const minimumWidthPx = Math.max(options.minWidthPx, 32);
  const maximumWidthPx = Math.max(
    minimumWidthPx,
    attributes.wrap === 'span-columns'
      ? Math.min(
          options.maxSpanWidthPx,
          options.getSpanWidthPx(attributes.spanCount)
        )
      : options.maxWidthPx
  );
  const normalizeWidth = (value: number) =>
    clampDocumentImageWidth(
      value,
      minimumWidthPx,
      maximumWidthPx,
      attributes.widthPx
    );

  const commitWidth = (requestedWidth: number) => {
    const widthPx = normalizeWidth(requestedWidth);
    const nextHeightPx = calculateDocumentImageHeight(widthPx, aspectRatio);
    const changed = widthPx !== attributes.widthPx
      || (
        attributes.cropMode !== 'fill'
        && nextHeightPx !== attributes.heightPx
      );
    if (!changed) {
      previewWidthRef.current = null;
      setPreviewWidth(null);
      return false;
    }
    updateAttributes(attributes.cropMode === 'fill'
      ? { widthPx }
      : { widthPx, heightPx: nextHeightPx });
    options.onCommittedImageLayout?.(attributes.id);
    previewWidthRef.current = null;
    setPreviewWidth(null);
    return true;
  };

  const handleResizeStart = (
    event: ReactPointerEvent<HTMLButtonElement>
  ) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeSessionRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startWidth: attributes.widthPx,
      moved: false,
    };
    previewWidthRef.current = attributes.widthPx;
    setPreviewWidth(attributes.widthPx);
  };

  const handleResizeMove = (
    event: ReactPointerEvent<HTMLButtonElement>
  ) => {
    const session = resizeSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    event.preventDefault();
    const nextWidth = calculateDocumentImageResizeWidth({
      startWidthPx: session.startWidth,
      pointerDeltaX: event.clientX - session.startClientX,
      viewScale: options.getViewScale(),
      minimumWidthPx,
      maximumWidthPx,
    });
    session.moved =
      session.moved || Math.abs(nextWidth - session.startWidth) > 0.5;
    previewWidthRef.current = nextWidth;
    setPreviewWidth(nextWidth);
  };

  const handleResizeEnd = (
    event: ReactPointerEvent<HTMLButtonElement>
  ) => {
    const session = resizeSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    resizeSessionRef.current = null;
    const committedWidth = previewWidthRef.current ?? attributes.widthPx;
    previewWidthRef.current = null;
    if (session.moved) {
      commitWidth(committedWidth);
    } else {
      setPreviewWidth(null);
    }
  };

  const handleResizeCancel = (
    event: ReactPointerEvent<HTMLButtonElement>
  ) => {
    const session = resizeSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    resizeSessionRef.current = null;
    previewWidthRef.current = null;
    setPreviewWidth(null);
  };

  const selectImageForPointer = (
    event: Pick<ReactPointerEvent<HTMLElement>,
      'shiftKey' | 'metaKey' | 'ctrlKey'>
  ) => {
    const requestedImageId = options.onSelectImage?.({
      editor,
      position: undefined,
      imageId: attributes.id,
      additive: event.shiftKey || event.metaKey || event.ctrlKey,
    });
    const selectionImageId = requestedImageId === undefined
      ? attributes.id
      : requestedImageId;
    if (
      selectionImageId
      && selectDocumentImageById(editor, selectionImageId, nodeType)
        !== null
    ) {
      editor.commands.focus();
    }
  };

  const handleImagePointerDown = (
    event: ReactPointerEvent<HTMLElement>
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    pointerSelectionPendingRef.current = {
      pointerId: event.pointerId,
      phase: 'pressed',
      startClientX: event.clientX,
      startClientY: event.clientY,
    };
    selectImageForPointer(event);
  };

  const handleImagePointerUp = (
    event: ReactPointerEvent<HTMLElement>
  ) => {
    const pending = pointerSelectionPendingRef.current;
    if (pending?.pointerId === event.pointerId) {
      pending.phase = 'released';
    }
  };

  const handleImagePointerCancel = (
    event: ReactPointerEvent<HTMLElement>
  ) => {
    if (pointerSelectionPendingRef.current?.pointerId === event.pointerId) {
      pointerSelectionPendingRef.current = null;
    }
  };

  const handleImageLostPointerCapture = (
    event: ReactPointerEvent<HTMLElement>
  ) => {
    if (pointerSelectionPendingRef.current?.pointerId === event.pointerId) {
      pointerSelectionPendingRef.current = null;
    }
  };

  // Flow-anchored images (float/inline/top-bottom) move by dragging them to a
  // new anchor point in the body text. Page-positioned span images keep their
  // own positioning controls instead.
  const isMoveDraggable = attributes.verticalAnchor === 'flow';

  const resolveMoveDropPos = (
    clientX: number,
    clientY: number
  ): number | null => {
    if (editor.isDestroyed) return null;
    try {
      const direct = editor.view.posAtCoords({ left: clientX, top: clientY });
      if (direct) return direct.pos;
      // The pointer is over empty page area outside the rendered text: snap
      // to the nearest document edge so dropping below/above the content
      // still lands the image at a sensible anchor.
      const docSize = editor.state.doc.content.size;
      const endCoords = editor.view.coordsAtPos(docSize);
      if (clientY >= endCoords.bottom) return docSize;
      const startCoords = editor.view.coordsAtPos(0);
      if (clientY <= startCoords.top) return 0;
      return null;
    } catch {
      return null;
    }
  };

  const updateMoveDragIndicator = (
    session: ImageMoveDragSession,
    clientX: number,
    clientY: number
  ) => {
    const indicator = session.indicator;
    const pos = resolveMoveDropPos(clientX, clientY);
    if (pos === null || editor.isDestroyed) {
      indicator.style.display = 'none';
      return;
    }
    try {
      const coords = editor.view.coordsAtPos(pos);
      const contentRect = editor.view.dom.getBoundingClientRect();
      indicator.style.display = 'block';
      indicator.style.left = `${contentRect.left}px`;
      indicator.style.width = `${Math.max(0, contentRect.right - contentRect.left)}px`;
      indicator.style.top = `${coords.top - 2}px`;
    } catch {
      indicator.style.display = 'none';
    }
  };

  const startImageMoveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const wrapper = wrapperRef.current;
    if (!wrapper || editor.isDestroyed) return;
    const ghost = wrapper.cloneNode(true) as HTMLElement;
    ghost.style.position = 'fixed';
    ghost.style.left = '0';
    ghost.style.top = '0';
    ghost.style.margin = '0';
    ghost.style.pointerEvents = 'none';
    ghost.style.opacity = '0.75';
    ghost.style.zIndex = '9999';
    const rect = wrapper.getBoundingClientRect();
    const grabOffsetX = event.clientX - rect.left;
    const grabOffsetY = event.clientY - rect.top;
    ghost.style.width = `${rect.width}px`;
    document.body.appendChild(ghost);
    const indicator = document.createElement('div');
    indicator.className = 'document-image-drop-indicator';
    indicator.style.display = 'none';
    document.body.appendChild(indicator);
    wrapper.classList.add('document-image--dragging');

    const moveGhost = (clientX: number, clientY: number) => {
      ghost.style.transform =
        `translate(${clientX - grabOffsetX}px, ${clientY - grabOffsetY}px)`;
    };
    moveGhost(event.clientX, event.clientY);

    const session: ImageMoveDragSession = {
      pointerId: event.pointerId,
      ghost,
      indicator,
    };
    let moveFrame: number | null = null;
    let latestPoint = { x: event.clientX, y: event.clientY };
    const teardown = () => {
      if (moveFrame !== null) window.cancelAnimationFrame(moveFrame);
      moveFrame = null;
      window.removeEventListener('pointermove', onDragMove);
      window.removeEventListener('pointerup', onDragUp);
      window.removeEventListener('pointercancel', onDragCancel);
      window.removeEventListener('blur', teardown);
      if (moveDragSessionRef.current === session) {
        moveDragSessionRef.current = null;
      }
      ghost.remove();
      indicator.remove();
      wrapper.classList.remove('document-image--dragging');
    };
    const onDragMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== session.pointerId) return;
      latestPoint = { x: moveEvent.clientX, y: moveEvent.clientY };
      if (moveFrame !== null) return;
      moveFrame = window.requestAnimationFrame(() => {
        moveFrame = null;
        moveGhost(latestPoint.x, latestPoint.y);
        updateMoveDragIndicator(session, latestPoint.x, latestPoint.y);
      });
    };
    const onDragUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== session.pointerId) return;
      const dropPos = resolveMoveDropPos(upEvent.clientX, upEvent.clientY);
      teardown();
      if (dropPos !== null && !editor.isDestroyed) {
        if (editor.commands.moveDocumentImageTo(attributes.id, dropPos)) {
          editor.commands.focus();
        }
      }
    };
    const onDragCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== session.pointerId) return;
      teardown();
    };
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragUp);
    window.addEventListener('pointercancel', onDragCancel);
    window.addEventListener('blur', teardown);
    session.dispose = teardown;
    moveDragSessionRef.current = session;
    updateMoveDragIndicator(session, event.clientX, event.clientY);
  };

  const handleImagePointerMove = (
    event: ReactPointerEvent<HTMLElement>
  ) => {
    if (!isMoveDraggable || moveDragSessionRef.current) return;
    const pending = pointerSelectionPendingRef.current;
    if (
      !pending
      || pending.phase !== 'pressed'
      || pending.pointerId !== event.pointerId
    ) {
      return;
    }
    const deltaX = event.clientX - pending.startClientX;
    const deltaY = event.clientY - pending.startClientY;
    if (Math.hypot(deltaX, deltaY) < IMAGE_MOVE_DRAG_THRESHOLD_PX) return;
    // The resize handle owns its own pointer-capture gesture.
    const target = event.target;
    if (
      target instanceof Element
      && target.closest('.document-image__resize-handle')
    ) {
      return;
    }
    startImageMoveDrag(event);
  };

  // Abandon a move-drag if the node view unmounts mid-gesture.
  useEffect(() => () => {
    const session = moveDragSessionRef.current;
    moveDragSessionRef.current = null;
    session?.dispose?.();
  }, []);

  const media = source && !sourceFailed ? (
    <img
      className="document-image__media"
      src={source}
      alt={attributes.altText}
      draggable={false}
      width={renderedWidth}
      height={renderedHeight}
      data-natural-width={attributes.naturalWidth}
      data-natural-height={attributes.naturalHeight}
      style={{
        objectFit: attributes.cropMode === 'fill' ? 'cover' : 'contain',
        objectPosition: `${attributes.cropFocalX * 100}% ${attributes.cropFocalY * 100}%`,
      }}
      onError={() => setSourceFailed(true)}
    />
  ) : (
    <span
      className="document-image__missing"
      role="img"
      aria-label={attributes.altText || 'Missing document image'}
    >
      Image unavailable
    </span>
  );

  const imageContent = (
    <>
      <div
        className="document-image__frame-container"
        style={{
          width: `${renderedWidth}px`,
          height: `${renderedHeight}px`,
        }}
      >
        <div
          className="document-image__frame"
          data-document-image-frame="true"
          data-document-visible-image-id={attributes.id}
          data-document-image-hit-target="true"
          data-crop-mode={attributes.cropMode}
          data-crop-focal-x={attributes.cropFocalX}
          data-crop-focal-y={attributes.cropFocalY}
          style={{
            width: `${renderedWidth}px`,
            height: `${renderedHeight}px`,
          }}
        >
          {media}
        </div>
        {selected && (
          <button
            type="button"
            className="document-image__resize-handle"
            aria-label="Resize image"
            data-document-editor-only="true"
            data-document-export-exclude="true"
            onPointerDown={handleResizeStart}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeEnd}
            onPointerCancel={handleResizeCancel}
          />
        )}
      </div>
      {attributes.caption && (
        nodeType === 'documentInlineImage' ? (
          <span
            className="document-image__caption"
            data-caption-alignment={attributes.captionAlignment}
            data-caption-italic={String(attributes.captionItalic)}
            data-caption-spacing-px={attributes.captionSpacingPx}
            style={captionStyle}
          >
            {attributes.caption}
          </span>
        ) : (
          <figcaption
            className="document-image__caption"
            data-caption-alignment={attributes.captionAlignment}
            data-caption-italic={String(attributes.captionItalic)}
            data-caption-spacing-px={attributes.captionSpacingPx}
            style={captionStyle}
          >
            {attributes.caption}
          </figcaption>
        )
      )}
    </>
  );

  return (
    <NodeViewWrapper
      ref={wrapperRef}
      as={nodeType === 'documentInlineImage' ? 'span' : 'figure'}
      className={[
        'document-image',
        nodeType === 'documentInlineImage'
          ? 'document-image--inline'
          : 'document-image--flow',
        selected ? 'document-image--selected' : '',
        multiSelected ? 'document-image--multi-selected' : '',
      ].filter(Boolean).join(' ')}
      contentEditable={false}
      onPointerDown={handleImagePointerDown}
      onPointerMove={handleImagePointerMove}
      onPointerUp={handleImagePointerUp}
      onPointerCancel={handleImagePointerCancel}
      onLostPointerCapture={handleImageLostPointerCapture}
      onClick={(event: ReactMouseEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        if (pointerSelectionPendingRef.current?.phase === 'released') {
          pointerSelectionPendingRef.current = null;
          return;
        }
        selectImageForPointer(event);
      }}
      data-document-image="true"
      data-image-id={attributes.id}
      data-image-selected={multiSelected || selected ? 'true' : 'false'}
      data-asset-id={attributes.assetId}
      data-wrap={attributes.wrap}
      data-coordinate-space={attributes.coordinateSpace}
      data-vertical-anchor={attributes.verticalAnchor}
      data-y-px={attributes.yPx}
      data-horizontal-placement={attributes.horizontalPlacement}
      data-x-offset-px={attributes.xOffsetPx}
      data-caption-alignment={attributes.captionAlignment}
      data-caption-italic={String(attributes.captionItalic)}
      data-caption-spacing-px={attributes.captionSpacingPx}
      data-crop-mode={attributes.cropMode}
      data-crop-focal-x={attributes.cropFocalX}
      data-crop-focal-y={attributes.cropFocalY}
      style={{
        width: `${renderedWidth}px`,
        '--document-image-width': `${renderedWidth}px`,
        '--document-image-height': `${renderedHeight}px`,
        '--document-image-wrap-padding-top':
          `${attributes.wrapPaddingTopPx}px`,
        '--document-image-wrap-padding-right':
          `${attributes.wrapPaddingRightPx}px`,
        '--document-image-wrap-padding-bottom':
          `${attributes.wrapPaddingBottomPx}px`,
        '--document-image-wrap-padding-left':
          `${attributes.wrapPaddingLeftPx}px`,
        ...captionStyle,
      } as CSSProperties}
    >
      {imageContent}
    </NodeViewWrapper>
  );
};
